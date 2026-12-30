/* eslint-disable @typescript-eslint/no-require-imports */
const { test, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { createHash } = require('node:crypto')
const directory = mkdtempSync(`${tmpdir()}/jara-expired-`)
Object.assign(process.env, { DATABASE_URL: `file:${directory}/test.db`, CHAIN_MODE: 'celo', WALLET_ENCRYPTION_KEY: 'a'.repeat(64), TOPUP_PROVIDER: 'falconpay', FALCONPAY_API_KEY: 'sk_live_fake', GD_NGN_RATE: '1', PRICE_SPREAD_BPS: '0', TREASURY_PRIVATE_KEY: `0x${'1'.repeat(64)}` })
const { db, run } = require('../src/lib/db.ts')
const users = require('../src/lib/users.ts')
const chain = require('../src/lib/chain.ts')
const jars = require('../src/lib/jars.ts')
const jobs = require('../src/lib/agent/jobs.ts')
const { runAgentForAll } = require('../src/lib/agent/routine.ts')
const { runAutoPayForAll } = require('../src/lib/auto-pay.ts')

const DAY = 86_400_000
const NOON = Date.parse('2027-01-10T11:00:00Z') // midday in Lagos
const realNow = Date.now
const real = { warn: console.warn, error: console.error }
let now, expiresAt, logged

beforeEach(async () => {
  now = NOON
  Date.now = () => now
  chain.whitelistedRoot = async (address) => (expiresAt > now ? address : null)
  chain.verificationExpiresAt = async () => expiresAt
  logged = []
  console.warn = console.error = (...a) => logged.push(a.join(' '))
  await run('UPDATE users SET connected = 0')
})
after(() => { Date.now = realNow; Object.assign(console, real); db().close?.(); rmSync(directory, { recursive: true, force: true }) })

async function person() {
  const user = await users.createUser()
  const root = `0x${createHash('sha256').update(user.id).digest('hex').slice(0, 40)}`
  await users.updateUser(user.id, { connected: true, rootAddress: root })
  return users.getUserById(user.id)
}
const sweep = async () => {
  const sent = []
  const results = await runAgentForAll(async (user, text) => { sent.push([user.id, text]) })
  return { sent, results }
}

test('an expired face check is told at once, every three days, three times at most', async () => {
  const user = await person()
  expiresAt = NOON - DAY
  // A recent "expires soon" warning must not hold back the first "expired" message.
  await jobs.saveJobs(user.id, { verifyWarnedAt: NOON - 2 * DAY })
  const { sent, results } = await sweep()
  assert.equal(sent.length, 1)
  assert.match(sent[0][1], /has expired/)
  assert.equal(results[0].ok, false)
  assert.equal((await run('SELECT COUNT(*) AS n FROM messages WHERE user_id = ?', [user.id])).rows[0].n, 1)

  now += 4 * 3_600_000
  assert.equal((await sweep()).sent.length, 0)
  const counts = []
  for (let i = 1; i <= 5; i++) { now = NOON + i * 3 * DAY; counts.push((await sweep()).sent.length) }
  assert.deepEqual(counts, [1, 1, 0, 0, 0])
})

test('nobody is messaged at night, and one failed delivery does not stop the others', async () => {
  await person()
  await person()
  expiresAt = NOON - DAY
  now = Date.parse('2027-01-10T01:00:00Z')
  assert.equal((await sweep()).sent.length, 0)
  now = NOON
  let tried = 0
  const results = await runAgentForAll(async () => { tried++; throw new Error('Telegram is down') })
  assert.equal(tried, 2)
  assert.equal(results.length, 2)
})

test('a changed wallet link with a valid face check sends no expired message', async () => {
  await person()
  expiresAt = NOON + 100 * DAY
  chain.whitelistedRoot = async () => null
  assert.equal((await sweep()).sent.length, 0)
})

test('renewing is noticed within a minute and starts the count again', async () => {
  const user = await person()
  expiresAt = NOON - DAY
  await sweep()
  assert.equal((await jobs.getJobs(user.id)).verifyExpiredSent, 1)
  expiresAt = NOON + 180 * DAY
  now += 61_000
  assert.equal(await jobs.verificationReminder(user, await jobs.getJobs(user.id)), null)
  const after = await jobs.getJobs(user.id)
  assert.equal(after.verifyExpiredSent, 0)
  assert.equal(after.verifyWarnedAt, null)
})

test('auto-pay marks an expired account paused and logs it once a day', async () => {
  const user = await person()
  await jars.updateJar(user.id, 'airtime', { targetNgn: 100, autoPay: true, everyDays: null, details: { phone: '08031234567', network: 'mtn' } })
  expiresAt = NOON - DAY
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(await runAutoPayForAll(), [{ userId: user.id, status: 'paused' }])
    now += 60_000
  }
  assert.equal(logged.filter((l) => l.includes('[auto-pay]')).length, 1)
  now += DAY
  await runAutoPayForAll()
  assert.equal(logged.filter((l) => l.includes('[auto-pay]')).length, 2)
})
