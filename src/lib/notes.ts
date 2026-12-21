import { randomBytes } from 'node:crypto'
import { getOwnedMessage } from './ai-chat'
import { getExamSession } from './exams'
import { examMarkdown } from './study-export'
import { run } from './db'
import { ApiError } from './errors'

// Study notes: written by the student, saved from a Jara AI answer, or saved from a finished practice
// paper (its questions, answers and explanations). Free to keep, and saving one uses no AI.

export const NOTE_TITLE_MAX = 120
export const NOTE_BODY_MAX = 20_000
export const NOTES_PER_USER = 500

export interface Note {
  id: string
  title: string
  body: string
  /** Where the note came from: 'msg:<id>' for a saved Jara AI answer, 'exam:<id>' for a practice paper, null if the student wrote it. */
  source: string | null
  createdAt: number
  updatedAt: number
}
export type NoteSummary = Omit<Note, 'body'> & { snippet: string }

const toNote = (x: Record<string, unknown>): Note => ({
  id: String(x.id), title: String(x.title), body: String(x.body), source: x.source == null ? null : String(x.source),
  createdAt: Number(x.created_at), updatedAt: Number(x.updated_at),
})

/** A plain-text preview: Markdown symbols removed, spaces collapsed. */
export function snippet(body: string, max = 160): string {
  const text = body.replace(/^#\s+.*$/m, '').replace(/^\s*(?:[-*+>]|\d+\.)\s+/gm, ' ').replace(/[#*_`|]+/g, ' ').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function clean(input: { title?: unknown; body?: unknown }): { title: string; body: string } {
  if (typeof input.title !== 'string' || typeof input.body !== 'string') throw new ApiError('A note needs a title and some text.')
  const title = input.title.replace(/\s+/g, ' ').trim()
  const body = input.body.replace(/\r\n/g, '\n').trimEnd()
  if (!title) throw new ApiError('Give your note a title.')
  if (title.length > NOTE_TITLE_MAX) throw new ApiError(`Keep the title under ${NOTE_TITLE_MAX} characters.`)
  if (body.length > NOTE_BODY_MAX) throw new ApiError(`A note can be up to ${NOTE_BODY_MAX.toLocaleString('en')} characters. Split it into two notes.`)
  return { title, body }
}

export async function listNotes(userId: string): Promise<NoteSummary[]> {
  const r = await run('SELECT * FROM notes WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?', [userId, NOTES_PER_USER])
  return r.rows.map((x) => {
    const { body, ...rest } = toNote(x)
    return { ...rest, snippet: snippet(body) }
  })
}

export async function getNote(userId: string, id: string): Promise<Note | null> {
  const r = await run('SELECT * FROM notes WHERE id = ? AND user_id = ?', [id, userId])
  return r.rows[0] ? toNote(r.rows[0]) : null
}

async function insert(userId: string, note: { title: string; body: string; source: string | null }): Promise<Note> {
  const count = Number((await run('SELECT COUNT(*) AS n FROM notes WHERE user_id = ?', [userId])).rows[0].n)
  if (count >= NOTES_PER_USER) throw new ApiError(`You have ${NOTES_PER_USER} notes, the most the library holds. Delete some old ones first.`)
  const id = `n_${randomBytes(8).toString('hex')}`
  const now = Date.now()
  await run('INSERT INTO notes (id, user_id, title, body, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, userId, note.title, note.body, note.source, now, now])
  return { id, ...note, createdAt: now, updatedAt: now }
}

export async function createNote(userId: string, input: { title?: unknown; body?: unknown }): Promise<Note> {
  return insert(userId, { ...clean(input), source: null })
}

/** Save a Jara AI answer as a note. Saving the same answer again opens the existing note. */
export async function noteFromMessage(userId: string, messageId: number): Promise<Note> {
  const source = `msg:${messageId}`
  const existing = (await run('SELECT * FROM notes WHERE user_id = ? AND source = ?', [userId, source])).rows[0]
  if (existing) return toNote(existing)
  const msg = await getOwnedMessage(userId, messageId)
  if (!msg) throw new ApiError('That answer was not found.', 404)
  const heading = msg.content.match(/^#\s+(.+)$/m)?.[1]?.replace(/[*_`]/g, '').trim()
  const title = (heading || msg.title || 'Saved answer').slice(0, NOTE_TITLE_MAX)
  const body = msg.question ? `> **I asked:** ${msg.question.replace(/\s+/g, ' ').slice(0, 600)}\n\n${msg.content}` : msg.content
  try {
    return await insert(userId, { title, body: body.slice(0, NOTE_BODY_MAX), source })
  } catch (err) {
    // A double tap can race the first save; the unique index keeps one note.
    const saved = (await run('SELECT * FROM notes WHERE user_id = ? AND source = ?', [userId, source])).rows[0]
    if (saved) return toNote(saved)
    throw err
  }
}

/** Save a finished practice paper as a note. Saving the same paper again opens the existing note. */
export async function noteFromExam(userId: string, examId: number): Promise<Note> {
  const source = `exam:${examId}`
  const existing = (await run('SELECT * FROM notes WHERE user_id = ? AND source = ?', [userId, source])).rows[0]
  if (existing) return toNote(existing)
  let session
  try { session = await getExamSession(userId, examId) } catch { throw new ApiError('That practice paper was not found.', 404) }
  if (!session.submitted) throw new ApiError('Finish the practice first, then save it to your notes.')
  const title = `${session.title.replace(/^(Quick practice|Exam practice):\s*/i, '')} · ${session.score ?? 0}/${session.questions.length}`.slice(0, NOTE_TITLE_MAX)
  try {
    return await insert(userId, { title, body: examMarkdown(session).slice(0, NOTE_BODY_MAX), source })
  } catch (err) {
    const saved = (await run('SELECT * FROM notes WHERE user_id = ? AND source = ?', [userId, source])).rows[0]
    if (saved) return toNote(saved)
    throw err
  }
}

export async function updateNote(userId: string, id: string, input: { title?: unknown; body?: unknown }): Promise<Note> {
  const { title, body } = clean(input)
  const now = Date.now()
  const r = await run('UPDATE notes SET title = ?, body = ?, updated_at = ? WHERE id = ? AND user_id = ?', [title, body, now, id, userId])
  if (!r.rowsAffected) throw new ApiError('Note not found.', 404)
  return (await getNote(userId, id))!
}

export async function deleteNote(userId: string, id: string) {
  await run('DELETE FROM notes WHERE id = ? AND user_id = ?', [id, userId])
}
