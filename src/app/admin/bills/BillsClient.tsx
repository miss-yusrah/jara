'use client'

import { useCallback, useEffect, useState } from 'react'
import { Icon } from '@/components/Icon'

interface Bill {
  activityId: number
  createdAt: number
  status: string
  kind: string
  network: string | null
  phoneEnd: string | null
  amountNgn: number
  gd: string
  creditGd: string
  provider: string | null
  reference: string | null
  phase: string | null
  liveState: string
  liveMessage: string | null
  resolvable: boolean
}

type Choice = 'resend' | 'refund'

const KEY_STORE = 'jara_admin_key'
const ngn = (n: number) => `₦${Math.round(n).toLocaleString()}`
const gd = (s: string) => `G$ ${Math.round(Number(s)).toLocaleString()}`
const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60_000)
  return m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`
}

const LIVE: Record<string, { label: string; tone: string }> = {
  not_found: { label: 'FalconPay has no record', tone: 'bg-red-100 text-red-800' },
  pending: { label: 'FalconPay: pending', tone: 'bg-amber-100 text-amber-900' },
  success: { label: 'FalconPay: delivered', tone: 'bg-green-100 text-green-800' },
  failed: { label: 'FalconPay: failed', tone: 'bg-green-100 text-green-800' },
  error: { label: 'FalconPay lookup failed', tone: 'bg-red-100 text-red-800' },
  unknown: { label: 'Not sent to FalconPay yet', tone: 'bg-ink/8 text-ink/70' },
}

function readKey(): string {
  try {
    return localStorage.getItem(KEY_STORE) ?? ''
  } catch {
    return ''
  }
}

export function BillsClient() {
  const [key, setKey] = useState('')
  const [draftKey, setDraftKey] = useState('')
  const [bills, setBills] = useState<Bill[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<{ id: number; choice: Choice; force: boolean } | null>(null)

  const call = useCallback(async (k: string, body?: { activityId: number; action: Choice; force: boolean }) => {
    setBusy(body ? `${body.activityId}` : 'load')
    setError(null)
    try {
      const res = await fetch('/api/admin/bills', {
        method: body ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${k}`, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
      const json = await res.json()
      if (json.bills) setBills(json.bills as Bill[])
      if (res.status === 401) throw new Error(json.error ?? 'Wrong admin key')
      if (body) setNotice(`Bill #${body.activityId}: ${json.message ?? json.error ?? 'done'}`)
      else if (!res.ok) throw new Error(json.error ?? 'Request failed')
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed')
      return false
    } finally {
      setBusy(null)
      setConfirm(null)
    }
  }, [])

  useEffect(() => {
    const k = readKey()
    if (!k) return
    // Restoring a saved key from browser storage once on mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setKey(k)
    void call(k)
  }, [call])

  const signIn = async () => {
    if (await call(draftKey)) {
      setKey(draftKey)
      try {
        localStorage.setItem(KEY_STORE, draftKey)
      } catch {}
    }
  }

  if (!key || !bills) {
    return (
      <main className="grid min-h-screen place-items-center bg-[#f7f8f2] px-4">
        <div className="app-card w-full max-w-sm p-6">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-[#edf2e8] text-forest">
            <Icon name="bolt" className="h-6 w-6" />
          </span>
          <h1 className="mt-4 text-2xl font-bold">Processing bills</h1>
          <p className="mt-1 text-sm font-semibold text-ink/60">Operator only. Enter the ADMIN_KEY from the server env.</p>
          <input
            type="password"
            value={draftKey}
            onChange={(e) => setDraftKey(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && signIn()}
            placeholder="Admin key"
            className="mt-4 w-full rounded-xl border-2 border-ink/20 bg-white px-4 py-3 font-semibold outline-none focus:border-ink"
          />
          {error && <p className="mt-2 text-sm font-bold text-red-700">{error}</p>}
          <button onClick={signIn} disabled={Boolean(busy) || !draftKey} className="app-button mt-4 w-full justify-center bg-forest text-cream hover:bg-forest-soft disabled:opacity-60">
            {busy ? 'Checking…' : 'Open'}
          </button>
        </div>
      </main>
    )
  }

  const stuck = bills.filter((b) => b.resolvable).length

  return (
    <main className="jara-app min-h-screen pb-16">
      <header className="app-topbar">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4 sm:px-6">
          <p className="flex items-center gap-2 text-xl font-bold">
            <span className="grid h-9 w-9 place-items-center rounded-[12px] bg-forest text-crest">
              <Icon name="bolt" className="h-5 w-5" />
            </span>
            Processing bills
          </p>
          <button onClick={() => call(key)} className="app-button-secondary">
            {busy === 'load' ? 'Checking FalconPay…' : 'Refresh'}
          </button>
        </div>
      </header>

      <div className="mx-auto grid max-w-5xl gap-4 px-4 pt-8 sm:px-6">
        <section className="app-card p-6">
          <p className="text-3xl font-bold">{bills.length} processing · {stuck} need a decision</p>
          <p className="mt-2 text-sm leading-relaxed text-ink/60">
            Top up FalconPay first. Bills FalconPay marks delivered or failed settle by themselves within a minute (failed ones are refunded).
            For the rest: <b>Resend</b> buys it again under the same reference, which FalconPay rejects as a duplicate if it already exists, so it can&apos;t deliver twice.
            <b> Refund</b> returns the G$ or credit to the person. Both send the person a message.
          </p>
          {notice && <p className="mt-3 rounded-xl bg-[#edf2e8] px-4 py-2.5 text-sm font-semibold text-forest">{notice}</p>}
          {error && <p className="mt-3 text-sm font-bold text-red-700">{error}</p>}
        </section>

        {bills.length === 0 && <p className="app-card p-8 text-center font-semibold text-ink/55">Nothing is processing. All clear.</p>}

        {bills.map((b) => {
          const live = LIVE[b.liveState] ?? LIVE.unknown
          const forcing = b.liveState === 'pending'
          return (
            <section key={b.activityId} className="app-card p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-lg font-bold capitalize">
                    {b.kind} {b.network ? `· ${b.network.toUpperCase()}` : ''} · {ngn(b.amountNgn)}
                  </p>
                  <p className="mt-1 text-sm text-ink/60">
                    #{b.activityId} · {ago(b.createdAt)} · {b.phoneEnd ? `phone ••${b.phoneEnd} · ` : ''}{gd(b.gd)}
                    {Number(b.creditGd) > 0 ? ` (${gd(b.creditGd)} from credit)` : ''}
                  </p>
                  <p className="mt-1 font-mono text-xs text-ink/50">{b.reference ?? 'no reference'} · step: {b.phase ?? 'legacy'} · {b.status}</p>
                </div>
                <span className={`rounded-full px-3 py-1 text-xs font-bold ${live.tone}`}>{live.label}</span>
              </div>
              {b.liveMessage && <p className="mt-2 text-sm text-ink/55">FalconPay says: {b.liveMessage}</p>}

              {b.resolvable && (
                <div className="mt-4">
                  {forcing && (
                    <p className="mb-3 rounded-xl bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
                      FalconPay still calls this pending. Search for <span className="font-mono">{b.reference}</span> in the FalconPay dashboard first, and only resolve it if there is no such order.
                    </p>
                  )}
                  {confirm?.id === b.activityId ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">{confirm.choice === 'resend' ? `Buy ${ngn(b.amountNgn)} of ${b.kind} again now?` : `Refund ${gd(b.gd)} to the person?`}</span>
                      <button disabled={Boolean(busy)} onClick={() => call(key, { activityId: b.activityId, action: confirm.choice, force: confirm.force })} className="app-button bg-forest text-cream hover:bg-forest-soft disabled:opacity-60">
                        {busy === `${b.activityId}` ? 'Working…' : 'Yes, do it'}
                      </button>
                      <button disabled={Boolean(busy)} onClick={() => setConfirm(null)} className="app-button-secondary">Cancel</button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <button disabled={Boolean(busy)} onClick={() => setConfirm({ id: b.activityId, choice: 'resend', force: forcing })} className="app-button bg-forest text-cream hover:bg-forest-soft disabled:opacity-60">
                        Resend
                      </button>
                      <button disabled={Boolean(busy)} onClick={() => setConfirm({ id: b.activityId, choice: 'refund', force: forcing })} className="app-button-secondary disabled:opacity-60">
                        Refund
                      </button>
                    </div>
                  )}
                </div>
              )}
            </section>
          )
        })}
      </div>
    </main>
  )
}
