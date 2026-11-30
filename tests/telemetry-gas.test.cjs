/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { affordableCount } = require('../src/lib/telemetry.ts')

const GWEI = 1_000_000_000n
const CELO = 10n ** 18n
const gasFor = (n) => 45_000n + 40_000n * BigInt(n)

test('a batch the reporter can afford is sent whole', () => {
  assert.equal(affordableCount(50, gasFor(50), 11n * CELO, 202n * GWEI), 50)
})

test('a batch it cannot afford shrinks to what it can pay for, with room to spare', () => {
  const balance = 107n * CELO / 1000n // 0.107 CELO, where the log stalled
  const fit = affordableCount(50, gasFor(50), balance, 202n * GWEI)
  assert.ok(fit >= 1 && fit < 50)
  assert.ok(gasFor(fit) * 202n * GWEI * 150n / 100n <= balance)
})

test('nothing is sent when not even one entry is affordable', () => {
  assert.equal(affordableCount(50, gasFor(50), 1000n * GWEI, 202n * GWEI), 0)
  assert.equal(affordableCount(0, 0n, CELO, GWEI), 0)
})
