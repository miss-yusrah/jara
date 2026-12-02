import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { listProcessingBills, resolveStuckBill } from '@/lib/bills'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

// Bills stuck at "processing". Header: Authorization: Bearer $ADMIN_KEY
function authorized(req: Request): boolean {
  const key = process.env.ADMIN_KEY
  if (!key) return false
  const got = Buffer.from((req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, ''))
  const want = Buffer.from(key)
  return got.length === want.length && timingSafeEqual(got, want)
}

const deny = () => NextResponse.json({ error: process.env.ADMIN_KEY ? 'Wrong admin key' : 'Set ADMIN_KEY on the server first' }, { status: 401 })

export async function GET(req: Request) {
  if (!authorized(req)) return deny()
  return NextResponse.json({ bills: await listProcessingBills() })
}

/** Body: { activityId, action: 'resend' | 'refund', force?: boolean } */
export async function POST(req: Request) {
  if (!authorized(req)) return deny()
  const body = await req.json().catch(() => null) as { activityId?: unknown; action?: unknown; force?: unknown } | null
  const activityId = Number(body?.activityId)
  const action = body?.action
  if (!Number.isSafeInteger(activityId) || (action !== 'resend' && action !== 'refund')) {
    return NextResponse.json({ error: 'Send { activityId, action: "resend" | "refund" }' }, { status: 400 })
  }
  try {
    const result = await resolveStuckBill(activityId, action, body?.force === true)
    return NextResponse.json({ ...result, bills: await listProcessingBills() }, { status: result.ok ? 200 : 409 })
  } catch (err) {
    console.error('[admin bills] resolve failed', activityId, err instanceof Error ? err.message : 'error')
    return NextResponse.json({ error: 'Could not resolve this bill. Nothing new was sent; try again.' }, { status: 500 })
  }
}
