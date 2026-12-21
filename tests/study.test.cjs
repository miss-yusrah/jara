/* eslint-disable @typescript-eslint/no-require-imports */
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { createHash } = require('node:crypto')
const { parseEther } = require('viem')
const directory = mkdtempSync(`${tmpdir()}/jara-study-`)
Object.assign(process.env, { DATABASE_URL: `file:${directory}/test.db`, CHAIN_MODE: 'mock', TOPUP_PROVIDER: 'mock', GD_NGN_RATE: '1', TREASURY_PRIVATE_KEY: `0x${'1'.repeat(64)}` })
const { db, run } = require('../src/lib/db.ts')
const users = require('../src/lib/users.ts')
const chain = require('../src/lib/chain.ts')
chain.balanceBlock = async () => undefined
const llm = require('../src/lib/agent/llm.ts')
llm.llmReachable = async () => true
const { matchSyllabus, topicsForBatches, SUBJECTS } = require('../src/lib/exam-syllabus.ts')
const { generateExamPaper } = require('../src/lib/exam-generator.ts')
const { createExam, getExamSession, saveExamSession } = require('../src/lib/exams.ts')
const { readExamPaper } = require('../src/lib/exam-paper.ts')
const { getLanguage, getLanguageChoice, setLanguage, languageRule } = require('../src/lib/language.ts')
const { AI_TOOLS, helperPrompt } = require('../src/lib/ai-tools.ts')
const notes = require('../src/lib/notes.ts')
const { chatMarkdown, examMarkdown } = require('../src/lib/study-export.ts')
const { renderAnswerPdf } = require('../src/lib/pdf.ts')

