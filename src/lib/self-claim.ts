import { encodeFunctionData, formatEther, getAddress, parseAbi, parseEther, parseEventLogs, type Address, type Hex } from 'viem'
import { SPONSORED_CALL_CAP, entitlement, publicClient, sponsorWalletCall, ubiClaimPeriod } from './chain'
import { run } from './db'
import { serverConfig } from './env'
import { syncJars, withUserLock } from './jars'
import { getUserById, type User } from './users'

// Self-claim: the person claims their own daily UBI from their own verified wallet, by calling
// JaraDailyClaim.claim(). That contract claims through their existing JaraClaimer, which pays every G$
// straight to them. It is a real action of theirs, sent from their wallet to a Jara contract.
//
// Jara covers the network fee: when their wallet holds too little CELO, the treasury sends just
// enough first, at most once per claim period per person and within a shared daily budget. For the
// first hours of each period the scheduled server claim waits (daily.ts); after that it claims for
// anyone who hasn't, so nobody misses their G$.

export const dailyClaimAbi = parseAbi([
  'function claim() returns (uint256)',
  'function factory() view returns (address)',
  'event SelfClaimed(address indexed owner, address indexed claimer, uint256 amount)',
])

/**
 * Hours Jara leaves each claim period to the person before claiming for them (periods are 24 hours).
 * 20.5 leaves the person most of the day (until 09:30 Lagos; the day resets at 13:00) and still gives
 * the hourly claims job (scripts/claims-cron.mjs, at :05) three runs before the reset: one run can't
 * claim for ~200 people, so a later window would let some of them lose that day's G$.
 */
export const SELF_CLAIM_HOURS = 20.5

/** One-off G$ bonus for the first claim someone makes from their own wallet (paid by rewards.ts). */
export const FIRST_SELF_CLAIM_BONUS_GD = 100

/** Self-claims are recorded with this title ("Claimed G$ … UBI from your wallet"; see confirmSelfClaim). */
const SELF_CLAIM_TITLE = '%UBI from your wallet'

/** Whether this account has ever claimed from its own wallet. */
export async function hasSelfClaimed(userId: string): Promise<boolean> {
  return (await run("SELECT 1 FROM activity WHERE user_id = ? AND type = 'claim' AND status = 'done' AND amount_wei != '0' AND title LIKE ? LIMIT 1", [userId, SELF_CLAIM_TITLE])).rows.length > 0
}

/** Whether this GoodDollar identity (any of its Jara accounts) already got the first self-claim bonus. */
export async function firstSelfClaimBonusPaid(user: User): Promise<boolean> {
  if (!user.rootAddress) return false
  return (await run(
    "SELECT 1 FROM rewards_paid r JOIN users u ON u.id = r.user_id WHERE r.reward_key = 'first-self-claim' AND LOWER(u.root_address) = ? LIMIT 1",
    [user.rootAddress.toLowerCase()],
  )).rows.length > 0
}

export class SelfClaimError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message)
  }
}

/** Whether the wallet already holds enough CELO for this call (same 2× rule as sponsorWalletCall). */
async function feeCheck(root: Address, to: Address, data: Hex) {
  const pub = publicClient()
  const [gas, price, balance] = await Promise.all([pub.estimateGas({ account: root, to, data }), pub.getGasPrice(), pub.getBalance({ address: root })])
  return { balance, needed: gas * price * 2n }
}

export function selfClaimConfig() {
  const cfg = serverConfig()
  const contract = cfg.selfClaim.contract
  const live = cfg.chain.mode === 'celo'
  return {
    contract: live && /^0x[0-9a-fA-F]{40}$/.test(contract) ? (getAddress(contract) as Address) : null,
    // Only the person's own claim counts (daily airtime, bounties, GoodDollar's active users), so with
    // self-claim on Jara waits until just before the period ends (SELF_CLAIM_HOURS) to claim for them.
    // SELF_CLAIM_WINDOW_HOURS=0 switches the wait off.
    windowMs: (cfg.selfClaim.windowHours > 0 ? Math.max(cfg.selfClaim.windowHours, SELF_CLAIM_HOURS) : 0) * 3_600_000,
    gasCapWei: parseEther(String(Math.max(0, cfg.selfClaim.gasCapCelo))),
  }
}

/** Until when the scheduled server claim leaves this period to the person, or null to claim now. */
export function selfClaimHoldUntil(user: User, period: { startsAt: number }): number | null {
  const cfg = selfClaimConfig()
  if (!cfg.contract || !cfg.windowMs || !user.claimerActive || !user.rootAddress || !user.claimerAddress) return null
  return period.startsAt + cfg.windowMs
}

