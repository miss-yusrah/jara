import { NextResponse } from 'next/server'
import { errorResponse, readJsonBody } from '@/lib/errors'
import { deleteNote, getNote, updateNote } from '@/lib/notes'
import { rateLimit } from '@/lib/ratelimit'
import { requireUser } from '@/lib/session'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, ctx: RouteContext<'/api/notes/[id]'>) {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  try {
    const note = await getNote(user.id, (await ctx.params).id)
    return note ? NextResponse.json({ note }) : NextResponse.json({ error: 'Note not found.' }, { status: 404 })
  } catch (err) { return errorResponse(err) }
}

export async function PUT(req: Request, ctx: RouteContext<'/api/notes/[id]'>) {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  if (!rateLimit(`notes-edit:${user.id}`, 120, 10 * 60_000)) return NextResponse.json({ error: 'Too many saves at once. Try again in a minute.' }, { status: 429 })
  try { return NextResponse.json({ note: await updateNote(user.id, (await ctx.params).id, await readJsonBody(req)) }) } catch (err) { return errorResponse(err) }
}

export async function DELETE(_req: Request, ctx: RouteContext<'/api/notes/[id]'>) {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  try {
    await deleteNote(user.id, (await ctx.params).id)
    return NextResponse.json({ ok: true })
  } catch (err) { return errorResponse(err) }
}
