/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { createHash, randomBytes } = require('node:crypto')
const { parseEther } = require('viem')
const directory = mkdtempSync(path.join(tmpdir(), 'jara-partner-'))
const KEY = 'gb_test_partner_key'
Object.assign(process.env, {
  DATABASE_URL: `file:${directory}/test.db`, CHAIN_MODE: 'mock', TOPUP_PROVIDER: 'mock', DEMO_BILLS: 'true', GD_NGN_RATE: '1', PRICE_SPREAD_BPS: '0',
  TREASURY_PRIVATE_KEY: `0x${'1'.repeat(64)}`,
  PARTNER_KEYS: `goodbuild:${createHash('sha256').update(KEY).digest('hex')},bad-entry`,
  PARTNER_DAILY_NGN: '1000',
  PARTNER_PAY_CONTRACT: '0x00000000000000000000000000000000000a11Ce',
})
const PAY = '0x00000000000000000000000000000000000A11cE'
const { run } = require('../src/lib/db.ts')
const chain = require('../src/lib/chain.ts')
const partner = require('../src/lib/partner-airtime.ts')
const { getProviderByName } = require('../src/lib/providers/index.ts')
const provider = getProviderByName('mock')
const PAYER = '0x1111111111111111111111111111111111111111'
const OTHER = '0x2222222222222222222222222222222222222222'

/** A JaraPartnerPay pay() call, recorded the way demo-mode transactions are. */
async function pay(payer, orderId, wei, { contract = PAY, ref = partner.orderRefOf(orderId) } = {}) {
  const hash = `0x${randomBytes(32).toString('hex')}`
  await run("INSERT INTO chain_transactions(id, sender, intent, raw, hash, status, created_at) VALUES (?, ?, ?, '', ?, 'confirmed', ?)",
    [`test:${hash}`, payer.toLowerCase(), JSON.stringify({ contract, orderRef: ref, payer, amount: String(wei) }), hash, Date.now()])
  return hash
}
/** A plain G$ transfer to the treasury: never counts as paying an order. */
async function plainTransfer(from, to, wei) {
  const hash = `0x${randomBytes(32).toString('hex')}`
  await run("INSERT INTO chain_transactions(id, sender, intent, raw, hash, status, created_at) VALUES (?, ?, ?, '', ?, 'confirmed', ?)",
    [`test:${hash}`, from.toLowerCase(), JSON.stringify({ from, to, amount: String(wei) }), hash, Date.now()])
  return hash
}
const quote = (over = {}) => partner.quotePartnerAirtime('goodbuild', { phone: '08031234567', network: 'mtn', amountNgn: 100, payer: PAYER, ...over })
const status = async (id) => (await run('SELECT status FROM partner_orders WHERE id = ?', [id])).rows[0].status

test('partner keys: only a listed key, compared by hash', () => {
  assert.equal(partner.partnerForKey(KEY), 'goodbuild')
  assert.equal(partner.partnerForKey('wrong'), null)
  assert.equal(partner.partnerForKey(''), null)
  const req = (h) => new Request('http://x', { headers: h ? { authorization: h } : {} })
  assert.equal(partner.partnerFromRequest(req(`Bearer ${KEY}`)), 'goodbuild')
  assert.equal(partner.partnerFromRequest(req(KEY)), null)
})

test('quote prices it in G$, fixes the payer and checks the input', async () => {
  const o = await quote()
  assert.equal(o.status, 'quoted')
  assert.equal(o.quoteWei, String(parseEther('100')))
  assert.equal(o.treasury, chain.treasuryAddress())
  assert.ok(o.expiresAt > Date.now())
  await assert.rejects(quote({ amountNgn: 20 }), /starts from ₦50/)
  await assert.rejects(quote({ phone: '123' }), /phone number/)
  await assert.rejects(quote({ payer: 'nope' }), /paying wallet/)
})

test('a matching payment delivers the airtime once, and the hash cannot pay twice', async () => {
  const o = await quote()
  const hash = await pay(PAYER, o.id, BigInt(o.quoteWei))
  const sent = []
  const original = provider.buyAirtime
  provider.buyAirtime = async (args) => { sent.push(args.reference); return original.call(provider, args) }
  try {
    const done = await partner.confirmPartnerAirtime('goodbuild', o.id, hash)
    assert.equal(done.status, 'done')
    assert.equal((await partner.confirmPartnerAirtime('goodbuild', o.id, hash)).status, 'done') // repeat is safe
  } finally { provider.buyAirtime = original }
  assert.equal(sent.length, 1)
  const other = await quote()
  await assert.rejects(partner.confirmPartnerAirtime('goodbuild', other.id, hash), /did not pay|already paid another order/)
  await assert.rejects(partner.confirmPartnerAirtime('goodbuild', o.id, await pay(PAYER, o.id, 1n)), /already paid with another/)
})

