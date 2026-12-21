import { run } from './db'

// A referred friend counts toward referral rewards (the G$ per friend and the naira milestone) once they
// are verified AND have done something in Jara: bought airtime, data, electricity or Jara AI. That
// includes the free ₦100 welcome airtime every new person gets, so a friend who joins, verifies and
// sends their welcome airtime counts. Claiming G$ isn't needed. Friends already counted (a row in
// referral_identities) stay counted.

export interface FriendActivity {
  paid: boolean
  active: boolean
}

export async function friendActivity(userId: string): Promise<FriendActivity> {
  const bought = (await run(
    `SELECT 1 FROM activity WHERE user_id = ? AND type IN ('pay', 'ai') AND status = 'done'
       AND amount_wei IS NOT NULL AND amount_wei != '0' LIMIT 1`,
    [userId],
  )).rows.length > 0
  return { paid: bought, active: bought }
}

/**
 * Verified friends this person invited who don't count yet because they haven't bought anything in
 * Jara. Names only, for the Rewards screen.
 */
export async function waitingFriends(referrerId: string): Promise<{ name: string }[]> {
  const rows = (await run(
    `SELECT u.id, u.name FROM users u
     WHERE u.referred_by = ? AND u.connected = 1 AND u.root_address IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM referral_identities r WHERE LOWER(r.root_address) = LOWER(u.root_address))
     ORDER BY u.created_at DESC LIMIT 50`,
    [referrerId],
  )).rows
  const out: { name: string }[] = []
  for (const r of rows) {
    if (!(await friendActivity(String(r.id))).active) out.push({ name: (r.name as string) || 'A friend' })
  }
  return out
}
