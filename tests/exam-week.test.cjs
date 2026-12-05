/* eslint-disable @typescript-eslint/no-require-imports */
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { createHash } = require('node:crypto')
const directory = mkdtempSync(`${tmpdir()}/jara-examweek-`)
const DAY = 86_400_000
Object.assign(process.env, {
  DATABASE_URL: `file:${directory}/test.db`, CHAIN_MODE: 'mock', TOPUP_PROVIDER: 'mock', GD_NGN_RATE: '1',
  REFERRAL_MILESTONE_FRIENDS: '10', REFERRAL_MILESTONE_NGN: '5000', REFERRAL_CAMPAIGN_BUDGET_GD: '1000000', REFERRAL_DAILY_BUDGET_GD: '1000000',
  EXAM_WEEK_ID: 'test-week', EXAM_WEEK_START_AT: String(Date.now() - 2 * DAY), EXAM_WEEK_END_AT: String(Date.now() + DAY),
})
const { formatEther } = require('viem')
const { db, run } = require('../src/lib/db.ts')
const users = require('../src/lib/users.ts')
const rewards = require('../src/lib/rewards.ts')
const active = require('../src/lib/referral-active.ts')
const week = require('../src/lib/exam-week.ts')
const credit = require('../src/lib/credit.ts')
const { readExamPaper, EXAM_SIZES } = require('../src/lib/exam-paper.ts')

const rootOf = (id) => `0x${createHash('sha256').update(id).digest('hex').slice(0, 40)}`
async function person({ referredBy, verified = true, name = 'Ada Okafor' } = {}) {
  const user = await users.createUser({ name, ...(referredBy ? { referredBy } : {}) })
  if (verified) await users.updateUser(user.id, { connected: true, rootAddress: rootOf(user.id) })
  return users.getUserById(user.id)
}
const selfClaim = (user, at) => run("INSERT INTO activity (user_id, type, jar, amount_wei, status, title, created_at) VALUES (?, 'claim', 'airtime', '117000000000000000000', 'done', 'Claimed G$ 117 UBI from your wallet', ?)", [user.id, at])
const serverClaim = (user, at) => run("INSERT INTO activity (user_id, type, jar, amount_wei, status, title, created_at) VALUES (?, 'claim', 'airtime', '117000000000000000000', 'done', 'Claimed G$ 117 UBI', ?)", [user.id, at])
const purchase = (user) => run("INSERT INTO activity (user_id, type, jar, amount_wei, status, title, created_at) VALUES (?, 'ai', 'ai', '50000000000000000000', 'done', 'Quick practice', ?)", [user.id, Date.now()])
const counted = async (referrer) => Number((await run("SELECT COUNT(*) AS n FROM rewards_paid WHERE user_id = ? AND reward_key LIKE 'referral-id-%'", [referrer.id])).rows[0].n)
const creditGd = async (user) => Number(formatEther(await credit.creditWei(user.id)))

// ---------- referrals count active friends only ----------

test('a verified friend counts only after 3 days of claiming themselves, or a purchase', async () => {
  const referrer = await person()
  const claimer = await person({ referredBy: referrer.id, name: 'Tola Bello' })
  const buyer = await person({ referredBy: referrer.id, name: 'Kemi Ade' })
  await person({ referredBy: referrer.id, name: 'Musa Idris' })

  // Verified, but nobody did anything yet: no reward, and all three show as waiting.
  await rewards.collectRewards(referrer)
  assert.equal(await counted(referrer), 0)
  assert.equal((await active.waitingFriends(referrer.id)).length, 3)

  // Claims Jara made on a schedule don't count; two self-claim days aren't enough; two on one day count once.
  await serverClaim(claimer, Date.now() - 4 * DAY)
  await selfClaim(claimer, Date.now() - 2 * DAY)
  await selfClaim(claimer, Date.now() - DAY)
  await selfClaim(claimer, Date.now() - DAY + 60_000)
  assert.deepEqual(await active.friendActivity(claimer.id), { selfClaimDays: 2, paid: false, active: false })
  await rewards.collectRewards(referrer)
  assert.equal(await counted(referrer), 0)
  assert.deepEqual((await active.waitingFriends(referrer.id)).find((f) => f.name === 'Tola Bello'), { name: 'Tola Bello', selfClaimDays: 2 })

  // A third day makes them active; a purchase makes the other one active at once.
  await selfClaim(claimer, Date.now())
  await purchase(buyer)
  await rewards.collectRewards(referrer)
  assert.equal(await counted(referrer), 2)
  assert.deepEqual((await active.waitingFriends(referrer.id)).map((f) => f.name), ['Musa Idris'])

  // Counted friends stay counted, and nobody is paid twice.
  await rewards.collectRewards(referrer)
  assert.equal(await counted(referrer), 2)
})

