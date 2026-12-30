import { formatEther, getAddress } from 'viem'
import { ubiClaimPeriod } from './chain'
import { airtimeWei, CampaignError, grantAirtimeCredit, granted, selfClaimedPeriod } from './airtime-campaign'
import { creditWei } from './credit'
import { run } from './db'
import { lastExamTopic } from './exams'
import { ngnPerGd } from './price'
import type { User } from './users'

// Claim Week, Jara's weekly bounty: one fixed prize pool a week (CLAIM_WEEK_POOL_NGN, default ₦20,000 of
// airtime or data), whatever the number of players, in four ways to win (someone can win more than one):
//   - Top claimers (40%): the 5 people who claimed their own G$ on the most days, paid ₦3,000 / ₦2,000 /
//     ₦1,200 / ₦1,000 / ₦800 of the default pool. A tie goes to whoever got there first.
//   - Shoppers (20%): everyone with CLAIM_WEEK_SPENDS (default 5) or more purchases in Jara that week
//     (airtime, data, electricity, Jara AI) shares it equally.
//   - Streak (20%): everyone who claimed their own G$ CLAIM_WEEK_STREAK (default 5) days in a row that
//     week shares it equally.
//   - Study (20%): everyone who finished CLAIM_WEEK_STUDY_PAPERS (default 3) practice papers and saved
//     CLAIM_WEEK_STUDY_NOTES (default 3) notes that week shares it equally. A quick 5-question paper is
//     enough, and saving a finished paper to the library is one tap and uses no AI. Only notes with some
//     real text count (NOTE_MIN_CHARS).
// Weeks run Monday to Monday at 1 PM Nigeria time (12:00 UTC, when the GoodDollar claim day resets).
// Only claims people make from their own wallet count (self-claim.ts), never one Jara makes for them,
// and everything is per GoodDollar identity, so two Jara accounts of one person are one entry.
// Prizes are airtime credit (airtime-campaign.ts), worth their naira at the G$ price when they're added: they show in the Airtime jar, buy airtime and data
// only, can't be withdrawn, and are refused while the treasury can't cover them (then they wait). They're
// added the first time a winner opens Jara after the week, so nothing has to run at midnight.
// CLAIM_WEEK_START_AT / CLAIM_WEEK_END_AT (date or ms) set when it runs.

const DAY = 86_400_000
const WEEK = 7 * DAY
/** Monday 21 Dec 2026, 12:00 UTC (1 PM in Nigeria): weeks run from this, seven days at a time. */
const ANCHOR = Date.parse('2026-12-21T12:00:00Z')
const DEFAULT_START = '2026-12-21T12:00:00Z'
/** Six full weeks, ending Monday 1 Feb 2027. */
const DEFAULT_END = '2027-02-01T12:00:00Z'
/** How the top claimers' share of the pool is split, 1st to 5th (per thousand). */
const TOP_SPLIT = [375, 250, 150, 125, 100]
/** A note counts for Study once it has this much text. */
const NOTE_MIN_CHARS = 60

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v)
  return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 ? n : fallback
}
const time = (v: string | undefined, fallback: string) => {
  const t = v ? (/^\d+$/.test(v) ? Number(v) : Date.parse(v)) : NaN
  return Number.isFinite(t) ? t : Date.parse(fallback)
}

export function claimWeekConfig() {
  const poolNgn = Math.floor(num(process.env.CLAIM_WEEK_POOL_NGN, 20_000))
  const topNgn = Math.floor((poolNgn * 2) / 5)
  const fifth = Math.floor(poolNgn / 5)
  return {
    startAt: time(process.env.CLAIM_WEEK_START_AT, DEFAULT_START),
    endAt: time(process.env.CLAIM_WEEK_END_AT, DEFAULT_END),
    poolNgn,
    /** Naira for 1st to 5th. */
    topPrizesNgn: TOP_SPLIT.map((p) => Math.floor((topNgn * p) / 1000)),
    spendersNgn: fifth,
    studyNgn: fifth,
    streakNgn: poolNgn - topNgn - 2 * fifth,
    spendsNeeded: Math.max(1, Math.floor(num(process.env.CLAIM_WEEK_SPENDS, 5))),
    streakNeeded: Math.min(7, Math.max(1, Math.floor(num(process.env.CLAIM_WEEK_STREAK, 5)))),
    papersNeeded: Math.max(1, Math.floor(num(process.env.CLAIM_WEEK_STUDY_PAPERS, 3))),
    notesNeeded: Math.max(1, Math.floor(num(process.env.CLAIM_WEEK_STUDY_NOTES, 3))),
  }
}

