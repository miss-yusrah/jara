import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { encodeFunctionData, erc20Abi, formatEther, getAddress, isAddress, isHash, keccak256, parseAbi, parseEventLogs, toBytes, type Address, type Hash, type Hex } from 'viem'
import { NETWORK_INFO, detectNetwork, formatNgn, formatPhone, isNetwork, normalizePhone, type Network } from './catalog'
import { CELOSCAN_TX, GD, publicClient, sendGdFromTreasury, treasuryAddress, whitelistedRoot } from './chain'
import { atomic, run } from './db'
import { billPurchaseProblem, serverConfig, testNumbersAllowed } from './env'
import { withMoneyLock } from './money-lock'
import { gdForNgn } from './price'
import { afterStatusCheck, alertProviderRefusal } from './provider-refusal'
import { getProviderByName, getTopupProvider, type TopupResult } from './providers'
import { createUser } from './users'
import { accountForWallet } from './wallet-authorization'

// Partner airtime (docs/partner-airtime.md). A partner app (first: GoodBuild) lets a person spend
// G$ from their own wallet on Nigerian airtime, through Jara:
//   quote -> the person's wallet approves G$ and calls JaraPartnerPay.pay(orderRef, amount), which sends
//   the G$ to the treasury -> confirm with the tx hash -> Jara reads that order's Paid event on Celo,
//   then buys the airtime through the same provider as every bill.
// Only a Paid event for this exact order counts: a plain G$ transfer to the treasury never does, so no
// other payment (an old bill, a transfer for something else) can be passed off as this order's.
// A GoodDollar-verified buyer becomes a Jara user: the delivered order opens (or joins) the Jara account
// of their verified wallet, which they can sign in to with that wallet.
// Same rules as payBill: the provider reference is saved before the purchase is sent, an error or a
// timeout stays pending (never a second purchase, never a guessed refund), and only a provider's
// confirmed failure, or a payment that arrived after its quote expired, is refunded to the paying wallet.

export const QUOTE_TTL_MS = 15 * 60_000
const EXPIRE_UNPAID_AFTER_MS = 60 * 60_000

export const partnerPayAbi = parseAbi([
  'function pay(bytes32 orderId, uint256 amount)',
  'event Paid(bytes32 indexed orderId, address indexed payer, uint256 amount)',
])

/** JaraPartnerPay (contracts/src/JaraPartnerPay.sol), or null when not deployed here. */
export function partnerPayContract(): Address | null {
  const a = process.env.PARTNER_PAY_CONTRACT ?? ''
  return isAddress(a, { strict: false }) ? getAddress(a.toLowerCase()) : null
}

/** The order id as JaraPartnerPay sees it. */
export const orderRefOf = (id: string): Hex => keccak256(toBytes(id))

export type PartnerOrderStatus = 'quoted' | 'paid' | 'submitted' | 'done' | 'refund_pending' | 'refunded' | 'expired'

export interface PartnerOrder {
  id: string
  partner: string
  network: Network
  phone: string
  amountNgn: number
  quoteWei: string
  payer: Address
  treasury: Address
  expiresAt: number
  status: PartnerOrderStatus
  txHash: string | null
  provider: string | null
  reference: string | null
  outcome: TopupResult | null
  refundHash: string | null
  message: string | null
  accountId: string | null
  createdAt: number
}

export class PartnerError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message)
    this.name = 'PartnerError'
  }
}

// ---------- partner keys ----------

/**
 * PARTNER_KEYS="goodbuild:<sha256 hex of the key>,other:<hex>". Only hashes live on the server;
 * the partner keeps the key. Returns the partner's name, or null.
 */
export function partnerForKey(key: string | null | undefined): string | null {
  if (!key) return null
  const got = createHash('sha256').update(key).digest()
  for (const entry of (process.env.PARTNER_KEYS ?? '').split(',')) {
    const [name, hex] = entry.trim().split(':')
    if (!name || !hex || !/^[0-9a-f]{64}$/i.test(hex)) continue
    const want = Buffer.from(hex, 'hex')
    if (want.length === got.length && timingSafeEqual(want, got)) return name
  }
  return null
}

