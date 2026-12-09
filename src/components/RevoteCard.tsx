'use client'

import { useEffect, useState } from 'react'
import { createPublicClient, http, type Address } from 'viem'
import { celo } from 'viem/chains'
import { flowAllocation, readFlowSnapshot } from '@/lib/flowstate'
import { FlowVote } from './FlowVote'
import { Icon } from './Icon'

// After each Flowstate refresh, returning voters get more votes (10 → 20 → 30…). This card tells
// someone who already votes for Jara that they have new votes to give, and lets them revote in place.
// It shows nothing when they have no new votes, can't vote, or the airtime card is already asking.

const client = createPublicClient({ chain: celo, transport: http() })
const laterKey = (root: string, max: bigint) => `jara:revote-later:${root.toLowerCase()}:${max}`

export function RevoteCard({ rootAddress, hidden, flash }: { rootAddress: string; hidden: boolean; flash: (text: string) => void }) {
  const [votes, setVotes] = useState<{ current: bigint; maximum: bigint } | null>(null)
  const [open, setOpen] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    let alive = true
    readFlowSnapshot(client, rootAddress.toLowerCase() as Address)
      .then((s) => {
        if (!alive || !s.verified || !s.recipientActive) return
        const { current, maximum } = flowAllocation(s)
        let later = false
        try { later = sessionStorage.getItem(laterKey(rootAddress, maximum)) === '1' } catch { /* private browsing */ }
        // Only returning voters with votes to add; a first vote is asked for by the airtime card.
        if (current > 0n && maximum > current && !later) setVotes({ current, maximum })
      })
      .catch(() => { /* no card if Flowstate can't be read */ })
    return () => { alive = false }
  }, [rootAddress])

  if (!votes || done || hidden) return null
  const extra = votes.maximum - votes.current

  return (
    <section className="app-card overflow-hidden" aria-label="New votes for Jara">
      <div className="flex items-start justify-between gap-4 bg-[#edf2e8] px-5 py-4 sm:px-6">
        <div>
          <p className="text-[11px] font-bold tracking-[0.14em] text-forest/70 uppercase">GoodBuilders · Flowstate</p>
          <h2 className="mt-1 text-xl font-bold tracking-tight">You have {String(extra)} new vote{extra === 1n ? '' : 's'} 🗳️</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-ink/65">
            Flowstate has refreshed the votes. You give Jara {String(votes.current)} now and can give {String(votes.maximum)}. Revote to keep supporting Jara. It’s free: Jara covers the network fee.
          </p>
        </div>
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-white text-forest"><Icon name="check" className="h-5 w-5" /></span>
      </div>
      <div className="p-5 sm:p-6">
        {open ? (
          <FlowVote key={rootAddress} rootAddress={rootAddress} onVoted={() => {
            // FlowVote also calls this on load if they already give Jara something: only a full vote closes the card.
            void readFlowSnapshot(client, rootAddress.toLowerCase() as Address).then((s) => {
              const { current, maximum } = flowAllocation(s)
              if (current >= maximum) { setDone(true); flash('Thank you! Jara has all your votes 💚') }
            }).catch(() => undefined)
          }} />
        ) : (
          <div className="flex flex-wrap items-center gap-4">
            <button onClick={() => setOpen(true)} className="app-button bg-forest text-cream hover:bg-forest-soft">Revote for Jara <Icon name="arrow" className="h-4 w-4" /></button>
            <button onClick={() => {
              try { sessionStorage.setItem(laterKey(rootAddress, votes.maximum), '1') } catch { /* it just shows again */ }
              setDone(true)
            }} className="text-sm font-semibold text-ink/55 underline hover:text-forest">Later</button>
          </div>
        )}
      </div>
    </section>
  )
}