/** The week containing this time: [start, end). */
export function weekOf(at: number) {
  const n = Math.floor((at - ANCHOR) / WEEK)
  const start = ANCHOR + n * WEEK
  return { start, end: start + WEEK }
}

export function claimWeekPhase(now = Date.now()): 'soon' | 'live' | 'ended' {
  const { startAt, endAt } = claimWeekConfig()
  return now < startAt ? 'soon' : now < endAt ? 'live' : 'ended'
}

/** Shown on the board: first name and an initial, or a short wallet if they have no name. */
export function boardName(name: string | null, root: string): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return `${root.slice(0, 6)}…${root.slice(-4)}`
  const first = parts[0].slice(0, 16)
  return parts[1] ? `${first} ${parts[1][0].toUpperCase()}.` : first
}

export interface Player {
  rank: number
  root: string
  name: string
  /** Days they claimed their own G$ this week. */
  days: number
  /** Longest run of days in a row they claimed. */
  streak: number
  /** Purchases in Jara this week. */
  spends: number
  /** Practice papers finished this week. */
  papers: number
  /** Notes saved this week (with some real text). */
  notes: number
}

/** The part of the week Claim Week runs in, or null outside it. */
function window(week: { start: number; end: number }) {
  const { startAt, endAt } = claimWeekConfig()
  const from = Math.max(week.start, startAt)
  const to = Math.min(week.end, endAt)
  return from < to ? { from, to } : null
}

/**
 * Everyone who claimed their own G$ or bought something this week, by GoodDollar identity, best claimer
 * first. A tie goes to whoever reached their count first (their last counted claim was earlier).
 */
export async function players(week: { start: number; end: number }): Promise<Player[]> {
  const w = window(week)
  if (!w) return []
  const [claims, spends, papers, notes] = await Promise.all([
    run(`SELECT LOWER(u.root_address) AS root, MAX(u.name) AS name, MIN(a.created_at) AS at
           FROM activity a JOIN users u ON u.id = a.user_id
          WHERE a.type = 'claim' AND a.status = 'done' AND a.amount_wei != '0' AND a.title LIKE '%UBI from your wallet'
            AND a.created_at >= ? AND a.created_at < ? AND u.root_address IS NOT NULL
          GROUP BY a.operation_id, LOWER(u.root_address)`, [w.from, w.to]),
    run(`SELECT LOWER(u.root_address) AS root, MAX(u.name) AS name, COUNT(*) AS n
           FROM activity a JOIN users u ON u.id = a.user_id
          WHERE a.type IN ('pay', 'ai') AND a.status = 'done' AND a.amount_wei IS NOT NULL AND a.amount_wei != '0'
            AND a.created_at >= ? AND a.created_at < ? AND u.root_address IS NOT NULL
          GROUP BY LOWER(u.root_address)`, [w.from, w.to]),
    run(`SELECT LOWER(u.root_address) AS root, MAX(u.name) AS name, COUNT(DISTINCT r.run_id) AS n
           FROM exam_results r JOIN users u ON u.id = r.user_id
          WHERE r.submitted_at >= ? AND r.submitted_at < ? AND u.root_address IS NOT NULL
          GROUP BY LOWER(u.root_address)`, [w.from, w.to]),
    run(`SELECT LOWER(u.root_address) AS root, MAX(u.name) AS name, COUNT(*) AS n
           FROM notes n JOIN users u ON u.id = n.user_id
          WHERE n.created_at >= ? AND n.created_at < ? AND LENGTH(TRIM(n.body)) >= ? AND u.root_address IS NOT NULL
          GROUP BY LOWER(u.root_address)`, [w.from, w.to, NOTE_MIN_CHARS]),
  ])
  const by = new Map<string, { name: string | null; days: Set<number>; last: number; spends: number; papers: number; notes: number }>()
  const get = (root: string, name: string | null) => {
    let p = by.get(root)
    if (!p) by.set(root, (p = { name, days: new Set(), last: 0, spends: 0, papers: 0, notes: 0 }))
    if (!p.name && name) p.name = name
    return p
  }
  for (const r of claims.rows) {
    const p = get(String(r.root), (r.name as string | null) ?? null)
    const at = Number(r.at)
    p.days.add(Math.floor((at - week.start) / DAY))
    p.last = Math.max(p.last, at)
  }
  for (const r of spends.rows) get(String(r.root), (r.name as string | null) ?? null).spends = Number(r.n)
  for (const r of papers.rows) get(String(r.root), (r.name as string | null) ?? null).papers = Number(r.n)
  for (const r of notes.rows) get(String(r.root), (r.name as string | null) ?? null).notes = Number(r.n)
  const list = [...by.entries()].map(([root, p]) => {
    const days = [...p.days].sort((a, b) => a - b)
    let streak = 0
    let run_ = 0
    for (let i = 0; i < days.length; i++) {
      run_ = i > 0 && days[i] === days[i - 1] + 1 ? run_ + 1 : 1
      streak = Math.max(streak, run_)
    }
    const address = getAddress(root)
    return { root: address, name: boardName(p.name, address), days: Math.min(7, days.length), streak, spends: p.spends, papers: p.papers, notes: p.notes, last: p.last || Infinity }
  })
  list.sort((a, b) => b.days - a.days || a.last - b.last || a.root.localeCompare(b.root))
  return list.map((p, i) => ({ rank: i + 1, root: p.root, name: p.name, days: p.days, streak: p.streak, spends: p.spends, papers: p.papers, notes: p.notes }))
}

