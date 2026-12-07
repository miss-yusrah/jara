import { NextResponse } from 'next/server'
import { apiFailure } from '@/lib/api-error'
import { createSquad, examWeekState, ExamWeekError, joinSquad, leaveSquad } from '@/lib/exam-week'
import { clientIp, rateLimit } from '@/lib/ratelimit'
import { currentUser, requireUser } from '@/lib/session'

export const dynamic = 'force-dynamic'

// Public: the Exam Week leaderboard (squad names and first names only), plus the viewer's own squad.
export async function GET() {
  try { return NextResponse.json(await examWeekState(await currentUser())) }
  catch (err) { return apiFailure(err, 'exam-week') }
}

// { action: 'create', name } | { action: 'join', code } | { action: 'leave' }
export async function POST(req: Request) {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  if (!rateLimit(`exam-week:${user.id}`, 20, 10 * 60_000) || !rateLimit(`exam-week-ip:${clientIp(req)}`, 60, 10 * 60_000)) {
    return NextResponse.json({ error: 'Too many tries. Wait a few minutes and try again.' }, { status: 429 })
  }
  try {
    const body = (await req.json().catch(() => ({}))) as { action?: string; name?: unknown; code?: unknown }
    if (body.action === 'create') await createSquad(user, body.name)
    else if (body.action === 'join') await joinSquad(user, body.code)
    else if (body.action === 'leave') await leaveSquad(user)
    else throw new ExamWeekError('Unknown action.')
    return NextResponse.json(await examWeekState(user))
  } catch (err) {
    if (err instanceof ExamWeekError) return NextResponse.json({ error: err.message }, { status: err.status })
    return apiFailure(err, 'exam-week')
  }
}
