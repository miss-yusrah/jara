import { formatEther, type Address } from 'viem'
import {
  GasLowError,
  balanceBlock,
  gdAllowance,
  gdBalance,
  pullGdFromWallet,
  sendGdFromTreasury,
  transferFromAgent,
  treasuryAddress,
} from './chain'
import { atomic, run } from './db'
import { hasPendingFunds, withAccountLock } from './account-lock'
import { authorizedUser } from './wallet-authorization'
import { hasSubmittedTransaction, TransferPendingError, TransferRevertedError } from './chain-outbox'
import { moneyRequest } from './money-request'
import type { JarKind } from './users'
import { serverConfig } from './env'
import { getUserById, type User } from './users'
import type { Row, Transaction } from '@libsql/client'
import { agentKey } from './wallets'
import { addCredit, creditWei, poolsFor } from './credit'

// Where Jara's G$ comes from.
//
// "wallet" mode (the person approved a spending limit): G$ stays in their own wallet.
//   Each purchase uses one wallet only. Claimed G$ stays in the agent wallet until
//   spent or explicitly withdrawn. Jara covers new payment network fees.
// "jar" mode (older setup, no limit): everything is spent from the Jara wallet, which needs
//   its own CELO for fees.

export type SpendMode = 'wallet' | 'jar'

/**
 * Spending limit people approve at setup (and each time they raise it). G$ 15,000 (raised from 10,000 in
 * Dec 2026), so the smallest electricity purchase (₦1,000, about G$ 6,800 in Dec 2026) fits with room to spare.
 */
export const DEFAULT_LIMIT_GD = 15_000

export class PaymentFailedError extends Error {
  constructor(detail = 'The transfer failed.') {
    super(`${detail} No G$ was transferred for this payment. You can start a new request.`)
  }
}

export interface SpendingPower {
  mode: SpendMode
  /** G$ in the Jara wallet (claims, old deposits). */
  agentWei: bigint
  /** Network fees owed back to Jara, in G$. */
  owedWei: bigint
  /** Jara-wallet G$ after fees owed. */
  agentAvailWei: bigint
  /** G$ in the person's own wallet (0 if unknown). */
  walletWei: bigint
  /** How much more Jara may pull from their wallet. */
  allowanceWei: bigint
  /** What Jara can actually pull right now: min(wallet, limit). */
  pullableWei: bigint
  /** Everything Jara can spend for them. */
  totalWei: bigint
}

const min = (a: bigint, b: bigint) => (a < b ? a : b)
const pos = (a: bigint) => (a > 0n ? a : 0n)

/**
 * Why no single wallet can pay, in plain words: not enough G$, or the spending limit the person approved
 * (total or today's part of it). Says where to fix it: the profile opens from their initial at the top right.
 */
export function cannotCoverMessage(user: User, p: SpendingPower, needWei: bigint, owedFromWallet: bigint): string {
  const cost = gdText(needWei)
  const held = owedFromWallet > 0n ? ` (${gdText(owedFromWallet)} is held back for old network fees)` : ''
  const walletFree = pos(p.walletWei - owedFromWallet)
  if (walletFree < needWei) {
    if (!user.claimerActive && p.agentAvailWei > 0n) {
      return `This costs ${cost}. Your Jara-managed wallet has ${gdText(p.agentAvailWei)} and your own wallet ${gdText(walletFree)}${held}, and one wallet has to pay the whole amount. Nothing was charged. Open your profile (your initial at the top right) and tap “Send it to my wallet”, or choose a smaller amount.`
    }
    return `This costs ${cost}, but your wallet has ${gdText(walletFree)}${held}. Nothing was charged. Add G$ to your wallet (or claim today’s G$), or choose a smaller amount.`
  }
  if (p.allowanceWei === 0n) {
    return `This costs ${cost}, but Jara isn’t allowed to spend from your wallet yet. Nothing was charged. Open your profile (your initial at the top right), tap “Let Jara spend”, approve it in your wallet, then try again.`
  }
  return `This costs ${cost}, but your spending limit lets Jara use only ${gdText(pos(min(p.allowanceWei, p.walletWei) - owedFromWallet))} more today${held}. Nothing was charged. Open your profile (your initial at the top right), tap “Raise limit”, approve it in your wallet, then try again.`
}

export async function getGasOwed(userId: string): Promise<bigint> {
  const r = await run('SELECT gas_owed_wei FROM users WHERE id = ?', [userId])
  return BigInt(String(r.rows[0]?.gas_owed_wei ?? '0'))
}