export interface Prizes {
  /** Place in the top claimers (1–5) and its naira, if any. */
  top: { rank: number; ngn: number } | null
  /** Share of the spenders' pool in naira, if they qualified. */
  spenderNgn: number
  /** Share of the streak pool in naira, if they qualified. */
  streakNgn: number
  /** Share of the study pool in naira, if they qualified. */
  studyNgn: number
  totalNgn: number
}

/** Each player's prizes for a week (the shares assume the week as it stands). */
export function prizesFor(list: Player[], root: string): Prizes {
  const cfg = claimWeekConfig()
  const me = list.find((p) => p.root.toLowerCase() === root.toLowerCase())
  const spenders = list.filter((p) => p.spends >= cfg.spendsNeeded).length
  const streakers = list.filter((p) => p.streak >= cfg.streakNeeded).length
  const studied = (p: Player) => p.papers >= cfg.papersNeeded && p.notes >= cfg.notesNeeded
  const students = list.filter(studied).length
  const onBoard = list.filter((p) => p.days > 0)
  const place = me && me.days > 0 ? onBoard.findIndex((p) => p.root === me.root) : -1
  const top = place >= 0 && place < cfg.topPrizesNgn.length ? { rank: place + 1, ngn: cfg.topPrizesNgn[place] } : null
  const spenderNgn = me && me.spends >= cfg.spendsNeeded ? Math.floor(cfg.spendersNgn / spenders) : 0
  const streakNgn = me && me.streak >= cfg.streakNeeded ? Math.floor(cfg.streakNgn / streakers) : 0
  const studyNgn = me && studied(me) ? Math.floor(cfg.studyNgn / students) : 0
  return { top, spenderNgn, streakNgn, studyNgn, totalNgn: (top?.ngn ?? 0) + spenderNgn + streakNgn + studyNgn }
}

/**
 * Last week's prizes for this person, added once each, the first time they open Jara after the week.
 * Returns what they won (and whether it's in their Airtime jar), or null if they didn't take part.
 */
export async function grantLastWeekPrizes(user: User, now = Date.now()): Promise<(Prizes & { rank: number | null; added: boolean }) | null> {
  if (!user.rootAddress) return null
  const last = weekOf(weekOf(now).start - 1)
  if (!window(last)) return null
  const list = await players(last)
  const me = list.find((p) => p.root.toLowerCase() === user.rootAddress!.toLowerCase())
  if (!me) return null
  const won = prizesFor(list, user.rootAddress)
  const root = user.rootAddress.toLowerCase()
  const grants: [string, number, string, string][] = []
  if (won.top) grants.push([`claimweek-top:${root}:${last.start}`, won.top.ngn, `Claim Week prize: #${won.top.rank} claimer`, `🏆 ₦${won.top.ngn.toLocaleString('en-US')} airtime: you were #${won.top.rank} in Claim Week`])
  if (won.spenderNgn) grants.push([`claimweek-spend:${root}:${last.start}`, won.spenderNgn, 'Claim Week prize: shopper', `🛍️ ₦${won.spenderNgn.toLocaleString('en-US')} airtime: your share of the Claim Week shoppers’ prize`])
  if (won.streakNgn) grants.push([`claimweek-streak:${root}:${last.start}`, won.streakNgn, 'Claim Week prize: streak', `🔥 ₦${won.streakNgn.toLocaleString('en-US')} airtime: your share of the Claim Week streak prize`])
  if (won.studyNgn) grants.push([`claimweek-study:${root}:${last.start}`, won.studyNgn, 'Claim Week prize: study', `🎓 ₦${won.studyNgn.toLocaleString('en-US')} airtime: your share of the Claim Week study prize`])
  let added = true
  for (const [id, ngn, reason, title] of grants) {
    if (ngn <= 0 || (await granted(id))) continue
    try {
      await grantAirtimeCredit(user, id, await airtimeWei(ngn), reason, title, 'Your Claim Week prize is waiting for the treasury to be topped up. It’s saved for you.')
    } catch (err) {
      if (!(err instanceof CampaignError)) throw err
      added = false
    }
  }
  return { ...won, rank: me.days > 0 ? me.rank : null, added }
}

