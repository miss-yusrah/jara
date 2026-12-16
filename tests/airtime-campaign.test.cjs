/* eslint-disable @typescript-eslint/no-require-imports */
const { test, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { parseEther } = require('viem')
const directory = mkdtempSync(path.join(tmpdir(), 'jara-airtime-campaign-'))
const HOUR = 3_600_000
Object.assign(process.env, {
  DATABASE_URL: `file:${directory}/test.db`, CHAIN_MODE: 'mock', TOPUP_PROVIDER: 'mock', GD_NGN_RATE: '0.2', AIRTIME_DAILY_WIN_PERCENT: '100',
  AIRTIME_CAMPAIGN_START_AT: String(Date.now() - HOUR), AIRTIME_CAMPAIGN_END_AT: String(Date.now() + 30 * 24 * HOUR),
})
const { db, run, atomic } = require('../src/lib/db.ts')
const users = require('../src/lib/users.ts')
const chain = require('../src/lib/chain.ts')
const credit = require('../src/lib/credit.ts')
const spend = require('../src/lib/spend.ts')
const campaign = require('../src/lib/airtime-campaign.ts')
const selfClaim = require('../src/lib/self-claim.ts')
const flowstate = require('../src/lib/flowstate.ts')

const price = require('../src/lib/price.ts')
// GD_NGN_RATE 0.2: ₦1 = G$ 5 (plus the bill spread), and the campaign's 3% price buffer on top.
let WELCOME, DAILY
const ready = (async () => {
  WELCOME = ((await price.gdForNgn(100)) * 103n) / 100n
  DAILY = ((await price.gdForNgn(50)) * 103n) / 100n
})()

let period
beforeEach(async () => { await ready; period = { id: `ubi-${Math.random()}`, startsAt: Date.now() - 2 * HOUR, endsAt: Date.now() + 22 * HOUR } })
chain.ubiClaimPeriod = async () => period

const rootOf = (id) => `0x${createHash('sha256').update(id).digest('hex').slice(0, 40)}`
async function person({ root, connected = true } = {}) {
  const user = await users.createUser()
  await users.updateUser(user.id, { connected, rootAddress: root ?? rootOf(user.id) })
  return users.getUserById(user.id)
}
async function claimedFromWallet(user) {
  await run("INSERT INTO activity (user_id, type, status, amount_wei, title, operation_id, created_at) VALUES (?, 'claim', 'done', ?, 'Claimed G$ 120 UBI from your wallet', ?, ?)", [user.id, String(parseEther('120')), `claim:${user.id}:${period.id}`, Date.now()])
}
async function claimedByJara(user) {
  await run("INSERT INTO activity (user_id, type, status, amount_wei, title, operation_id, created_at) VALUES (?, 'claim', 'done', ?, 'Claimed G$ 120 UBI', ?, ?)", [user.id, String(parseEther('120')), `claim:${user.id}:${period.id}`, Date.now()])
}
const airtime = (user) => credit.creditWei(user.id, undefined, 'airtime')

test('the welcome airtime is given once per GoodDollar identity, as airtime-only credit', async () => {
  const a = await person()
  assert.deepEqual(await campaign.grantWelcome(a), { added: true, gd: Number(WELCOME) / 1e18 })
  assert.equal(await airtime(a), WELCOME)
  assert.equal(await credit.creditWei(a.id), 0n, 'not general credit')
  assert.equal((await campaign.grantWelcome(a)).added, false)
  assert.equal(await airtime(a), WELCOME)
  // Another Jara account on the same verified wallet gets nothing more.
  const twin = await person({ root: a.rootAddress.toUpperCase().replace('0X', '0x') })
  assert.equal((await campaign.grantWelcome(twin)).added, false)
  assert.equal(await airtime(twin), 0n)
  const s = await campaign.campaignState(a)
  assert.equal(s.welcomeDone, true)
  // Next step: a practice paper, until they've tried one.
  assert.equal(s.practiceDone, false)
  await run("INSERT INTO ai_runs (user_id, tool, input, output, cost_gd, demo, created_at) VALUES (?, 'exam', 'JAMB: Biology', '{}', 50, 0, ?)", [a.id, Date.now()])
  assert.equal((await campaign.campaignState(a)).practiceDone, true)
  assert.equal(s.airtimeCreditNgn, Math.floor((Number(WELCOME) / 1e18) * 0.2))
  assert.equal((await run("SELECT COUNT(*) AS n FROM activity WHERE user_id = ? AND title LIKE '%free airtime added%'", [a.id])).rows[0].n, 1)
  // Not before G$ is on.
  await assert.rejects(campaign.grantWelcome(await person({ connected: false })), (err) => err instanceof campaign.CampaignError && err.status === 403)
})

// The welcome ₦100, given in an earlier claim period, so the daily ₦50 can start.
async function welcomedYesterday(user) {
  await campaign.grantWelcome(user)
  await run('UPDATE activity SET created_at = ? WHERE user_id = ? AND operation_id LIKE ?', [period.startsAt - 24 * HOUR, user.id, 'campaign-welcome:%'])
}

test('the daily ₦50 starts the claim period after the welcome ₦100', async () => {
  const a = await person()
  await claimedFromWallet(a)
  assert.equal((await campaign.grantDailyIfClaimed(a)).added, false, 'nothing before the welcome airtime')
  await campaign.grantWelcome(a)
  assert.equal((await campaign.grantDailyIfClaimed(a)).added, false, 'not on the same day as the welcome')
  let s = await campaign.campaignState(a)
  assert.equal(s.dailyDone, false)
  assert.equal(s.dailyFromTomorrow, true)
  assert.equal(await airtime(a), WELCOME)

  period = { id: `ubi-next-${Math.random()}`, startsAt: Date.now() + 1, endsAt: Date.now() + 24 * HOUR }
  await new Promise((r) => setTimeout(r, 5))
  s = await campaign.campaignState(a)
  assert.equal(s.dailyFromTomorrow, false)
  await claimedFromWallet(a)
  assert.equal((await campaign.grantDailyIfClaimed(a)).added, true, 'the next day it comes')
  assert.equal(await airtime(a), WELCOME + DAILY)
})

test('the daily ₦50 needs the person’s own claim this period, and comes once per identity per period', async () => {
  const a = await person()
  await welcomedYesterday(a)
  assert.equal((await campaign.grantDailyIfClaimed(a)).added, false, 'nothing before they claim')
  const b = await person()
  await welcomedYesterday(b)
  await claimedByJara(b)
  assert.equal((await campaign.grantDailyIfClaimed(b)).added, false, 'a claim Jara made for them doesn’t count')

  await claimedFromWallet(a)
  assert.equal((await campaign.grantDailyIfClaimed(a)).added, true)
  assert.equal((await campaign.grantDailyIfClaimed(a)).added, false)
  assert.equal(await airtime(a), WELCOME + DAILY)
  assert.equal((await campaign.campaignState(a)).dailyDone, true)

  const twin = await person({ root: a.rootAddress })
  await claimedFromWallet(twin)
  assert.equal((await campaign.grantDailyIfClaimed(twin)).added, false, 'one per identity per period')

  // Next period: another ₦50.
  period = { id: `ubi-next-${Math.random()}`, startsAt: Date.now(), endsAt: Date.now() + 24 * HOUR }
  assert.equal((await campaign.campaignState(a)).dailyDone, false)
  await claimedFromWallet(a)
  assert.equal((await campaign.grantDailyIfClaimed(a)).added, true)
  assert.equal(await airtime(a), WELCOME + DAILY * 2n)
})

test('the daily spin: a losing spin adds nothing, says so, and can’t be spun again that period', async () => {
  const a = await person()
  await welcomedYesterday(a)
  await claimedFromWallet(a)
  process.env.AIRTIME_DAILY_WIN_PERCENT = '0'
  try {
    assert.deepEqual(await campaign.grantDailyIfClaimed(a), { added: false, gd: 0, spun: true })
    const s = await campaign.campaignState(a)
    assert.equal(s.dailyLost, true)
    assert.equal(s.dailyDone, false)
    process.env.AIRTIME_DAILY_WIN_PERCENT = '100'
    assert.equal((await campaign.grantDailyIfClaimed(a)).added, false, 'the first spin stands')
    assert.equal(await airtime(a), WELCOME)
  } finally { process.env.AIRTIME_DAILY_WIN_PERCENT = '100' }
})

test('airtime credit pays for airtime and data, never Jara AI or electricity, and refunds go back to it', async () => {
  const a = await person()
  await campaign.grantWelcome(a)
  // AI and electricity can't use it (and there's no wallet G$ here), so nothing is charged.
  await assert.rejects(spend.spendGd(a, parseEther('100'), { id: `ai:${a.id}`, jar: 'ai' }))
  await assert.rejects(spend.spendGd(a, parseEther('100'), { id: `light:${a.id}`, jar: 'light' }))
  assert.equal(await airtime(a), WELCOME)

  assert.equal((await spend.spendGd(a, parseEther('500'), { id: `air:${a.id}`, jar: 'airtime' })).hash, '')
  assert.equal(await airtime(a), WELCOME - parseEther('500'))
  const row = (await run('SELECT source, credit_wei, airtime_credit_wei FROM payments WHERE id = ?', [`air:${a.id}`])).rows[0]
  assert.equal(row.source, 'credit')
  assert.equal(row.airtime_credit_wei, String(parseEther('500')))
  // A declined bill refunds into the same pool, once.
  await spend.refundPayment(a, `air:${a.id}`)
  await spend.refundPayment(a, `air:${a.id}`)
  assert.equal(await airtime(a), WELCOME)
  assert.equal(await credit.creditWei(a.id), 0n)
})

test('airtime credit is spent before general credit, and both together can pay', async () => {
  const a = await person()
  await campaign.grantWelcome(a)
  await atomic((tx) => credit.addCredit(tx, { id: `prize:${a.id}`, userId: a.id, amountWei: parseEther('1000'), reason: 'test prize' }))
  await spend.spendGd(a, parseEther('800'), { id: `data:${a.id}`, jar: 'data' })
  assert.equal(await airtime(a), 0n)
  assert.equal(await credit.creditWei(a.id), parseEther('200') + WELCOME)
  await spend.refundPayment(a, `data:${a.id}`)
  assert.equal(await airtime(a), WELCOME)
  assert.equal(await credit.creditWei(a.id), parseEther('1000'))
  // Old credit payments (before pools) refund to general credit.
  await run("INSERT INTO payments(id, user_id, jar, amount_wei, source, refund_address, fees_wei, status, created_at) VALUES (?, ?, 'airtime', ?, 'credit', '', '0', 'paid', ?)", [`old:${a.id}`, a.id, String(parseEther('50')), Date.now()])
  await spend.refundPayment(a, `old:${a.id}`)
  assert.equal(await credit.creditWei(a.id), parseEther('1050'))
  assert.equal(await airtime(a), WELCOME)
})

test('the campaign has dates, stops when the treasury can’t cover it, and holds the server claim longer while it runs', async () => {
  const a = await person()
  const { AIRTIME_CAMPAIGN_START_AT: start, AIRTIME_CAMPAIGN_END_AT: end } = process.env
  try {
    process.env.AIRTIME_CAMPAIGN_END_AT = String(Date.now() - 1000)
    assert.equal(campaign.campaignPhase(), 'ended')
    await assert.rejects(campaign.grantWelcome(a), /ended/)
    process.env.AIRTIME_CAMPAIGN_START_AT = String(Date.now() + HOUR)
    process.env.AIRTIME_CAMPAIGN_END_AT = String(Date.now() + 2 * HOUR)
    assert.equal(campaign.campaignPhase(), 'soon')
  } finally {
    Object.assign(process.env, { AIRTIME_CAMPAIGN_START_AT: start, AIRTIME_CAMPAIGN_END_AT: end })
  }

  // Live mode: the budget is the treasury's G$ less unspent credit and the reserve.
  const [short, funded, voter] = [await person(), await person(), await person()]
  const realBalance = chain.gdBalance
  const realSnapshot = flowstate.readFlowSnapshot
  const JARA = flowstate.PROJECT_RECIPIENT
  const snapshot = (over) => ({ votingPower: 10n, votes: [], maxSpread: 10, verified: true, recipientActive: true, ...over })
  let ballot = snapshot({ votes: [{ recipient: JARA, amount: 10n }] })
  flowstate.readFlowSnapshot = async () => ballot
  Object.assign(process.env, { CHAIN_MODE: 'celo', TREASURY_PRIVATE_KEY: `0x${'1'.repeat(64)}`, DAILY_CLAIM_CONTRACT: '0x00000000000000000000000000000000000Da11C', SELF_CLAIM_WINDOW_HOURS: '12' })
  try {
    const owed = await credit.outstandingCreditWei()
    const reserve = parseEther(String(campaign.TREASURY_RESERVE_GD))
    chain.gdBalance = async () => owed + reserve + parseEther('300')
    assert.equal(await campaign.campaignBudgetLeftWei(true), parseEther('300'))
    await assert.rejects(campaign.grantWelcome(short), /given out/)
    chain.gdBalance = async () => owed + reserve + parseEther('10000')
    assert.equal((await campaign.grantWelcome(funded)).added, true)

    // The welcome airtime waits for a vote for Jara, when they can give one.
    ballot = snapshot()
    assert.equal(await campaign.needsVote(voter), true)
    assert.equal((await campaign.campaignState(voter)).voteRequired, true)
    await assert.rejects(campaign.grantWelcome(voter), /Vote for Jara first/)
    ballot = snapshot({ votingPower: 0n })
    assert.equal(await campaign.needsVote(voter), true, 'voting rights not claimed yet')
    ballot = snapshot({ votes: [{ recipient: '0x0000000000000000000000000000000000000abc', amount: 10n }] })
    assert.equal(await campaign.needsVote(voter), false, 'all their votes are with other projects: not stuck')
    ballot = snapshot({ recipientActive: false })
    assert.equal(await campaign.needsVote(voter), false, 'Jara not open for votes')
    flowstate.readFlowSnapshot = async () => { throw new Error('rpc down') }
    await assert.rejects(campaign.grantWelcome(voter), /check your vote/)
    flowstate.readFlowSnapshot = async () => ballot
    // Returning voters' power grows (10 → 20): 10 for Jara isn't enough once they have 20.
    ballot = snapshot({ votingPower: 20n, votes: [{ recipient: JARA, amount: 10n }] })
    assert.equal(await campaign.needsVote(voter), true, 'renew with the full 20')
    ballot = snapshot({ votingPower: 20n, votes: [{ recipient: JARA, amount: 15n }, { recipient: '0x0000000000000000000000000000000000000abc', amount: 5n }] })
    assert.equal(await campaign.needsVote(voter), false, 'all they can give, beside votes for others')
    flowstate.readFlowSnapshot = async () => snapshot({ votingPower: 20n, votes: [{ recipient: JARA, amount: 20n }] })
    assert.equal((await campaign.grantWelcome(voter)).added, true)
    assert.equal((await campaign.campaignState(voter)).voteRequired, false)
    // Jara waits until just before the period ends before claiming for someone, during the campaign and after.
    assert.equal(selfClaim.selfClaimConfig().windowMs, selfClaim.SELF_CLAIM_HOURS * HOUR)
    process.env.AIRTIME_CAMPAIGN_END_AT = String(Date.now() - 1000)
    assert.equal(selfClaim.selfClaimConfig().windowMs, selfClaim.SELF_CLAIM_HOURS * HOUR)
  } finally {
    chain.gdBalance = realBalance
    flowstate.readFlowSnapshot = realSnapshot
    Object.assign(process.env, { CHAIN_MODE: 'mock', AIRTIME_CAMPAIGN_START_AT: start, AIRTIME_CAMPAIGN_END_AT: end })
  }
})

after(() => {
  db().then((client) => client.close()).catch(() => {})
  rmSync(directory, { recursive: true, force: true })
})
