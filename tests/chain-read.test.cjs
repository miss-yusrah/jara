/* eslint-disable @typescript-eslint/no-require-imports */
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { encodeAbiParameters } = require('viem')
Object.assign(process.env, { CHAIN_MODE: 'celo', CELO_RPC_URL: 'https://rpc.test.invalid', TREASURY_PRIVATE_KEY: `0x${'1'.repeat(64)}` })
const { gdBalance, gdAllowance, ubiClaimPeriod } = require('../src/lib/chain.ts')
const { retryBlockRead } = require('../src/lib/chain-read.ts')
const originalFetch = global.fetch
let requests = [], failures = 0, missingBlocks = 0
const BLOCK = { number: '0x7b', timestamp: '0x6a0', hash: `0x${'a'.repeat(64)}`, parentHash: `0x${'b'.repeat(64)}`, transactions: [], logsBloom: null, nonce: null, baseFeePerGas: '0x1', gasLimit: '0x1', gasUsed: '0x0', miner: `0x${'0'.repeat(40)}`, difficulty: '0x0', extraData: '0x', size: '0x1', stateRoot: `0x${'c'.repeat(64)}`, receiptsRoot: `0x${'d'.repeat(64)}`, transactionsRoot: `0x${'e'.repeat(64)}`, sha3Uncles: `0x${'f'.repeat(64)}`, uncles: [] }
global.fetch = async (_url, init) => {
  const req = JSON.parse(init.body)
  requests.push(req)
  if (req.method === 'eth_getBlockByNumber') return Response.json({ jsonrpc: '2.0', id: req.id, result: missingBlocks-- > 0 ? null : BLOCK })
  return Response.json({ jsonrpc: '2.0', id: req.id, ...(failures-- > 0
    ? { error: { code: -32000, message: 'block is out of range' } }
    : { result: encodeAbiParameters([{ type: 'uint256' }], [100n]) }) })
}

test('a lagging RPC retries token balances and allowances at the original block', async () => {
  const owner = `0x${'2'.repeat(40)}`
  for (const read of [() => gdBalance(owner, 123n), () => gdAllowance(owner, 123n)]) {
    requests = []; failures = 2
    assert.equal(await read(), 100n)
    assert.equal(requests.length, 3)
    for (const req of requests) {
      assert.equal(req.method, 'eth_call')
      assert.equal(req.params[1], '0x7b', 'do not substitute latest or a stale block')
      assert.deepEqual(req.params, requests[0].params)
    }
  }
})

test('unrelated errors fail immediately and persistent block lag has bounded retries', async () => {
  let attempts = 0
  const unrelated = new Error('execution reverted')
  await assert.rejects(retryBlockRead(async () => { attempts++; throw unrelated }), (error) => error === unrelated)
  assert.equal(attempts, 1)
  attempts = 0
  await assert.rejects(retryBlockRead(async () => { attempts++; throw new Error('block is out of range') }), /out of range/)
  assert.equal(attempts, 5)
})

test('the claim period survives a node that returns no latest block (BlockNotFoundError)', async () => {
  requests = []; failures = 0; missingBlocks = 2
  const period = await ubiClaimPeriod()
  assert.equal(requests.filter((r) => r.method === 'eth_getBlockByNumber').length, 3, 'retried the latest block twice')
  assert.match(period.id, /^ubi-/)
  missingBlocks = 99
  await assert.rejects(ubiClaimPeriod(), (e) => e.name === 'BlockNotFoundError', 'gives up after bounded retries')
  missingBlocks = 0
})

after(() => { global.fetch = originalFetch })
