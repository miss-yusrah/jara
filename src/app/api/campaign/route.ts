import { NextResponse, type NextRequest } from 'next/server'
import { CampaignError, campaignState, grantDailyIfClaimed, grantWelcome } from '@/lib/airtime-campaign'
import { apiFailure } from '@/lib/api-error'
import { rateLimit } from '@/lib/ratelimit'
import { fromThisSite } from '@/lib/same-site'
import { requireUser } from '@/lib/session'
import { getUserById } from '@/lib/users'
import { userState } from '../_shared'

export const dynamic = 'force-dynamic'

// The free airtime campaign (lib/airtime-campaign.ts).
//   GET                          the card: dates, what's been given, airtime credit waiting
//   POST { action: 'welcome' }   add the one-off ₦100 to the Airtime jar
// Airtime is then bought through /api/bills like any other, and the credit pays for it.

export async function GET() {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  try {
    // Catch up a daily grant whose claim was confirmed but not yet credited.
    await grantDailyIfClaimed(user).catch((err) => console.warn('[campaign] daily catch-up deferred', user.id, err instanceof Error ? err.message : 'error'))
    return NextResponse.json(await campaignState(user), { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    return apiFailure(err, 'campaign')
  }
}

export async function POST(req: NextRequest) {
  if (!fromThisSite(req)) return NextResponse.json({ error: 'Requests must come from this site.' }, { status: 403 })
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  if (!rateLimit(`campaign:${user.id}`, 10, 10 * 60_000)) return NextResponse.json({ error: 'Too many tries. Wait a few minutes.' }, { status: 429 })
  const body = (await req.json().catch(() => null)) as { action?: unknown } | null
  try {
    if (body?.action !== 'welcome') return NextResponse.json({ error: 'Unknown request.' }, { status: 400 })
    const result = await grantWelcome(user)
    const fresh = (await getUserById(user.id))!
    return NextResponse.json({ ...result, campaign: await campaignState(fresh), state: await userState(fresh) })
  } catch (err) {
    if (err instanceof CampaignError) return NextResponse.json({ error: err.message }, { status: err.status })
    return apiFailure(err, 'campaign')
  }
}
