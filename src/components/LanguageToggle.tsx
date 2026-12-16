'use client'

import { useId, useState } from 'react'
import { readApiResponse, responseMessage } from '@/lib/api-response'
import type { Language } from '@/lib/language'

const OPTIONS: { id: Language; label: string }[] = [{ id: 'en', label: 'English' }, { id: 'pcm', label: 'Pidgin' }]

export async function saveLanguage(language: Language) {
  await readApiResponse(await fetch('/api/language', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ language }) }))
}

/** Asked once, before a student's first exam practice or Jara AI question. */
export function LanguageAsk({ onChosen, title = 'Which language should Jara use with you?', note = 'You can change this any time.' }: { onChosen: (language: Language) => void; title?: string; note?: string }) {
  const [busy, setBusy] = useState<Language | null>(null)
  const [error, setError] = useState('')
  async function choose(language: Language) {
    if (busy) return
    setBusy(language); setError('')
    try { await saveLanguage(language); onChosen(language) }
    catch (e) { setError(responseMessage(e)) }
    finally { setBusy(null) }
  }
  return (
    <div role="group" aria-label={title} className="rounded-2xl border-2 border-forest/20 bg-[#f3f7ee] p-4">
      <p className="font-bold text-ink">{title}</p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <button type="button" disabled={Boolean(busy)} onClick={() => void choose('en')} className="rounded-xl border-2 border-forest/20 bg-white p-3 text-left disabled:opacity-60">
          <span className="block font-bold text-ink">{busy === 'en' ? 'Saving…' : 'English'}</span>
          <span className="mt-0.5 block text-xs text-ink/60">Clear, simple English</span>
        </button>
        <button type="button" disabled={Boolean(busy)} onClick={() => void choose('pcm')} className="rounded-xl border-2 border-forest/20 bg-white p-3 text-left disabled:opacity-60">
          <span className="block font-bold text-ink">{busy === 'pcm' ? 'Saving…' : 'Pidgin'}</span>
          <span className="mt-0.5 block text-xs text-ink/60">Na Pidgin I go take yarn you</span>
        </button>
      </div>
      <p className="mt-2 text-xs text-ink/55">{note}</p>
      {error && <p role="alert" className="mt-2 text-sm font-bold text-red-700">{error}</p>}
    </div>
  )
}

/** English / Pidgin switch. Saved to the account, so every Jara helper follows it. */
export function LanguageToggle({ value, onChange, dark = false, label = 'Answers in' }: { value: Language; onChange: (language: Language) => void; dark?: boolean; label?: string }) {
  const labelId = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function pick(language: Language) {
    if (busy || language === value) return
    setBusy(true); setError('')
    const previous = value
    onChange(language)
    try {
      await saveLanguage(language)
    } catch (e) { onChange(previous); setError(responseMessage(e)) }
    finally { setBusy(false) }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span id={labelId} className={`text-xs font-bold ${dark ? 'text-cream/60' : 'text-ink/55'}`}>{label}</span>
      <div role="radiogroup" aria-labelledby={labelId} className={`inline-flex rounded-full border p-0.5 ${dark ? 'border-cream/20' : 'border-ink/15 bg-white'}`}>
        {OPTIONS.map((o) => (
          <button key={o.id} type="button" role="radio" aria-checked={value === o.id} disabled={busy} onClick={() => void pick(o.id)}
            className={`rounded-full px-3 py-1 text-xs font-bold transition ${value === o.id ? (dark ? 'bg-crest text-ink' : 'bg-forest text-cream') : (dark ? 'text-cream/70' : 'text-ink/60')}`}>
            {o.label}
          </button>
        ))}
      </div>
      {error && <span role="alert" className="text-xs font-bold text-red-700">{error}</span>}
    </div>
  )
}
