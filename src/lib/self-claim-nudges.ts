import { ubiClaimPeriod } from './chain'
import { run } from './db'
import { serverConfig } from './env'
import { FIRST_SELF_CLAIM_BONUS_GD, selfClaimConfig } from './self-claim'
import { sendMessage, telegramEnabled } from './telegram'

// Telegram reminders to claim from your own wallet, for verified people who never have. GoodDollar
// counts someone as an active Jara user only once their own wallet sends a transaction to a Jara
// contract, and the daily claim Jara makes for them doesn't count.
//
// Sent only while today's claim is open and still theirs to make (before Jara claims for them), at
// most twice per person: a first reminder, then one more SECOND_AFTER_MS later if they still haven't.
// The row is written before the message goes, so a crash can drop a reminder but never send it twice.

export const SECOND_AFTER_MS = 3 * 86_400_000
const OPEN_GRACE_MS = 30 * 60_000

export type NudgeKind = 'first' | 'second'
type Sender = (chatId: string, text: string, button: { text: string; url: string }) => Promise<unknown>

export function nudgeText(kind: NudgeKind, bonusGd = FIRST_SELF_CLAIM_BONUS_GD): string {
  return kind === 'first'
    ? `☀️ Today’s G$ is ready. Claim it yourself from your own wallet this time, and get a one-off G$ ${bonusGd} bonus.\nJara covers the network fee. It takes one tap.`
    : `Your G$ ${bonusGd} bonus is still waiting. Claim today’s G$ from your own wallet to get it. Jara covers the network fee.`
}

/** People to remind now, oldest accounts first. */
async function due(now: number, limit: number) {
  return (await run(
    `SELECT u.id, u.tg_chat_id,
            (SELECT COUNT(*) FROM self_claim_nudges n WHERE n.user_id = u.id) AS sent
     FROM users u
     WHERE u.tg_chat_id IS NOT NULL AND u.connected = 1 AND u.claimer_active = 1 AND u.root_address IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM activity a WHERE a.user_id = u.id AND a.type = 'claim' AND a.status = 'done' AND a.amount_wei != '0' AND a.title LIKE '%UBI from your wallet')
       AND NOT EXISTS (SELECT 1 FROM rewards_paid r JOIN users o ON o.id = r.user_id WHERE r.reward_key = 'first-self-claim' AND LOWER(o.root_address) = LOWER(u.root_address))
       AND (SELECT COUNT(*) FROM self_claim_nudges n WHERE n.user_id = u.id) < 2
       AND COALESCE((SELECT MAX(n.sent_at) FROM self_claim_nudges n WHERE n.user_id = u.id), 0) <= ?
     ORDER BY u.created_at LIMIT ?`,
    [now - SECOND_AFTER_MS, limit],
  )).rows
}

export async function sendSelfClaimNudges(now = Date.now(), send?: Sender, limit = 20): Promise<number> {
  const cfg = selfClaimConfig()
  if (!cfg.contract || !cfg.windowMs) return 0
  if (!send) {
    if (!telegramEnabled()) return 0
    send = (chatId, text, button) => sendMessage(chatId, text, [[button]])
  }
  const rows = await due(now, limit)
  if (!rows.length) return 0
  // Only while today's claim is open and before Jara claims for them (daily.ts waits windowMs).
  const period = await ubiClaimPeriod()
  if (now < period.startsAt + OPEN_GRACE_MS || now >= period.startsAt + cfg.windowMs - 60 * 60_000) return 0
  const button = { text: 'Claim now', url: `${serverConfig().appUrl}/app` }
  let sent = 0
  for (const r of rows) {
    const userId = String(r.id)
    // Skip anyone whose claim for this period is already done (Jara claimed early, or a manual claim).
    const claimedToday = (await run("SELECT 1 FROM activity WHERE user_id = ? AND type = 'claim' AND status = 'done' AND created_at >= ? LIMIT 1", [userId, period.startsAt])).rows.length > 0
    if (claimedToday) continue
    const kind: NudgeKind = Number(r.sent) === 0 ? 'first' : 'second'
    const claimed = await run('INSERT OR IGNORE INTO self_claim_nudges (user_id, kind, sent_at) VALUES (?, ?, ?)', [userId, kind, now])
    if (!claimed.rowsAffected) continue
    try {
      await send(String(r.tg_chat_id), nudgeText(kind), button)
      sent++
    } catch (err) {
      console.warn('[self-claim] reminder failed', err instanceof Error ? err.message : 'error')
    }
  }
  return sent
}
