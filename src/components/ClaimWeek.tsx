'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useRouter } from 'next/navigation'
import { clientRequest } from '@/lib/client-request'
import { EXAM_OPTIONS } from '@/lib/exam-paper'
import { readApiResponse } from '@/lib/api-response'
import type { ClaimWeekState } from '@/lib/claim-week'
import { Icon } from './Icon'
import { useSheetDialog } from './useSheetDialog'

// Claim Week, Jara's weekly bounty (lib/claim-week.ts): one fixed prize pool of airtime or data a week and
// four ways to win: top claimers, shoppers, daily streaks and study. Like a game, the card shows what to
// do today (claim, a 5-question practice, save it to your notes), each a single tap, then where the
// person stands in each prize, the top claimers, and the free airtime and data in their Airtime jar.

async function call<T>(path: string, body?: unknown): Promise<T> {
  return readApiResponse<T>(await fetch(path, body === undefined
    ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
}
type ExamHome = { balanceGd: number; creditGd: number; sizes: { quick: { priceGd: number } }; movable: { kind: string; label: string; balanceGd: number }[] }

const when = (ms: number) => new Intl.DateTimeFormat('en-NG', { timeZone: 'Africa/Lagos', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', hour12: true }).format(ms)
const naira = (n: number) => `₦${n.toLocaleString('en-US')}`
const medal = (rank: number) => (rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : null)

export function ClaimWeekCard({ refreshKey, claimerActive, claim, onTurnOn, onBuy, page = false }: {
  /** Changes whenever the account might have changed (a claim, a payment), to reload the card. */
  refreshKey: string
  claimerActive: boolean
  /** Today's Claim button (SelfClaimCard, bare). */
  claim?: ReactNode
  /** Where people who haven't turned on G$ yet go to do it. */
  onTurnOn: () => void
  /** Open the airtime sheet for this many naira. */
  onBuy?: (amountNgn: number) => void
  /** On its own page: shown before the start and after the end too. */
  page?: boolean
}) {
  const router = useRouter()
  const [w, setW] = useState<ClaimWeekState | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [exam, setExam] = useState<string>('JAMB')
  const [subject, setSubject] = useState('')
  const [board, setBoard] = useState(false)
  const closeBoard = useCallback(() => setBoard(false), [])
  const load = useCallback(() => {
    call<ClaimWeekState>('/api/claim-week').then(setW).catch(() => setW(null))
  }, [])
  useEffect(() => { load() }, [load, refreshKey])

  // One tap: top up the AI jar from another jar if it's short, write a 5-question paper on their subject, open it.
  const practise = async (topic: string) => {
    setError('')
    try {
      const home = await call<ExamHome>('/api/exams')
      const price = home.sizes.quick.priceGd
      const short = Math.ceil(Math.max(0, price - home.balanceGd - home.creditGd))
      if (short > 0) {
        const from = home.movable.find((j) => j.balanceGd >= short)
        if (!from) { setError(`Your AI jar needs G$ ${price} for a practice. Claim today’s G$ first: half of it goes to your AI jar.`); return }
        setBusy(`Adding G$ ${short} to your AI jar…`)
        await call('/api/jars', { action: 'move', from: from.kind, kind: 'ai', amountGd: String(short), requestId: crypto.randomUUID() })
      }
      setBusy('Writing your 5 questions…')
      // Same request identity as the exam page (ExamPrep), so a retry there never pays twice.
      const payment = clientRequest('exam', topic)
      const paper = await call<{ id: number }>('/api/exams', { topic, requestId: payment.id, size: 'quick' })
      payment.finish()
      router.push(`/app/exam?run=${paper.id}`)
    } catch (err) {
      setBusy('')
      setError(err instanceof Error ? err.message : 'Couldn’t start your practice. Try again.')
    }
  }
  const saveLast = async (examId: number) => {
    setError('')
    setBusy('Saving to your notes…')
    try {
      await call('/api/notes', { examId })
      load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t save it. Try again.')
    } finally { setBusy('') }
  }

  if (!w) return page ? <p className="app-card p-6 text-sm text-ink/55">Loading Claim Week…</p> : null
  const credit = w.airtimeCreditNgn
  if (!page && (w.phase === 'soon' || (w.phase === 'ended' && credit < 50))) return null
  const live = w.phase === 'live'
  const places = w.topPrizesNgn.length
  const last = w.lastWeek
  const done = Number(w.today.claimed) + Number(w.today.practised) + Number(w.today.saved)

  // Kept small on the dashboard: the next mission is open, the rest are one line each, the four prizes are
  // small tiles, and the board and rules sit behind one tap.
  const next = !w.today.claimed ? 1 : !w.today.practised ? 2 : !w.today.saved ? 3 : 0
  return (
    <section className="app-card overflow-hidden" aria-label="Claim Week">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1 bg-forest px-5 py-4 text-cream sm:px-6">
        <div className="min-w-0">
          <p className="text-[11px] font-bold tracking-[0.14em] text-crest uppercase">Claim Week · {live ? `ends ${when(w.weekEnd)}` : w.phase === 'soon' ? `starts ${when(w.startAt)}` : 'ended'}</p>
          <h2 className="mt-1 text-lg font-bold tracking-tight sm:text-xl">Win from {naira(w.poolNgn)} of airtime and data 🎁</h2>
        </div>
        {live && <p className="text-xs font-bold text-cream/80">{done === 3 ? 'All 3 missions done 🎉' : `Today: ${done} of 3 missions`}</p>}
      </div>

      <div className="grid gap-4 p-5 sm:p-6">
        {last && last.totalNgn > 0 && (
          <p className="rounded-2xl bg-crest/30 p-3 text-sm font-semibold">
            🎉 Last week you won {naira(last.totalNgn)} of airtime or data{last.top ? ` (#${last.top.rank} claimer)` : ''}. {last.added ? 'It’s in your Airtime jar.' : 'It’s saved for you and will be added soon.'}
          </p>
        )}

        {live && (
          <ol className="grid gap-2.5">
            <Mission n={1} done={w.today.claimed} open={next === 1} title="Claim your free G$" hint="Half goes to your AI jar, so practice is paid for.">
              {claimerActive ? claim : <button onClick={onTurnOn} className="text-sm font-bold text-forest underline">Turn on G$ to start →</button>}
            </Mission>
            <Mission n={2} done={w.today.practised} open={next === 2} title="Practise 5 exam questions" hint="About 3 minutes, every answer explained.">
              {w.lastTopic ? (
                <button onClick={() => void practise(w.lastTopic!)} disabled={Boolean(busy)} className="app-button min-h-11 max-w-full bg-forest text-sm text-cream hover:bg-forest-soft disabled:opacity-60"><span className="truncate">Start: {w.lastTopic.slice(0, 40)}</span> <Icon name="arrow" className="h-4 w-4 shrink-0" /></button>
              ) : (
                <div className="grid gap-2 sm:grid-cols-[auto_1fr_auto]">
                  <select value={exam} onChange={(e) => setExam(e.target.value)} aria-label="Exam" className="rounded-xl border border-ink/15 bg-white px-3 py-2.5 text-sm font-medium">
                    {EXAM_OPTIONS.map((o) => <option key={o}>{o}</option>)}
                  </select>
                  <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={120} placeholder="Subject, e.g. Biology" aria-label="Subject" className="rounded-xl border border-ink/15 bg-white px-3 py-2.5 text-sm font-medium" />
                  <button onClick={() => void practise(`${exam}: ${subject.trim()}`)} disabled={subject.trim().length < 3 || Boolean(busy)} className="app-button min-h-11 justify-center bg-forest text-sm text-cream hover:bg-forest-soft disabled:opacity-60">Start</button>
                </div>
              )}
            </Mission>
            <Mission n={3} done={w.today.saved} open={next === 3} title="Save it to your notes" hint="One tap keeps it in your Study library to revise later.">
              {w.unsavedPaper
                ? <button onClick={() => void saveLast(w.unsavedPaper!)} disabled={Boolean(busy)} className="app-button-secondary text-sm disabled:opacity-60">Save my last practice to notes</button>
                : <p className="text-xs text-ink/50">Finish a practice first, then tap “Save to my notes” on your results.</p>}
            </Mission>
            {busy && <p role="status" className="text-sm font-semibold text-forest">{busy}</p>}
            {error && <p role="alert" className="text-sm font-semibold text-mandarin">{error}</p>}
          </ol>
        )}

        <div>
          <p className="mb-2 text-xs font-bold tracking-wider text-ink/45 uppercase">4 ways to win · win more than one</p>
          <ul className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <Way icon="🏆" title={`Top ${places} claimers`} prize={`Up to ${naira(w.topPrizesNgn[0] ?? 0)}`}
              rule="Claim on the most days."
              you={w.me.rank ? `#${w.me.rank} · ${w.me.days} day${w.me.days === 1 ? '' : 's'}` : 'Not on the board yet'}
              hit={Boolean(w.winning.top)} />
            <Way icon="🛍️" title="Shoppers" prize={`${naira(w.spendersNgn)} shared`}
              rule={`Buy ${w.spendsNeeded} times: airtime, data, light or practice.`}
              you={`${Math.min(w.me.spends, w.spendsNeeded)} of ${w.spendsNeeded} buys`}
              hit={w.winning.spenderNgn > 0} />
            <Way icon="🔥" title={`${w.streakNeeded}-day streak`} prize={`${naira(w.streakNgn)} shared`}
              rule={`Claim ${w.streakNeeded} days in a row.`}
              you={`${Math.min(w.me.streak, w.streakNeeded)} of ${w.streakNeeded} days`}
              hit={w.winning.streakNgn > 0} />
            <Way icon="🎓" title="Study" prize={`${naira(w.studyNgn)} shared`}
              rule={`Finish ${w.papersNeeded} practices, save ${w.notesNeeded} notes.`}
              you={`${Math.min(w.me.papers, w.papersNeeded)}/${w.papersNeeded} practices · ${Math.min(w.me.notes, w.notesNeeded)}/${w.notesNeeded} notes`}
              hit={w.winning.studyNgn > 0} />
          </ul>
          {live && w.winning.totalNgn > 0 && <p className="mt-2 text-sm font-bold text-forest">If the week ended now, you’d win {naira(w.winning.totalNgn)} of airtime or data.</p>}
        </div>

        {credit >= 50 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#f4f5ef] px-4 py-3">
            <p className="text-sm"><span className="font-bold">{naira(credit)}</span> <span className="text-ink/60">free airtime or data in your Airtime jar</span></p>
            {onBuy && <button onClick={() => onBuy(Math.floor(credit / 50) * 50)} className="app-button min-h-9 bg-crest text-sm text-ink hover:bg-crest-soft">Buy airtime or data</button>}
          </div>
        )}
        {credit > 0 && credit < 50 && <p className="text-xs text-ink/55">{naira(credit)} free airtime saved. Airtime and data start from ₦50, so it adds up with your next prize.</p>}

        <button type="button" onClick={() => setBoard(true)} className="flex min-h-12 items-center justify-between gap-3 rounded-2xl border border-forest/15 px-4 text-left text-sm font-bold text-forest hover:bg-[#f4f5ef]">
          <span>🏆 See the leaderboard{w.me.rank ? ` · you’re #${w.me.rank}` : ''}</span>
          <Icon name="arrow" className="h-4 w-4 shrink-0" />
        </button>
        {board && createPortal(<Leaderboard w={w} onClose={closeBoard} />, document.body)}
      </div>
    </section>
  )
}

function Mission({ n, done, open, title, hint, children }: { n: number; done: boolean; open: boolean; title: string; hint: string; children: ReactNode }) {
  return (
    <li className={`flex gap-3 rounded-2xl ${open ? 'border border-forest/15 p-3.5' : 'px-3.5 py-1'}`}>
      <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-bold ${done ? 'bg-forest text-cream' : open ? 'bg-crest text-ink' : 'bg-ink/5 text-ink/45'}`}>{done ? '✓' : n}</span>
      <div className="min-w-0 flex-1">
        <p className={`text-sm font-bold ${done ? 'text-forest' : open ? '' : 'text-ink/55'}`}>{title}{done ? ' · done' : ''}</p>
        {open && <><p className="mt-0.5 text-xs text-ink/55">{hint}</p><div className="mt-2.5">{children}</div></>}
      </div>
    </li>
  )
}

function Way({ icon, title, prize, rule, you, hit }: { icon: string; title: string; prize: string; rule: string; you: string; hit: boolean }) {
  return (
    <li className={`flex min-w-0 flex-col rounded-2xl p-3 ${hit ? 'bg-crest/25 ring-1 ring-crest' : 'bg-[#f4f5ef]'}`}>
      <p className="text-sm font-bold"><span aria-hidden="true">{icon}</span> {title}</p>
      <p className="text-xs font-bold text-forest">{prize}</p>
      <p className="mt-1 text-[11px] leading-snug text-ink/55">{rule}</p>
      <p className="mt-auto pt-1.5 text-xs font-semibold">{hit ? '✓ ' : ''}{you}</p>
    </li>
  )
}

/** The leaderboard pop-up: everything happening this week, on top of the page. */
function Leaderboard({ w, onClose }: { w: ClaimWeekState; onClose: () => void }) {
  const ref = useSheetDialog(onClose)
  const shared: { icon: string; title: string; ngn: number; count: number; you: boolean }[] = [
    { icon: '🛍️', title: 'Shoppers', ngn: w.spendersNgn, count: w.spenders, you: w.winning.spenderNgn > 0 },
    { icon: '🔥', title: `${w.streakNeeded}-day streak`, ngn: w.streakNgn, count: w.streakers, you: w.winning.streakNgn > 0 },
    { icon: '🎓', title: 'Study', ngn: w.studyNgn, count: w.students, you: w.winning.studyNgn > 0 },
  ]
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/40 sm:items-center sm:p-6" onClick={onClose}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label="Claim Week leaderboard" tabIndex={-1} onClick={(e) => e.stopPropagation()}
        className="max-h-[88vh] w-full overflow-y-auto rounded-t-3xl bg-cream pb-[max(16px,env(safe-area-inset-bottom))] shadow-2xl outline-none sm:max-w-lg sm:rounded-3xl sm:pb-4">
        <div className="sticky top-0 z-10 flex items-start justify-between gap-3 bg-forest px-5 py-4 text-cream">
          <div>
            <p className="text-[11px] font-bold tracking-[0.14em] text-crest uppercase">Leaderboard · this week</p>
            <p className="mt-1 text-sm text-cream/80">{when(w.weekStart)} to {when(w.weekEnd)} · {w.players} {w.players === 1 ? 'player' : 'players'}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 shrink-0 place-items-center rounded-full hover:bg-cream/10"><Icon name="x" className="h-5 w-5" /></button>
        </div>

        <div className="grid gap-4 p-5">
          <div className="overflow-hidden rounded-2xl border border-forest/15 bg-white">
            <p className="border-b border-forest/10 px-4 py-2.5 text-xs font-bold tracking-wider text-ink/45 uppercase">🏆 Top {w.topPrizesNgn.length} claimers</p>
            {w.top.length === 0 ? (
              <p className="px-4 py-4 text-sm text-ink/55">No claims yet this week. Be the first on the board!</p>
            ) : (
              <ol>
                {w.top.map((r) => <Row key={r.rank} rank={r.rank} name={r.me ? `${r.name} (you)` : r.name} days={r.days} me={r.me} prize={w.topPrizesNgn[r.rank - 1]} />)}
                {w.me.rank && w.me.rank > w.top.length && <><li className="px-4 py-1 text-center text-xs text-ink/35">…</li><Row rank={w.me.rank} name="You" days={w.me.days} me /></>}
              </ol>
            )}
          </div>

          <div className="overflow-hidden rounded-2xl border border-forest/15 bg-white">
            <p className="border-b border-forest/10 px-4 py-2.5 text-xs font-bold tracking-wider text-ink/45 uppercase">Shared prizes · qualified so far</p>
            <ul>
              {shared.map((x) => (
                <li key={x.title} className={`flex items-center gap-3 px-4 py-2.5 text-sm ${x.you ? 'bg-crest/25' : ''}`}>
                  <span aria-hidden="true" className="w-7 shrink-0 text-center">{x.icon}</span>
                  <span className="min-w-0 flex-1"><b>{x.title}</b> <span className="text-ink/50">· {naira(x.ngn)} shared</span>{x.you ? <span className="block text-xs font-bold text-forest">✓ You qualify</span> : null}</span>
                  <span className="shrink-0 font-semibold">{x.count} {x.count === 1 ? 'person' : 'people'}</span>
                </li>
              ))}
            </ul>
          </div>

          {w.phase === 'live' && <p className="text-sm font-bold text-forest">{w.winning.totalNgn > 0 ? `If the week ended now, you’d win ${naira(w.winning.totalNgn)} of airtime or data.` : 'Do today’s missions to get on the prize list.'}</p>}

          <p className="text-[11px] leading-relaxed text-ink/50">GoodDollar-verified only, one entry per GoodDollar account. Only claims you make yourself count. Weeks run Monday 1 PM to Monday 1 PM (Nigeria time); a tie goes to whoever got there first; shared prizes are split equally. Prizes are free credit for airtime or data in Jara and can’t be withdrawn.</p>
        </div>
      </div>
    </div>
  )
}

function Row({ rank, name, days, me, prize }: { rank: number; name: string; days: number; me: boolean; prize?: number }) {
  return (
    <li className={`flex items-center gap-3 px-4 py-2.5 text-sm ${me ? 'bg-crest/25 font-bold' : ''}`}>
      <span className="w-7 shrink-0 text-center font-bold text-ink/55">{medal(rank) ?? `#${rank}`}</span>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="shrink-0 text-right font-semibold">{days} day{days === 1 ? '' : 's'}{prize ? <span className="block text-[11px] font-bold text-forest">{naira(prize)}</span> : null}</span>
    </li>
  )
}

/** The only Claim Week item on the dashboard: one slim line that opens the Claim Week page. */
export function ClaimWeekLink({ refreshKey, onOpen }: { refreshKey: string; onOpen: () => void }) {
  const [w, setW] = useState<ClaimWeekState | null>(null)
  useEffect(() => { call<ClaimWeekState>('/api/claim-week').then(setW).catch(() => setW(null)) }, [refreshKey])
  if (!w || (w.phase === 'ended' && w.airtimeCreditNgn < 50)) return null
  const done = Number(w.today.claimed) + Number(w.today.practised) + Number(w.today.saved)
  const note = w.phase === 'soon' ? `Starts ${when(w.startAt)}` : w.phase === 'ended' ? 'See your prizes' : done === 3 ? 'All 3 missions done 🎉' : `Today: ${done} of 3 missions`
  return (
    <a href="#week" onClick={(e) => { e.preventDefault(); onOpen() }}
      className="flex min-w-0 items-center gap-3 rounded-2xl bg-forest px-4 py-3 text-cream transition hover:bg-forest-soft sm:px-5">
      <span aria-hidden="true" className="text-xl">🎁</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm leading-snug font-bold">Claim Week: win from {naira(w.poolNgn)} of airtime and data</span>
        <span className="block text-xs text-cream/70">{note}</span>
      </span>
      <span className="shrink-0 text-sm font-bold text-crest">Open <Icon name="arrow" className="inline h-4 w-4" /></span>
    </a>
  )
}
