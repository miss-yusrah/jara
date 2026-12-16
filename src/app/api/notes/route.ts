import { NextResponse } from 'next/server'
import { errorResponse, readJsonBody } from '@/lib/errors'
import { createNote, listNotes, noteFromMessage } from '@/lib/notes'
import { rateLimit } from '@/lib/ratelimit'
import { requireUser } from '@/lib/session'

export const dynamic = 'force-dynamic'

export async function GET() {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  try { return NextResponse.json({ notes: await listNotes(user.id) }) } catch (err) { return errorResponse(err) }
}

// { title, body } writes a new note; { messageId } saves a Jara AI answer as a note.
export async function POST(req: Request) {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  if (!rateLimit(`notes:${user.id}`, 60, 10 * 60_000)) return NextResponse.json({ error: 'Too many notes at once. Try again in a few minutes.' }, { status: 429 })
  try {
    const body = await readJsonBody(req)
    const id = Number(body.messageId)
    const note = body.messageId !== undefined
      ? (Number.isSafeInteger(id) && id > 0 ? await noteFromMessage(user.id, id) : null)
      : await createNote(user.id, body)
    if (!note) return NextResponse.json({ error: 'That answer was not found.' }, { status: 404 })
    return NextResponse.json({ note })
  } catch (err) { return errorResponse(err) }
}
