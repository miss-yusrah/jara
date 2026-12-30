import { createPublicClient, http, type Chain, type CustomTransport, type WalletClient } from 'viem'
import { celo } from 'viem/chains'

// Getting a person's own wallet onto Celo before it signs anything (claims, challenge entries).
//
// On phones Web3Auth connects MetaMask on Ethereum on purpose (lib/web3auth.ts), and every Jara
// action switches to Celo itself. A switch that is cancelled, needs Celo added first, or returns
// before it lands used to be ignored, so the next step ran on Ethereum: there the claim contract
// doesn't exist and MetaMask users saw 'The contract function "claim" returned no data ("0x")'.

/** Reads and checks straight from Celo, whatever network the wallet happens to be on. */
export const celoReads = createPublicClient({ chain: celo, transport: http('https://forno.celo.org') })

export class WrongNetworkError extends Error {}

const isCancel = (err: unknown) => (err as { code?: unknown })?.code === 4001

/** Switch the wallet to Celo (adding Celo first if it doesn't know it) and check that it landed. */
export async function ensureCelo(wallet: WalletClient<CustomTransport, Chain>, waitMs = 500): Promise<void> {
  const current = async () => { try { return await wallet.getChainId() } catch { return null } }
  if ((await current()) === celo.id) return
  try {
    await wallet.switchChain({ id: celo.id })
  } catch (err) {
    if (isCancel(err)) throw err
    try { await wallet.addChain({ chain: celo }) } catch (e) { if (isCancel(e)) throw e }
    await wallet.switchChain({ id: celo.id }).catch((e) => { if (isCancel(e)) throw e })
  }
  // Phone wallets can answer before the switch has happened.
  for (let i = 0; i < 6; i++) {
    if ((await current()) === celo.id) return
    await new Promise((r) => setTimeout(r, waitMs))
  }
  throw new WrongNetworkError('Your wallet is still on another network. Open your wallet, switch the network to Celo, then tap again.')
}
