/* eslint-disable @typescript-eslint/no-require-imports */
// Deploys JaraPartnerPay (partner-app buyers pay Jara from their own wallet, tied to one order) to
// Celo mainnet, paying into the one Jara treasury. The treasury pays the gas, holding the app's treasury
// signing lock so it never takes a nonce the app is using. The contract has no owner and no settings.
//   node --require ./tests/register.cjs scripts/deploy-partner-pay.cjs          (preview)
//   node --require ./tests/register.cjs scripts/deploy-partner-pay.cjs --yes    (deploy)
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const envFile = path.join(root, '.env.production.local')
process.loadEnvFile(envFile)
const { createPublicClient, createWalletClient, http, formatEther } = require('viem')
const { privateKeyToAccount } = require('viem/accounts')
const { celo } = require('viem/chains')

async function main() {
  if (process.env.PARTNER_PAY_CONTRACT) throw new Error(`Already deployed: ${process.env.PARTNER_PAY_CONTRACT}`)
  if (!process.env.TREASURY_PRIVATE_KEY) throw new Error('TREASURY_PRIVATE_KEY missing')
  const token = '0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A' // G$ on Celo
  const { withMoneyLock } = require('../src/lib/money-lock.ts')
  const art = JSON.parse(fs.readFileSync(path.join(root, 'contracts/artifacts/JaraPartnerPay.json'), 'utf8'))
  const account = privateKeyToAccount(process.env.TREASURY_PRIVATE_KEY)
  const transport = http(process.env.CELO_RPC_URL || 'https://forno.celo.org')
  const pub = createPublicClient({ chain: celo, transport })
  const wallet = createWalletClient({ account, chain: celo, transport })
  console.log(`Deployer (treasury) ${account.address}, ${formatEther(await pub.getBalance({ address: account.address }))} CELO\nG$ token            ${token}\nPays into treasury  ${account.address}`)
  if (!process.argv.includes('--yes')) { console.log('\nPreview only. Add --yes to deploy.'); return }
  const address = await withMoneyLock(`signer:${account.address.toLowerCase()}`, async () => {
    const [latest, pending] = await Promise.all([pub.getTransactionCount({ address: account.address }), pub.getTransactionCount({ address: account.address, blockTag: 'pending' })])
    if (latest !== pending) throw new Error('A treasury transaction is still pending. Try again in a minute.')
    const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode, args: [token, account.address], nonce: latest })
    console.log('tx', hash)
    const r = await pub.waitForTransactionReceipt({ hash })
    if (r.status !== 'success' || !r.contractAddress) throw new Error('Deployment failed')
    return r.contractAddress
  })
  // Public RPC nodes can lag a block behind the one that mined the deployment: retry the read.
  let read = null
  for (let i = 0; i < 10 && !read; i++) {
    read = await Promise.all(['token', 'treasury'].map((functionName) => pub.readContract({ address, abi: art.abi, functionName }))).catch(() => null)
    if (!read) await new Promise((r) => setTimeout(r, 3000))
  }
  if (!read) throw new Error(`Deployed at ${address}, but could not read it back yet. Check it, then set PARTNER_PAY_CONTRACT=${address} by hand.`)
  if (read[0].toLowerCase() !== token.toLowerCase() || read[1].toLowerCase() !== account.address.toLowerCase()) throw new Error('Deployed with the wrong token or treasury')
  fs.appendFileSync(envFile, `\nPARTNER_PAY_CONTRACT=${address}\n`)
  console.log(`\nJaraPartnerPay deployed at ${address} (saved as PARTNER_PAY_CONTRACT). Restart the app to switch partner payments on.`)
}

main().then(() => process.exit(0), (err) => { console.error(err instanceof Error ? err.message : err); process.exit(1) })