test('wrong payer, short amount or another partner are refused and nothing is bought', async () => {
  const o = await quote()
  await assert.rejects(partner.confirmPartnerAirtime('goodbuild', o.id, await pay(OTHER, o.id, BigInt(o.quoteWei))), /did not pay.*was paid from .*quoted for/)
  await assert.rejects(partner.confirmPartnerAirtime('goodbuild', o.id, await pay(PAYER, o.id, BigInt(o.quoteWei) - 1n)), /did not pay.*short of/)
  await assert.rejects(partner.confirmPartnerAirtime('someone-else', o.id, await pay(PAYER, o.id, BigInt(o.quoteWei))), /No such order/)
  await assert.rejects(partner.confirmPartnerAirtime('goodbuild', o.id, `0x${'ab'.repeat(32)}`), /not on Celo yet/)
  assert.equal(await status(o.id), 'quoted')
})

test('a provider failure refunds the G$ to the paying wallet, once', async () => {
  const o = await quote({ phone: '08000000000' })
  const hash = await pay(PAYER, o.id, BigInt(o.quoteWei))
  const before = await chain.gdBalance(PAYER)
  const result = await partner.confirmPartnerAirtime('goodbuild', o.id, hash)
  assert.equal(result.status, 'refunded')
  assert.ok(result.refundHash)
  await partner.settlePartnerOrders()
  assert.equal(await chain.gdBalance(PAYER), before + BigInt(o.quoteWei))
})

test('a provider error stays pending: no resend, no refund, and the cron resumes it', async () => {
  const o = await quote({ amountNgn: 50 })
  const hash = await pay(PAYER, o.id, BigInt(o.quoteWei))
  const original = provider.buyAirtime
  provider.buyAirtime = async () => { throw new Error('timeout') }
  try { assert.equal((await partner.confirmPartnerAirtime('goodbuild', o.id, hash)).status, 'submitted') } finally { provider.buyAirtime = original }
  const getStatus = provider.getStatus
  provider.getStatus = async (reference) => ({ state: 'success', reference })
  try { await partner.settlePartnerOrders() } finally { provider.getStatus = getStatus }
  assert.equal(await status(o.id), 'done')
})

test('a payment after the quote expired is refunded, not delivered', async () => {
  const o = await quote({ amountNgn: 50 })
  await run('UPDATE partner_orders SET expires_at = ? WHERE id = ?', [Date.now() - 1000, o.id])
  const result = await partner.confirmPartnerAirtime('goodbuild', o.id, await pay(PAYER, o.id, BigInt(o.quoteWei)))
  assert.equal(result.status, 'refunded')
})

test('the partner daily naira limit holds', async () => {
  await assert.rejects(quote({ amountNgn: 1000 }), /limit is reached/)
})

test('the status view masks the phone number', async () => {
  const view = partner.publicOrder(await quote({ amountNgn: 50 }).catch(() => null) ?? (await partner.getPartnerOrder('goodbuild', (await run('SELECT id FROM partner_orders LIMIT 1')).rows[0].id)))
  assert.match(view.phone, /^0\d{3}•••\d{3}$/)
  assert.equal(view.gdWei.length > 0, true)
})

