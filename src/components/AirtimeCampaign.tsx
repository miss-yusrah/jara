'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { readApiResponse } from '@/lib/api-response'
import { NETWORKS, NETWORK_INFO, detectNetwork } from '@/lib/catalog'
import { clientRequest } from '@/lib/client-request'
import { EXAM_OPTIONS, EXAM_SIZES } from '@/lib/exam-paper'
import type { CampaignState } from '@/lib/airtime-campaign'
import { COMMUNITY_LINKS } from '@/lib/airtime-campaign-dates'
import { FlowVote } from './FlowVote'
import { Icon } from './Icon'
import { LanguageAsk, LanguageToggle } from './LanguageToggle'
import type { Language } from '@/lib/language'

// The free airtime campaign card (lib/airtime-campaign.ts): vote for Jara, join the community, then ₦100 once
// (quick exam practice comes last and can wait), then ₦50
// for every day the person claims their own G$. The airtime waits in their Airtime jar as credit; buying it goes
// through /api/bills like any other airtime, and the credit pays.

async function call<T>(path: string, body?: unknown): Promise<T> {
  return readApiResponse<T>(await fetch(path, body === undefined
    ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
}

export type CampaignStep = 'vote' | 'community' | 'send' | 'practice'

const COMMUNITY_KEY = 'jara-community-done'
const communitySeen = () => { try { return window.localStorage.getItem(COMMUNITY_KEY) === '1' } catch { return false } }

const day = (ms: number) => new Intl.DateTimeFormat('en-NG', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short' }).format(ms)

export function AirtimeCampaignCard({ rootAddress, savedPhone, claimerActive, refreshKey, flash, onChanged, onBuy, onTurnOn, onAskingVote, claim, guided = false, onStep }: {
  /** Their verified GoodDollar wallet, which votes. */
  rootAddress: string | null
  savedPhone: string
  claimerActive: boolean
  /** Changes whenever the account might have changed (a claim, a payment), to reload the card. */
  refreshKey: string
  flash: (text: string, ms?: number) => void
  /** Reload the dashboard after airtime was added or bought. */
  onChanged: () => Promise<void>
  /** Open the airtime sheet for this many naira. */
  onBuy?: (amountNgn: number) => void
  /** Where people who haven't turned on G$ yet go to do it. */
  onTurnOn: () => void
  /** Whether this card is showing the vote step (so other vote prompts stay out of the way). */
  onAskingVote?: (asking: boolean) => void
  /** Today's Claim button (SelfClaimCard, bare), shown on the daily line so it isn't a separate card. */
  claim?: ReactNode
  /** Inside the setup steps (SetupFlow): that screen numbers the steps, so the card doesn't. */
  guided?: boolean
  /** Which welcome step the card is on, for SetupFlow; null once the ₦100 is done (or can't be had). */
  onStep?: (step: CampaignStep | null) => void
}) {
  const router = useRouter()
  const [c, setC] = useState<CampaignState | null>(null)
  const [phone, setPhone] = useState(savedPhone)
  const [network, setNetwork] = useState<string>(detectNetwork(savedPhone.replace(/\D/g, '')) ?? 'mtn')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [exam, setExam] = useState<string>('JAMB')
  const [subject, setSubject] = useState('')
  const [practiceLater, setPracticeLater] = useState(false)
  /** English or Pidgin for the explanations; asked here if the person hasn't picked yet. */
  const [lang, setLang] = useState<{ language: Language; chosen: boolean } | null>(null)
  // The community step comes before the ₦100 but is on trust: tapping any link (or "I've joined") moves on, on this device.
  // After the ₦100 the links stay on the card every day, for new and existing people alike.
  const [communityDone, setCommunityDone] = useState(true)
  const finishCommunity = () => {
    setCommunityDone(true)
    try { window.localStorage.setItem(COMMUNITY_KEY, '1') } catch { /* private browsing */ }
  }

  const load = useCallback(() => call<CampaignState>('/api/campaign').then((next) => { setCommunityDone(communitySeen()); setC(next); return next }).catch(() => { setC(null); return null }), [])
  // A fresh vote can take a few seconds to show on the server's node: check again before giving up.
  const afterVote = useCallback(async () => {
    for (let i = 0; i < 5; i++) {
      const next = await load()
      if (!next?.voteRequired) return
      await new Promise((resolve) => setTimeout(resolve, 3000))
    }
  }, [load])
  useEffect(() => { void load() }, [load, refreshKey])
  const askingVote = Boolean(c && c.phase === 'live' && !c.welcomeDone && c.open && c.voteRequired && rootAddress)
  useEffect(() => { onAskingVote?.(askingVote) }, [askingVote, onAskingVote])

  // New people go: vote (if they still need to) → join the community → send the ₦100 → quick practice.
  const voteStep = Boolean(c && c.phase === 'live' && !c.welcomeDone && c.open && c.voteRequired && rootAddress)
  const welcomeWaiting = Boolean(c && c.phase === 'live' && !c.welcomeDone && c.open && !voteStep)
  // Before the ₦100 it's a step; after it, the links stay on the card every day (see below).
  const communityStep = !communityDone && welcomeWaiting
  const practiceStep = Boolean(c && c.phase === 'live' && c.welcomeDone && !c.practiceDone && !practiceLater)
  const current: CampaignStep | null = !c ? null : voteStep ? 'vote' : communityStep ? 'community' : welcomeWaiting ? 'send' : practiceStep ? 'practice' : null
  useEffect(() => { if (c) onStep?.(current) }, [c, current, onStep])
  useEffect(() => {
    if (!practiceStep || lang) return
    call<{ language: Language; chosen: boolean }>('/api/language').then(setLang).catch(() => setLang({ language: 'en', chosen: true }))
  }, [practiceStep, lang])

  if (!c) return null
  const steps = c.voteRequired ? 3 : 2
  const stepLabel = (n: number) => !guided && (welcomeWaiting || voteStep) ? <b>Step {steps === 3 ? n : n - 1} of {steps}:</b> : null
  const credit = c.airtimeCreditNgn
  // Before it starts, or after it ends with nothing left to spend: nothing to show.
  if (c.phase === 'soon' || (c.phase === 'ended' && credit < 50)) return null

  const onPhone = (v: string) => {
    setPhone(v)
    const n = detectNetwork(v.replace(/\D/g, '').replace(/^234/, '0'))
    if (n) setNetwork(n)
  }

  const sendWelcome = async () => {
    setError('')
    try {
      setBusy('Adding your free airtime…')
      await call('/api/campaign', { action: 'welcome' })
      setBusy(`Sending ₦${c.welcomeNgn} airtime…`)
      const review = await call<{ id: string }>('/api/bills', { action: 'prepare', kind: 'airtime', amountNgn: c.welcomeNgn, phone, network })
      const paid = await call<{ reply: { text: string } }>('/api/bills', { action: 'confirm', actionId: review.id, response: 'compact' })
      flash(paid.reply.text, 6000)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.')
    } finally {
      setBusy('')
      await Promise.all([load(), onChanged().catch(() => undefined)])
    }
  }

  // Same request identity as the exam page (ExamPrep), so a retry there never pays twice.
  const startPractice = async () => {
    setError('')
    const input = `${exam}: ${subject.trim()}`
    const payment = clientRequest('exam', input)
    try {
      setBusy('Writing your 5 questions…')
      const paper = await call<{ id: number }>('/api/exams', { topic: input, requestId: payment.id, size: 'quick' })
      payment.finish()
      router.push(`/app/exam?run=${paper.id}`)
    } catch (err) {
      setBusy('')
      setError(err instanceof Error ? err.message : 'Couldn’t start your practice. Try again.')
    }
  }

  const canSend = phone.replace(/\D/g, '').length >= 10 && !busy
  const field = 'w-full rounded-xl border border-ink/15 bg-white px-4 py-3 text-sm font-medium outline-none focus:border-forest'

  return (
    <section className={guided ? '' : 'app-card overflow-hidden'} aria-label="Free airtime">
      <div hidden={guided} className="bg-[#fff6ec] px-5 py-4 sm:px-6">
        <p className="text-[11px] font-bold tracking-[0.14em] text-mandarin uppercase">Free airtime · until {day(c.endAt - 1)}</p>
        <h2 className="mt-1 flex items-center gap-2 text-xl font-bold tracking-tight"><span aria-hidden="true">🎁</span>
          {!c.welcomeDone && c.phase === 'live' ? (c.voteRequired && c.open ? `Vote for Jara, get ₦${c.welcomeNgn} free airtime` : `Your free ₦${c.welcomeNgn} airtime is ready`) : `Claim daily, spin to win ₦${c.dailyNgn} airtime`}
        </h2>
      </div>

      <div className={guided ? 'grid gap-4' : 'grid gap-4 p-5 sm:p-6'}>
        {!c.welcomeDone && c.phase === 'live' && (!c.open ? (
          <p className="text-sm text-ink/65">Today’s free airtime has all been given out. Check back soon.</p>
        ) : voteStep && rootAddress ? (
          <div className="grid gap-2">
            <p className="text-sm text-ink/65">{stepLabel(1)} {guided ? 'Support' : 'support'} Jara with all your free GoodBuilders votes. Voted before? You may have more votes now: renew with your full number. Jara covers the network fee, and your ₦{c.welcomeNgn} airtime unlocks as soon as your vote is confirmed.</p>
            <FlowVote key={rootAddress} rootAddress={rootAddress} onVoted={() => void afterVote()} />
          </div>
        ) : communityStep ? null : (
          <div className="grid gap-3">
            <p className="text-sm text-ink/65">{stepLabel(3)} {guided ? 'Send' : 'send'} it to your phone now. It’s on Jara, no G$ needed.</p>
            <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
              <input value={phone} onChange={(e) => onPhone(e.target.value)} inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" aria-label="Phone number" className={field} />
              <select value={network} onChange={(e) => setNetwork(e.target.value)} aria-label="Network" className={field}>
                {NETWORKS.map((n) => <option key={n} value={n}>{NETWORK_INFO[n].label}</option>)}
              </select>
            </div>
            <button onClick={sendWelcome} disabled={!canSend} className="app-button min-h-12 justify-center bg-forest text-sm text-cream hover:bg-forest-soft disabled:opacity-60">
              {busy || `Send ₦${c.welcomeNgn} airtime`} {!busy && <Icon name="arrow" className="h-4 w-4" />}
            </button>
          </div>
        ))}

        {communityStep && (
          <div className={guided ? 'grid gap-3' : 'grid gap-3 rounded-2xl border border-forest/15 p-4'}>
            <div>
              {!guided && <p className="font-bold">{stepLabel(2)} join the Jara community 👋</p>}
              <p className="mt-0.5 text-sm text-ink/60">Join one, then come back for your ₦{c.welcomeNgn} airtime. Pick the one you use. We share daily claim reminders, exam tips and new rewards there.</p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {COMMUNITY_LINKS.map((l) => (
                <a key={l.id} href={l.href} target="_blank" rel="noopener noreferrer" onClick={finishCommunity} className="app-button-secondary text-sm">{l.label}</a>
              ))}
              <button onClick={finishCommunity} className="text-sm font-semibold text-ink/55 underline hover:text-forest">I’ve joined</button>
            </div>
          </div>
        )}

        {practiceStep && (
          <div className={guided ? 'grid gap-3' : 'grid gap-3 rounded-2xl border border-forest/15 p-4'}>
            <div>
              {!guided && <p className="font-bold">📚 Next: try a quick exam practice</p>}
              <p className="mt-0.5 text-sm text-ink/60">{EXAM_SIZES.quick.questions} questions, about 3 minutes, with answers explained. G$ {EXAM_SIZES.quick.priceGd} from your AI jar, which half of your daily G$ fills.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-[auto_1fr]">
              <select value={exam} onChange={(e) => setExam(e.target.value)} aria-label="Exam" className={field}>
                {EXAM_OPTIONS.map((o) => <option key={o}>{o}</option>)}
              </select>
              <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} placeholder="Subject, e.g. Biology: genetics" aria-label="Subject" className={field} />
            </div>
            {lang && (lang.chosen
              ? <LanguageToggle value={lang.language} onChange={(language) => setLang({ language, chosen: true })} label="Explanations in" />
              : <LanguageAsk title="Should Jara explain your answers in English or Pidgin?" note="Questions stay in exam English. You can change this any time." onChosen={(language) => setLang({ language, chosen: true })} />)}
            <div className="flex flex-wrap items-center gap-4">
              <button onClick={startPractice} disabled={subject.trim().length < 3 || Boolean(busy) || !lang?.chosen} className="app-button bg-forest text-cream hover:bg-forest-soft disabled:opacity-60">Start practice <Icon name="arrow" className="h-4 w-4" /></button>
              <button onClick={() => setPracticeLater(true)} className="text-sm font-semibold text-ink/55 underline hover:text-forest">{guided ? 'Skip for now' : 'Later'}</button>
              {/funds|needs G\$/i.test(error) && <a href={`/app/exam?topic=${encodeURIComponent(subject.trim())}`} className="text-sm font-bold text-forest underline">Top up your AI jar →</a>}
            </div>
          </div>
        )}

        {!guided && c.phase === 'live' && (c.welcomeDone || !c.open) && (
          <div className="flex items-start gap-3 rounded-2xl bg-[#edf2e8] p-4">
            <Icon name={c.dailyDone && !c.dailyFromTomorrow ? 'check' : 'sun'} className="mt-0.5 h-5 w-5 shrink-0 text-forest" />
            <div className="text-sm">
              {c.dailyFromTomorrow ? (
                <><p className="font-bold">Your daily spin starts tomorrow.</p><p className="mt-0.5 text-ink/60">Come back tomorrow, claim your G$, and spin for a chance to win ₦{c.dailyNgn} airtime. Every day until {day(c.endAt - 1)}.</p></>
              ) : c.dailyDone ? (
                <SpinResult won>🎉 You won! ₦{c.dailyNgn} is in your Airtime jar. Claim tomorrow and spin again.</SpinResult>
              ) : c.dailyLost ? (
                <SpinResult won={false}>No win today. Claim tomorrow and spin again for ₦{c.dailyNgn} airtime.</SpinResult>
              ) : claimerActive ? (
                <><p className="font-bold">Claim today’s G$ to spin for ₦{c.dailyNgn} airtime.</p>{claim && <div className="mt-2">{claim}</div>}</>
              ) : (
                <><p className="font-bold">Turn on G$ to spin for ₦{c.dailyNgn} airtime every day.</p>
                  <button onClick={onTurnOn} className="mt-1 font-bold text-forest underline">Turn on G$ →</button></>
              )}
            </div>
          </div>
        )}

        {!guided && c.phase === 'live' && c.welcomeDone && (
          <div className="grid gap-2 rounded-2xl border border-forest/15 p-4">
            <p className="text-sm"><span className="font-bold">👋 Join the Jara community.</span> <span className="text-ink/60">Daily claim reminders, exam tips and new rewards.</span></p>
            <div className="flex flex-wrap gap-2">
              {COMMUNITY_LINKS.map((l) => (
                <a key={l.id} href={l.href} target="_blank" rel="noopener noreferrer" className="app-button-secondary text-xs">{l.label}</a>
              ))}
            </div>
          </div>
        )}

        {!guided && credit >= 50 && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold tracking-wider text-ink/45 uppercase">In your Airtime jar</p>
              <p className="text-2xl font-bold tracking-tight">₦{credit.toLocaleString('en-US')} <span className="text-sm font-semibold text-ink/50">free airtime</span></p>
            </div>
            {onBuy && <button onClick={() => onBuy(Math.floor(credit / 50) * 50)} className="app-button bg-crest text-ink hover:bg-crest-soft"><Icon name="arrow" className="h-4 w-4 -rotate-45" /> Buy airtime</button>}
          </div>
        )}
        {!guided && credit > 0 && credit < 50 && c.phase === 'live' && <p className="text-xs text-ink/55">₦{credit} free airtime saved. Airtime starts from ₦50, so it adds up with tomorrow’s.</p>}

        {busy && <p role="status" className="text-sm font-semibold text-forest">{busy}</p>}
        {error && <p role="alert" className="text-sm font-semibold text-mandarin">{error}</p>}
        <p className="text-[11px] leading-relaxed text-ink/45">Free airtime is for airtime and data in Jara only and can’t be withdrawn. One welcome gift and one daily gift per GoodDollar account, while it lasts.</p>
      </div>
    </section>
  )
}

/** Today's spin: a short spin, then the result (once per result on this device). */
function SpinResult({ won, children }: { won: boolean; children: ReactNode }) {
  const key = `jara-spin-seen:${won ? 'won' : 'lost'}:${new Date().toDateString()}`
  const [spinning, setSpinning] = useState(() => { try { return localStorage.getItem(key) !== '1' } catch { return false } })
  useEffect(() => {
    if (!spinning) return
    const t = setTimeout(() => { setSpinning(false); try { localStorage.setItem(key, '1') } catch { /* private browsing */ } }, 2200)
    return () => clearTimeout(t)
  }, [spinning, key])
  if (spinning) return <p className="flex items-center gap-2 font-bold"><span className="inline-block animate-spin text-xl" aria-hidden="true">🎰</span> Spinning for ₦50 airtime…</p>
  return <p className={won ? 'font-bold text-forest' : 'font-semibold text-ink/70'}>{children}</p>
}
