/* eslint-disable @typescript-eslint/no-require-imports */
// Deploys JaraDailyClaim (users claim their own UBI from their own wallet) to Celo mainnet. The
// treasury pays the gas, holding the app's treasury signing lock so it never takes a nonce the app
// is using. The contract has no owner and no settings.
//   node --require ./tests/register.cjs scripts/deploy-daily-claim.cjs          (preview)
//   node --require ./tests/register.cjs scripts/deploy-daily-claim.cjs --yes    (deploy)
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const envFile = path.join(root, '.env.production.local')
process.loadEnvFile(envFile)
const { createPublicClient, createWalletClient, http, formatEther, isAddress } = require('viem')
const { privateKeyToAccount } = require('viem/accounts')
const { celo } = require('viem/chains')

async function main() {
  if (process.env.DAILY_CLAIM_CONTRACT) throw new Error(`Already deployed: ${process.env.DAILY_CLAIM_CONTRACT}`)
  const factory = process.env.CLAIMER_FACTORY_ADDRESS
  if (!factory || !isAddress(factory)) throw new Error('CLAIMER_FACTORY_ADDRESS missing')
  if (!process.env.TREASURY_PRIVATE_KEY) throw new Error('TREASURY_PRIVATE_KEY missing')
  const { withMoneyLock } = require('../src/lib/money-lock.ts')
  const art = JSON.parse(fs.readFileSync(path.join(root, 'contracts/artifacts/JaraDailyClaim.json'), 'utf8'))
  const account = privateKeyToAccount(process.env.TREASURY_PRIVATE_KEY)
  const transport = http(process.env.CELO_RPC_URL || 'https://forno.celo.org')
  const pub = createPublicClient({ chain: celo, transport })
  const wallet = createWalletClient({ account, chain: celo, transport })
  console.log(`Deployer (treasury) ${account.address}, ${formatEther(await pub.getBalance({ address: account.address }))} CELO\nClaimer factory     ${factory}`)
  if (!process.argv.includes('--yes')) { console.log('\nPreview only. Add --yes to deploy.'); return }
  const address = await withMoneyLock(`signer:${account.address.toLowerCase()}`, async () => {
    const [latest, pending] = await Promise.all([pub.getTransactionCount({ address: account.address }), pub.getTransactionCount({ address: account.address, blockTag: 'pending' })])
    if (latest !== pending) throw new Error('A treasury transaction is still pending. Try again in a minute.')
    const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode, args: [factory], nonce: latest })
    console.log('tx', hash)
    const r = await pub.waitForTransactionReceipt({ hash })
    if (r.status !== 'success' || !r.contractAddress) throw new Error('Deployment failed')
    return r.contractAddress
  })
  // Public RPC nodes can lag a block behind the one that mined the deployment: retry the read.
  let onchain = null
  for (let i = 0; i < 10 && !onchain; i++) {
    onchain = await pub.readContract({ address, abi: art.abi, functionName: 'factory' }).catch(() => null)
    if (!onchain) await new Promise((r) => setTimeout(r, 3000))
  }
  if (!onchain) throw new Error(`Deployed at ${address}, but could not read it back yet. Check it, then set DAILY_CLAIM_CONTRACT=${address} by hand.`)
  if (onchain.toLowerCase() !== factory.toLowerCase()) throw new Error('Deployed with the wrong factory')
  fs.appendFileSync(envFile, `\nDAILY_CLAIM_CONTRACT=${address}\n`)
  console.log(`\nJaraDailyClaim deployed at ${address} (saved as DAILY_CLAIM_CONTRACT). Restart the app to switch self-claims on.`)
}

main().then(() => process.exit(0), (err) => { console.error(err instanceof Error ? err.message : err); process.exit(1) })
