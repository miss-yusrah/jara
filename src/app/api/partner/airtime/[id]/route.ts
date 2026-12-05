import { NextResponse } from 'next/server'
import { advancePartnerOrder, getPartnerOrder, publicOrder } from '@/lib/partner-airtime'
import { asPartner } from '../_shared'

export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ id: string }> }

// Partner airtime status. A paid order still on its way is moved on from its saved step first.
export async function GET(req: Request, context: Context) {
  return asPartner(req, 'status', 600, async (partner) => {
    const order = await getPartnerOrder(partner, (await context.params).id)
    if (!order) return NextResponse.json({ error: 'No such order.' }, { status: 404 })
    const current = ['paid', 'submitted', 'refund_pending'].includes(order.status) ? await advancePartnerOrder(order) : order
    return NextResponse.json(publicOrder(current))
  })
}
