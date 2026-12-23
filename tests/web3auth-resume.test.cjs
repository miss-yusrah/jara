/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require('node:test')
const assert = require('node:assert/strict')

const KEY = 'jara:w3a-connecting'

/** Load lib/web3auth.ts fresh, as a page load at `url` with this sessionStorage. */
function load(url, store = new Map()) {
  const u = new URL(url)
  globalThis.window = {
    location: { hash: u.hash, search: u.search },
    sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
  }
  delete process.env.NEXT_PUBLIC_WEB3AUTH_CLIENT_ID // never start the real SDK here
  delete require.cache[require.resolve('../src/lib/web3auth.ts')]
  return { mod: require('../src/lib/web3auth.ts'), store }
}
const pending = (action, at = Date.now()) => new Map([[KEY, JSON.stringify({ action, at })]])

test('the way back from a Web3Auth login is recognised from the URL', () => {
  assert.equal(load('https://usejara.xyz/app#b64Params=eyJ9').mod.isLoginRedirectReturn(), true)
  assert.equal(load('https://usejara.xyz/app?b64Params=eyJ9').mod.isLoginRedirectReturn(), true)
  assert.equal(load('https://usejara.xyz/app#error=closed').mod.isLoginRedirectReturn(), true)
  assert.equal(load('https://usejara.xyz/app').mod.isLoginRedirectReturn(), false)
  assert.equal(load('https://usejara.xyz/app?tab=automations#top').mod.isLoginRedirectReturn(), false)
})

test('a claim carries on only on the way back from a login', () => {
  assert.equal(load('https://usejara.xyz/app#b64Params=eyJ9', pending('self-claim')).mod.resumePending('self-claim'), true)
  // A reload after closing the sign-in window: no login came back, so no claim starts by itself.
  assert.equal(load('https://usejara.xyz/app', pending('self-claim')).mod.resumePending('self-claim'), false)
})

test('a login started for the claim is left for the claim card, and the reverse', async () => {
  const { mod, store } = load('https://usejara.xyz/app#b64Params=eyJ9', pending('self-claim'))
  assert.equal(mod.resumePending('connect'), false)
  assert.equal(await mod.resumeWallet('connect'), null)
  assert.ok(store.has(KEY), 'the connect screen must not use up the claim’s login')
  await mod.resumeWallet('self-claim')
  assert.equal(store.has(KEY), false, 'picked up once')
})

test('an old unfinished login does not resume', () => {
  const { mod } = load('https://usejara.xyz/app#b64Params=eyJ9', pending('self-claim', Date.now() - 11 * 60_000))
  assert.equal(mod.resumePending('self-claim'), false)
})

test('a connect started before this change still resumes', () => {
  const { mod } = load('https://usejara.xyz/app', new Map([[KEY, '1']]))
  assert.equal(mod.resumePending('connect'), true)
})



test('the new-user approval carries on after its login, and only after a login', async () => {
  const back = load('https://usejara.xyz/app#b64Params=eyJ9', pending('approve'))
  assert.equal(back.mod.resumePending('approve'), true)
  assert.equal(back.mod.resumePending('self-claim'), false)
  await back.mod.resumeWallet('approve')
  assert.equal(back.store.has(KEY), false)
  assert.equal(load('https://usejara.xyz/app', pending('approve')).mod.resumePending('approve'), false)
})

test('approval failures are accepted by the report endpoint', () => {
  const { parseClaimFailure } = require('../src/lib/self-claim-report.ts')
  assert.equal(parseClaimFailure({ step: 'approve', message: 'The current chain of the wallet (id: 1) does not match the target chain', code: null }).reason, 'wrong-network')
})
test.after(() => { delete globalThis.window })