/** The partner behind `Authorization: Bearer <key>`, or null. */
export function partnerFromRequest(req: Request): string | null {
  const header = req.headers.get('authorization') ?? ''
  return partnerForKey(header.startsWith('Bearer ') ? header.slice(7).trim() : null)
}

/** Naira a partner's orders may spend per Lagos day (PARTNER_DAILY_NGN, default ₦200,000). */
function partnerDailyNgn(): number {
  const n = Number(process.env.PARTNER_DAILY_NGN ?? 200_000)
  return Number.isFinite(n) && n > 0 ? n : 200_000
}

// ---------- reading the payment ----------

/** A JaraPartnerPay Paid event. */
export interface Payment { contract: Address; orderRef: Hex; payer: Address; amount: bigint }

/** Replaceable in tests. Returns null while the transaction isn't mined yet. */
export const partnerChain = {
  async readPayments(hash: Hash): Promise<{ ok: boolean; payments: Payment[] } | null> {
    if (serverConfig().chain.mode === 'mock') {
      // Demo mode: a simulated pay() call is a chain_transactions row whose intent names the order.
      const row = (await run('SELECT intent, status FROM chain_transactions WHERE hash = ?', [hash])).rows[0]
      if (!row) return null
      const intent = JSON.parse(String(row.intent)) as { contract?: string; orderRef?: string; payer?: string; amount?: string }
      if (!intent.contract || !intent.orderRef || !intent.payer || !intent.amount) return { ok: row.status === 'confirmed', payments: [] }
      return { ok: row.status === 'confirmed', payments: [{ contract: getAddress(intent.contract), orderRef: intent.orderRef as Hex, payer: getAddress(intent.payer), amount: BigInt(intent.amount) }] }
    }
    const receipt = await publicClient().getTransactionReceipt({ hash }).catch(() => null)
    if (!receipt) return null
    const events = parseEventLogs({ abi: partnerPayAbi, eventName: 'Paid', logs: receipt.logs })
    return { ok: receipt.status === 'success', payments: events.map((e) => ({ contract: getAddress(e.address), orderRef: e.args.orderId, payer: e.args.payer, amount: e.args.amount })) }
  },
  /** The buyer's GoodDollar-verified root wallet, or null. Demo mode treats every payer as verified. */
  rootOf: async (address: Address): Promise<Address | null> => (serverConfig().chain.mode === 'mock' ? address : whitelistedRoot(address)),
}

// ---------- orders ----------

function toOrder(r: Record<string, unknown>): PartnerOrder {
  return {
    id: String(r.id),
    partner: String(r.partner),
    network: r.network as Network,
    phone: String(r.phone),
    amountNgn: Number(r.amount_ngn),
    quoteWei: String(r.quote_wei),
    payer: r.payer as Address,
    treasury: r.treasury as Address,
    expiresAt: Number(r.expires_at),
    status: r.status as PartnerOrderStatus,
    txHash: (r.tx_hash as string | null) ?? null,
    provider: (r.provider as string | null) ?? null,
    reference: (r.reference as string | null) ?? null,
    outcome: r.outcome ? (JSON.parse(String(r.outcome)) as TopupResult) : null,
    refundHash: (r.refund_hash as string | null) ?? null,
    message: (r.message as string | null) ?? null,
    accountId: (r.account_id as string | null) ?? null,
    createdAt: Number(r.created_at),
  }
}

export async function getPartnerOrder(partner: string, id: string): Promise<PartnerOrder | null> {
  const row = (await run('SELECT * FROM partner_orders WHERE id = ? AND partner = ?', [id, partner])).rows[0]
  return row ? toOrder(row as unknown as Record<string, unknown>) : null
}

