import { NextResponse } from 'next/server'
import { ExamError, getExamSession } from '@/lib/exams'
import { renderAnswerPdf } from '@/lib/pdf'
import { pdfResponse } from '@/lib/pdf-response'
import { requireUser } from '@/lib/session'
import { examMarkdown } from '@/lib/study-export'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// Download a practice paper: questions only until it is finished, then with answers and explanations.
export async function GET(_req: Request, ctx: RouteContext<'/api/exams/[id]/pdf'>) {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  try {
    const session = await getExamSession(user.id, Number((await ctx.params).id))
    const pdf = await renderAnswerPdf({ markdown: examMarkdown(session), kind: 'Exam practice', question: '', date: new Date(), author: user.name ?? undefined })
    return pdfResponse(pdf, session.title)
  } catch (err) {
    if (err instanceof ExamError) return NextResponse.json({ error: err.message }, { status: err.status })
    throw err
  }
}
