import { NextResponse } from 'next/server'
import { confirmPartnerAirtime, publicOrder } from '@/lib/partner-airtime'
import { asPartner } from '../_shared'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// Partner airtime, step 2: the payer sent the G$; verify it on Celo and deliver. Safe to repeat.
export async function POST(req: Request) {
  return asPartner(req, 'confirm', 120, async (partner) => {
    const body = (await req.json().catch(() => null)) as { id?: unknown; txHash?: unknown } | null
    if (!body || typeof body.id !== 'string') return NextResponse.json({ error: 'Send the order id and txHash.' }, { status: 400 })
    return NextResponse.json(publicOrder(await confirmPartnerAirtime(partner, body.id, body.txHash)))
  })
}