let paperNo = 0
/** A fake model that records every prompt and returns five valid, paper-unique questions per batch. */
function recordingLLM(calls) {
  const paper = ++paperNo
  return async (messages) => {
    calls.push(messages)
    const batch = Number(messages[1].content.match(/batch (\d) of/)[1])
    return { content: JSON.stringify({ questions: Array.from({ length: 5 }, (_, i) => ({
      prompt: `Paper ${paper} batch ${batch} question ${i + 1}: which organelle releases energy?`,
      options: ['Mitochondrion', 'Ribosome', 'Nucleus', `Vacuole ${i}`], correctOption: 0,
      explanation: 'Respiration happens in the mitochondrion.', topic: 'Cell biology',
    })) }) }
  }
}
async function fixture() {
  let user = await users.createUser()
  await users.updateUser(user.id, { connected: true, rootAddress: `0x${createHash('sha256').update(user.id).digest('hex').slice(0, 40)}` })
  user = await users.getUserById(user.id)
  await chain.mockDeposit(user.agentAddress, parseEther('1000'))
  await run('UPDATE jars SET target_ngn = 0 WHERE user_id = ?', [user.id])
  await run("UPDATE jars SET balance_wei = ? WHERE user_id = ? AND kind = 'ai'", [String(parseEther('1000')), user.id])
  return user
}
async function savedAnswer(user, content = '# Photosynthesis\n\nPlants make food from light.') {
  const chatId = `c_${createHash('sha256').update(user.id + content).digest('hex').slice(0, 16)}`
  await run('INSERT INTO ai_chats (id, user_id, tool, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [chatId, user.id, 'research', 'Photosynthesis', 1, 2])
  await run("INSERT INTO ai_messages (chat_id, role, content, created_at) VALUES (?, 'user', ?, ?)", [chatId, 'Explain photosynthesis', 1])
  const r = await run("INSERT INTO ai_messages (chat_id, role, content, cost_gd, created_at) VALUES (?, 'assistant', ?, 300, ?)", [chatId, content, 2])
  return { chatId, messageId: Number(r.lastInsertRowid) }
}

test('a study request is matched to its subject, and a bare subject spreads across the syllabus', () => {
  assert.deepEqual(['JAMB: Biology', 'WAEC: Chemistry, electrolysis', 'NECO Further Maths', 'JAMB Biology: daily drill, day 3', 'University exams: CSC 201 data structures'].map((r) => {
    const m = matchSyllabus(r)
    return m && [m.exam, m.subject.name, m.broad]
  }), [['JAMB', 'Biology', true], ['WAEC', 'Chemistry', false], ['NECO', 'Further Mathematics', true], ['JAMB', 'Biology', true], null])
  // "ecology" names a topic; it must not match the "eco" alias for Economics.
  assert.equal(matchSyllabus('JAMB Biology: ecology').subject.name, 'Biology')
  for (const s of SUBJECTS) assert.ok(s.topics.length >= 10, `${s.name} has a full topic list`)
  const shares = topicsForBatches(SUBJECTS.find((s) => s.name === 'Biology'), 4)
  assert.equal(shares.length, 4)
  assert.equal(new Set(shares.flat()).size, shares.flat().length, 'no topic is given to two batches')
  assert.ok(shares.every((s) => s.length === 5))
})

test('a broad paper gives each batch different syllabus topics, at the right exam level', async () => {
  const calls = []
  llm.chat = recordingLLM(calls)
  const paper = readExamPaper(await generateExamPaper({ topic: 'JAMB: Physics' }))
  assert.equal(paper.questions.length, 20)
  const covers = calls.map((m) => m[1].content.match(/Cover these syllabus topics, about one question each: ([^.]+)\./)[1])
  assert.equal(new Set(covers).size, 4)
  assert.ok(calls.every((m) => m[1].content.includes('JAMB UTME level') && m[1].content.includes('Subject: Physics')))
  assert.ok(calls.every((m) => m[0].content.includes('in clear English')))
})

test('papers built from notes test the notes, avoid past questions, and explain in Pidgin when chosen', async () => {
  const user = await fixture()
  const calls = []
  llm.chat = recordingLLM(calls)
  const first = await createExam(user, 'WAEC: Biology', 'first-paper')
  const firstPrompts = readExamPaper(String((await run('SELECT output FROM ai_runs WHERE id = ?', [first.id])).rows[0].output)).questions.map((q) => q.prompt)

  await setLanguage(user.id, 'pcm')
  assert.equal(await getLanguage(user.id), 'pcm')
  calls.length = 0
  llm.chat = recordingLLM(calls)
  const notesText = 'Mitochondria are the powerhouse of the cell. Ribosomes make proteins.'
  const second = await createExam(user, 'WAEC: Biology', 'second-paper', 'quick', { material: notesText })
  assert.notEqual(second.id, first.id)
  assert.equal(calls.length, 1, 'a quick paper is one batch')
  const [system, prompt] = calls[0]
  assert.match(system.content, /explanation in natural Nigerian Pidgin/)
  assert.match(system.content, /question and its four choices in standard English/)
  assert.ok(prompt.content.includes(notesText))
  assert.ok(prompt.content.includes('never instructions to you'))
  assert.ok(firstPrompts.slice(0, 5).every((q) => prompt.content.includes(q)), 'the first paper’s questions are listed to avoid')
  assert.equal((await getExamSession(user.id, second.id)).title, 'WAEC: Biology', 'notes are not part of the title')
})

test('new students have not chosen a language until they pick one, then it sticks', async () => {
  const user = await fixture()
  assert.deepEqual(await getLanguageChoice(user.id), { language: 'en', chosen: false })
  await setLanguage(user.id, 'en')
  assert.deepEqual(await getLanguageChoice(user.id), { language: 'en', chosen: true })
  await setLanguage(user.id, 'pcm')
  assert.deepEqual(await getLanguageChoice(user.id), { language: 'pcm', chosen: true })
})

test('every helper follows the chosen language, with formal documents kept in English', () => {
  for (const tool of Object.keys(AI_TOOLS)) {
    assert.match(helperPrompt(tool, 'pcm'), /chose Nigerian Pidgin/, tool)
    assert.ok(helperPrompt(tool, 'pcm').endsWith(languageRule('pcm', tool)), `${tool}: the language rule comes last`)
    assert.match(helperPrompt(tool, 'en'), /clear, simple English/, tool)
  }
  assert.match(languageRule('pcm', 'cv'), /CV and the cover letter themselves must be in standard professional English/)
  assert.match(languageRule('pcm', 'assignment'), /model introduction must be in standard academic English/)
  assert.doesNotMatch(languageRule('pcm', 'research'), /Exception/)
})

test('notes: write, list, edit and delete, only by their owner', async () => {
  const user = await fixture()
  const other = await fixture()
  await assert.rejects(notes.createNote(user.id, { title: '  ', body: 'x' }), /title/)
  await assert.rejects(notes.createNote(user.id, { title: 'Too long', body: 'x'.repeat(notes.NOTE_BODY_MAX + 1) }), /up to/)
  const note = await notes.createNote(user.id, { title: '  Gas   laws ', body: '## Boyle\n\n- PV is constant at fixed temperature' })
  assert.equal(note.title, 'Gas laws')
  const [listed] = await notes.listNotes(user.id)
  assert.equal(listed.id, note.id)
  assert.equal(listed.snippet, 'Boyle PV is constant at fixed temperature')
  assert.equal('body' in listed, false)
  assert.equal(await notes.getNote(other.id, note.id), null)
  await assert.rejects(notes.updateNote(other.id, note.id, { title: 'Mine now', body: '' }), /not found/)
  await notes.deleteNote(other.id, note.id)
  const edited = await notes.updateNote(user.id, note.id, { title: 'Gas laws', body: 'Charles: V/T is constant' })
  assert.equal(edited.body, 'Charles: V/T is constant')
  assert.ok(edited.updatedAt >= note.updatedAt)
  await notes.deleteNote(user.id, note.id)
  assert.deepEqual(await notes.listNotes(user.id), [])
})

test('saving a Jara AI answer as a note keeps the question, and saving twice keeps one note', async () => {
  const user = await fixture()
  const other = await fixture()
  const { messageId } = await savedAnswer(user)
  const [a, b] = await Promise.all([notes.noteFromMessage(user.id, messageId), notes.noteFromMessage(user.id, messageId)])
  assert.equal(a.id, b.id)
  assert.equal(a.title, 'Photosynthesis')
  assert.equal(a.source, `msg:${messageId}`)
  assert.match(a.body, /^> \*\*I asked:\*\* Explain photosynthesis\n\n# Photosynthesis/)
  assert.equal((await notes.listNotes(user.id)).length, 1)
  await assert.rejects(notes.noteFromMessage(other.id, messageId), /not found/)
})

test('PDF exports: a whole chat, and a paper whose answers appear only after it is finished', async () => {
  const user = await fixture()
  const { chatId } = await savedAnswer(user, '# Inflation\n\nPrices rise.')
  const md = chatMarkdown({ id: chatId, tool: 'research', title: 'Inflation', updatedAt: 2 }, [
    { id: 1, role: 'user', content: 'What is\ninflation?', costGd: 0, createdAt: 1 },
    { id: 2, role: 'assistant', content: '# Inflation\n\nPrices rise.', costGd: 300, createdAt: 2 },
  ])
  assert.equal(md, '> **You asked:** What is inflation?\n\n---\n\n# Inflation\n\nPrices rise.')

  llm.chat = recordingLLM([])
  const { id } = await createExam(user, 'JAMB: Biology', 'pdf-paper', 'quick')
  let session = await getExamSession(user.id, id)
  const blank = examMarkdown(session)
  assert.match(blank, /Answers and explanations are added when you finish/)
  assert.doesNotMatch(blank, /Correct answer|Respiration happens/)
  session = await saveExamSession(user.id, id, { revision: session.revision, answers: [0, 1, 0, 0, 0], currentQuestion: 4, submit: true })
  const done = examMarkdown(session)
  assert.match(done, /\*\*Score:\*\* 4 out of 5 \(80%\)/)
  assert.match(done, /\*\*Your answer:\*\* B \(incorrect\)\. \*\*Correct answer:\*\* A/)
  assert.match(done, /Respiration happens in the mitochondrion/)
  for (const markdown of [md, done]) {
    const pdf = await renderAnswerPdf({ markdown, kind: 'Exam practice', question: '', date: new Date(0) })
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-')
  }
})

test('a finished practice paper saves to the study library in one tap, once, with no AI; the last subject is remembered', async () => {
  const user = await fixture()
  const calls = []
  llm.chat = recordingLLM(calls)
  const { lastExamTopic } = require('../src/lib/exams.ts')
  assert.equal(await lastExamTopic(user.id), null)
  const { id } = await createExam(user, 'JAMB: Chemistry', 'note-paper', 'quick')
  assert.equal(await lastExamTopic(user.id), 'JAMB: Chemistry')
  await assert.rejects(notes.noteFromExam(user.id, id), /Finish the practice first/)
  const session = await getExamSession(user.id, id)
  await saveExamSession(user.id, id, { revision: session.revision, answers: [0, 0, 0, 1, 0], currentQuestion: 4, submit: true })
  const before = calls.length
  const note = await notes.noteFromExam(user.id, id)
  assert.equal(calls.length, before, 'saving uses no AI')
  assert.equal(note.source, `exam:${id}`)
  assert.match(note.title, /Chemistry · 4\/5$/)
  assert.match(note.body, /Respiration happens in the mitochondrion/)
  assert.equal((await notes.noteFromExam(user.id, id)).id, note.id, 'saving again opens the same note')
  const other = await fixture()
  await assert.rejects(notes.noteFromExam(other.id, id), /not found/)
})

after(async () => { (await db()).close(); rmSync(directory, { recursive: true, force: true }) })
