import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { getUserBySession, markSeen, type User } from './users'

export const SESSION_COOKIE = 'jara_session'

export async function currentUser(): Promise<User | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value
  const user = token ? await getUserBySession(token) : null
  // Opening Jara keeps automatic claims on (users.ts awayFromJara).
  if (user) await markSeen(user.id).catch(() => { /* never block a request on this */ })
  return user
}

export async function requireUser(): Promise<User | NextResponse> {
  const user = await currentUser()
  return user ?? NextResponse.json({ error: 'Not signed in' }, { status: 401 })
}

export function setSessionCookie(res: NextResponse, token: string) {
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
  })
}
