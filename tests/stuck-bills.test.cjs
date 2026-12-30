/* eslint-disable @typescript-eslint/no-require-imports */
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { parseEther } = require('viem')
const directory = mkdtempSync(path.join(tmpdir(), 'jara-stuck-'))
Object.assign(process.env, { DATABASE_URL: `file:${directory}/test.db`, CHAIN_MODE: 'mock', TOPUP_PROVIDER: 'mock', DEMO_BILLS: 'true', GD_NGN_RATE: '1', PRICE_SPREAD_BPS: '0', TREASURY_PRIVATE_KEY: `0x${'1'.repeat(64)}` })
const { db, run } = require('../src/lib/db.ts')
const users = require('../src/lib/users.ts')
const chain = require('../src/lib/chain.ts')
chain.balanceBlock = async () => undefined
const jars = require('../src/lib/jars.ts')
const bills = require('../src/lib/bills.ts')
const { getProviderByName } = require('../src/lib/providers/index.ts')
const amount = (n) => parseEther(String(n))
const provider = getProviderByName('mock')

async function fixture() {
  let user = await users.createUser()
  await users.updateUser(user.id, { connected: true, rootAddress: `0x${createHash('sha256').update(user.id).digest('hex').slice(0, 40)}` })
  user = await users.getUserById(user.id)
  await chain.mockDeposit(user.agentAddress, amount(1000))
  await run('UPDATE jars SET target_ngn = 0 WHERE user_id = ?', [user.id])
  await run("UPDATE jars SET balance_wei = ? WHERE user_id = ? AND kind = 'airtime'", [String(amount(1000)), user.id])
  return user
}
const airtime = async (user) => (await jars.getJars(user.id)).find((j) => j.kind === 'airtime').balanceWei

/** A purchase the provider turns away with an error (low FalconPay balance): it never records it. */
async function stuckBill(user, id) {
  const prepared = await bills.prepareBill(user, { kind: 'airtime', amountNgn: 100, network: 'mtn', phone: '08031234567', id })
  const original = provider.buyAirtime
  provider.buyAirtime = async () => { throw new Error('Insufficient wallet balance') }
  try { assert.equal((await bills.payBill(user, prepared.action)).pending, true) } finally { provider.buyAirtime = original }
  const row = (await run("SELECT id FROM activity WHERE user_id = ? AND type = 'pay'", [user.id])).rows[0]
  return { action: prepared.action, activityId: Number(row.id) }
}
const status = async (id) => (await run('SELECT status FROM activity WHERE id = ?', [id])).rows[0].status
const age = (id) => run('UPDATE activity SET created_at = ? WHERE id = ?', [Date.now() - 20 * 60_000, id])

test('a turned-away purchase stays processing on its own: no resend, no refund', async () => {
  const user = await fixture()
  const { action, activityId } = await stuckBill(user, 'stuck-alone')
  await bills.payBill(user, action)
  await bills.settlePendingBills()
  assert.equal(await status(activityId), 'pending')
  assert.equal(await chain.gdBalance(user.agentAddress), amount(900))
  const listed = (await bills.listProcessingBills()).find((b) => b.activityId === activityId)
  assert.equal(listed.liveState, 'not_found')
  assert.equal(listed.resolvable, false, 'too new to resolve')
  assert.deepEqual(await bills.resolveStuckBill(activityId, 'refund'), { ok: false, message: 'Give the provider at least 10 minutes before resolving a bill.' })
})

test('resend buys it once under the same reference and completes it', async () => {
  const user = await fixture()
  const { activityId } = await stuckBill(user, 'stuck-resend')
  await age(activityId)
  assert.equal((await bills.listProcessingBills()).find((b) => b.activityId === activityId).resolvable, true)
  const sent = []
  const original = provider.buyAirtime
  provider.buyAirtime = async (args) => { sent.push(args.reference); return original.call(provider, args) }
  try {
    const result = await bills.resolveStuckBill(activityId, 'resend')
    assert.equal(result.ok, true, result.message)
    await bills.resolveStuckBill(activityId, 'resend') // a second click does nothing more
  } finally { provider.buyAirtime = original }
  assert.equal(sent.length, 1)
  assert.equal(await status(activityId), 'done')
  assert.equal(await chain.gdBalance(user.agentAddress), amount(900))
  assert.equal(Number((await run('SELECT COUNT(*) AS n FROM bill_notices WHERE activity_id = ?', [activityId])).rows[0].n), 1)
})

test('refund returns the G$ once and tells the person', async () => {
  const user = await fixture()
  const { activityId } = await stuckBill(user, 'stuck-refund')
  await age(activityId)
  const result = await bills.resolveStuckBill(activityId, 'refund')
  assert.equal(result.ok, false) // a refunded bill is not a successful purchase
  assert.match(result.message, /declined/)
  assert.equal(await status(activityId), 'failed')
  assert.equal(await chain.gdBalance(user.agentAddress), amount(1000))
  assert.equal(await airtime(user), amount(1000))
  assert.equal((await bills.resolveStuckBill(activityId, 'refund')).message, 'This bill is failed; nothing to resolve.')
  assert.equal(Number((await run("SELECT COUNT(*) AS n FROM activity WHERE user_id = ? AND type = 'refund'", [user.id])).rows[0].n), 1)
  assert.equal(Number((await run('SELECT COUNT(*) AS n FROM bill_notices WHERE activity_id = ?', [activityId])).rows[0].n), 1)
})

