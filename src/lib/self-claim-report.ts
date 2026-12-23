// What went wrong in the browser when someone tapped Claim (SelfClaim.tsx). The wallet step runs only on
// their phone, so without this the server sees only "Jara sent the fee, no claim arrived".
// Nothing personal is kept: wallet addresses and emails are cut out of the message before it is logged.

// `approve`: the new-user "Turn on G$" approval (AppClient), reported the same way.
export const CLAIM_STEPS = ['prepare', 'sign-in', 'wrong-wallet', 'switch-chain', 'simulate', 'sign', 'confirm', 'approve'] as const
export type ClaimStep = (typeof CLAIM_STEPS)[number]

export interface ClaimFailure { step: ClaimStep; reason: string; code: number | null }

/** Why it failed, in a few fixed words, so the log can be counted. */
export function failureReason(message: string, code: number | null): string {
  const m = message.toLowerCase()
  if (code === 4001 || /user (closed|rejected|denied)|reject|denied|cancel/.test(m)) return 'cancelled'
  if (/otp|passwordless|verification code|email code/.test(m)) return 'otp'
  if (/popup/.test(m)) return 'popup-blocked'
  if (/took too long|timeout|timed out/.test(m)) return 'timeout'
  if (/1003|subscription|not allowed/.test(m)) return 'web3auth-plan'
  if (/switch to the verified wallet|different wallet/.test(m)) return 'wrong-wallet'
  if (/another network|chain mismatch|does not match the target chain|returned no data/.test(m)) return 'wrong-network'
  if (/insufficient funds|gas/.test(m)) return 'gas'
  if (code === -32002 || /already (pending|has a request)/.test(m)) return 'request-open'
  if (/network|fetch|load|chunk/.test(m)) return 'network'
  return 'other'
}

/** Check and clean a report from the browser; null if it isn't one. */
export function parseClaimFailure(body: unknown): ClaimFailure | null {
  const b = body as { step?: unknown; message?: unknown; code?: unknown } | null
  if (!b || typeof b.step !== 'string' || !(CLAIM_STEPS as readonly string[]).includes(b.step)) return null
  const message = typeof b.message === 'string' ? b.message : ''
  const code = typeof b.code === 'number' && Number.isSafeInteger(b.code) ? b.code : null
  return { step: b.step as ClaimStep, reason: failureReason(message, code), code }
}

/** The message with addresses, emails and long numbers removed, for the log line. */
export function scrubMessage(message: unknown): string {
  if (typeof message !== 'string') return ''
  return message
    .replace(/0x[0-9a-fA-F]{6,}/g, '0x…')
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '<email>')
    .replace(/\d{6,}/g, '<n>')
    .replace(/\s+/g, ' ')
    .slice(0, 140)
}
