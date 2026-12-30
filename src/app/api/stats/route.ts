import { NextResponse } from 'next/server'
import { run } from '@/lib/db'
import { streakStats } from '@/lib/streak/service'
import { creditTotals } from '@/lib/credit'
import { campaignTotals } from '@/lib/airtime-campaign'
import { claimWeekPublic, claimWeekTotals } from '@/lib/claim-week'
import { backfillExamResults } from '@/lib/exam-results'

export const dynamic = 'force-dynamic'

// Public numbers for the GoodBuilders shared dashboard: users, transactions, G$ activity.
export async function GET() {
  await backfillExamResults().catch(() => {})
  const [users, connected, acts, campusStreak, jaraCredit, airtimeCampaign, claimWeek, claimWeeks, exams, results, notes, pidgin] = await Promise.all([
    run('SELECT COUNT(*) AS n FROM users'),
    run('SELECT COUNT(*) AS n FROM users WHERE connected = 1'),
    run(`SELECT type, COUNT(*) AS n, COALESCE(SUM(CAST(amount_wei AS REAL)), 0) AS wei, COALESCE(SUM(amount_ngn), 0) AS ngn
         FROM activity WHERE status = 'done' GROUP BY type`),
    streakStats().catch(() => null),
    creditTotals().catch(() => null),
    campaignTotals().catch(() => null),
    claimWeekTotals().catch(() => null),
    claimWeekPublic().then((c) => c.weeks).catch(() => null),
    run("SELECT COUNT(*) AS papers, COUNT(DISTINCT user_id) AS people FROM ai_runs WHERE tool = 'exam' AND demo = 0"),
    run('SELECT COUNT(*) AS n, COALESCE(SUM(score), 0) AS score, COALESCE(SUM(total), 0) AS total FROM exam_results'),
    run('SELECT COUNT(*) AS n, COUNT(DISTINCT user_id) AS people FROM notes'),
    run("SELECT COUNT(*) AS n FROM users WHERE language = 'pcm'"),
  ])
  const answered = Number(results.rows[0].total)
  const byType = Object.fromEntries(
    acts.rows.map((r) => [r.type as string, { count: Number(r.n), gd: Math.round(Number(r.wei) / 1e18), ngn: Number(r.ngn) }]),
  )
  // G$ circulation: every completed G$ movement, the same kinds the JaraTelemetry contract totals on Celo.
  const moved = ['claim', 'deposit', 'ai', 'pay', 'refund', 'reward'].map((t) => byType[t]).filter(Boolean)
  return NextResponse.json({
    users: Number(users.rows[0].n),
    connectedUsers: Number(connected.rows[0].n),
    claims: byType.claim ?? { count: 0, gd: 0 },
    billsPaid: byType.pay ?? { count: 0, gd: 0, ngn: 0 },
    rewards: byType.reward ?? { count: 0, gd: 0 },
    gdCirculation: { gd: moved.reduce((sum, t) => sum + t.gd, 0), movements: moved.reduce((sum, t) => sum + t.count, 0) },
    // Jara Streak campus bounty: players, runs and the longest streak.
    campusStreak,
    // Jara credit (giveaways spendable only in Jara): given out, and actually spent on Jara services.
    jaraCredit,
    // Free airtime campaign: welcome gifts (and the daily spin it had until Claim Week replaced it).
    airtimeCampaign,
    // Claim Week: prizes given in all, and each week's record (players, who qualified, prizes added so far).
    claimWeek: claimWeek ? { ...claimWeek, weeks: claimWeeks } : null,
    // Exam practice papers bought from the AI jar, by how many people; finished papers and their average score.
    examPractice: {
      papers: Number(exams.rows[0].papers), people: Number(exams.rows[0].people),
      finished: Number(results.rows[0].n), averageScorePct: answered > 0 ? Math.round(Number(results.rows[0].score) / answered * 100) : null,
    },
    // Study library: notes kept and by how many people; people who chose Pidgin for every helper.
    studyLibrary: { notes: Number(notes.rows[0].n), people: Number(notes.rows[0].people), pidginUsers: Number(pidgin.rows[0].n) },
  })
}
