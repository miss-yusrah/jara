/* eslint-disable @typescript-eslint/no-require-imports */
const { test, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const { keccak256, parseTransaction } = require('viem')
const { privateKeyToAccount } = require('viem/accounts')
const directory = mkdtempSync(path.join(tmpdir(), 'jara-outbox-nonce-'))
process.env.DATABASE_URL = `file:${directory}/test.db`
process.env.CHAIN_MODE = 'mock'
const { db, run } = require('../src/lib/db.ts')

// Real signing against a pretend chain, whose RPC can report an out-of-date nonce.
const key = `0x${'1'.repeat(64)}`
const account = privateKeyToAccount(key)
const sender = account.address.toLowerCase()
const intent = { to: `0x${'2'.repeat(40)}`, value: 100n }
let rpcNonce, tip, mine, receipts
const load = Module._load
Module._load = function (name, parent, ...args) {
  const actual = load.call(this, name, parent, ...args)
  if (name !== 'viem' || !parent?.filename.endsWith('chain-outbox.ts')) return actual
  return {
    ...actual,
    createWalletClient: () => ({
      prepareTransactionRequest: async (input) => ({ ...input, type: 'eip1559', chainId: 42220, gas: 21000n, maxFeePerGas: 2n, maxPriorityFeePerGas: 1n, nonce: rpcNonce }),
      signTransaction: (tx) => account.signTransaction(tx),
    }),
    createPublicClient: () => ({
      getBlockNumber: async () => tip,
      getTransactionReceipt: async ({ hash }) => { if (!receipts.has(hash)) throw new Error('not found'); return receipts.get(hash) },
      sendRawTransaction: async ({ serializedTransaction }) => {
        if (mine) receipts.set(keccak256(serializedTransaction), { status: 'success', blockNumber: tip, gasUsed: 1n, effectiveGasPrice: 1n, logs: [] })
      },
      waitForTransactionReceipt: async ({ hash }) => { if (!receipts.has(hash)) throw new Error('timeout'); return receipts.get(hash) },
    }),
  }
}
const outbox = require('../src/lib/chain-outbox.ts')
const saved = async (id) => (await run('SELECT * FROM chain_transactions WHERE id = ?', [id])).rows[0]
const nonce = async (id) => parseTransaction((await saved(id)).raw).nonce

beforeEach(async () => {
  await run('DELETE FROM chain_transactions')
  rpcNonce = 5; tip = 1000n; mine = true; receipts = new Map()
})

/** A mined claim, then one that was signed with the same nonce: how the treasury jammed. */
async function jam() {
  await outbox.durableTransaction('claim-1', key, intent)
  const raw = await account.signTransaction({ ...intent, value: 7n, type: 'eip1559', chainId: 42220, gas: 21000n, maxFeePerGas: 2n, maxPriorityFeePerGas: 1n, nonce: 5 })
  const stuck = JSON.stringify({ to: intent.to, data: '0x', value: '7' })
  await run('INSERT INTO chain_transactions(id, sender, intent, raw, hash, created_at) VALUES (?, ?, ?, ?, ?, ?)', ['claim-2', sender, stuck, raw, keccak256(raw), Date.now()])
  mine = false
}

test('a stale RPC nonce is never signed twice, and a fresher one is kept', async () => {
  await outbox.durableTransaction('a', key, intent)
  await outbox.durableTransaction('b', key, intent) // the RPC still says 5
  assert.deepEqual([await nonce('a'), await nonce('b')], [5, 6])
  rpcNonce = 9 // the key was also used outside the outbox
  await outbox.durableTransaction('c', key, intent)
  assert.equal(await nonce('c'), 9)
})

test('a dead transaction no longer blocks other payments, and its own operation can be sent again', async () => {
  await jam()
  tip += 60n; mine = true
  await outbox.durableTransaction('refund', key, intent)
  assert.equal((await saved('refund')).status, 'confirmed')
  assert.equal(await saved('claim-2'), undefined)
  await outbox.durableTransaction('claim-2', key, { ...intent, value: 7n })
  assert.deepEqual([await nonce('refund'), await nonce('claim-2')], [6, 7])
})

test('retrying the dead operation itself signs it again with a free nonce', async () => {
  await jam()
  tip += 60n; mine = true
  await outbox.durableTransaction('claim-2', key, { ...intent, value: 7n })
  assert.equal(await nonce('claim-2'), 6)
})

test('recovery drops only a proven dead transaction', async () => {
  await jam()
  await outbox.recoverChainTransactions() // the winner is not deep enough yet
  assert.equal((await saved('claim-2')).status, 'pending')
  tip += 60n
  const winner = await saved('claim-1')
  const receipt = receipts.get(winner.hash)
  receipts.delete(winner.hash) // the winner can't be seen on chain
  await outbox.recoverChainTransactions()
  assert.equal((await saved('claim-2')).status, 'pending')
  receipts.set(winner.hash, receipt)
  await outbox.recoverChainTransactions()
  assert.equal(await saved('claim-2'), undefined)
})

test('a transaction that is only slow stays pending, however long it takes', async () => {
  await outbox.durableTransaction('a', key, intent)
  mine = false
  await assert.rejects(outbox.durableTransaction('slow', key, intent), outbox.TransferPendingError)
  const before = await saved('slow')
  tip += 100_000n; rpcNonce = 20
  await outbox.recoverChainTransactions()
  await assert.rejects(outbox.durableTransaction('other', key, intent), outbox.TransferPendingError)
  assert.deepEqual(await saved('slow'), before)
})

after(async () => {
  Module._load = load
  const client = await db()
  client.close()
  rmSync(directory, { recursive: true, force: true })
})
