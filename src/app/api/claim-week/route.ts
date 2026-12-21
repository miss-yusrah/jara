import { NextResponse } from 'next/server'
import { apiFailure } from '@/lib/api-error'
import { claimWeekState } from '@/lib/claim-week'
import { requireUser } from '@/lib/session'

export const dynamic = 'force-dynamic'

// Claim Week (lib/claim-week.ts): this week's bounty, where the person stands in each of its three
// prizes, and last week's prizes (added the first time a winner opens Jara after the week).
export async function GET() {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  try {
    return NextResponse.json(await claimWeekState(user), { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    return apiFailure(err, 'claim-week')
  }
}