async function save(id: string, fields: Partial<Record<'status' | 'provider' | 'reference' | 'outcome' | 'refund_hash' | 'message', string | null>>) {
  const keys = Object.keys(fields)
  await run(`UPDATE partner_orders SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [...keys.map((k) => fields[k as keyof typeof fields] ?? null), Date.now(), id])
}

function lagosDayStart(now = Date.now()): number {
  const lagos = new Date(now + 3_600_000) // UTC+1, no daylight saving
  return Date.UTC(lagos.getUTCFullYear(), lagos.getUTCMonth(), lagos.getUTCDate()) - 3_600_000
}

/** Step 1: price an airtime top-up in G$ and fix the wallet that must pay it. */
export async function quotePartnerAirtime(partner: string, input: { phone?: unknown; network?: unknown; amountNgn?: unknown; payer?: unknown }): Promise<PartnerOrder> {
  const provider = getTopupProvider()
  if (billPurchaseProblem(provider.name)) throw new PartnerError('Airtime is not available right now.', 503)
  if (!partnerPayContract()) throw new PartnerError('Partner payments are not set up yet.', 503)
  const phone = normalizePhone(typeof input.phone === 'string' ? input.phone : '', testNumbersAllowed())
  if (!phone) throw new PartnerError('Send a Nigerian phone number like 08031234567.')
  const network = (isNetwork(input.network) ? input.network : null) ?? detectNetwork(phone)
  if (!network) throw new PartnerError('Say which network the number is on: mtn, airtel, glo or 9mobile.')
  const amountNgn = Number(input.amountNgn)
  const { maxBillNgn } = serverConfig().limits
  if (!Number.isInteger(amountNgn) || amountNgn < 50) throw new PartnerError('Airtime starts from ₦50, in whole naira.')
  if (amountNgn > maxBillNgn) throw new PartnerError(`At most ${formatNgn(maxBillNgn)} at once.`)
  if (typeof input.payer !== 'string' || !isAddress(input.payer)) throw new PartnerError('Send the paying wallet address.')
  const payer = getAddress(input.payer)

  const used = Number((await run(`SELECT COALESCE(SUM(amount_ngn), 0) AS n FROM partner_orders
    WHERE partner = ? AND created_at >= ? AND status NOT IN ('expired', 'refunded')`, [partner, lagosDayStart()])).rows[0].n)
  if (used + amountNgn > partnerDailyNgn()) throw new PartnerError('Today’s partner airtime limit is reached. Try again tomorrow.', 429)

  const now = Date.now()
  const id = `pa_${randomUUID().replace(/-/g, '')}`
  const quoteWei = String(await gdForNgn(amountNgn))
  await run(`INSERT INTO partner_orders(id, partner, kind, network, phone, amount_ngn, quote_wei, payer, treasury, expires_at, status, created_at, updated_at)
    VALUES (?, ?, 'airtime', ?, ?, ?, ?, ?, ?, ?, 'quoted', ?, ?)`,
    [id, partner, network, phone, amountNgn, quoteWei, payer, treasuryAddress(), now + QUOTE_TTL_MS, now, now])
  return (await getPartnerOrder(partner, id))!
}

/**
 * Step 2: the payer sent the G$. Verify that exact transfer on Celo, bind the hash to this order
 * (a hash can pay one order only), then deliver. Safe to repeat with the same hash.
 */
export async function confirmPartnerAirtime(partner: string, id: string, txHash: unknown): Promise<PartnerOrder> {
  if (typeof txHash !== 'string' || !isHash(txHash)) throw new PartnerError('Send the transaction hash of the G$ payment.')
  const hash = txHash.toLowerCase() as Hash
  return withMoneyLock(`partner-order:${id}`, async () => {
    const order = await getPartnerOrder(partner, id)
    if (!order) throw new PartnerError('No such order.', 404)
    if (order.status !== 'quoted' && order.status !== 'expired') {
      if (order.txHash !== hash) throw new PartnerError('This order was already paid with another transaction.', 409)
      return advancePartnerOrder(order)
    }
    const contract = partnerPayContract()
    if (!contract) throw new PartnerError('Partner payments are not set up yet.', 503)

    const read = await partnerChain.readPayments(hash)
    if (!read) throw new PartnerError('That transaction is not on Celo yet. Retry in a few seconds.', 409)
    if (!read.ok) throw new PartnerError('That transaction failed on Celo.')
    // Only JaraPartnerPay's Paid event for this order, from the quoted wallet, counts.
    const ref = orderRefOf(order.id)
    const paid = read.payments
      .filter((p) => p.contract === contract && p.orderRef.toLowerCase() === ref.toLowerCase() && p.payer.toLowerCase() === order.payer.toLowerCase())
      .reduce((sum, p) => sum + p.amount, 0n)
    if (paid < BigInt(order.quoteWei)) throw new PartnerError(paymentMismatch(read.payments, order, contract, ref, paid))

    const late = Date.now() > order.expiresAt
    const provider = getTopupProvider()
    const problem = billPurchaseProblem(provider.name)
    const bound = await atomic(async (tx) => {
      const reused = (await tx.execute({ sql: 'SELECT id FROM partner_orders WHERE tx_hash = ?', args: [hash] })).rows[0]
      if (reused) return false
      // Paid after the quote ran out (even long after, once the order expired), or bills switched off
      // since: never deliver at a stale price or across money modes. The G$ goes back to the wallet that sent it.
      const status = late || problem ? 'refund_pending' : 'paid'
      const message = late ? 'Paid after the quote expired; refunding.' : problem ? 'Airtime is unavailable; refunding.' : null
      await tx.execute({
        sql: "UPDATE partner_orders SET tx_hash = ?, status = ?, provider = ?, reference = ?, message = ?, updated_at = ? WHERE id = ? AND status IN ('quoted', 'expired')",
        args: [hash, status, provider.name, provider.createReference(), message, Date.now(), id],
      })
      return true
    })
    if (!bound) throw new PartnerError('That transaction already paid another order.', 409)
    return advancePartnerOrder((await getPartnerOrder(partner, id))!)
  })
}

/**
 * Why a mined transaction doesn't pay this order, naming the first check it fails, so a partner can
 * fix it without asking us. Every message keeps "did not pay" so existing error matching still works.
 */
function paymentMismatch(payments: Payment[], order: PartnerOrder, contract: Address, ref: Hex, paid: bigint): string {
  const need = `G$ ${formatEther(BigInt(order.quoteWei))}`
  const base = `That transaction did not pay ${need} for order ${order.id}`
  if (payments.length === 0) {
    return `${base}: it has no Paid event from JaraPartnerPay. Send the hash of the pay() call (the second call in "calls"), not the approve() or a plain G$ transfer.`
  }
  const ours = payments.filter((p) => p.contract === contract)
  if (ours.length === 0) {
    return `${base}: it paid through ${payments[0].contract}, but Jara's JaraPartnerPay is ${contract}. Use payContract from the quote.`
  }
  const forOrder = ours.filter((p) => p.orderRef.toLowerCase() === ref.toLowerCase())
  if (forOrder.length === 0) {
    return `${base}: it paid orderRef ${ours[0].orderRef}, but this order's orderRef is ${ref}. Send the calls from this order's quote unchanged.`
  }
  const fromPayer = forOrder.filter((p) => p.payer.toLowerCase() === order.payer.toLowerCase())
  if (fromPayer.length === 0) {
    return `${base}: it was paid from ${forOrder[0].payer}, but the order was quoted for ${order.payer}. Quote again with the address that sends pay() (for a smart wallet, the smart account's address).`
  }
  return `${base}: it paid G$ ${formatEther(paid)}, short of ${need}. Send the calls from the quote unchanged.`
}

