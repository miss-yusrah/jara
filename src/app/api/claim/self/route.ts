import { NextResponse, type NextRequest } from 'next/server'
import { rateLimit } from '@/lib/ratelimit'
import { fromThisSite } from '@/lib/same-site'
import { requireUser } from '@/lib/session'
import { confirmSelfClaim, prepareSelfClaim, SelfClaimError, selfClaimState } from '@/lib/self-claim'
import { getUserById } from '@/lib/users'
import { apiFailure } from '@/lib/api-error'
import { collectRewards } from '@/lib/rewards'
import { DAILY_NGN, grantDailyIfClaimed } from '@/lib/airtime-campaign'
import { userState } from '../../_shared'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

// Claim today's UBI from the person's own wallet (see lib/self-claim.ts).
export async function GET() {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  try {
    return NextResponse.json(await selfClaimState(user), { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    return apiFailure(err, 'self-claim')
  }
}

/** Body: { action: 'prepare' } or { action: 'confirm', hash } */
export async function POST(req: NextRequest) {
  // Preparing can spend treasury CELO on the person's fee: only from Jara's own pages, and not too often.
  if (req.headers.get('x-self-claim') !== '1' || !fromThisSite(req)) return NextResponse.json({ error: 'Requests must come from this site.' }, { status: 403 })
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  if (!rateLimit(`self-claim:${user.id}`, 10, 10 * 60_000)) return NextResponse.json({ error: 'Too many tries. Wait a few minutes.' }, { status: 429 })
  const body = await req.json().catch(() => null) as { action?: unknown; hash?: unknown } | null
  try {
    if (body?.action === 'prepare') return NextResponse.json(await prepareSelfClaim(user))
    if (body?.action === 'confirm' && typeof body.hash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(body.hash)) {
      const result = await confirmSelfClaim(user, body.hash as `0x${string}`)
      // Pay the first self-claim bonus now rather than at the next daily run. If the treasury is busy,
      // the daily run collects it instead.
      const found = await collectRewards((await getUserById(user.id))!).catch((err) => { console.warn('[self-claim] bonus deferred', user.id, err instanceof Error ? err.message : 'error'); return [] })
      const bonusGd = found.find((r) => r.title === 'First claim from your own wallet')?.amountGd ?? 0
      // The airtime campaign's daily ₦50. If this fails, the campaign card adds it on its next check.
      const airtime = await grantDailyIfClaimed((await getUserById(user.id))!).catch((err) => { console.warn('[self-claim] daily airtime deferred', user.id, err instanceof Error ? err.message : 'error'); return { added: false, gd: 0, spun: false } })
      return NextResponse.json({ ...result, bonusGd, airtimeNgn: airtime.added ? DAILY_NGN : 0, airtimeSpinLost: Boolean(airtime.spun && !airtime.added), state: await userState((await getUserById(user.id))!) })
    }
    return NextResponse.json({ error: 'Send { action: "prepare" } or { action: "confirm", hash }' }, { status: 400 })
  } catch (err) {
    if (err instanceof SelfClaimError && err.status === 202) return NextResponse.json({ pending: true, message: err.message }, { status: 202 })
    if (err instanceof SelfClaimError) return NextResponse.json({ error: err.message }, { status: err.status })
    return apiFailure(err, 'self-claim')
  }
}
