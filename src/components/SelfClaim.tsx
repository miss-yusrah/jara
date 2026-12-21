'use client'

import { useCallback, useEffect, useState } from 'react'
import { createPublicClient, createWalletClient, custom, type Address, type Hex } from 'viem'
import { celo } from 'viem/chains'
import { ApiError, readApiResponse } from '@/lib/api-response'
import { getWalletProvider } from '@/lib/web3auth'
import { walletErrorMessage } from '@/lib/wallet-connect'
import { Icon } from './Icon'

// Claim today's G$ from your own wallet (lib/self-claim.ts). Jara covers the network fee.

type View =
  | { enabled: false }
  | { enabled: true; contract: Address; claimed: boolean; firstClaimBonusGd: number; availableGd: number; autoClaimAt: number; nextPeriodAt: number }

const CLAIM_ABI = [{ type: 'function', name: 'claim', stateMutability: 'nonpayable', inputs: [], outputs: [{ type: 'uint256' }] }] as const
const CONFIRM_TRIES = 5
const CONFIRM_WAIT_MS = 3000
const gd = (n: number) => `G$ ${Math.floor(n).toLocaleString('en-US')}`

async function post<T>(body: unknown): Promise<T & { pending?: boolean; message?: string }> {
  return readApiResponse(await fetch('/api/claim/self', { method: 'POST', headers: { 'content-type': 'application/json', 'x-self-claim': '1' }, body: JSON.stringify(body) }))
}

/** `bare`: just the line and the Claim button, for inside another card (the free airtime card). */
export function SelfClaimCard({ rootAddress, onClaimed, bare = false }: { rootAddress: string | null; onClaimed: (message: string) => void; bare?: boolean }) {
  const [view, setView] = useState<View | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [hash, setHash] = useState<Hex | null>(null)
  const pendingKey = rootAddress ? `jara:self-claim:${rootAddress.toLowerCase()}` : ''

  const refresh = useCallback(async () => {
    const next = await readApiResponse<View>(await fetch('/api/claim/self', { cache: 'no-store' }))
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
    void fetch('/api/claim/self', { cache: 'no-store' }).then((r) => readApiResponse<View>(r)).then((v) => { if (active) setView(v) }).catch(() => { if (active) setView({ enabled: false }) })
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

  if (!view?.enabled || !rootAddress) return null

  const claim = async () => {
    setError('')
    try {
      setBusy('Getting your wallet ready…')
      const ready = await post<{ contract: Address; data: Hex; gasSent: string | null }>({ action: 'prepare' })
      const provider = await getWalletProvider()
      const wallet = createWalletClient({ chain: celo, transport: custom(provider) })
      const [account] = await wallet.requestAddresses()
      if (!account || account.toLowerCase() !== rootAddress.toLowerCase()) throw new Error('Switch to the verified wallet connected to your Jara account.')
      await wallet.switchChain({ id: celo.id }).catch(() => wallet.addChain({ chain: celo }))
      const pub = createPublicClient({ chain: celo, transport: custom(provider) })
      const { request } = await pub.simulateContract({ account, address: ready.contract, abi: CLAIM_ABI, functionName: 'claim' })
      setBusy('Confirm the claim in your wallet…')
      const tx = await wallet.writeContract(request)
      try { localStorage.setItem(pendingKey, tx) } catch { /* the server still records it from the chain */ }
      setHash(tx)
      await confirm(tx)
    } catch (err) {
      setError(walletErrorMessage(err))
      await refresh().catch(() => undefined)
    } finally {
      setBusy('')
    }
  }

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
          <button onClick={claim} disabled={Boolean(busy)} className="app-button shrink-0 bg-forest text-cream hover:bg-forest-soft disabled:opacity-60">
            {busy ? 'Claiming…' : 'Claim'}
          </button>
        )}
      </div>
      {busy && <p className="mt-2 text-sm font-semibold text-forest" role="status">{busy}</p>}
      {hash && <a className="mt-2 inline-block text-xs font-semibold text-forest underline" href={`https://celoscan.io/tx/${hash}`} target="_blank" rel="noreferrer">View your claim on Celoscan</a>}
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-mandarin">{error}</p>}
    </section>
  )
}
