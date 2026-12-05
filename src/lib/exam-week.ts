import { randomBytes, randomUUID } from 'node:crypto'
import { parseEther } from 'viem'
import { addCredit } from './credit'
import { atomic, run } from './db'
import type { User } from './users'

// Exam Week: a week-long study league built on exam practice.
//   - Friends form study squads of up to SQUAD_SIZE. A squad is on the leaderboard once MIN_VERIFIED
//     of its members have verified with GoodDollar, so playing means bringing real friends.
//   - Every practice paper a person finishes during the week scores points: POINTS_PER_CORRECT per
//     correct answer on the first finish (retakes don't score), plus DAY_BONUS for each day they
//     practise. A squad's points are its members' points.
//   - Study pays back: a first finish at PASS_PERCENT or better returns half the paper's price as Jara
//     credit; a perfect paper returns all of it. At most CASHBACKS_PER_DAY a day per person.
//   - When the week ends, every member of the top squads gets Jara credit (PRIZES_GD by squad rank).
//   - It repeats every week, Saturday to Saturday (Lagos time), from 5 Dec 2026. Squads carry over to
//     the next week with the same code; points start again from zero.
// Credit can only be spent in Jara (credit.ts), so nothing here sends tokens. A one-off week can be set
// with EXAM_WEEK_ID, EXAM_WEEK_START_AT and EXAM_WEEK_END_AT instead; none are required.

export const SQUAD_SIZE = 5
export const MIN_VERIFIED = 3
export const POINTS_PER_CORRECT = 10
export const DAY_BONUS = 20
export const PASS_PERCENT = 70
export const CASHBACKS_PER_DAY = 5
/** Jara credit for each member of the squad at that rank (index 0 = 1st). */
export const PRIZES_GD = [1000, 1000, 1000, 500, 500, 500, 500, 500, 500, 500]

const lagosDayOf = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date(ms))
const time = (v: string | undefined, fallback: string) => {
  const t = v ? (/^\d+$/.test(v) ? Number(v) : Date.parse(v)) : Date.parse(fallback)
  return Number.isFinite(t) ? t : Date.parse(fallback)
}

export const WEEK_MS = 7 * 86_400_000
const FIRST_WEEK_START = '2026-12-05T00:00:00+01:00'

export interface ExamWeekConfig {
  eventId: string
  /** 1 for the first week, 2 for the next, … */
  number: number
  startAt: number
  endAt: number
  /** False for a one-off week set in the environment. */
  repeats: boolean
}

/** The week that `now` falls in (or the first week, before it starts). */
export function examWeekConfig(now = Date.now()): ExamWeekConfig {
  if (process.env.EXAM_WEEK_START_AT || process.env.EXAM_WEEK_END_AT) {
    const startAt = time(process.env.EXAM_WEEK_START_AT, FIRST_WEEK_START)
    return { eventId: process.env.EXAM_WEEK_ID || 'exam-week-1', number: 1, startAt, endAt: time(process.env.EXAM_WEEK_END_AT, new Date(startAt + WEEK_MS).toISOString()), repeats: false }
  }
  const first = Date.parse(FIRST_WEEK_START)
  const n = Math.max(0, Math.floor((now - first) / WEEK_MS))
  return { eventId: `exam-week-${n + 1}`, number: n + 1, startAt: first + n * WEEK_MS, endAt: first + (n + 1) * WEEK_MS, repeats: true }
}

/** The week before the current one, or null in the first week (or for a one-off week). */
export function previousExamWeek(now = Date.now()): ExamWeekConfig | null {
  const cfg = examWeekConfig(now)
  return cfg.repeats && cfg.number > 1 ? examWeekConfig(cfg.startAt - 1) : null
}

export type ExamWeekPhase = 'soon' | 'live' | 'ended'
export function examWeekPhase(now = Date.now()): ExamWeekPhase {
  const c = examWeekConfig(now)
  return now < c.startAt ? 'soon' : now < c.endAt ? 'live' : 'ended'
}

