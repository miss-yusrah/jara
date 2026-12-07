/* eslint-disable @typescript-eslint/no-require-imports */
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { createHash } = require('node:crypto')
const directory = mkdtempSync(`${tmpdir()}/jara-examweekly-`)
Object.assign(process.env, { DATABASE_URL: `file:${directory}/test.db`, CHAIN_MODE: 'mock', TOPUP_PROVIDER: 'mock', APP_URL: 'https://usejara.xyz' })
delete process.env.EXAM_WEEK_START_AT; delete process.env.EXAM_WEEK_END_AT; delete process.env.EXAM_WEEK_ID
const { formatEther } = require('viem')
const { db, run } = require('../src/lib/db.ts')
const users = require('../src/lib/users.ts')
const week = require('../src/lib/exam-week.ts')
const reminders = require('../src/lib/exam-week-reminders.ts')
const credit = require('../src/lib/credit.ts')

const at = (iso) => Date.parse(iso)
const W1 = at('2026-12-07T12:00:00+01:00') // Monday of week 1
const W2_SAT = at('2026-12-12T10:30:00+01:00') // Saturday morning, week 2
let chat = 1000
async function person(name, { telegram = true } = {}) {
  const u = await users.createUser({ name })
  await users.updateUser(u.id, { connected: true, rootAddress: `0x${createHash('sha256').update(u.id).digest('hex').slice(0, 40)}` })
  if (telegram) await run('UPDATE users SET tg_chat_id = ? WHERE id = ?', [String(++chat), u.id])
  return users.getUserById(u.id)
}
async function finish(user, score, when) {
  const r = await run("INSERT INTO ai_runs (user_id, tool, input, output, cost_gd, demo, created_at) VALUES (?, 'exam', 'JAMB: Biology', '{}', 50, 0, ?)", [user.id, when])
  return week.recordExamResult(user.id, Number(r.lastInsertRowid), score, 5, when)
}

test('Exam Week repeats every Saturday, Lagos time', () => {
  assert.deepEqual(week.examWeekConfig(at('2026-12-04T20:00:00+01:00')), { eventId: 'exam-week-1', number: 1, startAt: at('2026-12-05T00:00:00+01:00'), endAt: at('2026-12-12T00:00:00+01:00'), repeats: true })
  assert.equal(week.examWeekPhase(at('2026-12-04T20:00:00+01:00')), 'soon')
  assert.equal(week.examWeekPhase(W1), 'live')
  assert.equal(week.examWeekConfig(at('2026-12-11T23:59:00+01:00')).number, 1)
  assert.equal(week.examWeekConfig(at('2026-12-12T00:00:00+01:00')).eventId, 'exam-week-2')
  assert.equal(week.examWeekConfig(at('2026-12-19T00:00:00+01:00')).number, 3)
  assert.equal(week.previousExamWeek(W1), null)
  assert.equal(week.previousExamWeek(W2_SAT).eventId, 'exam-week-1')
})

test('squads carry into the next week with the same code, points from zero, and last week is paid once', async () => {
  const [a, b, c] = [await person('Amaka A'), await person('Bola B'), await person('Chidi C')]
  // Week 1: a squad is formed and practises (inserted at week-1 times; createSquad uses the clock).
  const sq = 'w1-squad'
  await run("INSERT INTO exam_squads (id, event_id, code, name, created_by, created_at) VALUES (?, 'exam-week-1', 'ABC234', 'UNILAG Medics', ?, ?)", [sq, a.id, W1])
  for (const m of [a, b, c]) await run("INSERT INTO exam_squad_members (event_id, user_id, squad_id, joined_at) VALUES ('exam-week-1', ?, ?, ?)", [m.id, sq, W1])
  assert.deepEqual(await finish(a, 5, W1), { points: 50, cashbackGd: 50 })

  const before = Number(formatEther(await credit.creditWei(b.id)))
  const s = await week.examWeekState(a, W2_SAT)
  assert.equal(s.week, 2)
  assert.equal(s.me.squad.code, 'ABC234')
  assert.equal(s.me.squad.members.length, 3)
  assert.equal(s.me.squad.points, 0)
  assert.deepEqual(s.lastWeek.winners.map((w) => w.name), ['UNILAG Medics'])
  assert.deepEqual(s.lastWeek.mine, { rank: 1, points: 70, prizeGd: 1000 })
  assert.equal(Number(formatEther(await credit.creditWei(b.id))) - before, 1000)
  // Again: no second squad, no second prize.
  await week.examWeekState(b, W2_SAT + 60_000)
  assert.equal(Number((await run("SELECT COUNT(*) AS n FROM exam_squads WHERE event_id = 'exam-week-2'")).rows[0].n), 1)
  assert.equal(Number(formatEther(await credit.creditWei(b.id))) - before, 1000)
  // A paper bought in week 2 scores for week 2.
  assert.deepEqual(await finish(b, 4, W2_SAT + 3_600_000), { points: 40, cashbackGd: 25 })
  assert.equal((await week.examWeekState(b, W2_SAT + 3_700_000)).me.squad.points, 40 + week.DAY_BONUS)
})

test('reminders: start of week, midweek and last day, once each per person', async () => {
  assert.equal(reminders.reminderDue(at('2026-12-12T09:00:00+01:00')), null)
  assert.equal(reminders.reminderDue(W2_SAT), 'start')
  assert.equal(reminders.reminderDue(at('2026-12-15T19:00:00+01:00')), null) // Tuesday
  assert.equal(reminders.reminderDue(at('2026-12-16T18:30:00+01:00')), 'midweek')
  assert.equal(reminders.reminderDue(at('2026-12-18T20:00:00+01:00')), 'lastday')

  await person('No Telegram', { telegram: false })
  const sent = []
  const send = async (chatId, text, button) => { sent.push({ chatId, text, button }) }
  const n = await reminders.sendExamWeekReminders(W2_SAT, send)
  assert.equal(n, 3) // the three squad members with Telegram; not the one without
  assert.equal(sent[0].button.url, 'https://usejara.xyz/app/exam')
  assert.match(sent[0].text, /Exam Week 2 has started/)
  assert.match(sent[0].text, /finished #1 last week\. G\$ 1,000/)
  assert.match(sent[0].text, /UNILAG Medics is back/)
  assert.equal(await reminders.sendExamWeekReminders(W2_SAT + 60_000, send), 0, 'never twice')

  sent.length = 0
  await reminders.sendExamWeekReminders(at('2026-12-16T18:30:00+01:00'), send)
  assert.match(sent[0].text, /Halfway through Exam Week 2\. UNILAG Medics is #1 with 60 points\./)
  assert.match(sent[0].text, /2 of your squad haven’t practised this week/)

  sent.length = 0
  await reminders.sendExamWeekReminders(at('2026-12-18T20:00:00+01:00'), send)
  assert.match(sent[0].text, /Last day of Exam Week 2!\nUNILAG Medics is #1!/)
})

test('someone not in a squad is invited to start one', async () => {
  const s = await week.examWeekState(await person('Solo S'), at('2026-12-19T10:30:00+01:00'))
  assert.match(reminders.reminderText('start', s), /Exam Week 3 has started!\nLast week, UNILAG Medics came first\.\nStart a study squad/)
})

after(async () => { ;(await db()).close(); rmSync(directory, { recursive: true, force: true }) })