test('only a Paid event for this order counts: plain transfers, other orders and other contracts never do', async () => {
  await run("DELETE FROM partner_orders WHERE partner = 'goodbuild'") // fresh daily limit
  const o = await quote({ amountNgn: 50 })
  const wei = BigInt(o.quoteWei)
  // An earlier G$ transfer from this wallet to the treasury (an old bill, anything else): refused.
  await assert.rejects(partner.confirmPartnerAirtime('goodbuild', o.id, await plainTransfer(PAYER, o.treasury, wei)), /did not pay.*no Paid event/)
  await assert.rejects(partner.confirmPartnerAirtime('goodbuild', o.id, await pay(PAYER, 'pa_someother', wei, { ref: partner.orderRefOf('pa_someother') })), /did not pay.*this order's orderRef is/)
  await assert.rejects(partner.confirmPartnerAirtime('goodbuild', o.id, await pay(PAYER, o.id, wei, { contract: OTHER })), /did not pay.*paid through .*JaraPartnerPay is/)
  assert.equal(await status(o.id), 'quoted')
  const view = partner.publicOrder(o)
  assert.equal(view.orderRef, partner.orderRefOf(o.id))
  assert.equal(view.calls.length, 2) // approve, then pay
  assert.equal(view.calls[1].to.toLowerCase(), PAY.toLowerCase())
})

test('a payment long after the quote, once the order has expired, is still found and refunded', async () => {
  await run("DELETE FROM partner_orders WHERE partner = 'goodbuild'")
  const o = await quote({ amountNgn: 50 })
  await run('UPDATE partner_orders SET expires_at = ? WHERE id = ?', [Date.now() - 3 * 3_600_000, o.id])
  await partner.settlePartnerOrders()
  assert.equal(await status(o.id), 'expired')
  const result = await partner.confirmPartnerAirtime('goodbuild', o.id, await pay(PAYER, o.id, BigInt(o.quoteWei)))
  assert.equal(result.status, 'refunded')
})

test('a verified buyer becomes a Jara user: one account for their wallet, with every purchase on it', async () => {
  await run("DELETE FROM partner_orders WHERE partner = 'goodbuild'")
  const buyer = '0x3333333333333333333333333333333333333333'
  const root = '0x4444444444444444444444444444444444444444'
  const rootOf = partner.partnerChain.rootOf
  partner.partnerChain.rootOf = async (a) => (a.toLowerCase() === buyer ? root : null)
  try {
    for (let i = 0; i < 2; i++) {
      const o = await quote({ amountNgn: 50, payer: buyer })
      const done = await partner.confirmPartnerAirtime('goodbuild', o.id, await pay(buyer, o.id, BigInt(o.quoteWei)))
      assert.equal(done.status, 'done')
      assert.ok(done.accountId)
    }
    const accounts = (await run('SELECT id, root_address, joined_via, connected FROM users WHERE lower(root_address) = ?', [root])).rows
    assert.equal(accounts.length, 1)
    assert.equal(accounts[0].joined_via, 'goodbuild')
    assert.equal(Number(accounts[0].connected), 0) // no daily claims set up until they finish Jara sign-up themselves
    const { accountForWallet } = require('../src/lib/wallet-authorization.ts')
    assert.equal(await accountForWallet(root), accounts[0].id) // signing in with that wallet opens it
    const pays = (await run("SELECT jar, amount_ngn, title FROM activity WHERE user_id = ? AND type = 'pay' AND status = 'done'", [accounts[0].id])).rows
    assert.equal(pays.length, 2)
    assert.equal(pays[0].jar, 'airtime')
    await partner.settlePartnerOrders() // recording again changes nothing
    assert.equal((await run("SELECT COUNT(*) AS n FROM activity WHERE user_id = ? AND type = 'pay'", [accounts[0].id])).rows[0].n, 2)

    // A buyer who already uses Jara: the purchase goes on their existing account.
    const users = require('../src/lib/users.ts')
    const existing = await users.createUser()
    const theirs = '0x5555555555555555555555555555555555555555'
    await users.updateUser(existing.id, { connected: true, rootAddress: theirs })
    partner.partnerChain.rootOf = async () => theirs
    const o = await quote({ amountNgn: 50, payer: theirs })
    assert.equal((await partner.confirmPartnerAirtime('goodbuild', o.id, await pay(theirs, o.id, BigInt(o.quoteWei)))).accountId, existing.id)
    assert.equal((await run('SELECT joined_via FROM users WHERE id = ?', [existing.id])).rows[0].joined_via, null)

    // Not GoodDollar-verified: airtime delivered, no account.
    partner.partnerChain.rootOf = async () => null
    const anon = await quote({ amountNgn: 50, payer: OTHER })
    const sent = await partner.confirmPartnerAirtime('goodbuild', anon.id, await pay(OTHER, anon.id, BigInt(anon.quoteWei)))
    assert.equal(sent.status, 'done')
    assert.equal(sent.accountId, '')
  } finally { partner.partnerChain.rootOf = rootOf }
})

test('a failed identity lookup is retried by the cron, not skipped', async () => {
  await run("DELETE FROM partner_orders WHERE partner = 'goodbuild'")
  const buyer = '0x6666666666666666666666666666666666666666'
  const rootOf = partner.partnerChain.rootOf
  partner.partnerChain.rootOf = async () => { throw new Error('rpc down') }
  try {
    const o = await quote({ amountNgn: 50, payer: buyer })
    const done = await partner.confirmPartnerAirtime('goodbuild', o.id, await pay(buyer, o.id, BigInt(o.quoteWei)))
    assert.equal(done.status, 'done')
    assert.equal(done.accountId, null)
    partner.partnerChain.rootOf = async (a) => a
    await partner.settlePartnerOrders()
    assert.ok((await partner.getPartnerOrder('goodbuild', o.id)).accountId)
  } finally { partner.partnerChain.rootOf = rootOf }
})

test('an order refused for a low provider balance is refunded: at once, or when the refusal is confirmed later', async () => {
  const { buyAirtime, getStatus } = provider
  const message = 'Insufficient balance. Required: 98.5, Spendable: 20'
  process.env.PARTNER_DAILY_NGN = '100000'
  try {
    provider.buyAirtime = async ({ reference }) => ({ state: 'failed', reference, message, refused: true })
    const now = await quote()
    assert.equal((await partner.confirmPartnerAirtime('goodbuild', now.id, await pay(PAYER, now.id, BigInt(now.quoteWei)))).status, 'refunded')
    provider.buyAirtime = async ({ reference }) => ({ state: 'pending', reference, message, refused: true })
    provider.getStatus = async (reference) => ({ state: 'pending', reference })
    const later = await quote()
    assert.equal((await partner.confirmPartnerAirtime('goodbuild', later.id, await pay(PAYER, later.id, BigInt(later.quoteWei)))).status, 'submitted')
    await partner.settlePartnerOrders()
    assert.equal((await partner.getPartnerOrder('goodbuild', later.id)).outcome.message, message)
    provider.getStatus = async (reference) => ({ state: 'not_found', reference })
    await partner.settlePartnerOrders()
    assert.equal(await status(later.id), 'refunded')
  } finally { Object.assign(provider, { buyAirtime, getStatus }); process.env.PARTNER_DAILY_NGN = '1000' }
})
