import type { Metadata } from 'next'
import Link from 'next/link'
import { Icon } from '@/components/Icon'
import { publicMetrics, type DayPoint } from '@/lib/metrics'
import { telemetryConfig } from '@/lib/telemetry'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Jara metrics',
  description: 'Live numbers from Jara: GoodDollar users, G$ moved through Jara, G$ claimed, airtime and data paid, cash outs, exam practice, the study library and Jara’s bounties, past and present.',
}

const fmt = (v: number) => v.toLocaleString('en-US')
const naira = (v: number) => `₦${Math.round(v).toLocaleString('en-NG')}`
const eyebrow = 'text-[11px] font-bold tracking-[0.14em] text-forest/70 uppercase'
const lagos = (at: number, opts: Intl.DateTimeFormatOptions) => new Date(at).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', ...opts })
const shortDate = (at: number) => lagos(at, { day: 'numeric', month: 'short' })
const endsAt = (at: number) => lagos(at, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', hour12: true })

export default async function MetricsPage() {
  const m = await publicMetrics()
  const b = m.bounty
  const cw = m.claimWeek
  const thisWeek = cw?.phase === 'live' ? cw.weeks.find((w) => !w.ended) ?? null : null
  const streakLive = b && b.status !== 'ended' && !thisWeek ? b : null
  // Finished bounties, newest first: each ended Claim Week, then the Jara Streak campus bounty once it closed.
  const past = [
    ...(cw?.weeks ?? []).filter((w) => w.ended).reverse().map((w) => ({
      key: `claim-week-${w.week}`, name: `Claim Week ${w.week}`, start: w.start, end: w.end, players: fmt(w.players),
      prizes: w.winners > 0 ? `G$ ${fmt(w.givenGd)} to ${fmt(w.winners)} winner${w.winners === 1 ? '' : 's'}` : 'added as winners open Jara',
    })),
    ...(b && b.status === 'ended' ? [{
      key: 'campus-streak', name: 'Jara Streak campus bounty', start: b.startAt, end: b.endAt,
      players: `${fmt(b.players)}${b.campuses ? ` from ${fmt(b.campuses)} campuses` : ''}`, prizes: `G$ ${fmt(b.answerGdEarned + b.prizesPaidGd)} won`,
    }] : []),
  ]
  const airtimeData = { count: m.airtime.count + m.data.count, gd: m.airtime.gd + m.data.gd, ngn: m.airtime.ngn + m.data.ngn }
  const c = m.circulation
  const contract = telemetryConfig().address
  const updated = new Date(m.updatedAt).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', dateStyle: 'medium', timeStyle: 'short' })

  return (
    <main className="jara-app min-h-screen overflow-x-hidden text-ink">
      <header className="app-topbar">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-6">
          <Link href="/" className="flex items-center gap-2.5">
            <span className="grid h-10 w-10 place-items-center rounded-[14px] bg-forest text-crest">
              <Icon name="jar" className="h-5 w-5" />
            </span>
            <span className="text-xl font-bold tracking-tight">jara.</span>
          </Link>
          <Link href="/app" className="app-button justify-center bg-forest text-cream hover:bg-forest-soft">
            Open Jara
          </Link>
        </div>
      </header>

      <section className="mx-auto max-w-6xl px-4 pt-10 pb-6 sm:px-6">
        <p className={eyebrow}>Public metrics</p>
        <h1 className="mt-3 text-[clamp(2.25rem,6vw,4rem)] leading-[1] font-semibold tracking-[-0.05em]">Jara in numbers</h1>
        <p className="mt-4 max-w-2xl text-base leading-relaxed text-ink/60">
          Live totals from Jara, counted from completed activity only. No names or wallets are shown. Updated {updated} (Lagos time), refreshed every minute.
        </p>
      </section>

      {/* Headline */}
      <section className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Hero label="GoodDollar users" value={fmt(m.users.goodDollar)} sub={`of ${fmt(m.users.total)} sign-ups · ${fmt(m.users.newThisWeek)} new this week`} />
          <Hero label="G$ claimed" value={`G$ ${fmt(m.claims.gd)}`} sub={`${fmt(m.claims.count)} claims by ${fmt(m.claims.people)} people`} />
          <Hero label="Airtime & data paid" value={naira(airtimeData.ngn)} sub={`${fmt(airtimeData.count)} top-ups · G$ ${fmt(airtimeData.gd)}`} />
          <Hero label="Cashed out to banks" value={naira(m.cashouts.ngn)} sub={`${fmt(m.cashouts.count)} cash out${m.cashouts.count === 1 ? '' : 's'} via GoodCash`} />
        </div>
      </section>

      {/* G$ circulation */}
      <section className="mx-auto mt-10 max-w-6xl px-4 sm:px-6">
        <div className="app-card p-6">
          <div className="grid gap-6 lg:grid-cols-[1fr_1.4fr] lg:items-center">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight"><Icon name="coins" className="h-5 w-5 text-forest" /> G$ circulation</h2>
              <p className="mt-4 text-[clamp(2.5rem,6vw,3.5rem)] leading-none font-semibold tracking-[-0.05em] tabular-nums">G$ {fmt(c.gd)}</p>
              <p className="mt-3 text-sm text-ink/55">moved through Jara in {fmt(c.movements)} completed G$ movements (a G$ claimed and later spent counts in both)</p>
              {contract && (
                <p className="mt-4 text-sm text-ink/60">
                  Counted from Jara&apos;s records. Jara also reports G$ activity to the{' '}
                  <a href={`https://celoscan.io/address/${contract}`} target="_blank" rel="noreferrer" className="font-semibold text-forest underline">JaraTelemetry contract</a>
                  {' '}on Celo, which so far covers only part of it (<a href="/api/telemetry" className="underline hover:text-ink">on-chain totals</a>).
                </p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Stat label="Claimed" value={`G$ ${fmt(c.byKind.claim.gd)}`} sub={`${fmt(c.byKind.claim.count)} claims`} />
              <Stat label="Bills paid" value={`G$ ${fmt(c.byKind.pay.gd)}`} sub={`${fmt(c.byKind.pay.count)} payments`} />
              <Stat label="Rewards" value={`G$ ${fmt(c.byKind.reward.gd)}`} sub={`${fmt(c.byKind.reward.count)} rewards`} />
              <Stat label="Jara AI" value={`G$ ${fmt(c.byKind.ai.gd)}`} sub={`${fmt(c.byKind.ai.count)} answers`} />
              <Stat label="Deposited" value={`G$ ${fmt(c.byKind.deposit.gd)}`} sub={`${fmt(c.byKind.deposit.count)} deposits`} />
              <Stat label="Refunded" value={`G$ ${fmt(c.byKind.refund.gd)}`} sub={`${fmt(c.byKind.refund.count)} refunds`} />
            </div>
          </div>
        </div>
      </section>

      {/* Daily claims */}
      <section className="mx-auto mt-10 max-w-6xl px-4 sm:px-6">
        <div className="app-card p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-semibold tracking-tight">G$ claims per day</h2>
            <p className="text-sm text-ink/55">Last 30 days · {fmt(m.claims.thisWeek)} claims in the last 7</p>
          </div>
          <DailyBars days={m.daily} />
          <details className="mt-4 text-sm">
            <summary className="cursor-pointer font-semibold text-ink/60">Show as a table</summary>
            <div className="mt-3 max-h-72 overflow-auto">
              <table className="w-full text-left tabular-nums">
                <thead className="text-xs text-ink/50">
                  <tr><th className="py-1 font-semibold">Day</th><th className="font-semibold">Claims</th><th className="font-semibold">G$ claimed</th><th className="font-semibold">Sign-ups</th></tr>
                </thead>
                <tbody>
                  {[...m.daily].reverse().map((d) => (
                    <tr key={d.day} className="border-t border-ink/8">
                      <td className="py-1">{d.day}</td><td>{fmt(d.claims)}</td><td>{fmt(d.claimedGd)}</td><td>{fmt(d.signups)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      </section>

      {/* Breakdown */}
      <section className="mx-auto mt-10 grid max-w-6xl gap-3 px-4 sm:px-6 lg:grid-cols-3">
        <Card title="Users" icon="chat">
          <Row k="Sign-ups" v={fmt(m.users.total)} />
          <Row k="Verified GoodDollar wallet" v={fmt(m.users.goodDollar)} />
          <Row k="Joined by buying through a partner app" v={fmt(m.users.viaPartners)} />
          <Row k="New in the last 7 days" v={fmt(m.users.newThisWeek)} />
          <Row k="First G$ claim in the last 7 days" v={fmt(m.users.firstClaimThisWeek)} />
          <Row k="First airtime in the last 7 days" v={fmt(m.users.firstAirtimeThisWeek)} />
          <Row k="People who claimed G$" v={fmt(m.claims.people)} />
        </Card>
        <Card title="Bills paid with G$" icon="bolt">
          <Row k="Airtime" v={`${fmt(m.airtime.count)} · ${naira(m.airtime.ngn)}`} />
          <Row k="Data" v={`${fmt(m.data.count)} · ${naira(m.data.ngn)}`} />
          <Row k="Electricity" v={`${fmt(m.light.count)} · ${naira(m.light.ngn)}`} />
          <Row k="G$ spent on bills" v={`G$ ${fmt(m.airtime.gd + m.data.gd + m.light.gd)}`} />
        </Card>
        <Card title="GoodCash" icon="coins">
          <Row k="Bank cash outs" v={fmt(m.cashouts.count)} />
          <Row k="Naira cashed out" v={naira(m.cashouts.ngn)} />
          <Row k="Naira top-ups" v={fmt(m.topups.count)} />
          <Row k="Naira topped up" v={naira(m.topups.ngn)} />
        </Card>
      </section>

      {/* Exam practice */}
      <section className="mx-auto mt-10 max-w-6xl px-4 sm:px-6">
        <div className="app-card p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight"><Icon name="sparkle" className="h-5 w-5 text-forest" /> Exam practice</h2>
            <p className="text-sm text-ink/55">WAEC, NECO, JAMB, Post-UTME, NABTEB and university exams</p>
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Practice papers" value={fmt(m.exams.papers)} sub={`${fmt(m.exams.thisWeek)} in the last 7 days`} />
            <Stat label="Students" value={fmt(m.exams.students)} sub="took at least one paper" />
            <Stat label="Papers finished" value={fmt(m.exams.finished)} sub={`by ${fmt(m.exams.finishedBy)} student${m.exams.finishedBy === 1 ? '' : 's'}, retakes included`} />
            <Stat label="Average score" value={m.exams.averagePct === null ? '–' : `${m.exams.averagePct}%`} sub="of questions answered correctly" />
          </div>
        </div>
      </section>

      {/* Study library */}
      <section className="mx-auto mt-10 max-w-6xl px-4 sm:px-6">
        <div className="app-card p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight"><Icon name="book" className="h-5 w-5 text-forest" /> Study library</h2>
            <p className="text-sm text-ink/55">Notes, saved answers and PDF downloads, in English or Pidgin</p>
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Notes kept" value={fmt(m.library.notes)} sub="written or saved from Jara AI" />
            <Stat label="Saved AI answers" value={fmt(m.library.savedAnswers)} sub="kept as study notes" />
            <Stat label="Students with notes" value={fmt(m.library.students)} sub="have at least one note" />
            <Stat label="Students using Pidgin" value={fmt(m.library.pidgin)} sub="every helper answers them in Pidgin" />
          </div>
        </div>
      </section>

      {/* Bounty */}
      <section className="mx-auto mt-10 max-w-6xl px-4 pb-16 sm:px-6">
        <div className="app-card p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
              <Icon name="flame" className="h-5 w-5 text-forest" /> {thisWeek ? 'Claim Week bounty' : streakLive ? 'Jara Streak campus bounty' : 'Bounties'}
            </h2>
            {(thisWeek || streakLive) && <span className="rounded-full bg-[#edf2e8] px-3 py-1 text-xs font-bold text-forest">{streakLive?.status === 'soon' ? 'Starting soon' : 'Live now'}</span>}
          </div>
          {thisWeek && cw ? (
            <>
              <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Stat label="Players this week" value={fmt(thisWeek.players)} sub="claimed their own G$ at least once" />
                <Stat label="Prize pool" value={naira(cw.poolNgn)} sub="of airtime or data, every week" />
                <Stat label="Week" value={`${thisWeek.week} of ${cw.totalWeeks}`} sub={`ends ${endsAt(thisWeek.end)}`} />
                <Stat label="Prizes given" value={`G$ ${fmt(cw.weeks.reduce((sum, w) => sum + w.givenGd, 0))}`} sub="as airtime credit, all weeks so far" />
              </div>
              <p className="mt-4 text-sm text-ink/55">
                This week so far: {fmt(thisWeek.streakers)} on a {cw.streakNeeded}-day streak, {fmt(thisWeek.spenders)} with {cw.spendsNeeded}+ purchases and {fmt(thisWeek.students)} with {cw.papersNeeded} papers and {cw.notesNeeded} notes.
                {' '}Top-{cw.topPlaces} claimers share {naira(cw.topNgn)}; the streak, shoppers&apos; and study prizes ({naira(cw.streakNgn)}, {naira(cw.spendersNgn)} and {naira(cw.studyNgn)}) are split equally.
              </p>
            </>
          ) : streakLive ? (
            <>
              <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Stat label="Players" value={fmt(streakLive.players)} sub={streakLive.campuses ? `from ${fmt(streakLive.campuses)} campuses` : undefined} />
                <Stat label="Runs played" value={fmt(streakLive.runs)} sub={`${fmt(streakLive.answers)} answers, ${fmt(streakLive.correct)} correct`} />
                <Stat label="Longest streak" value={fmt(streakLive.longestStreak)} sub="correct answers in a row" />
                <Stat label="G$ won so far" value={`G$ ${fmt(streakLive.answerGdEarned + streakLive.prizesPaidGd)}`} sub={`G$ ${fmt(streakLive.answerGdSent)} already sent to wallets`} />
              </div>
              <div className="mt-5">
                <Progress label="Answer pool used" used={streakLive.answerGdEarned} total={streakLive.answerPoolGd} />
              </div>
              <p className="mt-4 text-sm text-ink/55">
                Top-{streakLive.winners} prize pool: G$ {fmt(streakLive.prizePoolGd)}{streakLive.prizesPaidGd > 0 ? `, G$ ${fmt(streakLive.prizesPaidGd)} claimed` : ', paid when the bounty closes'}.
              </p>
            </>
          ) : (
            <p className="mt-3 text-sm text-ink/55">No bounty running right now.</p>
          )}
          {past.length > 0 && (
            <details className="mt-4 text-sm">
              <summary className="cursor-pointer font-semibold text-ink/60">Past bounties ({fmt(past.length)})</summary>
              <div className="mt-3 max-h-72 overflow-auto">
                <table className="w-full text-left tabular-nums">
                  <thead className="text-xs text-ink/50">
                    <tr><th className="py-1 font-semibold">Bounty</th><th className="font-semibold">Dates</th><th className="font-semibold">Players</th><th className="font-semibold">Prizes</th></tr>
                  </thead>
                  <tbody>
                    {past.map((p) => (
                      <tr key={p.key} className="border-t border-ink/8">
                        <td className="py-1">{p.name}</td><td>{shortDate(p.start)} – {shortDate(p.end - 1)}</td><td>{p.players}</td><td>{p.prizes}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </div>

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Stat label="Rewards paid" value={`G$ ${fmt(m.rewards.gd)}`} sub={`${fmt(m.rewards.count)} rewards: streaks, bonuses, invites and the bounty`} />
          <Stat label="Invite milestones paid" value={`G$ ${fmt(m.referrals.gd)}`} sub={`${fmt(m.referrals.count)} milestone${m.referrals.count === 1 ? '' : 's'} of verified friends`} />
        </div>
      </section>

      <footer className="border-t border-ink/8 py-8 text-ink/50">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 px-4 text-xs font-semibold sm:flex-row sm:px-6">
          <p className="flex items-center gap-2"><Icon name="jar" className="h-4 w-4" /> Jara · GoodBuilders Season 5</p>
          <p>Built on GoodDollar &amp; Celo · <a href="/api/stats" className="underline hover:text-ink">JSON</a></p>
        </div>
      </footer>
    </main>
  )
}

function Hero({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="balance-card">
      <div className="relative z-10">
        <p className="text-xs font-semibold text-cream/65">{label}</p>
        <p className="mt-3 text-[34px] leading-none font-semibold tracking-[-0.04em] tabular-nums">{value}</p>
        <p className="mt-3 text-sm text-cream/55">{sub}</p>
      </div>
    </div>
  )
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-2xl bg-[#f4f5ef] p-4">
      <p className="text-xs font-semibold text-ink/55">{label}</p>
      <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      {sub && <p className="mt-1 text-xs text-ink/50">{sub}</p>}
    </div>
  )
}

function Card({ title, icon, children }: { title: string; icon: 'chat' | 'bolt' | 'coins'; children: React.ReactNode }) {
  return (
    <div className="app-card p-6">
      <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight"><Icon name={icon} className="h-5 w-5 text-forest" /> {title}</h2>
      <dl className="mt-4 divide-y divide-ink/8">{children}</dl>
    </div>
  )
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2.5 text-sm">
      <dt className="text-ink/60">{k}</dt>
      <dd className="font-semibold tabular-nums">{v}</dd>
    </div>
  )
}

function Progress({ label, used, total }: { label: string; used: number; total: number }) {
  const pct = total > 0 ? Math.min(100, (used / total) * 100) : 0
  return (
    <div>
      <div className="flex justify-between text-xs font-semibold text-ink/55">
        <span>{label}</span>
        <span className="tabular-nums">G$ {fmt(used)} of {fmt(total)}</span>
      </div>
      <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-ink/8" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <div className="h-full rounded-full bg-forest" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

/** One series, so no legend: the card title names it. Hover (or focus) a day for its numbers. */
function DailyBars({ days }: { days: DayPoint[] }) {
  const max = Math.max(1, ...days.map((d) => d.claims))
  const label = (d: DayPoint) => new Date(`${d.day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
  return (
    <div className="mt-6">
      <div className="relative flex h-48 items-end gap-[2px] border-b border-ink/15" role="img" aria-label="Bar chart of G$ claims per day for the last 30 days">
        <span className="absolute top-0 left-0 text-[11px] text-ink/45 tabular-nums">{fmt(max)}</span>
        {days.map((d) => (
          <div key={d.day} tabIndex={0} className="group relative flex h-full flex-1 items-end outline-none">
            <div className="w-full rounded-t-[4px] bg-forest transition-opacity group-hover:opacity-80 group-focus:opacity-80" style={{ height: `${(d.claims / max) * 100}%`, minHeight: d.claims ? 2 : 0 }} />
            <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 hidden -translate-x-1/2 rounded-lg bg-ink px-2.5 py-1.5 text-[11px] whitespace-nowrap text-cream shadow-lg group-hover:block group-focus:block">
              <p className="font-semibold">{label(d)}</p>
              <p className="tabular-nums">{fmt(d.claims)} claims · G$ {fmt(d.claimedGd)}</p>
              <p className="tabular-nums text-cream/70">{fmt(d.signups)} sign-ups</p>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-[11px] text-ink/45">
        <span>{label(days[0])}</span>
        <span>{label(days[days.length - 1])}</span>
      </div>
    </div>
  )
}
