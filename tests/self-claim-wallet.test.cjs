/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { ensureCelo, WrongNetworkError } = require('../src/lib/celo-wallet.ts')
const { parseClaimFailure, scrubMessage, failureReason } = require('../src/lib/self-claim-report.ts')

const CELO = 42220
/** A wallet that starts on `chain` and behaves as told when asked to switch. */
function fakeWallet(chain, { knowsCelo = true, cancel = false, landsAfter = 0 } = {}) {
  const calls = []
  let pendingLand = -1
  return {
    calls,
    async getChainId() { calls.push('getChainId'); if (pendingLand === 0) chain = CELO; if (pendingLand > 0) pendingLand--; return chain },
    async switchChain({ id }) {
      calls.push('switchChain')
      if (cancel) throw Object.assign(new Error('User rejected the request.'), { code: 4001 })
      if (!knowsCelo) throw Object.assign(new Error('Unrecognized chain ID'), { code: 4902 })
      if (landsAfter) pendingLand = landsAfter; else chain = id
    },
    async addChain() { calls.push('addChain'); knowsCelo = true },
  }
}

test('a wallet already on Celo is left alone', async () => {
  const w = fakeWallet(CELO)
  await ensureCelo(w, 1)
  assert.deepEqual(w.calls, ['getChainId'])
})

test('MetaMask on Ethereum is switched to Celo before anything is signed', async () => {
  const w = fakeWallet(1)
  await ensureCelo(w, 1)
  assert.ok(w.calls.includes('switchChain'))
})

test('a wallet that does not know Celo gets it added, then switched', async () => {
  const w = fakeWallet(1, { knowsCelo: false })
  await ensureCelo(w, 1)
  assert.deepEqual(w.calls.filter((c) => c !== 'getChainId'), ['switchChain', 'addChain', 'switchChain'])
})

test('a phone wallet whose switch lands a moment later is waited for', async () => {
  const w = fakeWallet(1, { landsAfter: 2 })
  await ensureCelo(w, 1)
})

test('a switch that never lands stops with a clear message instead of signing on another network', async () => {
  const w = fakeWallet(1)
  w.switchChain = async () => { w.calls.push('switchChain') } // says yes, stays on Ethereum
  await assert.rejects(ensureCelo(w, 1), (e) => e instanceof WrongNetworkError && /switch the network to Celo/.test(e.message))
})

test('cancelling the switch is reported as a cancel, not hidden', async () => {
  await assert.rejects(ensureCelo(fakeWallet(1, { cancel: true }), 1), (e) => e.code === 4001)
})

test('wallet step reports: only known steps, reason classified, nothing personal logged', () => {
  assert.equal(parseClaimFailure({ step: 'nope' }), null)
  assert.equal(parseClaimFailure(null), null)
  assert.deepEqual(parseClaimFailure({ step: 'sign', message: 'User rejected the request.', code: 4001 }), { step: 'sign', reason: 'cancelled', code: 4001 })
  assert.equal(failureReason('The contract function "claim" returned no data ("0x").', null), 'wrong-network')
  assert.equal(failureReason('Your wallet is still on another network. Open your wallet, switch the network to Celo', null), 'wrong-network')
  assert.equal(failureReason('Web3Auth init timeout', null), 'timeout')
  const clean = scrubMessage('Account 0xB65F8C9d5f5D1B63b1dad26ac12E0cE6265AB02d for jane.doe@example.com code 123456')
  assert.ok(!/B65F|jane|123456/.test(clean), clean)
})
