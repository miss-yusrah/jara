/* eslint-disable @typescript-eslint/no-require-imports */
const { test, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { parseEther, encodeEventTopics, encodeAbiParameters, parseAbi } = require('viem')
const directory = mkdtempSync(path.join(tmpdir(), 'jara-self-claim-'))
const CONTRACT = '0x00000000000000000000000000000000000Da11C'
Object.assign(process.env, { DATABASE_URL: `file:${directory}/test.db`, CHAIN_MODE: 'celo', TOPUP_PROVIDER: 'mock', GD_NGN_RATE: '1', TREASURY_PRIVATE_KEY: `0x${'1'.repeat(64)}`, DAILY_CLAIM_CONTRACT: CONTRACT, SELF_CLAIM_WINDOW_HOURS: '12', SELF_CLAIM_GAS_CAP_CELO: '3', WALLET_ENCRYPTION_KEY: 'ab'.repeat(32),
  // The airtime campaign lengthens the window while it runs (tested in airtime-campaign.test.cjs).
  AIRTIME_CAMPAIGN_START_AT: '0', AIRTIME_CAMPAIGN_END_AT: '1' })
const { db, run } = require('../src/lib/db.ts')
const users = require('../src/lib/users.ts')
const chain = require('../src/lib/chain.ts')
const jars = require('../src/lib/jars.ts')
const selfClaim = require('../src/lib/self-claim.ts')

const HOUR = 3_600_000
let period, available, chainState
const event = parseAbi(['event SelfClaimed(address indexed owner, address indexed claimer, uint256 amount)'])
function receiptFor(owner, amount, emitter = CONTRACT) {
  return { status: 'success', blockNumber: 1n, logs: [{ address: emitter, topics: encodeEventTopics({ abi: event, eventName: 'SelfClaimed', args: { owner, claimer: '0x000000000000000000000000000000000000c1a1' } }), data: encodeAbiParameters([{ type: 'uint256' }], [amount]), blockNumber: 1n, logIndex: 0, transactionIndex: 0, transactionHash: `0x${'a'.repeat(64)}`, blockHash: `0x${'b'.repeat(64)}`, removed: false }] }
}
beforeEach(() => {
  period = { id: `ubi-1-${Math.random()}`, startsAt: Date.now() - HOUR, endsAt: Date.now() + 23 * HOUR }
  available = parseEther('120')
  chainState = { balance: parseEther('1'), txs: new Map(), sponsored: [] }
})
chain.ubiClaimPeriod = async () => period
chain.entitlement = async () => available
chain.publicClient = () => ({
  estimateContractGas: async () => 150_000n,
  estimateGas: async () => 150_000n,
  getGasPrice: async () => 200_000_000_000n,
  getBalance: async () => chainState.balance,
  waitForTransactionReceipt: async ({ hash }) => chainState.txs.get(hash).receipt,
  getBlock: async () => ({ timestamp: BigInt(Math.floor(Date.now() / 1000)) }),
})
// Records the treasury top-up the way sponsorWalletCall's durable transaction would.
chain.sponsorWalletCall = async (address, call, operationId) => {
  if (chainState.balance >= parseEther('0.06')) return false // enough already, like the real one
  chainState.sponsored.push(operationId)
  await run("INSERT OR IGNORE INTO chain_transactions (id, sender, intent, raw, hash, status, created_at) VALUES (?, 'treasury', ?, '0x', ?, 'confirmed', ?)", [`gas:${operationId}`, JSON.stringify({ to: address, value: String(parseEther('0.06')) }), `0x${createHash('sha256').update(operationId).digest('hex')}`, Date.now()])
  return true
}
jars.syncJars = async () => undefined

async function person() {
  const user = await users.createUser()
  const root = `0x${createHash('sha256').update(user.id).digest('hex').slice(0, 40)}`
  await users.updateUser(user.id, { connected: true, rootAddress: root })
  await run('UPDATE users SET claimer_active = 1, claimer_address = ? WHERE id = ?', ['0x000000000000000000000000000000000000c1a1', user.id])
  return users.getUserById(user.id)
}
function sent(user, amount, { from = user.rootAddress, to = CONTRACT, status = 'success' } = {}) {
  const hash = `0x${createHash('sha256').update(`${user.id}${Math.random()}`).digest('hex')}`
  chainState.txs.set(hash, { tx: { from, to }, receipt: { ...receiptFor(user.rootAddress, amount), from, to, status } })
  return hash
}
const claims = async (user) => (await run("SELECT operation_id, amount_wei, title FROM activity WHERE user_id = ? AND type = 'claim'", [user.id])).rows

test('the scheduled server claim waits for the window, only for upgraded users', async () => {
  const user = await person()
  // 20.5 hours after the period starts, leaving three hourly claim runs before GoodDollar's day resets.
  assert.equal(selfClaim.selfClaimHoldUntil(user, period), period.startsAt + 20.5 * HOUR)
  const legacy = await users.createUser()
  assert.equal(selfClaim.selfClaimHoldUntil(await users.getUserById(legacy.id), period), null)
})

test('inside the window, a claim the person asks for (button, Telegram, run now) waits for their own claim too', async () => {
  require('../src/lib/wallet-authorization.ts').authorizedUser = async (u) => u // the on-chain link check
  const { runDaily } = require('../src/lib/daily.ts')
  const user = await person()
  const r = await runDaily(user)
  assert.equal(r.claimStatus, 'self_claim_window')
  assert.equal(r.claimed, 0n)
  assert.match(r.claimMessage, /approve in your wallet/)
  assert.deepEqual(await claims(user), [])
})

test('a wallet with enough CELO gets the call to sign and no top-up', async () => {
  const user = await person()
  const ready = await selfClaim.prepareSelfClaim(user)
  assert.equal(ready.contract.toLowerCase(), CONTRACT.toLowerCase())
  assert.equal(ready.gasSent, null)
})

test('a wallet short of CELO is topped up once per claim period and it counts toward the budget', async () => {
  const user = await person()
  chainState.balance = 0n
  const first = await selfClaim.prepareSelfClaim(user)
  assert.equal(first.gasSent, '0.06')
  await selfClaim.prepareSelfClaim(user) // a retry reuses the same durable top-up
  assert.equal(chainState.sponsored.length, 2) // sponsorWalletCall is idempotent under the same id
  assert.equal(new Set(chainState.sponsored).size, 1)
  assert.equal(Number((await run('SELECT COUNT(*) AS n FROM gas_drips WHERE user_id = ?', [user.id])).rows[0].n), 1)
})

test('the shared daily budget stops top-ups, but not people who already have CELO', async () => {
  const filler = await person()
  await run("INSERT INTO gas_drips (id, user_id, address, amount_wei, tx_hash, created_at) VALUES ('budget-filler', ?, 'x', ?, '0x1', ?)", [filler.id, String(parseEther('2.9')), Date.now()])
  try {
    const poor = await person()
    chainState.balance = 0n
    await assert.rejects(selfClaim.prepareSelfClaim(poor), /budget for today is used up/)
    chainState.balance = parseEther('1')
    assert.equal((await selfClaim.prepareSelfClaim(await person())).gasSent, null)
  } finally { await run("DELETE FROM gas_drips WHERE id = 'budget-filler'") }
})

test('nothing to claim, or already claimed, sends no CELO', async () => {
  const user = await person()
  chainState.balance = 0n
  available = 0n
  await assert.rejects(selfClaim.prepareSelfClaim(user), /No G\$ to claim/)
  assert.equal(chainState.sponsored.length, 0)
})

test('a confirmed self-claim is recorded once, as this period\'s claim, with the amount from the event', async () => {
  const user = await person()
  const hash = sent(user, parseEther('120'))
  const result = await selfClaim.confirmSelfClaim(user, hash)
  assert.equal(result.amountGd, 120)
  assert.equal(result.streak, 1)
  await selfClaim.confirmSelfClaim(user, hash)
  const rows = await claims(user)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].operation_id, `claim:${user.id}:${period.id}`) // the server sees it and won't claim again
  assert.match(rows[0].title, /from your wallet/)
  await assert.rejects(selfClaim.prepareSelfClaim(user), /already claimed/)
})

