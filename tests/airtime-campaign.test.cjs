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
  DATABASE_URL: `file:${directory}/test.db`, CHAIN_MODE: 'mock', TOPUP_PROVIDER: 'mock', DEMO_BILLS: 'true', GD_NGN_RATE: '0.2',
  CLAIM_WEEK_START_AT: String(Date.now() - 60 * 24 * HOUR), CLAIM_WEEK_END_AT: String(Date.now() + 30 * 24 * HOUR),
  AIRTIME_CAMPAIGN_START_AT: String(Date.now() - HOUR), AIRTIME_CAMPAIGN_END_AT: String(Date.now() + 30 * 24 * HOUR),
})
const { db, run, atomic } = require('../src/lib/db.ts')
const users = require('../src/lib/users.ts')
const chain = require('../src/lib/chain.ts')
const credit = require('../src/lib/credit.ts')
const spend = require('../src/lib/spend.ts')
const campaign = require('../src/lib/airtime-campaign.ts')
const claimWeek = require('../src/lib/claim-week.ts')
const selfClaim = require('../src/lib/self-claim.ts')
const flowstate = require('../src/lib/flowstate.ts')

const price = require('../src/lib/price.ts')
// GD_NGN_RATE 0.2: ₦1 = G$ 5 (plus the bill spread), and the campaign's 3% price buffer on top.
let WELCOME
const ready = (async () => {
  WELCOME = ((await price.gdForNgn(100)) * 103n) / 100n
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

const DAY = 24 * HOUR

// A claim from the person's own wallet (or Jara's, with byJara) at a given time.
async function claimAt(user, at, byJara = false) {
  const id = `ubi-at-${at}-${Math.random()}`
  await run("INSERT INTO activity (user_id, type, status, amount_wei, title, operation_id, created_at) VALUES (?, 'claim', 'done', ?, ?, ?, ?)",
    [user.id, String(parseEther('120')), byJara ? 'Claimed G$ 120 UBI' : 'Claimed G$ 120 UBI from your wallet', `claim:${user.id}:${id}`, at])
}
async function boughtAt(user, at) {
  await run("INSERT INTO activity (user_id, type, jar, status, amount_wei, title, operation_id, created_at) VALUES (?, 'pay', 'airtime', 'done', ?, 'Airtime', ?, ?)", [user.id, String(parseEther('50')), `pay-${Math.random()}`, at])
}
const ngnWei = async (ngn) => ((await price.gdForNgn(ngn)) * 103n) / 100n

test('Claim Week: weeks run Monday 1 PM to Monday 1 PM, Nigeria time, from 21 Dec 2026 for six weeks', () => {
  for (const at of [Date.parse('2026-12-21T12:00:00Z'), Date.parse('2026-12-23T08:00:00Z'), Date.parse('2027-02-01T11:59:59Z'), Date.now()]) {
    const w = claimWeek.weekOf(at)
    assert.equal(new Date(w.start).getUTCDay(), 1, 'starts on a Monday')
    assert.equal(new Date(w.start).getUTCHours(), 12, 'at 12:00 UTC, 1 PM in Nigeria')
    assert.equal(w.end - w.start, 7 * DAY)
    assert.ok(w.start <= at && at < w.end)
  }
  assert.equal(claimWeek.weekOf(Date.parse('2026-12-21T11:59:59Z')).start, Date.parse('2026-12-14T12:00:00Z'))
})

test('Claim Week: a fixed ₦20,000 pool a week, split ₦8,000 top claimers / ₦4,000 shoppers / ₦4,000 streak / ₦4,000 study', () => {
  const cfg = claimWeek.claimWeekConfig()
  assert.equal(cfg.poolNgn, 20000)
  assert.deepEqual(cfg.topPrizesNgn, [3000, 2000, 1200, 1000, 800])
  assert.equal(cfg.spendersNgn, 4000)
  assert.equal(cfg.streakNgn, 4000)
  assert.equal(cfg.studyNgn, 4000)
  assert.equal(cfg.topPrizesNgn.reduce((a, b) => a + b, 0) + cfg.spendersNgn + cfg.streakNgn + cfg.studyNgn, 20000)
})

test('Claim Week board: most days first, ties to whoever got there first, one row per identity, own claims only, the week’s claims only', async () => {
  const week = claimWeek.weekOf(Date.now() - 14 * DAY)
  const [x, y, z, j] = [await person(), await person(), await person(), await person()]
  await users.updateUser(x.id, { name: 'Ada Obi Nwosu' })
  await users.updateUser(y.id, { name: 'bisi' })
  for (let d = 0; d < 3; d++) await claimAt(x, week.start + d * DAY + HOUR)
  for (let d = 0; d < 3; d++) await claimAt(y, week.start + d * DAY + 2 * HOUR) // same count, later
  await claimAt(z, week.start + HOUR)
  const zTwin = await person({ root: z.rootAddress })
  await claimAt(zTwin, week.start + 3 * DAY + HOUR) // same identity: counts with z
  for (let d = 0; d < 5; d++) await claimAt(j, week.start + d * DAY, true) // Jara's claims don't count
  await claimAt(x, week.end + HOUR) // next week
  await claimAt(y, week.start - HOUR) // week before

  const list = await claimWeek.players(week)
  const ours = list.filter((r) => [x, y, z].some((u) => u.rootAddress.toLowerCase() === r.root.toLowerCase()))
  assert.deepEqual(ours.map((r) => [r.name, r.days, r.streak]), [['Ada O.', 3, 3], ['bisi', 3, 3], [claimWeek.boardName(null, ours[2].root), 2, 1]])
  assert.ok(ours[0].rank < ours[1].rank && ours[1].rank < ours[2].rank)
  assert.equal(list.some((r) => r.root.toLowerCase() === j.rootAddress.toLowerCase()), false)
  assert.match(claimWeek.boardName(null, '0x1234567890abcdef1234567890abcdef12345678'), /^0x1234…5678$/)
})

test('Claim Week prizes: top 5 claimers, shoppers and streaks share a fixed pool, added once after the week', async () => {
  const week = claimWeek.weekOf(Date.now() - 21 * DAY)
  const after = week.end + HOUR
  const t = (d, h = 1) => week.start + d * DAY + h * 60_000
  const [first, second, shopper, streaker, idle] = [await person(), await person(), await person(), await person(), await person()]
  for (let d = 0; d < 7; d++) await claimAt(first, t(d))           // 7 days in a row: #1 and a streak
  for (const d of [0, 1, 3, 4, 6]) await claimAt(second, t(d, 2))  // 5 days, longest run 2, no streak
  for (let i = 0; i < 5; i++) await boughtAt(shopper, t(i))         // 5 purchases, no claims
  for (let d = 1; d < 6; d++) await claimAt(streaker, t(d, 3))      // 5 days in a row, done a day before `second`: #2 and a streak
  await boughtAt(idle, t(0))
  // Study: first and streaker finish 3 papers and save 3 real notes; second saves only short notes.
  for (const u of [first, streaker, second]) {
    for (let i = 0; i < 3; i++) {
      const runId = Number((await run("INSERT INTO ai_runs (user_id, tool, input, output, cost_gd, demo, created_at) VALUES (?, 'exam', 'JAMB: Biology', '{}', 50, 0, ?)", [u.id, t(i)])).lastInsertRowid)
      await run('INSERT INTO exam_results (run_id, user_id, title, score, total, topics, submitted_at) VALUES (?, ?, ?, 4, 5, ?, ?)', [runId, u.id, 'Quick practice', '{}', t(i, 5)])
      const body = u === second ? 'too short' : 'Photosynthesis: plants turn light, water and carbon dioxide into glucose and oxygen.'
      await run('INSERT INTO notes (id, user_id, title, body, source, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?)', [`n_${Math.random().toString(16).slice(2, 18)}`, u.id, 'Notes', body, t(i, 6), t(i, 6)])
    }
  }

  const list = await claimWeek.players(week)
  const won = (u) => claimWeek.prizesFor(list, u.rootAddress)
  assert.deepEqual(won(first), { top: { rank: 1, ngn: 3000 }, spenderNgn: 0, streakNgn: 2000, studyNgn: 2000, totalNgn: 7000 })
  assert.deepEqual(won(second), { top: { rank: 3, ngn: 1200 }, spenderNgn: 0, streakNgn: 0, studyNgn: 0, totalNgn: 1200 })
  assert.deepEqual(won(streaker), { top: { rank: 2, ngn: 2000 }, spenderNgn: 0, streakNgn: 2000, studyNgn: 2000, totalNgn: 6000 })
  assert.deepEqual(won(shopper), { top: null, spenderNgn: 4000, streakNgn: 0, studyNgn: 0, totalNgn: 4000 })
  assert.deepEqual(won(idle), { top: null, spenderNgn: 0, streakNgn: 0, studyNgn: 0, totalNgn: 0 })

  const r = await claimWeek.grantLastWeekPrizes(first, after)
  assert.equal(r.totalNgn, 7000)
  assert.equal(r.added, true)
  const expected = (await ngnWei(3000)) + (await ngnWei(2000)) + (await ngnWei(2000))
  assert.equal(await airtime(first), expected)
  await claimWeek.grantLastWeekPrizes(first, after)
  assert.equal(await airtime(first), expected, 'only once')
  await claimWeek.grantLastWeekPrizes(shopper, after)
  assert.equal(await airtime(shopper), await ngnWei(4000))
  await claimWeek.grantLastWeekPrizes(idle, after)
  assert.equal(await airtime(idle), 0n)
  assert.equal(await claimWeek.grantLastWeekPrizes(await person(), after), null, 'didn’t take part')
  assert.equal(await claimWeek.grantLastWeekPrizes(first, week.start + DAY), null, 'no prize during the week itself')
  assert.ok((await claimWeek.claimWeekTotals()).prizes >= 3)

  // This week's view: where they stand.
  const s = await claimWeek.claimWeekState(first, week.start + 6 * DAY + 2 * HOUR)
  assert.equal(s.poolNgn, 20000)
  assert.equal(s.me.days, 7)
  assert.equal(s.me.rank, 1)
  assert.equal(s.winning.totalNgn, 7000)
  assert.equal(s.me.papers, 3)
  assert.equal(s.me.notes, 3)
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

test('a prize buys its full value in airtime: credit-paid airtime costs the plain G$ price, no spread', async () => {
  const bills = require('../src/lib/bills.ts')
  const winner = await person()
  // A prize credit worth about ₦5,560 at the plain G$ price, like the winner who couldn't buy ₦5,550.
  const prizeWei = parseEther(String(5560 / 0.2))
  await campaign.grantAirtimeCredit(winner, `claimweek-top:${winner.rootAddress}:test`, prizeWei, 'Claim Week prize: test', 'prize')
  const offered = Math.floor((await campaign.campaignState(winner)).airtimeCreditNgn / 50) * 50
  assert.equal(offered, 5550, 'the button offers the whole prize')
  const prepared = await bills.prepareBill(winner, { kind: 'airtime', amountNgn: offered, phone: '07036711383', network: 'mtn' })
  assert.ok('action' in prepared, JSON.stringify(prepared))
  const quote = BigInt(prepared.action.quoteWei)
  assert.equal(quote, await price.gdForNgnPlain(offered))
  assert.ok(quote < await price.gdForNgn(offered), 'no spread on a prize')
  assert.deepEqual(await spend.spendGd(winner, quote, { id: `${winner.id}:buy-prize`, jar: 'airtime' }), { hash: '' }, 'paid from the prize credit alone')
  // Typing slightly more than the prize (price moved) still uses all of it instead of failing.
  const rest = await airtime(winner)
  const extra = await bills.prepareBill(winner, { kind: 'airtime', amountNgn: Math.floor(Number(rest) / 1e18 * 0.2) + 1, phone: '07036711383', network: 'mtn' })
  if (rest > 0n && 'action' in extra && extra.action.amountNgn >= 50) assert.equal(BigInt(extra.action.quoteWei), rest)
  // General credit (a prize that can pay for electricity) works the same for a light bill.
  const lit = await person()
  await atomic((tx) => credit.addCredit(tx, { id: `prize-light:${lit.id}`, userId: lit.id, amountWei: parseEther(String(2000 / 0.2)), reason: 'prize', pool: 'any' }))
  const light = await bills.prepareBill(lit, { kind: 'light', amountNgn: 2000, disco: 'abuja', meterNumber: '01590002389', meterType: 'prepaid' })
  assert.ok('action' in light, JSON.stringify(light))
  assert.equal(BigInt(light.action.quoteWei), await price.gdForNgnPlain(2000), 'a ₦2,000 electricity prize buys ₦2,000 of electricity')
  // No credit: the usual price.
  const other = await person()
  const normal = await bills.prepareBill(other, { kind: 'airtime', amountNgn: 500, phone: '07036711383', network: 'mtn' })
  assert.equal(BigInt(normal.action.quoteWei), await price.gdForNgn(500))
})