export interface ClaimWeekState {
  phase: 'soon' | 'live' | 'ended'
  startAt: number
  endAt: number
  weekStart: number
  weekEnd: number
  poolNgn: number
  topPrizesNgn: number[]
  spendersNgn: number
  streakNgn: number
  studyNgn: number
  spendsNeeded: number
  streakNeeded: number
  papersNeeded: number
  notesNeeded: number
  /** The top claimers this week (as many places as there are prizes). */
  top: { rank: number; name: string; days: number; me: boolean }[]
  /** This person this week. */
  me: { rank: number | null; days: number; streak: number; spends: number; papers: number; notes: number }
  /** People on the claimers' board, and how many qualify for the shared prizes so far. */
  players: number
  spenders: number
  streakers: number
  students: number
  /** Today's missions: claim, a practice paper finished, a note saved (since the claim day began). */
  today: { claimed: boolean; practised: boolean; saved: boolean }
  /** The last practice paper's subject, for one-tap practice, and a finished paper not yet saved. */
  lastTopic: string | null
  unsavedPaper: number | null
  /** What they'd win if the week ended now. */
  winning: Prizes
  claimedToday: boolean
  /** Last week's prizes, if they took part. */
  lastWeek: (Prizes & { rank: number | null; added: boolean }) | null
  airtimeCreditNgn: number
}

export async function claimWeekState(user: User, now = Date.now()): Promise<ClaimWeekState> {
  const cfg = claimWeekConfig()
  const phase = claimWeekPhase(now)
  const week = weekOf(Math.min(Math.max(now, cfg.startAt), cfg.endAt - 1))
  const list = phase === 'soon' ? [] : await players(week)
  const root = user.rootAddress?.toLowerCase() ?? null
  const mine = root ? list.find((p) => p.root.toLowerCase() === root) ?? null : null
  const board = list.filter((p) => p.days > 0)
  const period = phase === 'live' && user.rootAddress ? await ubiClaimPeriod().catch(() => null) : null
  const claimed = period ? await selfClaimedPeriod(user, period.id) : false
  // Today's missions count from the start of the GoodDollar claim day (or the last 24 hours if unknown).
  const dayStart = phase === 'live' ? (period?.startsAt ?? now - DAY) : null
  const [credit, rate] = await Promise.all([creditWei(user.id, undefined, 'airtime'), ngnPerGd()])
  const lastWeek = await grantLastWeekPrizes(user, now).catch((err) => {
    console.warn('[claim-week] prizes deferred', user.id, err instanceof Error ? err.message : 'error')
    return null
  })
  return {
    phase,
    startAt: cfg.startAt,
    endAt: cfg.endAt,
    weekStart: week.start,
    weekEnd: week.end,
    poolNgn: cfg.poolNgn,
    topPrizesNgn: cfg.topPrizesNgn,
    spendersNgn: cfg.spendersNgn,
    streakNgn: cfg.streakNgn,
    studyNgn: cfg.studyNgn,
    spendsNeeded: cfg.spendsNeeded,
    streakNeeded: cfg.streakNeeded,
    papersNeeded: cfg.papersNeeded,
    notesNeeded: cfg.notesNeeded,
    top: board.slice(0, cfg.topPrizesNgn.length).map((p, i) => ({ rank: i + 1, name: p.name, days: p.days, me: p.root.toLowerCase() === root })),
    me: {
      rank: mine && mine.days > 0 ? board.findIndex((p) => p.root === mine.root) + 1 : null,
      days: mine?.days ?? 0,
      streak: mine?.streak ?? 0,
      spends: mine?.spends ?? 0,
      papers: mine?.papers ?? 0,
      notes: mine?.notes ?? 0,
    },
    players: board.length,
    spenders: list.filter((p) => p.spends >= cfg.spendsNeeded).length,
    streakers: list.filter((p) => p.streak >= cfg.streakNeeded).length,
    students: list.filter((p) => p.papers >= cfg.papersNeeded && p.notes >= cfg.notesNeeded).length,
    today: { claimed, practised: dayStart !== null && (await count("SELECT COUNT(*) AS n FROM exam_results WHERE user_id = ? AND submitted_at >= ?", [user.id, dayStart])) > 0, saved: dayStart !== null && (await count('SELECT COUNT(*) AS n FROM notes WHERE user_id = ? AND created_at >= ? AND LENGTH(TRIM(body)) >= ?', [user.id, dayStart, NOTE_MIN_CHARS])) > 0 },
    lastTopic: await lastExamTopic(user.id),
    unsavedPaper: await unsavedPaper(user.id),
    winning: root ? prizesFor(list, root) : { top: null, spenderNgn: 0, streakNgn: 0, studyNgn: 0, totalNgn: 0 },
    claimedToday: claimed,
    lastWeek,
    airtimeCreditNgn: Math.floor(Number(formatEther(credit)) * rate),
  }
}

