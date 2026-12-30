/* eslint-disable @typescript-eslint/no-require-imports */
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const directory = mkdtempSync(`${tmpdir()}/jara-metrics-`)
Object.assign(process.env, { DATABASE_URL: `file:${directory}/test.db`, CHAIN_MODE: 'mock', TOPUP_PROVIDER: 'mock', GD_NGN_RATE: '1' })
const { db, run } = require('../src/lib/db.ts')
const users = require('../src/lib/users.ts')
const { publicMetrics } = require('../src/lib/metrics.ts')

const WEI = (gd) => (BigInt(gd) * 10n ** 18n).toString()
const act = (u, type, extra = {}) => run(
  'INSERT INTO activity (user_id, type, jar, amount_wei, amount_ngn, status, title, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  [u.id, type, extra.jar ?? null, extra.wei ?? null, extra.ngn ?? null, extra.status ?? 'done', 't', extra.at ?? Date.now()],
)

test('public metrics count completed activity only, by kind, and never expose people', async () => {
  const a = await users.createUser()
  const b = await users.createUser()
  await users.updateUser(a.id, { connected: true })
  await act(a, 'claim', { wei: WEI(100) })
  await act(a, 'claim', { wei: WEI(50), at: Date.now() - 10 * 86_400_000 })
  await act(b, 'claim', { wei: WEI(30) })
  await act(b, 'claim', { wei: '0' }) // nothing claimed: not a claim
  await act(a, 'pay', { jar: 'airtime', wei: WEI(200), ngn: 300 })
  await act(a, 'pay', { jar: 'data', wei: WEI(400), ngn: 600 })
  await act(b, 'pay', { jar: 'data', wei: WEI(999), ngn: 999, status: 'failed' })
  await act(a, 'cashout', { ngn: 3200 })
  await act(b, 'cashout', { ngn: 1000, status: 'failed' })
  await act(b, 'topup', { ngn: 5000 })

  const m = await publicMetrics()
  assert.deepEqual(m.users, { total: 2, goodDollar: 1, viaPartners: 0, newThisWeek: 2, firstClaimThisWeek: 1, firstAirtimeThisWeek: 1 })
  assert.deepEqual(m.claims, { count: 3, gd: 180, people: 2, thisWeek: 2 })
  assert.deepEqual(m.airtime, { count: 1, gd: 200, ngn: 300, people: 1 })
  assert.deepEqual(m.data, { count: 1, gd: 400, ngn: 600, people: 1 })
  assert.deepEqual(m.cashouts, { count: 1, ngn: 3200, people: 1 })
  assert.deepEqual(m.topups, { count: 1, ngn: 5000, people: 1 })
  // Exam practice: no papers yet, and no average score to show.
  assert.deepEqual(m.exams, { papers: 0, students: 0, thisWeek: 0, finished: 0, finishedBy: 0, averagePct: null })
  assert.deepEqual(m.library, { notes: 0, savedAnswers: 0, students: 0, pidgin: 0 })
  // Circulation: completed G$ movements only (claims 180 + bills 600); cash outs and failed or zero rows don't count.
  assert.equal(m.circulation.gd, 780)
  assert.equal(m.circulation.movements, 5)
  assert.deepEqual(m.circulation.byKind.claim, { count: 3, gd: 180 })
  assert.deepEqual(m.circulation.byKind.pay, { count: 2, gd: 600 })
  assert.deepEqual(m.circulation.byKind.reward, { count: 0, gd: 0 })
  assert.equal(m.daily.length, 30)
  assert.equal(m.daily.reduce((s, d) => s + d.claims, 0), 3)
  assert.equal(m.daily.at(-1).claims, 2)
  assert.equal(m.daily.at(-1).claimedGd, 130)
  assert.equal(m.daily.reduce((s, d) => s + d.signups, 0), 2)
  const text = JSON.stringify(m)
  assert.ok(!text.includes(a.id) && !text.includes(b.id))
})

after(async () => { ;(await db()).close(); rmSync(directory, { recursive: true, force: true }) })
