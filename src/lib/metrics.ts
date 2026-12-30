import { run } from './db'
import { streakConfig } from './streak/service'
import { claimWeekPublic } from './claim-week'
import { backfillExamResults } from './exam-results'

// Public metrics for /metrics: totals only, never a name, wallet or anything that points to a person.
// Cached for a minute so a busy public page doesn't run these queries on every view.

const DAY = 86_400_000
const LAGOS_OFFSET = 3_600_000 // WAT = UTC+1, so days line up with Nigerian days

const one = async (sql: string, args: (string | number)[] = []) => (await run(sql, args)).rows[0]
const n = (v: unknown) => Number(v ?? 0)
const gdOf = (wei: unknown) => Math.round(n(wei) / 1e18)

// G$ circulation: every completed G$ movement inside Jara, the same kinds the JaraTelemetry contract
// totals on Celo (claims, deposits, AI answers, bills, refunds, rewards).
const CIRCULATION = ['claim', 'deposit', 'ai', 'pay', 'refund', 'reward'] as const

export interface DayPoint { day: string; signups: number; claims: number; claimedGd: number }

async function compute() {
  const now = Date.now()
  const weekAgo = now - 7 * DAY
  const since = now - 30 * DAY

  const [users, claims, bills, cash, rewards, referral, days, moved, firsts] = await Promise.all([
    one(`SELECT COUNT(*) AS total,
           SUM(CASE WHEN connected = 1 OR (joined_via IS NOT NULL AND root_address IS NOT NULL) THEN 1 ELSE 0 END) AS gd,
           SUM(CASE WHEN joined_via IS NOT NULL THEN 1 ELSE 0 END) AS partner,
           SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS week
         FROM users`, [weekAgo]),
    one(`SELECT COUNT(*) AS n, COALESCE(SUM(CAST(amount_wei AS REAL)), 0) AS wei, COUNT(DISTINCT user_id) AS people,
           SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS week
         FROM activity WHERE type = 'claim' AND status = 'done' AND amount_wei != '0'`, [weekAgo]),
    run(`SELECT jar, COUNT(*) AS n, COALESCE(SUM(CAST(amount_wei AS REAL)), 0) AS wei, COALESCE(SUM(amount_ngn), 0) AS ngn, COUNT(DISTINCT user_id) AS people
         FROM activity WHERE type = 'pay' AND status = 'done' GROUP BY jar`),
    run(`SELECT type, COUNT(*) AS n, COALESCE(SUM(amount_ngn), 0) AS ngn, COUNT(DISTINCT user_id) AS people
         FROM activity WHERE type IN ('cashout', 'topup') AND status = 'done' GROUP BY type`),
    one(`SELECT COUNT(*) AS n, COALESCE(SUM(CAST(amount_wei AS REAL)), 0) AS wei FROM activity WHERE type = 'reward' AND status = 'done'`),
    one(`SELECT COUNT(*) AS n, COALESCE(SUM(CAST(amount_g AS REAL)), 0) AS gd FROM referral_payouts WHERE status = 'paid'`),
    run(`SELECT d, SUM(s) AS signups, SUM(c) AS claims, SUM(w) AS wei FROM (
           SELECT (created_at + ${LAGOS_OFFSET}) / ${DAY} AS d, 1 AS s, 0 AS c, 0 AS w FROM users WHERE created_at >= ?
           UNION ALL
           SELECT (created_at + ${LAGOS_OFFSET}) / ${DAY} AS d, 0, 1, CAST(amount_wei AS REAL) FROM activity
             WHERE type = 'claim' AND status = 'done' AND amount_wei != '0' AND created_at >= ?
         ) GROUP BY d ORDER BY d`, [since, since]),
    run(`SELECT type, COUNT(*) AS n, COALESCE(SUM(CAST(amount_wei AS REAL)), 0) AS wei FROM activity
         WHERE status = 'done' AND amount_wei IS NOT NULL AND amount_wei != '0' AND type IN (${CIRCULATION.map(() => '?').join(',')})
         GROUP BY type`, [...CIRCULATION]),
    // New this week, by what they did first: their first G$ claim (so verified and set up) and their first airtime.
    one(`SELECT
           (SELECT COUNT(*) FROM (SELECT MIN(created_at) AS f FROM activity WHERE type = 'claim' AND status = 'done' AND amount_wei != '0' GROUP BY user_id) WHERE f >= ?) AS claimed,
           (SELECT COUNT(*) FROM (SELECT MIN(created_at) AS f FROM activity WHERE type = 'pay' AND jar = 'airtime' AND status = 'done' GROUP BY user_id) WHERE f >= ?) AS airtime`, [weekAgo, weekAgo]),
  ])
  const byKind = Object.fromEntries(CIRCULATION.map((type) => {
    const r = moved.rows.find((x) => x.type === type)
    return [type, { count: n(r?.n), gd: gdOf(r?.wei) }]
  })) as Record<(typeof CIRCULATION)[number], { count: number; gd: number }>
  const circulation = {
    gd: gdOf(moved.rows.reduce((sum, r) => sum + n(r.wei), 0)),
    movements: moved.rows.reduce((sum, r) => sum + n(r.n), 0),
    byKind,
  }

  const bill = (jar: string) => {
    const r = bills.rows.find((x) => x.jar === jar)
    return { count: n(r?.n), gd: gdOf(r?.wei), ngn: n(r?.ngn), people: n(r?.people) }
  }
  const cashType = (type: string) => {
    const r = cash.rows.find((x) => x.type === type)
    return { count: n(r?.n), ngn: n(r?.ngn), people: n(r?.people) }
  }

  // Every day of the last 30, including quiet ones.
  const byDay = new Map(days.rows.map((r) => [n(r.d), r]))
  const today = Math.floor((now + LAGOS_OFFSET) / DAY)
  const daily: DayPoint[] = []
  for (let d = today - 29; d <= today; d++) {
    const r = byDay.get(d)
    daily.push({ day: new Date(d * DAY).toISOString().slice(0, 10), signups: n(r?.signups), claims: n(r?.claims), claimedGd: gdOf(r?.wei) })
  }

  return {
    updatedAt: now,
    users: { total: n(users.total), goodDollar: n(users.gd), viaPartners: n(users.partner), newThisWeek: n(users.week), firstClaimThisWeek: n(firsts.claimed), firstAirtimeThisWeek: n(firsts.airtime) },
    claims: { count: n(claims.n), gd: gdOf(claims.wei), people: n(claims.people), thisWeek: n(claims.week) },
    airtime: bill('airtime'),
    data: bill('data'),
    light: bill('light'),
    cashouts: cashType('cashout'),
    topups: cashType('topup'),
    rewards: { count: n(rewards.n), gd: gdOf(rewards.wei) },
    referrals: { count: n(referral.n), gd: Math.round(n(referral.gd)) },
    circulation,
    bounty: await bountyStats(),
    claimWeek: await claimWeekPublic(now).catch(() => null),
    exams: await examStats(now),
    library: await libraryStats(),
    daily,
  }
}

