import { serverConfig } from './env'
import { examWeekConfig, examWeekState, type ExamWeekState } from './exam-week'
import { run } from './db'
import { sendMessage, telegramEnabled } from './telegram'
import { getUserById } from './users'

// Weekly Exam Week reminders on Telegram, to people who linked the Jara bot:
//   start    Saturday from 10am: the new week is on, last week's result, get your squad practising
//   midweek  Wednesday from 6pm: where your squad stands, and who hasn't practised yet
//   lastday  Friday from 6pm: last day, the gap to the squad above
// Each person gets each one once per week (exam_week_nudges). The row is written before the message
// goes, so a crash can drop a reminder but never send it twice. A few per run keeps within Telegram's limits.

const HOUR = 3_600_000
const DAY = 24 * HOUR
export type ReminderKind = 'start' | 'midweek' | 'lastday'

/** Which reminder is due now, if any. Weeks start at midnight Lagos time on Saturday. */
export function reminderDue(now = Date.now()): ReminderKind | null {
  const cfg = examWeekConfig(now)
  if (now < cfg.startAt || now >= cfg.endAt) return null
  const day = Math.floor((now - cfg.startAt) / DAY)
  const hour = Math.floor(((now - cfg.startAt) % DAY) / HOUR)
  if (day === 0 && hour >= 10) return 'start'
  if (day === 4 && hour >= 18) return 'midweek'
  if (day === 6 && hour >= 18) return 'lastday'
  return null
}

const fmt = (n: number) => n.toLocaleString('en-US')

/** The reminder text for one person. */
export function reminderText(kind: ReminderKind, s: ExamWeekState): string {
  const squad = s.me?.squad ?? null
  const week = `Exam Week ${s.week}`
  const lines: string[] = []
  if (kind === 'start') {
    lines.push(`📚 ${week} has started!`)
    const last = s.lastWeek
    if (last?.mine && last.mine.prizeGd > 0) lines.push(`Your squad finished #${last.mine.rank} last week. G$ ${fmt(last.mine.prizeGd)} in Jara credit is in your account.`)
    else if (last?.winners.length) lines.push(`Last week, ${last.winners[0].name} came first.`)
    lines.push(squad
      ? `${squad.name} is back, and points start from zero. Take a quick paper today to get your squad going.`
      : 'Start a study squad with friends, or join one. Practise, earn points and win Jara credit.')
  } else if (kind === 'midweek') {
    if (squad) {
      lines.push(`Halfway through ${week}. ${squad.name} is ${squad.rank ? `#${squad.rank}` : 'not on the board yet'} with ${fmt(squad.points)} points.`)
      const idle = squad.members.filter((m) => m.papers === 0).length
      if (idle) lines.push(`${idle} of your squad ${idle === 1 ? 'hasn’t' : 'haven’t'} practised this week. Give them a nudge!`)
      if (!squad.eligible) lines.push('Get 3 verified members in your squad to get on the leaderboard.')
    } else {
      lines.push(`Halfway through ${week}. A 5-question paper is G$ 50, and you get half back if you score ${s.rules.passPercent}%.`)
    }
  } else {
    lines.push(`⏰ Last day of ${week}!`)
    if (squad && squad.rank > 1) {
      const above = s.leaderboard[squad.rank - 2]
      lines.push(`${squad.name} is #${squad.rank}${above ? `, ${fmt(above.points - squad.points)} points behind #${squad.rank - 1}` : ''}. Every paper today counts.`)
    } else if (squad && squad.rank === 1) {
      lines.push(`${squad.name} is #1! Keep practising today to hold on.`)
    } else {
      lines.push(`Practise today: score ${s.rules.passPercent}% or more and get half your G$ back. A new week starts tomorrow.`)
    }
  }
  return lines.join('\n')
}

/** Send the reminder that is due to people who haven't had it this week. Returns how many were sent. */
type Sender = (chatId: string, text: string, button: { text: string; url: string }) => Promise<unknown>
const telegramSender: Sender = (chatId, text, button) => sendMessage(chatId, text, [[button]])

export async function sendExamWeekReminders(now = Date.now(), send?: Sender, limit = 25): Promise<number> {
  const kind = reminderDue(now)
  if (!kind) return 0
  if (!send) {
    if (!telegramEnabled()) return 0
    send = telegramSender
  }
  const { eventId } = examWeekConfig(now)
  const due = await run(
    `SELECT u.id, u.tg_chat_id FROM users u
     WHERE u.tg_chat_id IS NOT NULL AND u.connected = 1
       AND NOT EXISTS (SELECT 1 FROM exam_week_nudges n WHERE n.event_id = ? AND n.user_id = u.id AND n.kind = ?)
     ORDER BY u.created_at LIMIT ?`,
    [eventId, kind, limit],
  )
  const button = { text: 'Practise now', url: `${serverConfig().appUrl}/app/exam` }
  let sent = 0
  for (const r of due.rows) {
    const claimed = await run('INSERT OR IGNORE INTO exam_week_nudges (event_id, user_id, kind, sent_at) VALUES (?, ?, ?, ?)', [eventId, r.id, kind, now])
    if (!claimed.rowsAffected) continue
    const user = await getUserById(String(r.id))
    if (!user) continue
    try {
      await send(String(r.tg_chat_id), reminderText(kind, await examWeekState(user, now)), button)
      sent++
    } catch (err) {
      console.warn('[exam-week] reminder failed', err instanceof Error ? err.message : 'error')
    }
  }
  return sent
}
