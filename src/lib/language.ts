import { run } from './db'

// The language a student wants Jara's helpers to answer in. Stored per account,
// so every helper (Jara AI chats, exam practice, daily drills, Ask Jara) follows it.

export const LANGUAGES = { en: 'English', pcm: 'Pidgin' } as const
export type Language = keyof typeof LANGUAGES
export const isLanguage = (v: unknown): v is Language => v === 'en' || v === 'pcm'

export async function getLanguage(userId: string): Promise<Language> {
  const r = await run('SELECT language FROM users WHERE id = ?', [userId])
  return r.rows[0]?.language === 'pcm' ? 'pcm' : 'en'
}

/** The language, and whether the student has picked one yet (new students are asked once). */
export async function getLanguageChoice(userId: string): Promise<{ language: Language; chosen: boolean }> {
  const value = (await run('SELECT language FROM users WHERE id = ?', [userId])).rows[0]?.language
  return { language: value === 'pcm' ? 'pcm' : 'en', chosen: isLanguage(value) }
}

export async function setLanguage(userId: string, language: Language) {
  await run('UPDATE users SET language = ? WHERE id = ?', [language, userId])
}

const PIDGIN = 'Language: this student chose Nigerian Pidgin. Write your whole answer in natural Nigerian Pidgin, the way young Nigerians talk and text (for example "wetin", "dey", "no be", "make you", "e go", "abeg", "na am"), even when their question is in English. Do not slip back into full English sentences. Keep the same Markdown layout (headings, lists, tables), also written in Pidgin. Keep subject terms, formulas, names, dates and numbers exactly as they are (for example "photosynthesis", "demand curve", "Section 14 of the 1999 Constitution") and explain them in Pidgin. Be respectful: no rude slang.'

/** Helpers whose main output is a formal document that must stay in standard English. */
const FORMAL: Partial<Record<string, string>> = {
  cv: 'Exception: the CV and the cover letter themselves must be in standard professional English, because employers read them. Write your short notes and tips around them in Pidgin.',
  assignment: 'Exception: the model introduction must be in standard academic English, because it is handed in. Write everything else (what the question is asking, the outline notes, the tips) in Pidgin.',
}

/** The language rule for one helper. Placed last in the system prompt so the model follows it. */
export function languageRule(language: Language, tool?: string): string {
  if (language === 'en') return 'Language: write in clear, simple English. If the student writes to you in Nigerian Pidgin, reply in Pidgin.'
  return [PIDGIN, tool ? FORMAL[tool] : undefined].filter(Boolean).join(' ')
}

/** Exam papers keep questions and choices in exam English (that is how the real paper reads) and explain in Pidgin. */
export function examLanguageRule(language: Language): string {
  if (language === 'en') return 'Write the questions, choices and explanations in clear English.'
  return 'Write each question and its four choices in standard English, exactly as they would appear in the real exam. Write every explanation in natural Nigerian Pidgin (for example "Na B be the answer because…", "E no fit be A because…"), keeping subject terms and numbers as they are. Do not write explanations in full English sentences.'
}
