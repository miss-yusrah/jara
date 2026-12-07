'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import type { ExamWeekState } from '@/lib/exam-week'

// Exam Week on the dashboard: one card that points to the exam prep page, where squads and papers
// live. Shown before and during the week, and for two days after it ends (for the results).

export function ExamWeekBanner() {
  const [s, setS] = useState<ExamWeekState | null>(null)
  useEffect(() => {
    fetch('/api/exam-week').then((r) => (r.ok ? r.json() : null)).then((next: ExamWeekState | null) => {
      // Two days after the week ends, the card goes away.
      setS(next && !(next.phase === 'ended' && Date.now() - next.endAt > 2 * 86_400_000) ? next : null)
    }).catch(() => {})
  }, [])
  if (!s) return null
  const squad = s.me?.squad
  const line = s.phase === 'ended'
    ? 'Exam Week has ended. See the winning squads.'
    : squad
      ? `${squad.name}: ${squad.points.toLocaleString('en-US')} pts${squad.rank ? ` · #${squad.rank}` : ''}. Keep practising!`
      : `Form a study squad, practise for your exams and win Jara credit. Score ${s.rules.passPercent}%+ and get G$ back.`
  return (
    <Link href="/app/exam" className="block overflow-hidden rounded-[1.75rem] bg-forest p-5 text-cream sm:p-6">
      <p className="text-[11px] font-bold tracking-[0.14em] text-crest uppercase">{s.phase === 'live' ? '● Live now' : s.phase === 'soon' ? 'Coming this week' : 'Results'} · Exam Week{s.repeats ? ` ${s.week}` : ''}</p>
      <p className="mt-1.5 text-xl leading-snug font-bold">📚 Study with your squad. Win together.</p>
      <p className="mt-1 text-sm leading-relaxed text-cream/80">{line}</p>
      <span className="mt-3 inline-block rounded-xl bg-mandarin px-4 py-2 text-sm font-bold text-white">{s.phase === 'ended' ? 'See results' : squad ? 'Practise now' : 'Join Exam Week'} →</span>
    </Link>
  )
}
