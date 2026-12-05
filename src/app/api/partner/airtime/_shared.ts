import { NextResponse } from 'next/server'
import { apiFailure } from '@/lib/api-error'
import { PartnerError, partnerFromRequest } from '@/lib/partner-airtime'
import { rateLimit } from '@/lib/ratelimit'

/** Partner key check plus a per-partner rate limit; then run `fn` with the partner's name. */
export async function asPartner(req: Request, bucket: string, limit: number, fn: (partner: string) => Promise<Response>): Promise<Response> {
  const partner = partnerFromRequest(req)
  if (!partner) return NextResponse.json({ error: 'Unknown partner key.' }, { status: 401 })
  if (!rateLimit(`partner:${bucket}:${partner}`, limit, 10 * 60_000)) return NextResponse.json({ error: 'Too many requests. Slow down.' }, { status: 429 })
  try {
    return await fn(partner)
  } catch (err) {
    if (err instanceof PartnerError) return NextResponse.json({ error: err.message }, { status: err.status })
    return apiFailure(err, 'partner-airtime')
  }
}
