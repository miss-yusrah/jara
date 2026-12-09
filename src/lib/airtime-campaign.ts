import { formatEther, getAddress } from 'viem'
import { gdBalance, publicClient, treasuryAddress, ubiClaimPeriod } from './chain'
import { addCredit, creditWei, outstandingCreditWei } from './credit'
import { atomic, run } from './db'
import { serverConfig } from './env'
import { gdForNgn, ngnPerGd } from './price'
import { CAMPAIGN_DEFAULT_END, CAMPAIGN_DEFAULT_START, DAILY_NGN, WELCOME_NGN } from './airtime-campaign-dates'
import { flowAllocation, readFlowSnapshot } from './flowstate'
import type { User } from './users'

// The airtime campaign: free airtime for 30 days, to bring people in and back every day.
//   - Welcome: ₦100 of airtime once per GoodDollar identity, after they turn on G$ and vote for Jara
//     in the GoodBuilders council (needsVote).
//   - Daily: ₦50 of airtime each claim period, once per identity, unlocked by claiming their own
//     daily G$ from their own wallet (self-claim.ts). That claim is a transaction from their verified
//     wallet to Jara's daily-claim contract, which is what GoodDollar counts as an active user.
// Both are Jara credit in the 'airtime' pool (credit.ts): it shows in the Airtime jar, pays for airtime
// and data only, and can never be withdrawn. Nothing here sends tokens.
//
// Budget: it is paid from the treasury. A grant is refused once the treasury's G$, less all credit
// still unspent and a reserve for rewards and refunds, can't cover it. So the campaign stops by itself
// when the G$ put aside for it runs out, and starts again if more is added before the end date.
// No settings are needed; AIRTIME_CAMPAIGN_START_AT / AIRTIME_CAMPAIGN_END_AT can move the dates.

export { DAILY_NGN, WELCOME_NGN }
/** Treasury G$ always kept back for rewards, refunds and fees. */
export const TREASURY_RESERVE_GD = 10_000
/** Extra on each grant so a small rise in the G$ price still buys the full airtime. */
const PRICE_BUFFER_PERCENT = 3

const time = (v: string | undefined, fallback: string) => {
  const t = v ? (/^\d+$/.test(v) ? Number(v) : Date.parse(v)) : NaN
  return Number.isFinite(t) ? t : Date.parse(fallback)
}

export function campaignConfig() {
  return { startAt: time(process.env.AIRTIME_CAMPAIGN_START_AT, CAMPAIGN_DEFAULT_START), endAt: time(process.env.AIRTIME_CAMPAIGN_END_AT, CAMPAIGN_DEFAULT_END) }
}

export function campaignPhase(now = Date.now()): 'soon' | 'live' | 'ended' {
  const { startAt, endAt } = campaignConfig()
  return now < startAt ? 'soon' : now < endAt ? 'live' : 'ended'
}

export class CampaignError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message)
  }
}

const welcomeId = (root: string) => `campaign-welcome:${root.toLowerCase()}`
const dailyId = (root: string, periodId: string) => `campaign-daily:${root.toLowerCase()}:${periodId}`
const granted = async (id: string) => (await run('SELECT 1 FROM credit_entries WHERE id = ?', [id])).rows.length > 0

/** G$ (wei) the treasury can still give to the campaign. Unlimited in demo mode. */
let budgetCache: { at: number; wei: bigint } | null = null
export async function campaignBudgetLeftWei(fresh = false): Promise<bigint> {
  if (serverConfig().chain.mode !== 'celo') return 10n ** 30n
  if (!fresh && budgetCache && Date.now() - budgetCache.at < 60_000) return budgetCache.wei
  const [balance, owed] = await Promise.all([gdBalance(treasuryAddress()), outstandingCreditWei()])
  const reserve = BigInt(TREASURY_RESERVE_GD) * 10n ** 18n
  const left = balance > owed + reserve ? balance - owed - reserve : 0n
  budgetCache = { at: Date.now(), wei: left }
  return left
}

/** Whether this person has claimed this claim period's G$ from their own wallet (self-claim.ts). */
async function selfClaimedPeriod(user: User, periodId: string): Promise<boolean> {
  return (await run(
    "SELECT 1 FROM activity WHERE user_id = ? AND operation_id = ? AND type = 'claim' AND status = 'done' AND amount_wei != '0' AND title LIKE '%UBI from your wallet'",
    [user.id, `claim:${user.id}:${periodId}`],
  )).rows.length > 0
}

function identity(user: User): string {
  if (!user.connected || !user.rootAddress) throw new CampaignError('Turn on G$ first: connect your verified GoodDollar wallet.', 403)
  return getAddress(user.rootAddress)
}

/**
 * Whether this person still has to vote for Jara before the welcome airtime: until Jara has all the
 * votes they can give it. Voting power grows over the season (10 for new voters, then 20, 30… after
 * Flowstate's refreshes), so someone who gave Jara 10 before is asked to renew with their full 20.
 * Only when they can vote: verified wallet, Jara listed, and not every vote already with other projects.
 */
export async function needsVote(user: User): Promise<boolean> {
  if (serverConfig().chain.mode !== 'celo' || !user.rootAddress) return false
  const snapshot = await readFlowSnapshot(publicClient(), getAddress(user.rootAddress))
  if (!snapshot.verified || !snapshot.recipientActive) return false
  const { current, maximum } = flowAllocation(snapshot)
  // Voting rights not claimed yet (power 0) still need a vote; rights all spent on others can't give one.
  return snapshot.votingPower === 0n || current < maximum
}