const recordIdFor = (user: User, periodId: string) => `claim:${user.id}:${periodId}`
const lagosDayOf = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date(ms))

function eligible(user: User): { root: Address; claimer: Address; contract: Address } {
  const { contract } = selfClaimConfig()
  if (!contract) throw new SelfClaimError('Claiming from your own wallet isn’t switched on yet.', 404)
  if (!user.connected || !user.rootAddress) throw new SelfClaimError('Connect your verified GoodDollar wallet first.', 403)
  if (!user.claimerActive || !user.claimerAddress) throw new SelfClaimError('Finish the claim upgrade in your profile first.', 409)
  return { root: getAddress(user.rootAddress), claimer: getAddress(user.claimerAddress), contract }
}

async function claimedThisPeriod(user: User, periodId: string): Promise<boolean> {
  return (await run("SELECT 1 FROM activity WHERE user_id = ? AND operation_id = ? AND type = 'claim' AND status = 'done' AND amount_wei != '0'", [user.id, recordIdFor(user, periodId)])).rows.length > 0
}

/** What the Claim card shows. */
export async function selfClaimState(user: User) {
  const cfg = selfClaimConfig()
  if (!cfg.contract || !user.claimerActive || !user.rootAddress || !user.claimerAddress) return { enabled: false as const }
  const period = await ubiClaimPeriod()
  const claimed = await claimedThisPeriod(user, period.id)
  const [available, bonusDue] = await Promise.all([
    claimed ? 0n : entitlement(getAddress(user.claimerAddress)),
    hasSelfClaimed(user.id).then(async (done) => !done && !(await firstSelfClaimBonusPaid(user))),
  ])
  return {
    enabled: true as const,
    contract: cfg.contract,
    claimed,
    /** The one-off bonus for a first claim from their own wallet, or 0 once it's done. */
    firstClaimBonusGd: bonusDue ? FIRST_SELF_CLAIM_BONUS_GD : 0,
    availableGd: Number(formatEther(available)),
    /** After this, Jara claims for them if they haven't. */
    autoClaimAt: period.startsAt + cfg.windowMs,
    nextPeriodAt: period.endsAt,
  }
}

/**
 * Get the person's wallet ready to claim: check there is something to claim and, if their wallet is
 * short of CELO for the fee, send it. Returns the call for their wallet to sign.
 */
export async function prepareSelfClaim(user: User): Promise<{ contract: Address; data: Hex; gasSent: string | null }> {
  const { root, claimer, contract } = eligible(user)
  return withUserLock(user.id, async () => {
    const period = await ubiClaimPeriod()
    if (await claimedThisPeriod(user, period.id)) throw new SelfClaimError('You’ve already claimed today’s G$.', 409)
    if (await entitlement(claimer) === 0n) throw new SelfClaimError('No G$ to claim right now. Come back when the next claim opens.', 409)
    const data = encodeFunctionData({ abi: dailyClaimAbi, functionName: 'claim' })
    const pub = publicClient()
    await pub.estimateContractGas({ account: root, address: contract, abi: dailyClaimAbi, functionName: 'claim' }).catch(() => {
      throw new SelfClaimError('Your claim can’t go through right now. Jara will claim for you automatically later today.', 409)
    })
    // Network fee: GoodDollar's free faucet first, then the treasury for the rest (sponsorWalletCall).
    // One sponsorship per person per claim period, durable, so a retry never pays twice.
    const operationId = `self-claim:${user.id}:${period.id}`
    const treasuryId = `gas:${operationId}`
    const alreadyPaid = (await run('SELECT 1 FROM chain_transactions WHERE id = ?', [treasuryId])).rows.length > 0
    if (!alreadyPaid) {
      const spent = BigInt(Math.round(Number((await run('SELECT COALESCE(SUM(CAST(amount_wei AS REAL)), 0) AS wei FROM gas_drips WHERE created_at > ?', [Date.now() - 86_400_000])).rows[0].wei)))
      // The most one sponsorship can cost; refuse it if that could pass the shared daily budget.
      if (spent + SPONSORED_CALL_CAP > selfClaimConfig().gasCapWei) {
        const { balance, needed } = await feeCheck(root, contract, data)
        if (balance < needed) throw new SelfClaimError('Jara’s network-fee budget for today is used up. Jara will claim for you automatically later today, or add a little CELO to your wallet and claim now.', 409)
        return { contract, data, gasSent: null }
      }
    }
    let sponsored: boolean
    try {
      sponsored = await sponsorWalletCall(root, { to: contract, data }, operationId)
    } catch (err) {
      console.warn('[self-claim] fee cover failed', user.id, err instanceof Error ? err.message : 'error')
      throw new SelfClaimError('Jara couldn’t cover the network fee right now. Try again in a minute, or Jara will claim for you automatically later today.', 503)
    }
    const paid = (await run('SELECT intent, hash FROM chain_transactions WHERE id = ?', [treasuryId])).rows[0]
    if (paid) {
      const value = BigInt(JSON.parse(String(paid.intent)).value)
      await run('INSERT OR IGNORE INTO gas_drips (id, user_id, address, amount_wei, tx_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)', [treasuryId, user.id, root.toLowerCase(), String(value), String(paid.hash), Date.now()])
      return { contract, data, gasSent: formatEther(value) }
    }
    return { contract, data, gasSent: sponsored ? 'faucet' : null }
  })
}

