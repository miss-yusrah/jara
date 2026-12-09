import type { Transaction } from '@libsql/client'
import { run } from './db'

// Jara credit: G$ that Jara holds for someone in the treasury, which they can spend on Jara's
// services but never withdraw. Paying with credit moves no tokens: the treasury already holds them.
// A refund of a credit payment goes back to credit, never to a wallet.
//
// Credit sits in one of two pools:
//   - 'any': bounty prizes and rewards. Spendable on airtime, data, electricity and Jara AI.
//   - 'airtime': the airtime campaign (airtime-campaign.ts). Spendable on airtime and data only, and
//     spent before 'any' credit on those. It shows in the person's Airtime jar.

export type CreditPool = 'any' | 'airtime'

/** Which pools can pay for a jar, in the order they are spent. */
export function poolsFor(jar: string): CreditPool[] {
  return jar === 'airtime' || jar === 'data' ? ['airtime', 'any'] : ['any']
}

/** The credit balance of one pool in wei ('any' by default). Pass a transaction to read it inside one. */
export async function creditWei(userId: string, tx?: Transaction, pool: CreditPool = 'any'): Promise<bigint> {
  const sql = 'SELECT amount_wei FROM credit_entries WHERE user_id = ? AND pool = ?'
  const rows = tx ? (await tx.execute({ sql, args: [userId, pool] })).rows : (await run(sql, [userId, pool])).rows
  const total = rows.reduce((sum, r) => sum + BigInt(String(r.amount_wei)), 0n)
  return total > 0n ? total : 0n
}

/** Record a credit movement once (positive grants, negative spends). Returns false if already recorded. */
export async function addCredit(tx: Transaction, entry: { id: string; userId: string; amountWei: bigint; reason: string; pool?: CreditPool }): Promise<boolean> {
  const done = await tx.execute({
    sql: 'INSERT OR IGNORE INTO credit_entries (id, user_id, amount_wei, reason, pool, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    args: [entry.id, entry.userId, String(entry.amountWei), entry.reason, entry.pool ?? 'any', Date.now()],
  })
  return done.rowsAffected > 0
}

/** For the stats: credit given out, and how much of it was really spent on Jara services. */
export async function creditTotals(): Promise<{ grantedGd: number; spentGd: number; outstandingGd: number }> {
  // Refunds and releases ('refund…', 'release…', in either pool) give back what a spend took.
  const r = (await run(`SELECT
      COALESCE(SUM(CASE WHEN id NOT LIKE 'refund%' AND id NOT LIKE 'release%' AND CAST(amount_wei AS REAL) > 0 THEN CAST(amount_wei AS REAL) ELSE 0 END), 0) AS granted,
      COALESCE(SUM(CASE WHEN CAST(amount_wei AS REAL) < 0 THEN -CAST(amount_wei AS REAL) ELSE 0 END), 0) AS debited,
      COALESCE(SUM(CASE WHEN id LIKE 'refund%' OR id LIKE 'release%' THEN CAST(amount_wei AS REAL) ELSE 0 END), 0) AS returned
    FROM credit_entries`)).rows[0]
  const gd = (wei: unknown) => Math.round(Number(wei) / 1e18)
  const grantedGd = gd(r.granted), spentGd = gd(Number(r.debited) - Number(r.returned))
  return { grantedGd, spentGd, outstandingGd: Math.max(0, grantedGd - spentGd) }
}

/** All credit not yet spent, every person and pool together (wei): what the treasury owes in services. */
export async function outstandingCreditWei(): Promise<bigint> {
  const rows = (await run('SELECT user_id, pool, SUM(CAST(amount_wei AS REAL)) AS wei FROM credit_entries GROUP BY user_id, pool')).rows
  // REAL sums lose a few wei at most; this is only used to keep a safety margin.
  return rows.reduce((sum, r) => sum + (Number(r.wei) > 0 ? BigInt(Math.round(Number(r.wei))) : 0n), 0n)
}
