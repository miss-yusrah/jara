'use client'

import { useCallback, useEffect, useState } from 'react'
import { createPublicClient, createWalletClient, custom, type Address, type Hex } from 'viem'
import { celo } from 'viem/chains'
import { readApiResponse } from '@/lib/api-response'
import { getWalletProvider } from '@/lib/web3auth'
import { walletErrorMessage } from '@/lib/wallet-connect'
import { Icon } from './Icon'

// Claim today's G$ from your own wallet (lib/self-claim.ts). Jara covers the network fee.

type View =
  | { enabled: false }
  | { enabled: true; contract: Address; claimed: boolean; firstClaimBonusGd: number; availableGd: number; autoClaimAt: number; nextPeriodAt: number }

const CLAIM_ABI = [{ type: 'function', name: 'claim', stateMutability: 'nonpayable', inputs: [], outputs: [{ type: 'uint256' }] }] as const
const time = (ms: number) => new Intl.DateTimeFormat('en-NG', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit' }).format(ms)
const gd = (n: number) => `G$ ${Math.floor(n).toLocaleString('en-US')}`

async function post<T>(body: unknown): Promise<T & { pending?: boolean; message?: string }> {
  return readApiResponse(await fetch('/api/claim/self', { method: 'POST', headers: { 'content-type': 'application/json', 'x-self-claim': '1' }, body: JSON.stringify(body) }))
}

export function SelfClaimCard({ rootAddress, onClaimed }: { rootAddress: string | null; onClaimed: (message: string) => void }) {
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
    const result = await post<{ amountGd: number; streak: number; bonusGd?: number; airtimeNgn?: number }>({ action: 'confirm', hash: tx })
    if (result.pending) { setError(result.message ?? 'Still confirming. Check again in a minute.'); return }
    try { localStorage.removeItem(pendingKey) } catch { /* harmless */ }
    setHash(null)
    onClaimed(`You claimed ${gd(result.amountGd)} from your own wallet.${result.airtimeNgn ? ` 🎁 ₦${result.airtimeNgn} airtime added to your Airtime jar.` : ''}${result.bonusGd ? ` Your ${gd(result.bonusGd)} bonus is on its way too.` : ''}`)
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
  return (
    <section className="app-card p-5" aria-label="Claim today’s G$">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight"><Icon name="sun" className="h-5 w-5 text-mandarin" /> Claim today’s G$</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-ink/65">
            {view.claimed
              ? `Claimed for today. The next claim opens at ${time(view.nextPeriodAt)}.`
              : open
                ? `${gd(view.availableGd)} is ready. Claim it from your own wallet; Jara covers the network fee. If you don’t, Jara claims it for you after ${time(view.autoClaimAt)}.`
                : `Nothing to claim right now. The next claim opens at ${time(view.nextPeriodAt)}.`}
          </p>
          {open && view.firstClaimBonusGd > 0 && (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-mandarin/10 px-3 py-1 text-xs font-bold text-mandarin">
              <Icon name="sun" className="h-3.5 w-3.5" /> First time? Get a {gd(view.firstClaimBonusGd)} bonus
            </p>
          )}
        </div>
        {open && (
          <button onClick={claim} disabled={Boolean(busy)} className="app-button shrink-0 bg-forest text-cream hover:bg-forest-soft disabled:opacity-60">
            {busy ? 'Claiming…' : 'Claim'}
          </button>
        )}
      </div>
      {busy && <p className="mt-3 text-sm font-semibold text-forest" role="status">{busy}</p>}
      {hash && <a className="mt-2 inline-block text-xs font-semibold text-forest underline" href={`https://celoscan.io/tx/${hash}`} target="_blank" rel="noreferrer">View your claim on Celoscan</a>}
      {error && <p role="alert" className="mt-3 text-sm font-semibold text-mandarin">{error}</p>}
    </section>
  )
}