/**
 * Squads carry over from last week: same name, code and members, with points from zero. Runs once per
 * week, on first use; safe to repeat (unique per week and code, one squad per person per week).
 */
const carried = new Set<string>()
export async function carrySquadsForward(now = Date.now()): Promise<void> {
  const cfg = examWeekConfig(now)
  const prev = previousExamWeek(now)
  if (!prev || carried.has(cfg.eventId) || now < cfg.startAt) return
  await atomic(async (tx) => {
    const squads = (await tx.execute({ sql: 'SELECT id, code, name, created_by FROM exam_squads WHERE event_id = ?', args: [prev.eventId] })).rows
    for (const s of squads) {
      const id = `${cfg.eventId}:${s.code}`
      await tx.execute({ sql: 'INSERT OR IGNORE INTO exam_squads (id, event_id, code, name, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)', args: [id, cfg.eventId, s.code, s.name, s.created_by, cfg.startAt] })
      const squad = (await tx.execute({ sql: 'SELECT id FROM exam_squads WHERE event_id = ? AND code = ?', args: [cfg.eventId, s.code] })).rows[0]
      await tx.execute({
        sql: `INSERT OR IGNORE INTO exam_squad_members (event_id, user_id, squad_id, joined_at)
              SELECT ?, user_id, ?, joined_at FROM exam_squad_members WHERE event_id = ? AND squad_id = ?`,
        args: [cfg.eventId, squad.id, prev.eventId, s.id],
      })
    }
  })
  carried.add(cfg.eventId)
}

export class ExamWeekError extends Error {
  constructor(message: string, public status = 400) { super(message) }
}

// ---- squads ----

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
function newCode(): string {
  const bytes = randomBytes(6)
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join('')
}

async function squadOf(userId: string, eventId: string): Promise<string | null> {
  const r = (await run('SELECT squad_id FROM exam_squad_members WHERE event_id = ? AND user_id = ?', [eventId, userId])).rows[0]
  return r ? String(r.squad_id) : null
}

function open() {
  if (examWeekPhase() === 'ended') throw new ExamWeekError('Exam Week has ended. Watch Jara for the next one.', 409)
}

export async function createSquad(user: User, rawName: unknown): Promise<string> {
  open()
  await carrySquadsForward()
  const name = typeof rawName === 'string' ? rawName.trim().replace(/\s+/g, ' ').slice(0, 40) : ''
  if (name.length < 2) throw new ExamWeekError('Give your squad a name (at least 2 letters).')
  const { eventId } = examWeekConfig()
  return atomic(async (tx) => {
    const mine = (await tx.execute({ sql: 'SELECT 1 FROM exam_squad_members WHERE event_id = ? AND user_id = ?', args: [eventId, user.id] })).rows[0]
    if (mine) throw new ExamWeekError('You’re already in a squad. Leave it first to start a new one.', 409)
    const id = randomUUID()
    let code = newCode()
    for (let i = 0; i < 5 && (await tx.execute({ sql: 'SELECT 1 FROM exam_squads WHERE code = ?', args: [code] })).rows[0]; i++) code = newCode()
    const now = Date.now()
    await tx.execute({ sql: 'INSERT INTO exam_squads (id, event_id, code, name, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)', args: [id, eventId, code, name, user.id, now] })
    await tx.execute({ sql: 'INSERT INTO exam_squad_members (event_id, user_id, squad_id, joined_at) VALUES (?, ?, ?, ?)', args: [eventId, user.id, id, now] })
    return code
  })
}

