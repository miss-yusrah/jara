'use client'

import { useEffect, useState } from 'react'
import { readApiResponse, responseMessage } from '@/lib/api-response'
import type { ExamWeekState } from '@/lib/exam-week'

// Exam Week on the exam prep page: your study squad (create, join with a code, invite), your squad's
// points, the leaderboard and the rules. Practice papers themselves are taken below, as usual.

async function call(body?: object): Promise<ExamWeekState> {
  const res = await fetch('/api/exam-week', body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined)
  return readApiResponse<ExamWeekState>(res)
}

const fmt = (n: number) => n.toLocaleString('en-US')
const dateLabel = (ms: number) => new Date(ms).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

export function ExamWeekPanel({ initialCode, inviteLink }: { initialCode: string; inviteLink: string | null }) {
  const [state, setState] = useState<ExamWeekState | null>(null)
  const [name, setName] = useState('')
  const [code, setCode] = useState(initialCode)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [showRules, setShowRules] = useState(false)

  useEffect(() => { call().then(setState).catch((e) => setError(responseMessage(e))) }, [])

  const act = async (body: object) => {
    setBusy(true); setError('')
    try { setState(await call(body)) } catch (e) { setError(responseMessage(e)) } finally { setBusy(false) }
  }

  if (!state) return error ? <p className="mb-8 text-sm text-red-800">{error}</p> : null
  const r = state.rules
  const squad = state.me?.squad
  const joinLink = squad && typeof window !== 'undefined' ? `${window.location.origin}/app/exam?squad=${squad.code}` : ''
  const shareText = squad
    ? `Join my study squad "${squad.name}" for Jara Exam Week 📚 Practise for your exams, earn points together, win prizes. Squad code: ${squad.code}\n${joinLink}${inviteLink ? `\nNew to Jara? Start here: ${inviteLink}` : ''}`
    : ''

  return (
    <section className="mb-10 overflow-hidden rounded-3xl bg-forest text-cream">
      <div className="p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs font-bold tracking-[0.16em] text-crest uppercase">
            {state.phase === 'live' ? '● Live now' : state.phase === 'soon' ? 'Starts soon' : 'Ended'} · Exam Week{state.repeats ? ` ${state.week}` : ''}
          </p>
          <p className="text-xs text-cream/70">{state.phase === 'soon' ? `Starts ${dateLabel(state.startAt)}` : state.phase === 'live' ? `Ends ${dateLabel(state.endAt - 60_000)}` : 'Winners get Jara credit'}</p>
        </div>
        <h2 className="mt-3 text-3xl leading-tight font-bold">Study with your squad. Win together.</h2>
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-cream/80">
          Form a squad of up to {r.squadSize} friends. Every practice paper you finish earns points. Score {r.passPercent}% or more and get half your G$ back. Get them all right and it’s free.
        </p>

        {state.lastWeek && state.lastWeek.winners.length > 0 && (
          <div className="mt-4 rounded-2xl bg-cream/10 p-4 text-sm">
            <p className="font-bold">Last week’s winners</p>
            <p className="mt-1 text-cream/85">{state.lastWeek.winners.map((w) => `${w.rank}. ${w.name}`).join(' · ')}</p>
            {state.lastWeek.mine && (
              <p className="mt-1 font-semibold text-crest">
                Your squad finished #{state.lastWeek.mine.rank}{state.lastWeek.mine.prizeGd > 0 ? `: G$ ${fmt(state.lastWeek.mine.prizeGd)} each in Jara credit` : ''}. Your squad carries on this week.
              </p>
            )}
          </div>
        )}

        {error && <p role="alert" className="mt-4 rounded-xl bg-[#fde8e2] p-3 text-sm font-semibold text-[#8a2a12]">{error}</p>}

        {state.me && !squad && state.phase !== 'ended' && (
          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            <form onSubmit={(e) => { e.preventDefault(); void act({ action: 'create', name }) }} className="rounded-2xl bg-cream/10 p-4">
              <p className="font-bold">Start a squad</p>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="e.g. UNILAG Medics" className="mt-2 w-full rounded-xl border-0 bg-white p-3 text-ink" />
              <button disabled={busy || name.trim().length < 2} className="mt-2 w-full rounded-xl bg-mandarin p-3 font-bold text-white disabled:opacity-50">Create squad</button>
            </form>
            <form onSubmit={(e) => { e.preventDefault(); void act({ action: 'join', code }) }} className="rounded-2xl bg-cream/10 p-4">
              <p className="font-bold">Join a friend’s squad</p>
              <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={8} placeholder="Squad code" className="mt-2 w-full rounded-xl border-0 bg-white p-3 font-mono tracking-widest text-ink uppercase" />
              <button disabled={busy || code.trim().length < 4} className="mt-2 w-full rounded-xl bg-cream p-3 font-bold text-forest disabled:opacity-50">Join squad</button>
            </form>
          </div>
        )}

        {squad && (
          <div className="mt-6 rounded-2xl bg-cream p-5 text-ink">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-lg font-bold">{squad.name}</p>
              <p className="text-sm font-bold text-forest">{fmt(squad.points)} pts{squad.rank > 0 ? ` · #${squad.rank}` : ''}</p>
            </div>
            {!squad.eligible && (
              <p className="mt-2 rounded-xl bg-[#faf4dc] p-3 text-xs font-semibold text-ink/75">
                {r.minVerified - squad.verified} more verified member{r.minVerified - squad.verified === 1 ? '' : 's'} to get on the leaderboard. Invite friends and help them verify.
              </p>
            )}
            <ul className="mt-3 divide-y divide-ink/8">
              {squad.members.map((m, i) => (
                <li key={i} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span className="font-semibold">{m.name} {m.verified ? '✓' : <span className="text-xs font-normal text-ink/50">(not verified yet)</span>}</span>
                  <span className="shrink-0 text-ink/60">{m.practisedToday ? '🔥 ' : ''}{fmt(m.points)} pts · {m.papers} paper{m.papers === 1 ? '' : 's'}</span>
                </li>
              ))}
            </ul>
            {squad.members.length < r.squadSize && state.phase !== 'ended' && (
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                <a href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noreferrer" className="rounded-xl bg-forest p-3 text-center text-sm font-bold text-cream">Invite on WhatsApp</a>
                <button type="button" onClick={() => { void navigator.clipboard?.writeText(shareText).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) }) }} className="rounded-xl border border-ink/15 p-3 text-sm font-bold">
                  {copied ? 'Copied!' : `Copy code ${squad.code}`}
                </button>
              </div>
            )}
            {state.phase !== 'ended' && <button type="button" disabled={busy} onClick={() => { if (confirm('Leave this squad? Your points stay yours.')) void act({ action: 'leave' }) }} className="mt-3 text-xs font-semibold text-ink/50 underline">Leave squad</button>}
          </div>
        )}

        {state.me && (state.me.papers > 0 || state.me.cashbackGd > 0) && (
          <p className="mt-4 text-sm text-cream/85">You: {fmt(state.me.points)} pts from {state.me.papers} paper{state.me.papers === 1 ? '' : 's'}{state.me.cashbackGd > 0 ? ` · G$ ${fmt(state.me.cashbackGd)} back as Jara credit` : ''}</p>
        )}
      </div>

      <div className="border-t border-cream/10 bg-forest-deep/40 p-6 sm:p-8">
        <div className="flex items-baseline justify-between gap-2">
          <p className="font-bold">Top squads</p>
          <p className="text-xs text-cream/60">{fmt(state.squads)} squad{state.squads === 1 ? '' : 's'} so far</p>
        </div>
        {state.leaderboard.length === 0 ? (
          <p className="mt-3 text-sm text-cream/70">No squad on the board yet. Get {r.minVerified} verified friends in yours and be first.</p>
        ) : (
          <ol className="mt-3 grid gap-1.5">
            {state.leaderboard.slice(0, 10).map((s) => (
              <li key={s.rank} className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-sm ${s.mine ? 'bg-mandarin text-white' : 'bg-cream/5'}`}>
                <span className="min-w-0 truncate"><b className="mr-2 tabular-nums">{s.rank}.</b>{s.name}</span>
                <span className="shrink-0 tabular-nums">{fmt(s.points)} pts{s.prizeGd ? ` · G$ ${fmt(s.prizeGd)} each` : ''}</span>
              </li>
            ))}
          </ol>
        )}
        <button type="button" onClick={() => setShowRules((v) => !v)} className="mt-4 text-sm font-semibold text-crest underline">{showRules ? 'Hide' : 'How it works'}</button>
        {showRules && (
          <ul className="mt-3 grid list-disc gap-1.5 pl-5 text-sm text-cream/80">
            <li>Squads have up to {r.squadSize} people. A squad joins the leaderboard once {r.minVerified} members have verified with GoodDollar.</li>
            <li>Every practice paper you finish during Exam Week earns {r.pointsPerCorrect} points per correct answer (first try only), plus {r.dayBonus} points for each day you practise.</li>
            <li>Score {r.passPercent}% or more: half the paper’s price comes back as Jara credit. All correct: the full price comes back. Up to {r.cashbacksPerDay} a day.</li>
            {state.repeats && <li>A new Exam Week starts every Saturday. Your squad carries on with the same code; points start from zero.</li>}
            <li>When the week ends, every member of the top 3 squads gets G$ {fmt(r.prizesGd[0])} in Jara credit, and squads 4 to {r.prizesGd.length} get G$ {fmt(r.prizesGd[r.prizesGd.length - 1])} each. Credit pays for practice papers and other Jara services.</li>
          </ul>
        )}
      </div>
    </section>
  )
}
