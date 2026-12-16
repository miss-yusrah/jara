import { apiFailure } from '@/lib/api-error'
import { NextResponse } from 'next/server'
import { listChats } from '@/lib/ai-chat'
import { AI_TOOLS } from '@/lib/ai-tools'
import { examProgress } from '@/lib/exam-results'
import { listExamSessions } from '@/lib/exams'
import { getLanguage } from '@/lib/language'
import { listNotes } from '@/lib/notes'
import { requireUser } from '@/lib/session'

export const dynamic = 'force-dynamic'

// Everything a student has kept: notes, Jara AI chats and practice papers.
async function get() {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  const [notes, chats, exams, progress, language] = await Promise.all([listNotes(user.id), listChats(user.id), listExamSessions(user.id), examProgress(user.id), getLanguage(user.id)])
  return NextResponse.json({
    user: { name: user.name, connected: user.connected },
    language, notes, progress,
    chats: chats.map((c) => ({ ...c, toolName: AI_TOOLS[c.tool]?.name ?? 'Jara AI' })),
    exams,
  })
}

export async function GET() {
  try { return await get() } catch (err) { return apiFailure(err, 'library') }
}