/** Move a paid order on from its saved step. Cron, retries and status checks all come here. */
export async function advancePartnerOrder(order: PartnerOrder): Promise<PartnerOrder> {
  return withMoneyLock(`partner-order:${order.id}`, async () => {
    let o = (await getPartnerOrder(order.partner, order.id))!
    if (o.status === 'paid') {
      if (billPurchaseProblem(o.provider!)) {
        await save(o.id, { status: 'refund_pending', message: 'Airtime is unavailable; refunding.' })
      } else {
        // Mark BEFORE sending: after a crash, ask the provider about this reference; never buy twice.
        await save(o.id, { status: 'submitted' })
        let outcome: TopupResult
        try {
          outcome = await getProviderByName(o.provider!).buyAirtime({ network: o.network, phone: o.phone, amount: o.amountNgn, reference: o.reference! })
        } catch {
          outcome = { state: 'pending', reference: o.reference! }
        }
        await save(o.id, { outcome: JSON.stringify(outcome) })
        void alertProviderRefusal(o.provider!, outcome)
      }
      o = (await getPartnerOrder(o.partner, o.id))!
    } else if (o.status === 'submitted' && o.outcome?.state !== 'success' && o.outcome?.state !== 'failed') {
      const live = await getProviderByName(o.provider!).getStatus(o.reference!).catch(() => ({ state: 'pending' as const, reference: o.reference! }))
      const outcome = afterStatusCheck(o.outcome, live)
      // "not_found" alone is not a failure: the purchase may still land. An operator resolves it.
      if (outcome.state !== 'not_found') await save(o.id, { outcome: JSON.stringify(outcome) })
      o = (await getPartnerOrder(o.partner, o.id))!
    }
    if (o.status === 'submitted' && o.outcome?.state === 'success') {
      await save(o.id, { status: 'done', message: `Sent ${formatNgn(o.amountNgn)} ${NETWORK_INFO[o.network].label} airtime to ${formatPhone(o.phone)}.` })
    } else if (o.status === 'submitted' && o.outcome?.state === 'failed') {
      await save(o.id, { status: 'refund_pending', message: 'The provider declined the airtime; refunding.' })
    }
    o = (await getPartnerOrder(o.partner, o.id))!
    if (o.status === 'done' && o.accountId === null) {
      // Not fatal: a lookup that fails now is retried by the minute cron.
      await recordOnBuyerAccount(o).catch((err) => console.warn('[partner-airtime] account later', o.id, err instanceof Error ? err.message : 'error'))
      o = (await getPartnerOrder(o.partner, o.id))!
    }
    if (o.status === 'refund_pending') {
      try {
        const refund = await sendGdFromTreasury(o.payer, BigInt(o.quoteWei), `partner-refund:${o.id}`)
        await save(o.id, { status: 'refunded', refund_hash: refund, message: `Refunded G$ ${formatEther(BigInt(o.quoteWei))} to the paying wallet.` })
      } catch (err) {
        console.warn('[partner-airtime] refund will retry', o.id, err instanceof Error ? err.message : 'error')
      }
      o = (await getPartnerOrder(o.partner, o.id))!
    }
    return o
  })
}