export async function joinSquad(user: User, rawCode: unknown): Promise<void> {
  open()
  const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : ''
  if (!code) throw new ExamWeekError('Enter your squad’s code.')
  await carrySquadsForward()
  const { eventId } = examWeekConfig()
  await atomic(async (tx) => {
    const squad = (await tx.execute({ sql: 'SELECT id FROM exam_squads WHERE code = ? AND event_id = ?', args: [code, eventId] })).rows[0]
    if (!squad) throw new ExamWeekError('No squad has that code. Check it and try again.', 404)
    const mine = (await tx.execute({ sql: 'SELECT squad_id FROM exam_squad_members WHERE event_id = ? AND user_id = ?', args: [eventId, user.id] })).rows[0]
    if (mine) {
      if (String(mine.squad_id) === String(squad.id)) return
      throw new ExamWeekError('You’re already in a squad. Leave it first to join another.', 409)
    }
    const size = Number((await tx.execute({ sql: 'SELECT COUNT(*) AS n FROM exam_squad_members WHERE squad_id = ?', args: [squad.id] })).rows[0].n)
    if (size >= SQUAD_SIZE) throw new ExamWeekError(`That squad is full (${SQUAD_SIZE} people). Start your own!`, 409)
    await tx.execute({ sql: 'INSERT INTO exam_squad_members (event_id, user_id, squad_id, joined_at) VALUES (?, ?, ?, ?)', args: [eventId, user.id, squad.id, Date.now()] })
  })
}

export async function leaveSquad(user: User): Promise<void> {
  open()
  await carrySquadsForward()
  const { eventId } = examWeekConfig()
  await atomic(async (tx) => {
    const mine = (await tx.execute({ sql: 'SELECT squad_id FROM exam_squad_members WHERE event_id = ? AND user_id = ?', args: [eventId, user.id] })).rows[0]
    if (!mine) return
    await tx.execute({ sql: 'DELETE FROM exam_squad_members WHERE event_id = ? AND user_id = ?', args: [eventId, user.id] })
    const left = Number((await tx.execute({ sql: 'SELECT COUNT(*) AS n FROM exam_squad_members WHERE squad_id = ?', args: [mine.squad_id] })).rows[0].n)
    if (left === 0) await tx.execute({ sql: 'DELETE FROM exam_squads WHERE id = ?', args: [mine.squad_id] })
  })
}

// ---- scoring and cashback ----

export interface ExamWeekResult { points: number; cashbackGd: number }

/**
 * Score a practice paper's first finish for Exam Week, and pay its cashback as Jara credit.
 * Counts only papers bought and finished during the week. Safe to call more than once per paper.
 */
export async function recordExamResult(userId: string, runId: number, score: number, questions: number, now = Date.now()): Promise<ExamWeekResult | null> {
  const cfg = examWeekConfig(now)
  if (now < cfg.startAt || now >= cfg.endAt || questions <= 0) return null
  const paper = (await run("SELECT cost_gd, created_at FROM ai_runs WHERE id = ? AND user_id = ? AND tool = 'exam' AND demo = 0", [runId, userId])).rows[0]
  if (!paper || Number(paper.created_at) < cfg.startAt) return null
  const cost = Number(paper.cost_gd)
  const day = lagosDayOf(now)
  const points = Math.max(0, Math.min(score, questions)) * POINTS_PER_CORRECT
  const percent = (score / questions) * 100
  return atomic(async (tx) => {
    const existing = (await tx.execute({ sql: 'SELECT points, cashback_gd FROM exam_week_scores WHERE run_id = ?', args: [runId] })).rows[0]
    if (existing) return { points: Number(existing.points), cashbackGd: Number(existing.cashback_gd) }
    let cashbackGd = 0
    if (cost > 0 && percent >= PASS_PERCENT) {
      const today = Number((await tx.execute({ sql: 'SELECT COUNT(*) AS n FROM exam_week_scores WHERE event_id = ? AND user_id = ? AND day = ? AND cashback_gd > 0', args: [cfg.eventId, userId, day] })).rows[0].n)
      if (today < CASHBACKS_PER_DAY) cashbackGd = score >= questions ? cost : Math.floor(cost / 2)
    }
    await tx.execute({
      sql: 'INSERT INTO exam_week_scores (run_id, event_id, user_id, score, questions, points, day, cashback_gd, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      args: [runId, cfg.eventId, userId, score, questions, points, day, cashbackGd, now],
    })
    if (cashbackGd > 0) {
      await addCredit(tx, { id: `${cfg.eventId}:cashback:${runId}`, userId, amountWei: parseEther(String(cashbackGd)), reason: `Exam Week cashback: ${score}/${questions}` })
    }
    return { points, cashbackGd }
  })
}