test('friends counted before the rule stay counted', async () => {
  const referrer = await person()
  const old = await person({ referredBy: referrer.id })
  await run('INSERT INTO referral_identities (root_address, referrer_id, referred_user_id, created_at) VALUES (?, ?, ?, ?)', [rootOf(old.id), referrer.id, old.id, Date.now() - 10 * DAY])
  assert.equal((await active.waitingFriends(referrer.id)).length, 0)
  const rows = Number((await run('SELECT COUNT(*) AS n FROM referral_identities WHERE referrer_id = ?', [referrer.id])).rows[0].n)
  assert.equal(rows, 1)
})

// ---------- quick papers ----------

function paperOf(n) {
  return JSON.stringify({ kind: 'exam-practice', version: 1, title: 'JAMB Biology', questions: Array.from({ length: n }, (_, i) => ({ prompt: `Question ${i}?`, options: [`a${i}`, `b${i}`, `c${i}`, `d${i}`], correctOption: i % 4, explanation: 'Because.', topic: 'Cells' })) })
}

test('a quick paper has 5 questions at the same price per question as a full one', () => {
  assert.equal(EXAM_SIZES.quick.questions, 5)
  assert.equal(EXAM_SIZES.quick.priceGd / EXAM_SIZES.quick.questions, EXAM_SIZES.full.priceGd / EXAM_SIZES.full.questions)
  assert.equal(readExamPaper(paperOf(5)).questions.length, 5)
  assert.equal(readExamPaper(paperOf(20)).questions.length, 20)
  assert.equal(readExamPaper(paperOf(7)), null)
})

test('new G$ is split in half between the airtime and AI jars, so a first claim covers a quick paper', async () => {
  const chain = require('../src/lib/chain.ts')
  const jars = require('../src/lib/jars.ts')
  const { parseEther } = require('viem')
  const s = await person()
  await chain.mockDeposit(s.agentAddress, parseEther('117'))
  await jars.syncJars(s)
  const by = Object.fromEntries((await jars.getJars(s.id)).map((j) => [j.kind, Number(formatEther(j.balanceWei))]))
  assert.equal(by.ai, 58.5)
  assert.equal(by.airtime, 58.5)
  assert.ok(by.ai >= EXAM_SIZES.quick.priceGd)
})

// ---------- Exam Week ----------

async function paper(user, costGd, createdAt = Date.now()) {
  const r = await run("INSERT INTO ai_runs (user_id, tool, input, output, cost_gd, demo, created_at) VALUES (?, 'exam', 'JAMB: Biology', ?, ?, 0, ?)", [user.id, paperOf(5), costGd, createdAt])
  return Number(r.lastInsertRowid)
}

test('squads: create, join by code, one squad each, five people at most', async () => {
  const owner = await person({ name: 'Zainab Yusuf' })
  const code = await week.createSquad(owner, '  UNILAG   Medics ')
  assert.match(code, /^[A-Z2-9]{6}$/)
  await assert.rejects(week.createSquad(owner, 'Another'), /already in a squad/)
  const mates = []
  for (let i = 0; i < 4; i++) { const m = await person({ name: `Mate ${i}` }); await week.joinSquad(m, code.toLowerCase()); mates.push(m) }
  await week.joinSquad(mates[0], code) // joining your own squad again is fine
  await assert.rejects(week.joinSquad(await person(), code), /full/)
  await assert.rejects(week.joinSquad(await person(), 'NOPE12'), /No squad/)
  const state = await week.examWeekState(owner)
  assert.equal(state.me.squad.name, 'UNILAG Medics')
  assert.equal(state.me.squad.members.length, 5)
  assert.ok(!JSON.stringify(state).includes(rootOf(owner.id)), 'never shows wallets')
  // Leaving keeps your points; the last one out removes the squad.
  await week.leaveSquad(mates[3])
  assert.equal((await week.examWeekState(owner)).me.squad.members.length, 4)
})