/**
 * Record a claim the person made from their own wallet, once, from its receipt: it must be their
 * verified wallet calling JaraDailyClaim, and the G$ amount comes from the contract's own event.
 */
export async function confirmSelfClaim(user: User, hash: Hex): Promise<{ amountGd: number; streak: number }> {
  const { root, contract } = eligible(user)
  const pub = publicClient()
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 60_000 }).catch(() => {
    throw new SelfClaimError('Your claim hasn’t confirmed yet. Jara will pick it up shortly.', 202)
  })
  if (receipt.status !== 'success') throw new SelfClaimError('That claim didn’t go through. Nothing was claimed.', 409)
  // The receipt names the sender and contract. A separate getTransaction could reach an RPC node that
  // hasn't seen the transaction yet, and fail a claim that went through.
  if (getAddress(receipt.from) !== root || !receipt.to || getAddress(receipt.to) !== contract) throw new SelfClaimError('That transaction isn’t a claim from your verified wallet.', 403)
  const amount = parseEventLogs({ abi: dailyClaimAbi, eventName: 'SelfClaimed', logs: receipt.logs })
    .filter((e) => getAddress(e.address) === contract && getAddress(e.args.owner) === root)
    .reduce((sum, e) => sum + e.args.amount, 0n)
  if (amount === 0n) throw new SelfClaimError('That claim went through but there was no G$ to collect.', 409)
  // Same for the block: a node behind the one that gave the receipt says it doesn't exist yet.
  const block = await pub.getBlock({ blockNumber: receipt.blockNumber }).catch(() => {
    throw new SelfClaimError('Your claim went through. Jara is still confirming it.', 202)
  })
  const at = Number(block.timestamp) * 1000
  const period = await ubiClaimPeriod()
  // A claim in this period counts as this period's claim (so the server won't claim again). One
  // confirmed late, from an earlier period, is still recorded once, under its own transaction.
  const recordId = at >= period.startsAt && at < period.endsAt ? recordIdFor(user, period.id) : `claim-self:${hash.toLowerCase()}`
  const { recordClaim } = await import('./daily')
  return withUserLock(user.id, async () => {
    const fresh = (await getUserById(user.id))!
    const previous = (await run("SELECT created_at FROM activity WHERE user_id = ? AND type = 'claim' AND status = 'done' AND amount_wei != '0' AND operation_id != ? ORDER BY created_at DESC LIMIT 1", [user.id, recordId])).rows[0]
    const streak = await recordClaim(fresh, {
      recordId,
      hash,
      amount,
      previousDay: previous ? lagosDayOf(Number(previous.created_at)) : null,
      title: `Claimed G$ ${Number(formatEther(amount)).toLocaleString('en-US', { maximumFractionDigits: 0 })} UBI from your wallet`,
    })
    await syncJars(fresh)
    return { amountGd: Number(formatEther(amount)), streak }
  })
}

/** For the admin and metrics: CELO sent for self-claims in the last 24 hours. */
export async function gasDripsToday() {
  const r = (await run('SELECT COUNT(*) AS n, COALESCE(SUM(CAST(amount_wei AS REAL)), 0) AS wei FROM gas_drips WHERE created_at > ? AND tx_hash IS NOT NULL', [Date.now() - 86_400_000])).rows[0]
  return { count: Number(r.n), celo: Number(r.wei) / 1e18, capCelo: Number(formatEther(selfClaimConfig().gasCapWei)) }
}