/** The Exam Week result recorded for one paper, if any (shown on the results screen). */
export async function examResultFor(runId: number): Promise<ExamWeekResult | null> {
  const r = (await run('SELECT points, cashback_gd FROM exam_week_scores WHERE run_id = ?', [runId])).rows[0]
  return r ? { points: Number(r.points), cashbackGd: Number(r.cashback_gd) } : null
}

// ---- leaderboard ----

interface MemberRow { userId: string; name: string; verified: boolean; root: string | null; points: number; papers: number; practisedToday: boolean }
interface SquadRow { id: string; code: string; name: string; members: MemberRow[]; points: number; verified: number; eligible: boolean }

async function allSquads(eventId: string, now = Date.now()): Promise<SquadRow[]> {
  const [squads, members, scores] = await Promise.all([
    run('SELECT id, code, name, created_at FROM exam_squads WHERE event_id = ? ORDER BY created_at', [eventId]),
    run(`SELECT m.squad_id, m.user_id, u.name, u.connected, u.root_address FROM exam_squad_members m JOIN users u ON u.id = m.user_id
         WHERE m.event_id = ? ORDER BY m.joined_at`, [eventId]),
    run(`SELECT user_id, COALESCE(SUM(points), 0) AS points, COUNT(*) AS papers, COUNT(DISTINCT day) AS days,
           MAX(CASE WHEN day = ? THEN 1 ELSE 0 END) AS today
         FROM exam_week_scores WHERE event_id = ? GROUP BY user_id`, [lagosDayOf(now), eventId]),
  ])
  const byUser = new Map(scores.rows.map((r) => [String(r.user_id), r]))
  return squads.rows.map((s) => {
    const list: MemberRow[] = members.rows.filter((m) => m.squad_id === s.id).map((m) => {
      const sc = byUser.get(String(m.user_id))
      return {
        userId: String(m.user_id),
        name: ((m.name as string) || 'Student').split(' ')[0],
        verified: Number(m.connected) === 1 && Boolean(m.root_address),
        root: m.root_address ? String(m.root_address).toLowerCase() : null,
        points: sc ? Number(sc.points) + DAY_BONUS * Number(sc.days) : 0,
        papers: sc ? Number(sc.papers) : 0,
        practisedToday: sc ? Number(sc.today) === 1 : false,
      }
    })
    // One GoodDollar identity counts once, even if it is behind several Jara accounts in the squad.
    const verified = new Set(list.filter((m) => m.verified).map((m) => m.root)).size
    return { id: String(s.id), code: String(s.code), name: String(s.name), members: list, points: list.reduce((n, m) => n + m.points, 0), verified, eligible: verified >= MIN_VERIFIED }
  })
}

function ranked(squads: SquadRow[]) {
  return squads.filter((s) => s.eligible).sort((a, b) => b.points - a.points || a.name.localeCompare(b.name))
}

/** The week whose prizes are due: last week when weeks repeat, or the one-off week once it ends. */
function weekToFinalize(now: number): ExamWeekConfig | null {
  const cfg = examWeekConfig(now)
  if (!cfg.repeats) return now >= cfg.endAt ? cfg : null
  return previousExamWeek(now)
}

/** Pay the top squads once the week has ended. Idempotent: each member's prize is one credit entry. */
export async function finalizeExamWeek(now = Date.now()): Promise<number> {
  const cfg = weekToFinalize(now)
  if (!cfg) return 0
  const top = ranked(await allSquads(cfg.eventId, now)).slice(0, PRIZES_GD.length)
  let paid = 0
  await atomic(async (tx) => {
    for (const [i, squad] of top.entries()) {
      if (squad.points <= 0) continue
      // One prize per GoodDollar identity: a second Jara account on the same wallet gets nothing extra.
      const roots = new Set<string>()
      for (const m of squad.members) {
        if (!m.verified || !m.root || roots.has(m.root)) continue
        roots.add(m.root)
        if (await addCredit(tx, { id: `${cfg.eventId}:prize:${m.userId}`, userId: m.userId, amountWei: parseEther(String(PRIZES_GD[i])), reason: `Exam Week prize: ${squad.name}, #${i + 1}` })) paid++
      }
    }
  })
  return paid
}

