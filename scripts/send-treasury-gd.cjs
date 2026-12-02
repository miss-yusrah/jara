/* eslint-disable @typescript-eslint/no-require-imports */
// Operator: send G$ from the treasury, through the app's durable outbox (so it never clashes with the
// app's own treasury transactions, and a re-run with the same --id never sends twice).
//
//   node --require ./tests/register.cjs scripts/send-treasury-gd.cjs <to> <amountGd> --id <label>          (preview)
//   node --require ./tests/register.cjs scripts/send-treasury-gd.cjs <to> <amountGd> --id <label> --yes    (send)
const path = require('node:path')
const root = path.resolve(__dirname, '..')
process.loadEnvFile(path.join(root, '.env.production.local'))
const { parseEther, formatEther, isAddress, getAddress } = require('viem')

async function main() {
  const [to, amountGd] = process.argv.slice(2)
  const idAt = process.argv.indexOf('--id')
  const label = idAt > 0 ? process.argv[idAt + 1] : ''
  const yes = process.argv.includes('--yes')
  if (!to || !isAddress(to) || !/^\d+(\.\d+)?$/.test(amountGd ?? '') || !/^[a-zA-Z0-9_-]{3,40}$/.test(label ?? '')) {
    throw new Error('Usage: send-treasury-gd.cjs <to> <amountGd> --id <label> [--yes]')
  }
  const chain = require('../src/lib/chain.ts')
  if (process.env.CHAIN_MODE !== 'celo') throw new Error('Not on real G$ (CHAIN_MODE is not celo)')
  const from = chain.treasuryAddress()
  const amount = parseEther(amountGd)
  const balance = await chain.gdBalance(from)
  const operationId = `admin-send:${label}`
  console.log(`From treasury ${from}\nTo            ${getAddress(to)}\nAmount        G$ ${Number(amountGd).toLocaleString('en-US')}\nTreasury has  G$ ${Number(formatEther(balance)).toLocaleString('en-US')}\nOperation     ${operationId}`)
  if (amount > balance) throw new Error('The treasury does not hold that much G$. Nothing sent.')
  if (!yes) { console.log('\nPreview only. Add --yes to send.'); return }
  const hash = await chain.sendGdFromTreasury(getAddress(to), amount, operationId)
  console.log(`\nSent. https://celoscan.io/tx/${hash}`)
}

main().then(() => process.exit(0), (err) => { console.error(err instanceof Error ? err.message : err); process.exit(1) })