/** Study library: notes kept, by how many students, and how many students chose Pidgin. */
async function libraryStats() {
  const [notes, pidgin] = await Promise.all([
    one('SELECT COUNT(*) AS n, COUNT(DISTINCT user_id) AS people, COALESCE(SUM(CASE WHEN source IS NOT NULL THEN 1 ELSE 0 END), 0) AS saved FROM notes'),
    one("SELECT COUNT(*) AS n FROM users WHERE language = 'pcm'"),
  ])
  return { notes: n(notes.n), savedAnswers: n(notes.saved), students: n(notes.people), pidgin: n(pidgin.n) }
}

/** Exam practice: papers taken, by how many students, and how finished papers scored. */
async function examStats(now: number) {
  await backfillExamResults()
  const [papers, results] = await Promise.all([
    one(`SELECT COUNT(*) AS n, COUNT(DISTINCT user_id) AS people, COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS week
         FROM ai_runs WHERE tool = 'exam' AND demo = 0`, [now - 7 * DAY]),
    one('SELECT COUNT(*) AS n, COUNT(DISTINCT user_id) AS people, COALESCE(SUM(score), 0) AS score, COALESCE(SUM(total), 0) AS total FROM exam_results'),
  ])
  const total = n(results.total)
  return {
    papers: n(papers.n),
    students: n(papers.people),
    thisWeek: n(papers.week),
    finished: n(results.n),
    finishedBy: n(results.people),
    averagePct: total > 0 ? Math.round(n(results.score) / total * 100) : null,
  }
}

async function bountyStats() {
  const cfg = streakConfig()
  if (!cfg.configured) return null
  const [p, r, prizes] = await Promise.all([
    one('SELECT COUNT(*) AS players, COALESCE(MAX(best_streak), 0) AS longest, COUNT(DISTINCT campus) AS campuses FROM streak_players WHERE event_id = ?', [cfg.eventId]),
    one(`SELECT COUNT(*) AS runs, COALESCE(SUM(earned_gd), 0) AS earned, COALESCE(SUM(CASE WHEN paid_at IS NOT NULL THEN earned_gd ELSE 0 END), 0) AS sent
         FROM streak_runs WHERE event_id = ?`, [cfg.eventId]),
    one('SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN paid_at IS NOT NULL THEN amount_gd ELSE 0 END), 0) AS paid FROM streak_prizes WHERE event_id = ?', [cfg.eventId]),
  ])
  const answers = await one(`SELECT COUNT(*) AS n, COALESCE(SUM(a.correct), 0) AS correct FROM streak_answers a JOIN streak_runs r ON r.id = a.run_id
    WHERE r.event_id = ? AND a.answered_at IS NOT NULL`, [cfg.eventId])
  const now = Date.now()
  return {
    status: now < cfg.startAt ? 'soon' as const : now < cfg.endAt ? 'live' as const : 'ended' as const,
    startAt: cfg.startAt,
    endAt: cfg.endAt,
    players: n(p.players),
    campuses: n(p.campuses),
    runs: n(r.runs),
    answers: n(answers.n),
    correct: n(answers.correct),
    longestStreak: n(p.longest),
    answerPoolGd: cfg.poolCapGd,
    answerGdEarned: n(r.earned),
    answerGdSent: n(r.sent),
    prizePoolGd: cfg.prizePoolGd,
    prizesPaidGd: n(prizes.paid),
    winners: cfg.winners,
  }
}

export type PublicMetrics = Awaited<ReturnType<typeof compute>>

let cache: { at: number; value: Promise<PublicMetrics> } | null = null

export function publicMetrics(): Promise<PublicMetrics> {
  if (!cache || Date.now() - cache.at > 60_000) {
    const value = compute()
    cache = { at: Date.now(), value }
    value.catch(() => { if (cache?.value === value) cache = null })
  }
  return cache.value
}
