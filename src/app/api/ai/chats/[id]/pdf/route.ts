import { NextResponse } from 'next/server'
import { getChat } from '@/lib/ai-chat'
import { AI_TOOLS } from '@/lib/ai-tools'
import { renderAnswerPdf } from '@/lib/pdf'
import { pdfResponse } from '@/lib/pdf-response'
import { requireUser } from '@/lib/session'
import { chatMarkdown } from '@/lib/study-export'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// Download a whole Jara AI chat (every question and answer) as one PDF.
export async function GET(_req: Request, ctx: RouteContext<'/api/ai/chats/[id]/pdf'>) {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  const found = await getChat(user.id, (await ctx.params).id)
  if (!found || !found.messages.some((m) => m.role === 'assistant')) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const pdf = await renderAnswerPdf({ markdown: chatMarkdown(found.chat, found.messages), kind: `${AI_TOOLS[found.chat.tool]?.name ?? 'Jara AI'} chat`, question: '', date: new Date(found.chat.updatedAt), author: user.name ?? undefined })
  return pdfResponse(pdf, found.chat.title)
}