/**
 * A delivered order makes its GoodDollar-verified buyer a Jara user: it is recorded as an airtime payment
 * on the Jara account of their verified wallet, opening one (marked as joined via the partner) if they
 * have none. They sign in to it later with that wallet, like anyone returning to Jara. A buyer whose
 * wallet isn't verified gets no account (Jara accounts are for verified people); the order stands.
 */
async function recordOnBuyerAccount(o: PartnerOrder): Promise<void> {
  const root = await partnerChain.rootOf(o.payer)
  if (!root) {
    await run("UPDATE partner_orders SET account_id = '', updated_at = ? WHERE id = ? AND account_id IS NULL", [Date.now(), o.id])
    return
  }
  const wallet = root.toLowerCase()
  const accountId = await withMoneyLock(`partner-account:${wallet}`, async () => {
    const existing = (await accountForWallet(wallet)) ?? (await accountForWallet(o.payer.toLowerCase()))
      // Someone who started Jara sign-up with this wallet but hasn't finished: their account, not a new one.
      ?? ((await run('SELECT id FROM users WHERE lower(root_address) = ? ORDER BY created_at LIMIT 1', [wallet])).rows[0]?.id as string | undefined)
    if (existing) return String(existing)
    const user = await createUser()
    await atomic(async (tx) => {
      await tx.execute({ sql: 'UPDATE users SET root_address = ?, joined_via = ? WHERE id = ?', args: [getAddress(root), o.partner, user.id] })
      await tx.execute({ sql: 'INSERT OR IGNORE INTO wallet_bindings(root_address, user_id) VALUES (?, ?)', args: [wallet, user.id] })
    })
    return user.id
  })
  await atomic(async (tx) => {
    await tx.execute({
      sql: `INSERT OR IGNORE INTO activity (user_id, type, jar, amount_wei, amount_ngn, tx_hash, status, title, detail, operation_id, created_at)
        VALUES (?, 'pay', 'airtime', ?, ?, ?, 'done', ?, ?, ?, ?)`,
      args: [accountId, o.quoteWei, o.amountNgn, o.txHash, `Bought ${formatNgn(o.amountNgn)} ${NETWORK_INFO[o.network].label} airtime for ${formatPhone(o.phone)}`,
        `Through ${o.partner}, paid from your wallet`, `partner:${o.id}`, Date.now()],
    })
    await tx.execute({ sql: 'UPDATE partner_orders SET account_id = ?, updated_at = ? WHERE id = ? AND account_id IS NULL', args: [accountId, Date.now(), o.id] })
  })
}