export async function spendMode(user: User): Promise<SpendMode> {
  if (user.claimerActive) return 'wallet'
  if (!user.rootAddress || serverConfig().chain.mode === 'mock') return 'jar'
  return (await gdAllowance(user.rootAddress)) > 0n ? 'wallet' : 'jar'
}

export async function spendingPower(user: User): Promise<SpendingPower> {
  const root = user.rootAddress
  const useWallet = Boolean(root) && serverConfig().chain.mode !== 'mock'
  // A withdrawal moves tokens between these addresses. Read both at one block
  // so funds cannot appear in both wallets during that transfer.
  const block = await balanceBlock()
  const [agentWei, owedWei, walletWei, allowanceWei] = await Promise.all([
    user.agentKeyEnc === 'keyless' ? Promise.resolve(0n) : gdBalance(user.agentAddress, block),
    getGasOwed(user.id),
    useWallet ? gdBalance(root!, block) : Promise.resolve(0n),
    useWallet ? gdAllowance(root!, block, user.claimerActive) : Promise.resolve(0n),
  ])
  const mode: SpendMode = user.claimerActive || allowanceWei > 0n ? 'wallet' : 'jar'
  const agentAvailWei = pos(agentWei - owedWei)
  const pullableWei = mode === 'wallet' ? min(walletWei, allowanceWei) : 0n
  // Fees the Jara wallet can't cover come out of what we can pull.
  const owedFromWallet = pos(owedWei - agentWei)
  const totalWei = user.claimerActive ? pos(pullableWei - owedWei) : mode === 'wallet' ? agentAvailWei + pos(pullableWei - owedFromWallet) : agentAvailWei
  return { mode, agentWei, owedWei, agentAvailWei, walletWei, allowanceWei, pullableWei, totalWei }
}

/** Everything Jara can spend for this person right now (wei). */
export async function spendableWei(user: User): Promise<bigint> {
  return (await spendingPower(user)).totalWei
}

/**
 * One durable payment, one funding wallet. The jar reservation and payment row
 * commit together. Unknown chain outcomes stay reserved until the SAME ID resumes.
 */
