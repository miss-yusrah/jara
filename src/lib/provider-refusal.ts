import { run } from './db'
import { serverConfig } from './env'
import type { TopupResult } from './providers/types'
import { sendMessage } from './telegram'

// When the bills provider turns purchases away because of Jara's own account (it is out of money, or
// restricted), nothing was bought: the customer is refunded and the operator is told.

const ALERT_EVERY_MS = 6 * 60 * 60_000
const ALERT_FLAG = 'provider-refusal-alert'

/**
 * What to save after asking the provider about a submitted purchase again. A final answer always wins.
 * Until there is one, the provider's first reply is kept (a status lookup only says "no record", which
 * hides the reason). A purchase it refused and has no record of was never bought: that is a failure.
 */
export function afterStatusCheck(previous: TopupResult | null | undefined, live: TopupResult): TopupResult {
  if (live.state === 'success' || live.state === 'failed') return live
  if (previous?.refused && live.state === 'not_found') return { ...previous, state: 'failed' }
  return { ...live, message: previous?.message ?? live.message, ...(previous?.refused ? { refused: true } : {}) }
}

/**
 * Tell the operator the provider is refusing purchases, at most once every 6 hours. It is always logged;
 * it also goes to OPS_TELEGRAM_CHAT_ID when that is set. Never throws: an alert must not hold up a refund.
 */
export async function alertProviderRefusal(provider: string, outcome: TopupResult | null | undefined): Promise<void> {
  if (!outcome?.refused) return
  try {
    const now = Date.now()
    const claimed = await run(
      `INSERT INTO app_flags(name, at) VALUES (?, ?)
       ON CONFLICT(name) DO UPDATE SET at = excluded.at WHERE app_flags.at <= ?`,
      [ALERT_FLAG, now, now - ALERT_EVERY_MS],
    )
    if (!claimed.rowsAffected) return
    const reason = outcome.message ?? 'no reason given'
    console.error(`[bills] ${provider} is refusing purchases:`, reason)
    const chatId = serverConfig().telegram.opsChatId
    if (!chatId) return
    const sent = await sendMessage(chatId, `⚠️ ${provider} is refusing Jara's purchases.\n\nIts reply: ${reason}\n\nNothing was bought, and customers are being refunded. Top up or fix the ${provider} account to start delivering again.`).catch(() => null)
    // Not delivered: let the next refused purchase try again.
    if (!sent) await run('DELETE FROM app_flags WHERE name = ? AND at = ?', [ALERT_FLAG, now])
  } catch (err) {
    console.warn('[bills] refusal alert failed', err instanceof Error ? err.message : 'error')
  }
}
