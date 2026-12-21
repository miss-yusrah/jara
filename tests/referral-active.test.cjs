/* eslint-disable @typescript-eslint/no-require-imports */
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const directory = mkdtempSync(`${tmpdir()}/jara-refactive-`)
Object.assign(process.env, { DATABASE_URL: `file:${directory}/test.db`, CHAIN_MODE: 'mock', TOPUP_PROVIDER: 'mock', GD_NGN_RATE: '1' })
const { db, run } = require('../src/lib/db.ts')
const users = require('../src/lib/users.ts')
const { friendActivity } = require('../src/lib/referral-active.ts')

const WEI = '100000000000000000000'
async function purchase(userId, id, payment) {
  await run("INSERT INTO activity (user_id, type, jar, amount_wei, status, title, operation_id, created_at) VALUES (?, 'pay', 'airtime', ?, 'done', 'Airtime', ?, ?)", [userId, WEI, id, Date.now()])
  if (payment) await run("INSERT INTO payments (id, user_id, jar, amount_wei, source, refund_address, status, credit_wei, created_at) VALUES (?, ?, 'airtime', ?, ?, '', 'paid', ?, ?)", [id, userId, WEI, payment.source, payment.credit, Date.now()])
}
async function selfClaim(userId, daysAgo) {
  await run("INSERT INTO activity (user_id, type, jar, amount_wei, status, title, created_at) VALUES (?, 'claim', NULL, '1000', 'done', 'Claimed G$ 1 UBI from your wallet', ?)", [userId, Date.now() - daysAgo * 86_400_000])
}

test('a new friend is not active before they buy anything', async () => {
  const u = await users.createUser()
  assert.deepEqual(await friendActivity(u.id), { paid: false, active: false })
})

test('the free ₦100 welcome airtime, paid in full by Jara credit, makes a friend active', async () => {
  const u = await users.createUser()
  await purchase(u.id, 'gift', { source: 'credit', credit: WEI })
  assert.deepEqual(await friendActivity(u.id), { paid: true, active: true })
})

test('a purchase their own G$ paid (all or part) counts too', async () => {
  const own = await users.createUser()
  await purchase(own.id, 'own', { source: 'jar', credit: '0' })
  assert.equal((await friendActivity(own.id)).active, true)
  const part = await users.createUser()
  await purchase(part.id, 'part', { source: 'jar', credit: '40000000000000000000' })
  assert.equal((await friendActivity(part.id)).active, true)
})

test('claiming G$ alone no longer makes a friend active', async () => {
  const u = await users.createUser()
  await selfClaim(u.id, 0); await selfClaim(u.id, 1); await selfClaim(u.id, 2)
  assert.equal((await friendActivity(u.id)).active, false)
})

after(async () => { ;(await db()).close(); rmSync(directory, { recursive: true, force: true }) })
