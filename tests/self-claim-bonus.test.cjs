/* eslint-disable @typescript-eslint/no-require-imports */
const { test, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { parseEther } = require('viem')
const directory = mkdtempSync(path.join(tmpdir(), 'jara-self-claim-bonus-'))
Object.assign(process.env, { DATABASE_URL: `file:${directory}/test.db`, CHAIN_MODE: 'celo', TOPUP_PROVIDER: 'mock', GD_NGN_RATE: '1', TREASURY_PRIVATE_KEY: `0x${'1'.repeat(64)}`, DAILY_CLAIM_CONTRACT: '0x00000000000000000000000000000000000Da11C', SELF_CLAIM_WINDOW_HOURS: '12', WALLET_ENCRYPTION_KEY: 'ab'.repeat(32),
  // The airtime campaign lengthens the window while it runs (tested in airtime-campaign.test.cjs).
  AIRTIME_CAMPAIGN_START_AT: '0', AIRTIME_CAMPAIGN_END_AT: '1' })
const { db, run } = require('../src/lib/db.ts')
const users = require('../src/lib/users.ts')
const chain = require('../src/lib/chain.ts')
const selfClaim = require('../src/lib/self-claim.ts')
const rewards = require('../src/lib/rewards.ts')
const nudges = require('../src/lib/self-claim-nudges.ts')

const HOUR = 3_600_000
const DAY = 24 * HOUR
let period
beforeEach(async () => {
  period = { id: `ubi-${Math.random()}`, startsAt: Date.now() - 2 * HOUR, endsAt: Date.now() + 22 * HOUR }
  await run('DELETE FROM self_claim_nudges')
})
chain.ubiClaimPeriod = async () => period
chain.entitlement = async () => parseEther('120')

const rootOf = (id) => `0x${createHash('sha256').update(id).digest('hex').slice(0, 40)}`
async function person({ telegram = true, root } = {}) {
  const user = await users.createUser()
  await users.updateUser(user.id, { connected: true, rootAddress: root ?? rootOf(user.id) })
  await run('UPDATE users SET claimer_active = 1, claimer_address = ?, tg_chat_id = ? WHERE id = ?', ['0x000000000000000000000000000000000000c1a1', telegram ? `chat-${user.id}` : null, user.id])
  return users.getUserById(user.id)
}
async function selfClaimed(user) {
  await run("INSERT INTO activity (user_id, type, status, amount_wei, title, operation_id, created_at) VALUES (?, 'claim', 'done', ?, 'Claimed G$ 120 UBI from your wallet', ?, ?)", [user.id, String(parseEther('120')), `claim-self:${user.id}`, Date.now() - 3 * DAY])
}
async function serverClaimed(user, at = Date.now() - 3 * DAY) {
  await run("INSERT INTO activity (user_id, type, status, amount_wei, title, operation_id, created_at) VALUES (?, 'claim', 'done', ?, 'Claimed G$ 120 UBI', ?, ?)", [user.id, String(parseEther('120')), `claim:${user.id}:${at}`, at])
}
const rule = rewards.REWARD_RULES.find((r) => r.key() === 'first-self-claim')
const paidBonus = (user) => run("INSERT INTO rewards_paid (user_id, reward_key, amount_gd, created_at) VALUES (?, 'first-self-claim', 100, ?)", [user.id, Date.now()])

test('the bonus shows until someone first claims from their own wallet, and pays once per identity', async () => {
  const a = await person()
  await serverClaimed(a)
  assert.equal((await selfClaim.selfClaimState(a)).firstClaimBonusGd, selfClaim.FIRST_SELF_CLAIM_BONUS_GD)
  assert.equal(await rule.eligible(a), false, 'claims Jara made for them don’t count')

  await selfClaimed(a)
  assert.equal(await rule.eligible(a), true)
  assert.equal((await selfClaim.selfClaimState(a)).firstClaimBonusGd, 0)
  await paidBonus(a)
  assert.equal(await rule.eligible(a), false)

  // A second Jara account on the same GoodDollar wallet gets no second bonus.
  const twin = await person({ root: a.rootAddress })
  await selfClaimed(twin)
  assert.equal(await rule.eligible(twin), false)
  assert.equal((await selfClaim.selfClaimState(twin)).firstClaimBonusGd, 0)
})

test('Telegram reminders go only while today’s claim is theirs, at most twice, and stop once they self-claim', async () => {
  const fresh = await person()
  const done = await person(); await selfClaimed(done)
  const noTelegram = await person({ telegram: false })
  const claimedToday = await person(); await serverClaimed(claimedToday, Date.now() - HOUR)
  const messages = []
  const send = async (chat, text) => { messages.push({ chat, text }) }
  const to = (u) => messages.filter((m) => m.chat === `chat-${u.id}`)

  // Before the period has been open 30 minutes, and in the last hour before Jara claims: nothing.
  await nudges.sendSelfClaimNudges(period.startsAt + 10 * 60_000, send)
  await nudges.sendSelfClaimNudges(period.startsAt + 11.5 * HOUR, send)
  assert.equal(messages.length, 0)

  const now = Date.now()
  await nudges.sendSelfClaimNudges(now, send)
  assert.equal(to(fresh).length, 1)
  assert.match(to(fresh)[0].text, /G\$ 100 bonus/)
  for (const u of [done, noTelegram, claimedToday]) assert.equal(to(u).length, 0)

  // Not again the same day, nor before 3 days have passed.
  await nudges.sendSelfClaimNudges(now + HOUR, send)
  assert.equal(to(fresh).length, 1)

  // A second reminder 3 days on (a new claim period), then never a third.
  period = { ...period, startsAt: now + 3 * DAY - HOUR, endsAt: now + 4 * DAY - HOUR }
  await nudges.sendSelfClaimNudges(now + 3 * DAY, send)
  assert.equal(to(fresh).length, 2)
  assert.match(to(fresh)[1].text, /still waiting/)
  period = { ...period, startsAt: now + 7 * DAY - HOUR, endsAt: now + 8 * DAY - HOUR }
  await nudges.sendSelfClaimNudges(now + 7 * DAY, send)
  assert.equal(to(fresh).length, 2)
})

after(async () => { ;(await db()).close(); rmSync(directory, { recursive: true, force: true }) })
