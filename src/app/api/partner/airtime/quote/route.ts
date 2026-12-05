import { NextResponse } from 'next/server'
import { publicOrder, quotePartnerAirtime } from '@/lib/partner-airtime'
import { asPartner } from '../_shared'

export const dynamic = 'force-dynamic'

// Partner airtime, step 1 (docs/partner-airtime.md): price it in G$ and fix the paying wallet.
export async function POST(req: Request) {
  return asPartner(req, 'quote', 120, async (partner) => {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'Send JSON.' }, { status: 400 })
    return NextResponse.json(publicOrder(await quotePartnerAirtime(partner, body)), { status: 201 })
  })
}
