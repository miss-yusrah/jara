import { run } from './db'

// A referred friend only counts toward referral rewards (the G$ per friend and the naira milestone)
// once they are a real, returning user, not just a sign-up: verified AND either
//   - claimed their daily G$ themselves (from their own wallet) on ACTIVE_CLAIM_DAYS different days, or
//   - paid for anything in Jara with their own G$ (a bill or Jara AI, such as a starter exam paper).
//     A purchase Jara credit paid in full (the free campaign airtime, for one) is a gift, not a sign they
//     came back, so it doesn't count; one their own G$ paid part of does.
// Claims Jara makes for them on a schedule don't count: they show nobody came back. Friends already
// counted (a row in referral_identities) stay counted; this only gates friends not counted yet.

export const ACTIVE_CLAIM_DAYS = 3

const lagosDayOf = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date(ms))

/** Self-claims are recorded with this title (self-claim.ts: "Claimed G$ … UBI from your wallet"). */
const SELF_CLAIM_TITLE = '%UBI from your wallet'

export interface FriendActivity {
  selfClaimDays: number
  paid: boolean
  active: boolean
}

export async function friendActivity(userId: string): Promise<FriendActivity> {
  const [claims, paid] = await Promise.all([
    run(`SELECT created_at FROM activity WHERE user_id = ? AND type = 'claim' AND status = 'done'
         AND amount_wei IS NOT NULL AND amount_wei != '0' AND title LIKE ?`, [userId, SELF_CLAIM_TITLE]),
    run(`SELECT 1 FROM activity a LEFT JOIN payments p ON p.id = a.operation_id
         WHERE a.user_id = ? AND a.type IN ('pay', 'ai') AND a.status = 'done'
         AND a.amount_wei IS NOT NULL AND a.amount_wei != '0'
         AND (p.id IS NULL OR (p.source != 'credit' AND p.credit_wei != p.amount_wei)) LIMIT 1`, [userId]),
  ])
  const selfClaimDays = new Set(claims.rows.map((r) => lagosDayOf(Number(r.created_at)))).size
  const didPay = paid.rows.length > 0
  return { selfClaimDays, paid: didPay, active: didPay || selfClaimDays >= ACTIVE_CLAIM_DAYS }
}

/**
 * Verified friends this person invited who don't count yet because they haven't become active.
 * Names only, for the Rewards screen ("Tola: claimed 2 of 3 days").
 */
export async function waitingFriends(referrerId: string): Promise<{ name: string; selfClaimDays: number }[]> {
  const rows = (await run(
    `SELECT u.id, u.name FROM users u
     WHERE u.referred_by = ? AND u.connected = 1 AND u.root_address IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM referral_identities r WHERE LOWER(r.root_address) = LOWER(u.root_address))
     ORDER BY u.created_at DESC LIMIT 50`,
    [referrerId],
  )).rows
  const out: { name: string; selfClaimDays: number }[] = []
  for (const r of rows) {
    const a = await friendActivity(String(r.id))
    if (!a.active) out.push({ name: (r.name as string) || 'A friend', selfClaimDays: Math.min(a.selfClaimDays, ACTIVE_CLAIM_DAYS) })
  }
  return out
}
