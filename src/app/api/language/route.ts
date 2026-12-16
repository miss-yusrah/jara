import { NextResponse } from 'next/server'
import { errorResponse, readJsonBody } from '@/lib/errors'
import { getLanguageChoice, isLanguage, setLanguage } from '@/lib/language'
import { requireUser } from '@/lib/session'

export const dynamic = 'force-dynamic'

export async function GET() {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  try { return NextResponse.json(await getLanguageChoice(user.id)) } catch (err) { return errorResponse(err) }
}

// The language every Jara helper answers in: 'en' or 'pcm' (Nigerian Pidgin).
export async function PUT(req: Request) {
  const user = await requireUser()
  if (user instanceof NextResponse) return user
  try {
    const { language } = await readJsonBody(req)
    if (!isLanguage(language)) return NextResponse.json({ error: 'Choose English or Pidgin.' }, { status: 400 })
    await setLanguage(user.id, language)
    return NextResponse.json({ language })
  } catch (err) { return errorResponse(err) }
}
