// Finished practice papers, kept across retakes: a student's progress, and the public exam numbers.
import { run } from './db'
import { readExamPaper, scoreExam, validateExamAnswers, type ExamAnswer, type ExamPaper } from './exam-paper'

/** Per topic: [correct, asked] for one finished paper. */
export function topicTally(paper: ExamPaper, answers: ExamAnswer[]): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {}
  paper.questions.forEach((q, i) => {
    const key = q.topic.trim().slice(0, 120)
    const t = out[key] ?? (out[key] = [0, 0])
    t[0] += Number(answers[i] === q.correctOption); t[1] += 1
  })
  return out
}

/** Finished papers from before exam_results existed: record their current result once. */
export async function backfillExamResults(userId?: string) {
  const rows = (await run(`SELECT e.run_id, e.user_id, e.answers, e.submitted_at, a.output FROM exam_attempts e JOIN ai_runs a ON a.id = e.run_id
    WHERE e.submitted_at IS NOT NULL ${userId ? 'AND e.user_id = ?' : ''}
    AND NOT EXISTS (SELECT 1 FROM exam_results r WHERE r.run_id = e.run_id AND r.submitted_at = e.submitted_at)`, userId ? [userId] : [])).rows
  for (const r of rows) {
    const paper = readExamPaper(String(r.output))
    if (!paper) continue
    try {
      const answers = validateExamAnswers(JSON.parse(String(r.answers)), paper.questions.length)
      await run('INSERT OR IGNORE INTO exam_results (run_id, user_id, title, score, total, topics, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [Number(r.run_id), String(r.user_id), paper.title, scoreExam(paper, answers), paper.questions.length, JSON.stringify(topicTally(paper, answers)), Number(r.submitted_at)])
    } catch { /* an unreadable attempt has no score to record */ }
  }
}

export interface ExamProgress {
  completed: number
  averagePct: number | null
  bestPct: number | null
  /** Latest score minus the first, in percentage points; null until two papers are finished. */
  changePct: number | null
  /** The most recent finished papers, oldest first. */
  recent: { title: string; pct: number; at: number }[]
  /** Topics with at least 3 questions answered, weakest first. */
  topics: { topic: string; correct: number; total: number; pct: number }[]
}

const pct = (score: number, total: number) => Math.round(score / total * 100)

export async function examProgress(userId: string): Promise<ExamProgress> {
  await backfillExamResults(userId)
  const rows = (await run('SELECT title, score, total, topics, submitted_at FROM exam_results WHERE user_id = ? ORDER BY submitted_at, run_id', [userId])).rows
  const scores = rows.map((r) => ({ title: String(r.title), pct: pct(Number(r.score), Number(r.total)), at: Number(r.submitted_at) }))
  const tally = new Map<string, [number, number]>()
  const names = new Map<string, string>()
  for (const r of rows) {
    let topics: Record<string, [number, number]> = {}
    try { topics = JSON.parse(String(r.topics)) } catch { /* no topics stored */ }
    for (const [topic, [c, t]] of Object.entries(topics)) {
      const key = topic.toLowerCase()
      const sum = tally.get(key) ?? [0, 0]
      tally.set(key, [sum[0] + Number(c), sum[1] + Number(t)])
      if (!names.has(key)) names.set(key, topic)
    }
  }
  return {
    completed: scores.length,
    averagePct: scores.length ? Math.round(scores.reduce((a, s) => a + s.pct, 0) / scores.length) : null,
    bestPct: scores.length ? Math.max(...scores.map((s) => s.pct)) : null,
    changePct: scores.length >= 2 ? scores[scores.length - 1].pct - scores[0].pct : null,
    recent: scores.slice(-8),
    topics: [...tally].filter(([, [, t]]) => t >= 3)
      .map(([key, [c, t]]) => ({ topic: names.get(key) ?? key, correct: c, total: t, pct: pct(c, t) }))
      .sort((a, b) => a.pct - b.pct || b.total - a.total),
  }
}