/** Cron: resume every paid order and close quotes nobody paid. */
export async function settlePartnerOrders(): Promise<{ settled: number; stillPending: number }> {
  await run("UPDATE partner_orders SET status = 'expired', updated_at = ? WHERE status = 'quoted' AND expires_at < ?", [Date.now(), Date.now() - EXPIRE_UNPAID_AFTER_MS])
  const rows = (await run("SELECT * FROM partner_orders WHERE status IN ('paid', 'submitted', 'refund_pending') OR (status = 'done' AND account_id IS NULL) ORDER BY created_at LIMIT 50")).rows
  let settled = 0
  let stillPending = 0
  for (const row of rows) {
    try {
      const o = await advancePartnerOrder(toOrder(row as unknown as Record<string, unknown>))
      if ((o.status === 'done' && o.accountId !== null) || o.status === 'refunded') settled++
      else stillPending++
    } catch {
      stillPending++
    }
  }
  return { settled, stillPending }
}

function payCalls(o: PartnerOrder) {
  const contract = partnerPayContract()
  if (!contract || o.status !== 'quoted') return []
  const amount = BigInt(o.quoteWei)
  return [
    { to: GD.token, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [contract, amount] }) },
    { to: contract, data: encodeFunctionData({ abi: partnerPayAbi, functionName: 'pay', args: [orderRefOf(o.id), amount] }) },
  ]
}

/** What a partner sees. The phone number is masked. */
export function publicOrder(o: PartnerOrder) {
  return {
    id: o.id,
    status: o.status,
    network: o.network,
    phone: `${o.phone.slice(0, 4)}•••${o.phone.slice(-3)}`,
    amountNgn: o.amountNgn,
    gd: formatEther(BigInt(o.quoteWei)),
    gdWei: o.quoteWei,
    payTo: o.treasury,
    payer: o.payer,
    token: GD.token,
    // How to pay: the payer's wallet sends these two calls, in order (approve, then pay).
    payContract: partnerPayContract(),
    orderRef: orderRefOf(o.id),
    calls: payCalls(o),
    expiresAt: new Date(o.expiresAt).toISOString(),
    txHash: o.txHash,
    refundHash: o.refundHash,
    explorerUrl: o.txHash && serverConfig().chain.mode === 'celo' ? CELOSCAN_TX(o.txHash) : null,
    message: o.message,
  }
}