/** Add airtime credit once under this id, if the campaign is live and the budget covers it. */
async function grant(user: User, id: string, ngn: number, reason: string, title: string): Promise<{ added: boolean; gd: number }> {
  if (campaignPhase() !== 'live') throw new CampaignError(campaignPhase() === 'soon' ? 'The free airtime campaign hasn’t started yet.' : 'The free airtime campaign has ended.', 409)
  if (await granted(id)) return { added: false, gd: 0 }
  const wei = ((await gdForNgn(ngn)) * BigInt(100 + PRICE_BUFFER_PERCENT)) / 100n
  if ((await campaignBudgetLeftWei(true)) < wei) throw new CampaignError('Today’s free airtime has all been given out. Check back soon.', 409)
  const added = await atomic(async (tx) => {
    const done = await addCredit(tx, { id, userId: user.id, amountWei: wei, reason, pool: 'airtime' })
    // A 'move' (into the Airtime jar), not a 'reward': no G$ moves on-chain, so it isn't counted as
    // G$ circulation or sent to JaraTelemetry. The airtime it later buys is counted like any bill.
    if (done) await tx.execute({ sql: "INSERT OR IGNORE INTO activity(user_id, type, jar, amount_wei, title, operation_id, created_at) VALUES (?, 'move', 'airtime', ?, ?, ?, ?)", args: [user.id, String(wei), title, id, Date.now()] })
    return done
  })
  budgetCache = null
  return { added, gd: Number(formatEther(wei)) }
}

/** The one-off ₦100 welcome airtime. */
export async function grantWelcome(user: User) {
  const root = identity(user)
  if (campaignPhase() === 'live' && !(await granted(welcomeId(root)))) {
    const vote = await needsVote(user).catch(() => { throw new CampaignError('Couldn’t check your vote just now. Try again in a minute.', 503) })
    if (vote) throw new CampaignError('Vote for Jara first, then your free airtime is ready.', 409)
  }
  return grant(user, welcomeId(root), WELCOME_NGN, 'Free airtime: welcome', `🎁 ₦${WELCOME_NGN} free airtime added to your Airtime jar`)
}

/**
 * Today's ₦50, once the person has claimed this period's G$ from their own wallet. Safe to call any
 * time: it does nothing before that claim, after the grant, or outside the campaign.
 */
export async function grantDailyIfClaimed(user: User): Promise<{ added: boolean; gd: number }> {
  if (campaignPhase() !== 'live' || !user.connected || !user.rootAddress) return { added: false, gd: 0 }
  const period = await ubiClaimPeriod()
  if (!(await selfClaimedPeriod(user, period.id))) return { added: false, gd: 0 }
  return grant(user, dailyId(user.rootAddress, period.id), DAILY_NGN, 'Free airtime: daily claim', `🎁 ₦${DAILY_NGN} airtime added to your Airtime jar for claiming today`)
}

export interface CampaignState {
  phase: 'soon' | 'live' | 'ended'
  startAt: number
  endAt: number
  welcomeNgn: number
  dailyNgn: number
  /** Whether the budget can still cover a grant. */
  open: boolean
  welcomeDone: boolean
  /** The welcome airtime waits for their vote for Jara. */
  voteRequired: boolean
  /** Whether they have tried an exam practice paper (the step after the welcome airtime). */
  practiceDone: boolean
  dailyDone: boolean
  /** Airtime credit waiting in the Airtime jar. */
  airtimeCreditGd: number
  airtimeCreditNgn: number
}

export async function campaignState(user: User): Promise<CampaignState> {
  const { startAt, endAt } = campaignConfig()
  const phase = campaignPhase()
  const root = user.rootAddress
  const [period, credit, rate, budget] = await Promise.all([
    root && phase === 'live' ? ubiClaimPeriod().catch(() => null) : null,
    creditWei(user.id, undefined, 'airtime'),
    ngnPerGd(),
    phase === 'live' ? campaignBudgetLeftWei().catch(() => 0n) : 0n,
  ])
  const creditGd = Number(formatEther(credit))
  const welcomeDone = root ? await granted(welcomeId(root)) : false
  return {
    phase,
    startAt,
    endAt,
    welcomeNgn: WELCOME_NGN,
    dailyNgn: DAILY_NGN,
    open: phase === 'live' && budget >= (await gdForNgn(WELCOME_NGN)),
    welcomeDone,
    practiceDone: (await run("SELECT 1 FROM ai_runs WHERE user_id = ? AND tool = 'exam' AND demo = 0 LIMIT 1", [user.id])).rows.length > 0,
    // A failed read shows the send button; the grant itself checks again.
    voteRequired: phase === 'live' && root && !welcomeDone ? await needsVote(user).catch(() => false) : false,
    dailyDone: root && period ? await granted(dailyId(root, period.id)) : false,
    airtimeCreditGd: creditGd,
    airtimeCreditNgn: Math.floor(creditGd * rate),
  }
}

/** For the stats: how much the campaign has given and how much of it bought airtime. */
export async function campaignTotals() {
  const r = (await run(`SELECT
      COUNT(CASE WHEN id LIKE 'campaign-welcome:%' THEN 1 END) AS welcomes,
      COUNT(CASE WHEN id LIKE 'campaign-daily:%' THEN 1 END) AS dailies,
      COUNT(DISTINCT CASE WHEN id LIKE 'campaign-daily:%' THEN user_id END) AS daily_people,
      COALESCE(SUM(CASE WHEN id LIKE 'campaign-%' THEN CAST(amount_wei AS REAL) ELSE 0 END), 0) AS granted
    FROM credit_entries WHERE pool = 'airtime'`)).rows[0]
  return { welcomes: Number(r.welcomes), dailyClaims: Number(r.dailies), dailyPeople: Number(r.daily_people), grantedGd: Math.round(Number(r.granted) / 1e18) }
}