export async function spendGd(input: User, amount: bigint, request: { id: string; jar: JarKind }): Promise<{ hash: string }> {
  return withAccountLock(input.id, async () => {
    if (amount <= 0n) throw new Error('Payment amount must be positive.')
    let payment = (await run('SELECT * FROM payments WHERE id = ?', [request.id])).rows[0]
    if (payment && (payment.user_id !== input.id || payment.jar !== request.jar || payment.amount_wei !== String(amount))) throw new Error('Payment request does not match its original amount or owner.')
    if (payment?.status === 'paid') return { hash: payment.tx_hash ? String(payment.tx_hash) : '' }
    if (payment?.status === 'failed') throw new PaymentFailedError()
    if (payment && payment.status !== 'reserved') throw new Error(`This payment is ${payment.status}. It cannot be charged again.`)
    const txId = `charge:${request.id}`
    // Fulfil an already-authorized, signed charge even if the identity link was
    // subsequently revoked. Replays use the saved destination and signed bytes.
    let user: User
    const submitted = payment ? await hasSubmittedTransaction(txId) : false
    if (submitted) user = (await getUserById(input.id))!
    else {
      try { user = await authorizedUser(input) }
      catch (err) {
        if (payment) await releaseReservation(payment)
        throw new PaymentFailedError(err instanceof Error ? err.message : 'Wallet authorization failed.')
      }
    }
    // Jara credit is spent first: airtime-campaign credit (airtime and data only), then general credit.
    // When it covers the whole purchase no tokens move (the treasury already holds it). When it covers
    // part, the wallet pays the rest.
    const airtimeNow = payment || !poolsFor(request.jar).includes('airtime') ? 0n : await creditWei(user.id, undefined, 'airtime')
    const creditNow = payment ? 0n : await creditWei(user.id)
    const airtimePart = min(airtimeNow, amount)
    const anyPart = min(creditNow, amount - airtimePart)
    if (!payment && airtimePart + anyPart >= amount) {
      const paid = await atomic(async (tx) => {
        if ((await creditWei(user.id, tx, 'airtime')) < airtimePart || (await creditWei(user.id, tx)) < anyPart) return false
        await tx.execute({ sql: "INSERT INTO payments(id, user_id, jar, amount_wei, source, refund_address, fees_wei, status, credit_wei, airtime_credit_wei, created_at) VALUES (?, ?, ?, ?, 'credit', '', '0', 'paid', ?, ?, ?)", args: [request.id, user.id, request.jar, String(amount), String(amount), String(airtimePart), Date.now()] })
        await spendCredit(tx, user.id, request.id, request.jar, { airtime: airtimePart, any: anyPart }, '')
        return true
      })
      if (paid) return { hash: '' }
    }
    if (!payment) {
      if (await hasPendingFunds(user.id, user.rootAddress)) throw new TransferPendingError()
      const p = await spendingPower(user)
      // The part Jara credit doesn't cover; only this comes from a wallet.
      const creditPart = airtimePart + anyPart
      const walletPart = amount - creditPart
      // Never split a purchase between the agent wallet and the user's wallet.
      const owedFromWallet = user.claimerActive ? p.owedWei : pos(p.owedWei - p.agentWei)
      const source = !user.claimerActive && p.agentAvailWei >= walletPart ? 'jar' : pos(p.pullableWei - owedFromWallet) >= walletPart ? 'wallet' : null
      if (!source) throw new Error(cannotCoverMessage(user, p, walletPart, owedFromWallet))
      // Charge only the reviewed amount. Legacy gas debt stays reserved for
      // separate reconciliation; it must not be appended to an approved purchase.
      const fees = 0n
      await atomic(async (tx) => {
        const all = (await tx.execute({ sql: 'SELECT kind, balance_wei FROM jars WHERE user_id = ?', args: [user.id] })).rows
        const balance = BigInt(String(all.find((r) => r.kind === request.jar)?.balance_wei ?? '0'))
        // A bill can be bigger than its jar's target: cover the gap from G$ not budgeted
        // to any jar. Other jars are never touched.
        const unassigned = pos(p.totalWei - all.reduce((s, r) => s + BigInt(String(r.balance_wei)), 0n))
        if (balance + unassigned < walletPart) {
          throw new Error(`Not enough G$ in your ${request.jar} jar (and nothing unbudgeted to top it up). Move money into it first; other jars are protected.`)
        }
        // The credit part is spent with the reservation, in the same transaction.
        if (creditPart > 0n) {
          if ((await creditWei(user.id, tx, 'airtime')) < airtimePart || (await creditWei(user.id, tx)) < anyPart) throw new Error('Your Jara credit changed. Please try again.')
          await spendCredit(tx, user.id, request.id, request.jar, { airtime: airtimePart, any: anyPart }, ' (part)')
        }
        await tx.execute({ sql: 'UPDATE jars SET balance_wei = ? WHERE user_id = ? AND kind = ?', args: [String(pos(balance - walletPart)), user.id, request.jar] })
        await tx.execute({ sql: 'INSERT INTO payments(id, user_id, jar, amount_wei, source, refund_address, fees_wei, credit_wei, airtime_credit_wei, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', args: [request.id, user.id, request.jar, String(amount), source, source === 'jar' ? user.agentAddress : user.rootAddress!, String(fees), String(creditPart), String(airtimePart), Date.now()] })
      })
      payment = (await run('SELECT * FROM payments WHERE id = ?', [request.id])).rows[0]
    }
    const collectedFees = BigInt(String(payment.fees_wei))
    // Jara credit already paid its part when the payment was reserved; the wallet pays the rest.
    const fromWallet = amount - BigInt(String(payment.credit_wei ?? '0'))
    let result: { hash: string; feeWei: bigint }
    try {
      result = payment.source === 'wallet'
        ? await pullGdFromWallet(payment.refund_address as Address, fromWallet + collectedFees, txId, user.claimerActive)
        : await transferFromAgent(await agentKey(user), treasuryAddress(), fromWallet + collectedFees, { sponsor: true, operationId: txId })
    } catch (err) {
      // A timeout is NOT evidence that no money moved.
      if (err instanceof TransferRevertedError || !(await hasSubmittedTransaction(txId))) {
        await releaseReservation(payment)
        throw new PaymentFailedError(err instanceof Error ? err.message : 'The transfer failed.')
      }
      throw err
    }
    // The fees repaid in this transfer come off what's owed.
    await atomic(async (tx) => {
      const row = (await tx.execute({ sql: 'SELECT gas_owed_wei FROM users WHERE id = ?', args: [user.id] })).rows[0]
      await tx.execute({ sql: 'UPDATE users SET gas_owed_wei = ? WHERE id = ?', args: [String(pos(BigInt(String(row.gas_owed_wei ?? '0')) - collectedFees)), user.id] })
      await tx.execute({ sql: "UPDATE payments SET status = 'paid', tx_hash = ? WHERE id = ?", args: [result.hash, request.id] })
    })
    return { hash: result.hash }
  })
}