test('only a claim from the person\'s own verified wallet to the Jara contract is accepted', async () => {
  const user = await person()
  await assert.rejects(selfClaim.confirmSelfClaim(user, sent(user, parseEther('5'), { from: '0x000000000000000000000000000000000000bAd1' })), /isn’t a claim from your verified wallet/)
  await assert.rejects(selfClaim.confirmSelfClaim(user, sent(user, parseEther('5'), { to: '0x000000000000000000000000000000000000bAd2' })), /isn’t a claim from your verified wallet/)
  await assert.rejects(selfClaim.confirmSelfClaim(user, sent(user, parseEther('5'), { status: 'reverted' })), /didn’t go through/)
  await assert.rejects(selfClaim.confirmSelfClaim(user, sent(user, 0n)), /no G\$ to collect/)
  assert.equal((await claims(user)).length, 0)
})

after(async () => { ;(await db()).close(); rmSync(directory, { recursive: true, force: true }) })

test('a claim whose block the RPC node hasn\'t caught up with yet comes back as still confirming, not a failure', async () => {
  const user = await person()
  const hash = sent(user, parseEther('92'))
  const real = chain.publicClient
  chain.publicClient = () => ({ ...real(), getBlock: async () => { throw new Error('BlockNotFoundError') } })
  try {
    await assert.rejects(selfClaim.confirmSelfClaim(user, hash), (err) => err instanceof selfClaim.SelfClaimError && err.status === 202)
  } finally { chain.publicClient = real }
  const done = await selfClaim.confirmSelfClaim(user, hash)
  assert.equal(done.amountGd, 92)
})