test('scoring: first finish only, points per correct answer, a day bonus, and cashback as Jara credit', async () => {
  const s = await person({ name: 'Ifeanyi Obi' })
  const pass = await paper(s, 50)
  assert.deepEqual(await week.recordExamResult(s.id, pass, 4, 5), { points: 40, cashbackGd: 25 })
  // A retake of the same paper changes nothing.
  assert.deepEqual(await week.recordExamResult(s.id, pass, 5, 5), { points: 40, cashbackGd: 25 })
  const perfect = await paper(s, 200)
  assert.deepEqual(await week.recordExamResult(s.id, perfect, 5, 5), { points: 50, cashbackGd: 200 })
  const low = await paper(s, 50)
  assert.deepEqual(await week.recordExamResult(s.id, low, 3, 5), { points: 30, cashbackGd: 0 })
  assert.equal(await creditGd(s), 225)
  // Bought before the week started: doesn't count.
  assert.equal(await week.recordExamResult(s.id, await paper(s, 50, Date.now() - 3 * DAY), 5, 5), null)
  const me = (await week.examWeekState(s)).me
  assert.equal(me.points, 40 + 50 + 30 + week.DAY_BONUS)
  assert.equal(me.cashbackGd, 225)
  assert.deepEqual(await week.examResultFor(perfect), { points: 50, cashbackGd: 200 })
})

test('cashback is limited per day', async () => {
  const s = await person()
  for (let i = 0; i < week.CASHBACKS_PER_DAY; i++) assert.equal((await week.recordExamResult(s.id, await paper(s, 50), 5, 5)).cashbackGd, 50)
  assert.deepEqual(await week.recordExamResult(s.id, await paper(s, 50), 5, 5), { points: 50, cashbackGd: 0 })
})

test('the leaderboard needs 3 verified members, and the top squads are paid once when the week ends', async () => {
  const a = await person({ name: 'Amaka One' })
  const code = await week.createSquad(a, 'Squad Verified')
  const b = await person({ name: 'Bola Two' }), c = await person({ name: 'Chidi Three' }), u = await person({ verified: false, name: 'Unverified Four' })
  for (const m of [b, u]) await week.joinSquad(m, code)
  await week.recordExamResult(a.id, await paper(a, 50), 5, 5)
  // Two verified: not on the board yet.
  assert.ok(!(await week.examWeekState(a)).leaderboard.some((s) => s.name === 'Squad Verified'))
  // A second Jara account on Amaka's wallet doesn't count as another verified member.
  const twin = await person({ verified: false, name: 'Amaka Twin' })
  await users.updateUser(twin.id, { connected: true, rootAddress: rootOf(a.id) })
  await week.joinSquad(twin, code)
  assert.ok(!(await week.examWeekState(a)).leaderboard.some((s) => s.name === 'Squad Verified'))
  await week.joinSquad(c, code)
  const live = await week.examWeekState(a)
  const row = live.leaderboard.find((s) => s.name === 'Squad Verified')
  assert.ok(row && row.mine && row.prizeGd > 0)

  // Not paid while the week is running.
  assert.equal(await week.finalizeExamWeek(), 0)
  const before = await creditGd(b)
  const ended = Date.parse(new Date(Number(process.env.EXAM_WEEK_END_AT) + 1000).toISOString())
  const paid = await week.finalizeExamWeek(ended)
  // The three verified identities are paid; the unverified account and a second account on Amaka's
  // wallet get nothing.
  assert.equal(paid, 3)
  assert.equal(await creditGd(b) - before, week.PRIZES_GD[row.rank - 1])
  assert.equal(await creditGd(u), 0)
  assert.equal(await creditGd(twin), 0)
  assert.equal(await week.finalizeExamWeek(ended), 0, 'never pays twice')
})

after(async () => { ;(await db()).close(); rmSync(directory, { recursive: true, force: true }) })