/** Everything the Exam Week screen shows. Public parts only: first names, never wallets or full names. */
/** Last week's top squads and, if the viewer was in one, how it finished. */
async function lastWeekResults(user: User | null, now: number) {
  const prev = previousExamWeek(now)
  if (!prev) return null
  const board = ranked(await allSquads(prev.eventId, prev.endAt - 1))
  const mine = user ? await squadOf(user.id, prev.eventId) : null
  const myIndex = mine ? board.findIndex((s) => s.id === mine) : -1
  return {
    number: prev.number,
    winners: board.slice(0, 3).filter((s) => s.points > 0).map((s, i) => ({ rank: i + 1, name: s.name, points: s.points, prizeGd: PRIZES_GD[i] })),
    mine: myIndex >= 0 ? { rank: myIndex + 1, points: board[myIndex].points, prizeGd: board[myIndex].points > 0 ? PRIZES_GD[myIndex] ?? 0 : 0 } : null,
  }
}

export async function examWeekState(user: User | null, now = Date.now()) {
  const cfg = examWeekConfig(now)
  const phase = examWeekPhase(now)
  await carrySquadsForward(now).catch((err) => console.warn('[exam-week] carry-over failed', err instanceof Error ? err.message : err))
  await finalizeExamWeek(now).catch((err) => console.warn('[exam-week] finalize failed', err instanceof Error ? err.message : err))
  const squads = await allSquads(cfg.eventId, now)
  const board = ranked(squads)
  const mySquadId = user ? await squadOf(user.id, cfg.eventId) : null
  const mine = mySquadId ? squads.find((s) => s.id === mySquadId) ?? null : null
  const myRank = mine ? board.findIndex((s) => s.id === mine.id) + 1 : 0
  const myScores = user ? (await run('SELECT COALESCE(SUM(points), 0) AS points, COUNT(*) AS papers, COUNT(DISTINCT day) AS days, COALESCE(SUM(cashback_gd), 0) AS cashback FROM exam_week_scores WHERE event_id = ? AND user_id = ?', [cfg.eventId, user.id])).rows[0] : null
  return {
    eventId: cfg.eventId,
    week: cfg.number,
    repeats: cfg.repeats,
    lastWeek: await lastWeekResults(user, now),
    phase,
    startAt: cfg.startAt,
    endAt: cfg.endAt,
    rules: { squadSize: SQUAD_SIZE, minVerified: MIN_VERIFIED, pointsPerCorrect: POINTS_PER_CORRECT, dayBonus: DAY_BONUS, passPercent: PASS_PERCENT, cashbacksPerDay: CASHBACKS_PER_DAY, prizesGd: PRIZES_GD },
    squads: squads.length,
    leaderboard: board.slice(0, 20).map((s, i) => ({ rank: i + 1, name: s.name, members: s.members.length, points: s.points, mine: s.id === mySquadId, prizeGd: PRIZES_GD[i] ?? 0 })),
    me: user ? {
      points: myScores ? Number(myScores.points) + DAY_BONUS * Number(myScores.days) : 0,
      papers: myScores ? Number(myScores.papers) : 0,
      cashbackGd: myScores ? Number(myScores.cashback) : 0,
      squad: mine ? {
        name: mine.name, code: mine.code, points: mine.points, rank: myRank, eligible: mine.eligible, verified: mine.verified,
        members: mine.members.map(({ name, verified, points, papers, practisedToday }) => ({ name, verified, points, papers, practisedToday })),
      } : null,
    } : null,
  }
}
export type ExamWeekState = Awaited<ReturnType<typeof examWeekState>>