const count = async (sql: string, args: (string | number)[]) => Number((await run(sql, args)).rows[0]?.n ?? 0)

/** The newest practice paper this person finished but hasn't saved to their notes, if any. */
async function unsavedPaper(userId: string): Promise<number | null> {
  const r = (await run(`SELECT r.run_id FROM exam_results r
      WHERE r.user_id = ? AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.user_id = r.user_id AND n.source = 'exam:' || r.run_id)
      ORDER BY r.submitted_at DESC LIMIT 1`, [userId])).rows[0]
  return r ? Number(r.run_id) : null
}

/** For the stats: prizes given and how much. */
export async function claimWeekTotals() {
  const r = (await run(`SELECT
      COUNT(CASE WHEN id LIKE 'claimweek-%' THEN 1 END) AS prizes,
      COUNT(DISTINCT CASE WHEN id LIKE 'claimweek-%' THEN user_id END) AS people,
      COALESCE(SUM(CASE WHEN id LIKE 'claimweek-%' THEN CAST(amount_wei AS REAL) ELSE 0 END), 0) AS granted
    FROM credit_entries WHERE pool = 'airtime'`)).rows[0]
  return { prizes: Number(r.prizes), people: Number(r.people), grantedGd: Math.round(Number(r.granted) / 1e18) }
}

export interface ClaimWeekRecord {
  week: number
  start: number
  end: number
  ended: boolean
  /** People on the claimers' board (claimed their own G$ at least once that week). */
  players: number
  spenders: number
  streakers: number
  students: number
  /** People given a prize for that week so far, and the airtime credit added (prizes are added as winners open Jara). */
  winners: number
  givenGd: number
}

/** For /metrics and the stats: every Claim Week so far, totals only (no names or wallets), and the rules. */
export async function claimWeekPublic(now = Date.now()) {
  const cfg = claimWeekConfig()
  const weeks: ClaimWeekRecord[] = []
  for (let w = weekOf(cfg.startAt), i = 1; w.start < cfg.endAt && w.start <= now && i <= 60; w = weekOf(w.end), i++) {
    const win = window(w)
    if (!win) continue
    const [list, given] = await Promise.all([
      players(w),
      run(`SELECT COUNT(DISTINCT user_id) AS people, COALESCE(SUM(CAST(amount_wei AS REAL)), 0) AS wei FROM credit_entries
            WHERE pool = 'airtime' AND id LIKE 'claimweek-%' AND id LIKE ?`, [`%:${w.start}`]),
    ])
    weeks.push({
      week: i,
      start: win.from,
      end: win.to,
      ended: now >= win.to,
      players: list.filter((p) => p.days > 0).length,
      spenders: list.filter((p) => p.spends >= cfg.spendsNeeded).length,
      streakers: list.filter((p) => p.streak >= cfg.streakNeeded).length,
      students: list.filter((p) => p.papers >= cfg.papersNeeded && p.notes >= cfg.notesNeeded).length,
      winners: Number(given.rows[0]?.people ?? 0),
      givenGd: Math.round(Number(given.rows[0]?.wei ?? 0) / 1e18),
    })
  }
  let totalWeeks = 0
  for (let w = weekOf(cfg.startAt); w.start < cfg.endAt && totalWeeks < 60; w = weekOf(w.end)) totalWeeks++
  return {
    phase: claimWeekPhase(now),
    totalWeeks,
    startAt: cfg.startAt,
    endAt: cfg.endAt,
    poolNgn: cfg.poolNgn,
    topPlaces: cfg.topPrizesNgn.length,
    topNgn: cfg.topPrizesNgn.reduce((a, b) => a + b, 0),
    spendersNgn: cfg.spendersNgn,
    streakNgn: cfg.streakNgn,
    studyNgn: cfg.studyNgn,
    spendsNeeded: cfg.spendsNeeded,
    streakNeeded: cfg.streakNeeded,
    papersNeeded: cfg.papersNeeded,
    notesNeeded: cfg.notesNeeded,
    weeks,
  }
}