/** Spend credit from each pool, recorded once per payment and pool. */
async function spendCredit(tx: Transaction, userId: string, id: string, jar: string, parts: { airtime: bigint; any: bigint }, note: string) {
  if (parts.airtime > 0n) await addCredit(tx, { id: `spend-airtime:${id}`, userId, amountWei: -parts.airtime, reason: `Paid for ${jar}${note}`, pool: 'airtime' })
  if (parts.any > 0n) await addCredit(tx, { id: `spend:${id}`, userId, amountWei: -parts.any, reason: `Paid for ${jar}${note}` })
}

/** Give a payment's credit back to the pools it came from ('release' when nothing was charged, 'refund' after). */
async function returnCredit(tx: Transaction, payment: Record<string, unknown>, kind: 'release' | 'refund', reason: string) {
  const creditPart = BigInt(String(payment.credit_wei ?? '0'))
  const airtimePart = min(BigInt(String(payment.airtime_credit_wei ?? '0')), creditPart)
  const userId = String(payment.user_id)
  if (airtimePart > 0n) await addCredit(tx, { id: `${kind}-airtime:${payment.id}`, userId, amountWei: airtimePart, reason, pool: 'airtime' })
  if (creditPart - airtimePart > 0n) await addCredit(tx, { id: `${kind}:${payment.id}`, userId, amountWei: creditPart - airtimePart, reason })
}

async function releaseReservation(payment: Row) {
  await atomic(async (tx) => {
    const claimed = await tx.execute({ sql: "UPDATE payments SET status = 'failed' WHERE id = ? AND status = 'reserved'", args: [payment.id] })
    if (!claimed.rowsAffected) return
    const creditPart = BigInt(String(payment.credit_wei ?? '0'))
    const jar = (await tx.execute({ sql: 'SELECT balance_wei FROM jars WHERE user_id = ? AND kind = ?', args: [payment.user_id, payment.jar] })).rows[0]
    await tx.execute({ sql: 'UPDATE jars SET balance_wei = ? WHERE user_id = ? AND kind = ?', args: [String(BigInt(String(jar.balance_wei)) + BigInt(String(payment.amount_wei)) - creditPart), payment.user_id, payment.jar] })
    // Nothing was charged: the credit part goes back to credit.
    if (creditPart > 0n) await returnCredit(tx, payment, 'release', `Not charged: ${payment.jar}`)
  })
}

/** A failed service refunds the original funding wallet, with one durable transfer. */
export async function refundPayment(user: User, id: string): Promise<string> {
  return withAccountLock(user.id, async () => {
    const p = (await run('SELECT * FROM payments WHERE id = ? AND user_id = ?', [id, user.id])).rows[0]
    if (!p) throw new Error('Payment record not found.')
    if (p.status === 'refunded') return String(p.refund_hash)
    if (p.status !== 'paid' && p.status !== 'refunding') throw new Error('Payment has not been confirmed; no refund can be sent yet.')
    // A credit payment is refunded as credit, never sent to a wallet: credit is not withdrawable.
    if (p.source === 'credit') {
      await atomic(async (tx) => {
        const done = await tx.execute({ sql: "UPDATE payments SET status = 'refunded', refund_hash = '' WHERE id = ? AND status IN ('paid', 'refunding')", args: [id] })
        // Credit payments made before pools existed have credit_wei 0: all of it was general credit.
        if (done.rowsAffected) await returnCredit(tx, BigInt(String(p.credit_wei ?? '0')) > 0n ? p : { id: p.id, user_id: p.user_id, credit_wei: p.amount_wei }, 'refund', `Refund for ${p.jar}`)
      })
      return ''
    }
    await run("UPDATE payments SET status = 'refunding' WHERE id = ?", [id])
    // Only the wallet's part goes back to the wallet; a credit part goes back to credit.
    const creditPart = BigInt(String(p.credit_wei ?? '0'))
    const walletPart = BigInt(String(p.amount_wei)) - creditPart
    const hash = await sendGdFromTreasury(p.refund_address as Address, walletPart, `refund:${id}`)
    const available = await spendableWei(user)
    await atomic(async (tx) => {
      const all = (await tx.execute({ sql: 'SELECT balance_wei FROM jars WHERE user_id = ?', args: [user.id] })).rows
      const allocated = all.reduce((sum, row) => sum + BigInt(String(row.balance_wei)), 0n)
      // ERC-20 refunds restore tokens, but do not restore the allowance consumed
      // by transferFrom. Only put spendable funds back into the jar budget.
      const credit = min(walletPart, pos(available - allocated))
      const jar = (await tx.execute({ sql: 'SELECT balance_wei FROM jars WHERE user_id = ? AND kind = ?', args: [user.id, p.jar] })).rows[0]
      await tx.execute({ sql: 'UPDATE jars SET balance_wei = ? WHERE user_id = ? AND kind = ?', args: [String(BigInt(String(jar.balance_wei)) + credit), user.id, p.jar] })
      await tx.execute({ sql: "UPDATE payments SET status = 'refunded', refund_hash = ? WHERE id = ?", args: [hash, id] })
      if (creditPart > 0n) await returnCredit(tx, p, 'refund', `Refund for ${p.jar} (part)`)
    })
    return hash
  })
}

