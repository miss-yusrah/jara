import { NextResponse } from 'next/server'
import { getNote } from '@/lib/notes'
import { renderAnswerPdf } from '@/lib/pdf'
import { pdfResponse } from '@/lib/pdf-response'
import { requireUser } from '@/lib/session'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// Download a study note as a PDF.
export async function GET(_req: Request, ctx: RouteContext<'/api/notes/[id]/pdf'>) {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  const note = await getNote(user.id, (await ctx.params).id)
  if (!note) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const markdown = /^#\s/m.test(note.body) ? note.body : `# ${note.title}\n\n${note.body}`
  const pdf = await renderAnswerPdf({ markdown, kind: 'Study note', question: '', date: new Date(note.updatedAt), author: user.name ?? undefined })
  return pdfResponse(pdf, note.title)
}