test('a bill the provider still reports pending needs force; a final answer settles instead', async () => {
  const user = await fixture()
  const { activityId } = await stuckBill(user, 'stuck-pending')
  await age(activityId)
  const original = provider.getStatus
  provider.getStatus = async (reference) => ({ state: 'pending', reference })
  try {
    assert.match((await bills.resolveStuckBill(activityId, 'refund')).message, /still reports this as pending/)
    assert.equal(await status(activityId), 'pending')
  } finally { provider.getStatus = original }
  // The provider now says it was delivered: asking for a refund settles it as paid, never refunds.
  provider.getStatus = async (reference) => ({ state: 'success', reference })
  try { assert.equal((await bills.resolveStuckBill(activityId, 'refund', true)).ok, true) } finally { provider.getStatus = original }
  assert.equal(await status(activityId), 'done')
  assert.equal(await chain.gdBalance(user.agentAddress), amount(900))
})

const LOW = 'Insufficient balance. Required: 98.5, Spendable: 20'

test('a purchase refused for a low provider balance is refunded at once', async () => {
  const user = await fixture()
  const prepared = await bills.prepareBill(user, { kind: 'airtime', amountNgn: 100, network: 'mtn', phone: '08031234567', id: 'refused' })
  const original = provider.buyAirtime
  provider.buyAirtime = async ({ reference }) => ({ state: 'failed', reference, message: LOW, refused: true })
  let result
  try { result = await bills.payBill(user, prepared.action) } finally { provider.buyAirtime = original }
  assert.equal(result.ok, false)
  assert.ok(!result.pending)
  await bills.payBill(user, prepared.action)
  assert.equal(await chain.gdBalance(user.agentAddress), amount(1000), 'refunded once')
})

test('an unconfirmed refusal keeps its reason, and is refunded once the provider has no record of it', async () => {
  const user = await fixture()
  const prepared = await bills.prepareBill(user, { kind: 'airtime', amountNgn: 100, network: 'mtn', phone: '08031234567', id: 'refused-later' })
  const { buyAirtime, getStatus } = provider
  provider.buyAirtime = async ({ reference }) => ({ state: 'pending', reference, message: LOW, refused: true })
  provider.getStatus = async (reference) => ({ state: 'pending', reference, message: 'lookup' })
  try {
    assert.equal((await bills.payBill(user, prepared.action)).pending, true)
    assert.equal((await bills.payBill(user, prepared.action)).pending, true)
    const saved = JSON.parse((await run('SELECT data FROM money_requests WHERE user_id = ?', [user.id])).rows[0].data)
    assert.equal(saved.outcome.message, LOW)
    assert.equal(await chain.gdBalance(user.agentAddress), amount(900))
    provider.getStatus = async (reference) => ({ state: 'not_found', reference })
    assert.equal((await bills.payBill(user, prepared.action)).ok, false)
  } finally { Object.assign(provider, { buyAirtime, getStatus }) }
  assert.equal(await chain.gdBalance(user.agentAddress), amount(1000))
})

test('the operator is told once, and again only if the message did not arrive or hours have passed', async () => {
  const { alertProviderRefusal } = require('../src/lib/provider-refusal.ts')
  const refused = { state: 'failed', reference: 'JARA-secret-ref', message: LOW, refused: true }
  const originalFetch = global.fetch
  const sent = []
  let ok = false
  global.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return Response.json(ok ? { ok, result: { message_id: 1 } } : { ok, description: 'down' }) }
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: 'test', OPS_TELEGRAM_CHAT_ID: '12345' })
  try {
    await run('DELETE FROM app_flags WHERE name = ?', ['provider-refusal-alert'])
    await alertProviderRefusal('falconpay', { state: 'failed', reference: 'x', message: 'Wrong number' })
    assert.equal(sent.length, 0, 'an ordinary decline is not an alert')
    await alertProviderRefusal('falconpay', refused)
    ok = true
    await alertProviderRefusal('falconpay', refused)
    assert.equal(sent.length, 2, 'retried because the first did not arrive')
    await Promise.all([1, 2, 3].map(() => alertProviderRefusal('falconpay', refused)))
    assert.equal(sent.length, 2)
    assert.equal(sent[1].chat_id, '12345')
    assert.match(sent[1].text, /Insufficient balance/)
    assert.doesNotMatch(sent[1].text, /JARA-secret-ref/)
    await run('UPDATE app_flags SET at = ? WHERE name = ?', [Date.now() - 7 * 3_600_000, 'provider-refusal-alert'])
    await alertProviderRefusal('falconpay', refused)
    assert.equal(sent.length, 3)
  } finally {
    global.fetch = originalFetch
    delete process.env.TELEGRAM_BOT_TOKEN
    delete process.env.OPS_TELEGRAM_CHAT_ID
  }
})

after(async () => { ;(await db()).close(); rmSync(directory, { recursive: true, force: true }) })