/** Explicit withdrawal; retries reuse the original amount and transfer. */
export async function withdrawToWallet(input: User, requestId: string): Promise<{ hash: string; amountWei: bigint } | null> {
  const user = await authorizedUser(input)
  const request = await moneyRequest<{ amount: string; to: Address }>(user.id, `withdraw:${requestId}`, { action: 'withdraw' })
  if (request.result) return { hash: request.result.hash, amountWei: BigInt(request.result.amount) }
  if (!request.data) {
    if (await hasPendingFunds(user.id, user.rootAddress)) throw new TransferPendingError()
    const p = await spendingPower(user)
    if (p.agentAvailWei === 0n) return null
    request.data = { amount: String(p.agentAvailWei), to: user.rootAddress! }
    await request.save(request.data)
  }
  const r = await transferFromAgent(await agentKey(user), request.data.to, BigInt(request.data.amount), { sponsor: true, operationId: request.id })
  await request.finish({ hash: r.hash, amount: request.data.amount })
  return { hash: r.hash, amountWei: BigInt(request.data.amount) }
}

/**
 * Keep the Jara-managed wallet empty. Once a person spends from their own wallet (they
 * approved a limit), G$ that lands in the wallet Jara holds a key for (claims, rewards)
 * is sent straight on to them, so that key guards next to nothing. Fees Jara is owed stay
 * behind, exactly as with a manual withdrawal. `tag` names the occasion (e.g. the day's
 * claim) so a repeat run never sends twice. Never throws: an interrupted transfer is
 * resumed by payment recovery under the same request.
 */
export async function forwardToOwner(user: User, tag: string): Promise<{ hash: string; amountWei: bigint } | null> {
  if (user.claimerActive) return null // Contract claims/rewards already go to the owner.
  const cfg = serverConfig().chain
  if (cfg.mode !== 'celo' || !cfg.forwardClaims || !user.connected || !user.rootAddress) return null
  try {
    return await withAccountLock(user.id, async () => {
      const key = `forward:${tag}`
      const started = (await run('SELECT 1 FROM money_requests WHERE id = ? AND data IS NOT NULL', [`${user.id}:withdraw:${key}`])).rows.length > 0
      if (!started) {
        const p = await spendingPower(user)
        // Without a spending limit the Jara wallet is what this person pays from: leave it.
        if (p.mode !== 'wallet' || p.agentAvailWei < BigInt(Math.max(0, Math.round(cfg.forwardMinGd))) * 10n ** 18n) return null
      }
      const sent = await withdrawToWallet(user, key)
      if (!sent) return null
      await run(`INSERT OR IGNORE INTO activity (user_id, type, amount_wei, tx_hash, title, detail, created_at, operation_id)
        VALUES (?, 'move', ?, ?, ?, ?, ?, ?)`,
      [user.id, String(sent.amountWei), sent.hash, `Sent ${gdText(sent.amountWei)} to your wallet`, 'Jara keeps your claimed G$ in your own wallet, not in a wallet it holds the key for.', Date.now(), `${user.id}:withdraw:${key}`])
      return sent
    })
  } catch (err) {
    console.warn('[forward] deferred', user.id, err instanceof Error ? err.message.split('\n')[0] : 'error')
    return null
  }
}

export const gdText = (wei: bigint) => `G$ ${Number(formatEther(wei)).toLocaleString('en-US', { maximumFractionDigits: 0 })}`

export { GasLowError }
