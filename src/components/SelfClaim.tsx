'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createWalletClient, custom, type Address, type EIP1193Provider, type Hex } from 'viem'
import { celo } from 'viem/chains'
import { ApiError, readApiResponse } from '@/lib/api-response'
import { getWalletProvider, isMiniPay, loginRestoreFailure, resumePending, resumeWallet, switchWallet } from '@/lib/web3auth'
import type { ClaimStep } from '@/lib/self-claim-report'
import { celoReads, ensureCelo, WrongNetworkError } from '@/lib/celo-wallet'
import { walletErrorMessage } from '@/lib/wallet-connect'
import { Icon } from './Icon'

// Claim today's G$ from your own wallet (lib/self-claim.ts). Jara covers the network fee.

type View =
  | { enabled: false }
  | { enabled: true; contract: Address; claimed: boolean; firstClaimBonusGd: number; availableGd: number; autoClaimAt: number; nextPeriodAt: number }

const CLAIM_ABI = [{ type: 'function', name: 'claim', stateMutability: 'nonpayable', inputs: [], outputs: [{ type: 'uint256' }] }] as const
const CONFIRM_TRIES = 5
const CONFIRM_WAIT_MS = 3000
// Getting the fee ready can wait behind the treasury, which pays for everyone one at a time. While the
// first try is still running the account is locked ("still processing another request"): wait and ask
// again quietly. Safe to repeat: one fee per person per claim day.
const PREPARE_TRIES = 10
const PREPARE_WAIT_MS = 6000
const LOAD_TRIES = 3
const gd = (n: number) => `G$ ${Math.floor(n).toLocaleString('en-US')}`

const LOGIN_LOST = 'Your sign-in didn’t come back to Jara. Tap Claim to try again.'
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

/** Tell Jara which wallet step failed (never blocks, never throws). */
export function report(step: ClaimStep, err: unknown) {
  const e = err as { code?: unknown; message?: unknown; shortMessage?: unknown }
  const message = String(e?.shortMessage ?? e?.message ?? err ?? '').slice(0, 300)
  void fetch('/api/claim/self', { method: 'POST', headers: { 'content-type': 'application/json', 'x-self-claim': '1' }, body: JSON.stringify({ action: 'report', step, message, code: typeof e?.code === 'number' ? e.code : null }), keepalive: true }).catch(() => undefined)
}

class WrongWallet extends Error {}

async function post<T>(body: unknown): Promise<T & { pending?: boolean; message?: string }> {
  return readApiResponse(await fetch('/api/claim/self', { method: 'POST', headers: { 'content-type': 'application/json', 'x-self-claim': '1' }, body: JSON.stringify(body) }))
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The claim card's state. A Celo node that is briefly behind must not hide the card: ask again. */
async function loadView(): Promise<View> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await readApiResponse<View>(await fetch('/api/claim/self', { cache: 'no-store' }))
    } catch (err) {
      if (attempt >= LOAD_TRIES - 1 || (err instanceof ApiError && !err.retryable)) throw err
      await wait(1500 * (attempt + 1))
    }
  }
}

/** prepare, asked again while Jara is still busy with the first try (or the connection dropped). */
async function prepare(onWait: () => void) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await post<{ contract: Address; data: Hex; gasSent: string | null }>({ action: 'prepare' })
    } catch (err) {
      if (attempt >= PREPARE_TRIES - 1 || !(err instanceof ApiError && err.retryable)) throw err
      onWait()
      await wait(PREPARE_WAIT_MS)
    }
  }
}

/** `bare`: just the line and the Claim button, for inside another card (the free airtime card). */
export function SelfClaimCard({ rootAddress, onClaimed, bare = false }: { rootAddress: string | null; onClaimed: (message: string) => void; bare?: boolean }) {
  const [view, setView] = useState<View | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [hash, setHash] = useState<Hex | null>(null)
  const pendingKey = rootAddress ? `jara:self-claim:${rootAddress.toLowerCase()}` : ''

  const refresh = useCallback(async () => {
    const next = await loadView()
    setView(next)
    return next
  }, [])

  const confirm = useCallback(async (tx: Hex) => {
    setBusy('Confirming your claim…')
    type Confirmed = { amountGd: number; streak: number; bonusGd?: number; claimWeek?: boolean }
    // A claim that just went through can take a few seconds to show everywhere on the network, so a
    // first check can come back "not yet" or fail. Check again quietly before showing anything.
    let result: Confirmed & { pending?: boolean; message?: string } = { amountGd: 0, streak: 0, pending: true }
    for (let attempt = 0; attempt < CONFIRM_TRIES; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, CONFIRM_WAIT_MS))
      try {
        result = await post<Confirmed>({ action: 'confirm', hash: tx })
      } catch (err) {
        if (!(err instanceof ApiError && err.retryable) || attempt === CONFIRM_TRIES - 1) throw err
        continue
      }
      if (!result.pending) break
    }
    if (result.pending) { setError(result.message ?? 'Still confirming. Check again in a minute.'); return }
    try { localStorage.removeItem(pendingKey) } catch { /* harmless */ }
    setHash(null)
    onClaimed(`You claimed ${gd(result.amountGd)} from your own wallet.${result.claimWeek ? ' 🗓️ Today counts for Claim Week.' : ''}${result.bonusGd ? ` Your ${gd(result.bonusGd)} bonus is on its way too.` : ''}`)
    await refresh()
  }, [onClaimed, pendingKey, refresh])

  useEffect(() => {
    let active = true
    void loadView().then((v) => { if (active) setView(v) }).catch(() => { if (active) setView({ enabled: false }) })
    // A claim sent before the page closed: record it now.
    let saved: string | null = null
    try { saved = pendingKey ? localStorage.getItem(pendingKey) : null } catch { /* storage unavailable */ }
    if (saved && /^0x[0-9a-fA-F]{64}$/.test(saved)) {
      const tx = saved as Hex
      void Promise.resolve().then(async () => {
        if (!active) return
        setHash(tx)
        try { await confirm(tx) } catch (err) { if (active) setError(walletErrorMessage(err)) } finally { if (active) setBusy('') }
      })
    }
    return () => { active = false }
  }, [confirm, pendingKey])

  // `resumed`: the wallet a phone login brought back after leaving the page for Google or the email code.
  const claim = async (resumed?: EIP1193Provider) => {
    if (!rootAddress) return
    setError('')
    let step: ClaimStep = 'prepare'
    try {
      setBusy('Getting your wallet ready…')
      const ready = await prepare(() => setBusy('Still getting your wallet ready. Jara is busy, this can take a minute…'))
      step = 'sign-in'
      if (!resumed && !isMiniPay()) setBusy('Sign in to your wallet: Google, or the code Web3Auth emails you…')
      const provider = resumed ?? await getWalletProvider('self-claim')
      const wallet = createWalletClient({ chain: celo, transport: custom(provider) })
      const [account] = await wallet.requestAddresses()
      if (!account || account.toLowerCase() !== rootAddress.toLowerCase()) {
        step = 'wrong-wallet'
        // Signed in with another Google account or email, so Web3Auth made a different wallet. Sign
        // that one out, so the next tap asks again instead of reusing it.
        await switchWallet().catch(() => undefined)
        throw new WrongWallet(account
          ? `You signed in to a different wallet (${short(account)}). Your verified wallet is ${short(rootAddress)}. Tap Claim again and pick that one: in MetaMask or another wallet app, switch to that account; with Google or email, use the same one you verified with.`
          : 'Your wallet didn’t share an address. Tap Claim to try again.')
      }
      step = 'switch-chain'
      setBusy('Switching your wallet to Celo…')
      await ensureCelo(wallet)
      step = 'simulate'
      // Checked on Celo itself, never through the wallet (which may still answer for another network).
      const { request } = await celoReads.simulateContract({ account, address: ready.contract, abi: CLAIM_ABI, functionName: 'claim' })
      step = 'sign'
      setBusy('Confirm the claim in your wallet…')
      const tx = await wallet.writeContract(request)
      try { localStorage.setItem(pendingKey, tx) } catch { /* the server still records it from the chain */ }
      setHash(tx)
      step = 'confirm'
      await confirm(tx)
    } catch (err) {
      if (step !== 'prepare') report(step, err)
      setError(err instanceof WrongWallet || err instanceof WrongNetworkError ? err.message : walletErrorMessage(err))
      await refresh().catch(() => undefined)
    } finally {
      setBusy('')
    }
  }

  // Back from a phone login (Google or the email code leave the page): carry on with the claim
  // the person tapped, once, instead of showing Claim again.
  const resumeTried = useRef(false)
  const claimable = Boolean(view?.enabled && !view.claimed && view.availableGd > 0 && rootAddress)
  useEffect(() => {
    if (!claimable || resumeTried.current || !resumePending('self-claim')) return
    resumeTried.current = true
    void (async () => {
      setBusy('Finishing your sign-in…')
      const provider = await resumeWallet('self-claim').catch(() => null)
      if (provider) return claim(provider)
      setBusy('')
      report('sign-in', new Error(`login redirect returned without a wallet: ${loginRestoreFailure() ?? 'unknown'}`))
      setError(LOGIN_LOST)
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the card can claim
  }, [claimable])

  if (!view?.enabled || !rootAddress) return null

  const open = !view.claimed && view.availableGd > 0
  // Only while there is something to claim (or a claim in progress): once done, the card goes away.
  if (!open && !busy && !hash && !error) return null
  return (
    <section className={bare ? '' : 'app-card px-5 py-4'} aria-label="Claim today’s G$">
      <div className="flex items-center justify-between gap-4">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          {!bare && <Icon name="sun" className="h-5 w-5 text-mandarin" />}
          <span className="font-bold">{open ? `${gd(view.availableGd)} ready to claim` : 'Claim today’s G$'}</span>
          {open && view.firstClaimBonusGd > 0 && <span className="rounded-full bg-mandarin/10 px-2.5 py-0.5 text-xs font-bold text-mandarin">+{gd(view.firstClaimBonusGd)} first-time bonus</span>}
        </p>
        {open && (
          <button onClick={() => void claim()} disabled={Boolean(busy)} className="app-button shrink-0 bg-forest text-cream hover:bg-forest-soft disabled:opacity-60">
            {busy ? 'Claiming…' : 'Claim'}
          </button>
        )}
      </div>
      {open && !busy && !error && !hash && !isMiniPay() && <p className="mt-1.5 text-xs text-ink/55">You’ll sign in to your wallet first (Google, an email code, or your wallet app). Use the same one you verified with.</p>}
      {busy && <p className="mt-2 text-sm font-semibold text-forest" role="status">{busy}</p>}
      {hash && <a className="mt-2 inline-block text-xs font-semibold text-forest underline" href={`https://celoscan.io/tx/${hash}`} target="_blank" rel="noreferrer">View your claim on Celoscan</a>}
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-mandarin">{error}</p>}
    </section>
  )
}
