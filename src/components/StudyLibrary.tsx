'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { readApiResponse, responseMessage } from '@/lib/api-response'
import type { ExamProgress } from '@/lib/exam-results'
import type { Language } from '@/lib/language'
import type { Note, NoteSummary } from '@/lib/notes'
import { Icon, type IconName } from './Icon'
import { LanguageToggle } from './LanguageToggle'
import { Markdown } from './Markdown'

interface Library {
  user: { name: string | null; connected: boolean }
  language: Language
  notes: NoteSummary[]
  chats: { id: string; tool: string; toolName: string; title: string; updatedAt: number }[]
  exams: { id: number; title: string; count: number; answered: number; submitted: boolean; score: number | null; createdAt: number }[]
  progress: ExamProgress
}
type Tab = 'all' | 'notes' | 'chats' | 'exams'
interface Item { key: string; kind: Exclude<Tab, 'all'>; title: string; detail: string; at: number; open: () => void; pdf?: string }

const NOTE_TITLE_MAX = 120
const NOTE_BODY_MAX = 20_000
const MATERIAL_MAX = 6000
const ICON: Record<Item['kind'], IconName> = { notes: 'book', chats: 'chat', exams: 'star' }
const KIND: Record<Item['kind'], string> = { notes: 'Note', chats: 'Chat', exams: 'Practice paper' }
/** A title from a note's first non-empty line, without Markdown marks. */
const noteTitleFrom = (body: string) => (body.split('\n').map((l) => l.replace(/^[#>\-*\s]+/, '').trim()).find(Boolean) || 'Untitled note').slice(0, NOTE_TITLE_MAX)
const day = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const primary = 'inline-flex items-center gap-2 rounded-xl bg-forest px-5 py-2.5 font-bold text-white disabled:opacity-40'
const secondary = 'inline-flex items-center gap-2 rounded-xl border border-forest/20 bg-white px-4 py-2.5 font-semibold disabled:opacity-40'

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  return readApiResponse<T>(await fetch(url, { cache: 'no-store', ...init, headers: { 'content-type': 'application/json', ...init?.headers } }))
}

export function StudyLibrary({ initialNote }: { initialNote: string | null }) {
  const router = useRouter()
  const [lib, setLib] = useState<Library | null | 'signed-out'>(null)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<Tab>('all')
  const [query, setQuery] = useState('')
  const [language, setLanguage] = useState<Language>('en')
  const [noteId, setNoteId] = useState<string | null>(initialNote)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/library', { cache: 'no-store' })
      if (res.status === 401) { setLib('signed-out'); return }
      const data = await readApiResponse<Library>(res)
      setLib(data); setLanguage(data.language)
    } catch (e) { setError(responseMessage(e)) }
  }, [])
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  const openNote = (id: string | null) => {
    setNoteId(id)
    window.history.replaceState(null, '', id ? `/app/library?note=${id}` : '/app/library')
    window.scrollTo(0, 0)
    if (!id) void load()
  }

  const items = useMemo<Item[]>(() => {
    if (!lib || lib === 'signed-out') return []
    return [
      ...lib.notes.map((n): Item => ({ key: `n${n.id}`, kind: 'notes', title: n.title, detail: n.snippet || 'Empty note', at: n.updatedAt, open: () => openNote(n.id), pdf: `/api/notes/${n.id}/pdf` })),
      ...lib.chats.map((c): Item => ({ key: `c${c.id}`, kind: 'chats', title: c.title, detail: c.toolName, at: c.updatedAt, open: () => router.push(`/app/ai?chat=${c.id}`), pdf: `/api/ai/chats/${c.id}/pdf` })),
      ...lib.exams.map((e): Item => ({
        key: `e${e.id}`, kind: 'exams', title: e.title, at: e.createdAt, open: () => router.push(`/app/exam?run=${e.id}`), pdf: `/api/exams/${e.id}/pdf`,
        detail: e.submitted && e.score != null ? `Finished · ${e.score}/${e.count} (${Math.round(e.score / e.count * 100)}%)` : `${e.answered} of ${e.count} answered`,
      })),
    ].sort((a, b) => b.at - a.at)
    // openNote only changes state and the URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lib, router])

  if (lib === null) return <div className="grid min-h-dvh place-items-center bg-cream p-6 font-bold text-ink/70">{error ? <div role="alert" className="max-w-md text-center"><p>{error}</p><button className="mt-4 underline" onClick={() => { setError(''); void load() }}>Try again</button></div> : 'Opening your study library…'}</div>
  if (lib === 'signed-out') return <main className="grid min-h-dvh place-items-center bg-forest px-4"><div className="app-card w-full max-w-md p-7 text-center"><h1 className="text-3xl font-semibold tracking-tight">Study library</h1><p className="mt-2 font-semibold text-ink/65">Sign in to Jara to see your notes, chats and practice papers.</p><Link href="/app" className="app-button mt-6 justify-center bg-forest text-cream">Go to Jara →</Link></div></main>

  const q = query.trim().toLowerCase()
  const shown = items.filter((i) => (tab === 'all' || i.kind === tab) && (!q || `${i.title} ${i.detail}`.toLowerCase().includes(q)))
  const count = (k: Item['kind']) => items.filter((i) => i.kind === k).length
  const p = lib.progress

  return (
    <div className="jara-app min-h-dvh text-ink">
      <header className="flex min-h-20 flex-wrap items-center justify-between gap-3 border-b border-forest/10 bg-white px-5 py-4 sm:px-10">
        <button onClick={() => openNote(null)} className="text-xl font-black tracking-tight">jara<span className="text-mandarin">.</span> <span className="ml-2 text-sm font-medium text-forest/70">Study library</span></button>
        <nav className="flex items-center gap-4 text-sm font-semibold">
          <Link href="/app/ai" className="hidden sm:block">Jara AI</Link>
          <Link href="/app/exam" className="hidden sm:block">Exam prep</Link>
          <Link href="/app" className={secondary}>Back to Jara</Link>
        </nav>
      </header>

      <main className="mx-auto w-full max-w-4xl px-5 py-8 sm:px-10 sm:py-12">
        {error && <div role="alert" className="mb-6 rounded-xl border border-red-200 bg-red-50 p-4 text-red-900">{error}</div>}
        {noteId ? (
          <NoteEditor key={noteId} id={noteId} onClose={() => openNote(null)} onSaved={(id) => { if (id !== noteId) { setNoteId(id); window.history.replaceState(null, '', `/app/library?note=${id}`) } }} onPractise={(note) => {
            let exam = 'WAEC'
            try { exam = JSON.parse(sessionStorage.getItem('jara:exam-draft') || 'null')?.exam || exam } catch { /* optional */ }
            try { sessionStorage.setItem('jara:exam-draft', JSON.stringify({ exam, topic: note.title, material: note.body.slice(0, MATERIAL_MAX) })) } catch { /* Private browsing. */ }
            router.push('/app/exam')
          }} />
        ) : <>
          <p className="mb-3 text-sm font-bold uppercase tracking-widest text-forest/60">Everything you’ve kept</p>
          <h1 className="text-4xl font-bold sm:text-5xl">Your study library</h1>
          <p className="mt-4 max-w-xl leading-7 text-forest/70">Your notes, Jara AI chats and practice papers in one place. Open them any time for free, or download any of them as a PDF.</p>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
            <LanguageToggle value={language} onChange={setLanguage} label="Jara answers in" />
            <button className={primary} onClick={() => openNote('new')}><Icon name="plus" className="h-4 w-4" /> New note</button>
          </div>

          {p.completed > 0 && (
            <Link href="/app/exam" className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-forest p-5 text-cream">
              <span><span className="block text-sm text-cream/70">Exam practice</span><span className="text-lg font-bold">{p.completed} paper{p.completed === 1 ? '' : 's'} finished · average {p.averagePct}% · best {p.bestPct}%</span></span>
              <span className="font-bold text-crest">See your progress →</span>
            </Link>
          )}

          <div className="mt-8 flex flex-wrap items-center gap-2" role="tablist" aria-label="Show">
            {([['all', `All (${items.length})`], ['notes', `Notes (${count('notes')})`], ['chats', `Chats (${count('chats')})`], ['exams', `Practice (${count('exams')})`]] as [Tab, string][]).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`rounded-full px-4 py-2 text-sm font-bold ${tab === id ? 'bg-forest text-cream' : 'border border-forest/15 bg-white'}`}>{label}</button>
            ))}
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search your library" aria-label="Search your library" className="ml-auto min-w-48 flex-1 rounded-full border border-forest/20 bg-white px-4 py-2 sm:flex-none" />
          </div>

          <ul className="mt-5 space-y-3">
            {shown.map((i) => (
              <li key={i.key} className="flex items-center gap-3 rounded-2xl border border-forest/10 bg-white p-4 sm:p-5">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-forest/10 text-forest"><Icon name={ICON[i.kind]} className="h-5 w-5" /></span>
                <button onClick={i.open} className="min-w-0 flex-1 text-left">
                  <span className="block break-words font-semibold">{i.title}</span>
                  <span className="mt-0.5 block text-sm text-forest/60">{KIND[i.kind]} · {day(i.at)}</span>
                  <span className={`mt-0.5 block text-sm ${i.kind === 'exams' ? 'font-semibold text-forest' : 'truncate text-forest/60'}`}>{i.detail}</span>
                </button>
                {i.pdf && <a href={i.pdf} className="shrink-0 rounded-lg p-2 text-forest hover:bg-forest/10" aria-label={`Download ${i.title} as a PDF`} title="Download PDF"><Icon name="download" className="h-5 w-5" /></a>}
              </li>
            ))}
          </ul>
          {!shown.length && (
            <div className="mt-5 rounded-2xl border border-dashed border-forest/20 p-8 text-center text-forest/70">
              {q ? <p>Nothing matches “{query}”.</p> : tab === 'notes' || !items.length ? <>
                <p className="font-semibold">Nothing here yet.</p>
                <p className="mt-2">Write a note, or tap <strong>Save as note</strong> under any Jara AI answer to keep it here.</p>
                <div className="mt-4 flex flex-wrap justify-center gap-3"><button className={primary} onClick={() => openNote('new')}>Write a note</button><Link className={secondary} href="/app/ai">Ask Jara AI</Link></div>
              </> : <p>Nothing here yet.</p>}
            </div>
          )}
        </>}
      </main>
    </div>
  )
}

function NoteEditor({ id, onClose, onSaved, onPractise }: { id: string; onClose: () => void; onSaved: (id: string) => void; onPractise: (note: { title: string; body: string }) => void }) {
  const isNew = id === 'new'
  const [note, setNote] = useState<Note | null>(null)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [preview, setPreview] = useState(!isNew)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(!isNew)
  const lock = useRef(false)

  useEffect(() => {
    if (isNew) return
    let active = true
    api<{ note: Note }>(`/api/notes/${id}`)
      .then(({ note: n }) => { if (active) { setNote(n); setTitle(n.title); setBody(n.body) } })
      .catch((e) => { if (active) setError(responseMessage(e)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [id, isNew])

  const dirty = note ? note.title !== title || note.body !== body : Boolean(title.trim() || body.trim())

  async function save() {
    if (lock.current) return
    lock.current = true; setBusy(true); setError(''); setStatus('')
    try {
      // No title typed: use the note's first line, so a note can always be saved.
      const name = title.trim() || noteTitleFrom(body)
      const { note: saved } = note
        ? await api<{ note: Note }>(`/api/notes/${note.id}`, { method: 'PUT', body: JSON.stringify({ title: name, body }) })
        : await api<{ note: Note }>('/api/notes', { method: 'POST', body: JSON.stringify({ title: name, body }) })
      setNote(saved); setTitle(saved.title); setBody(saved.body); setStatus('Saved')
      onSaved(saved.id)
    } catch (e) { setError(responseMessage(e)) }
    finally { lock.current = false; setBusy(false) }
  }

  async function remove() {
    if (!note || lock.current || !window.confirm(`Delete “${note.title}”? This can’t be undone.`)) return
    lock.current = true; setBusy(true); setError('')
    try { await api(`/api/notes/${note.id}`, { method: 'DELETE' }); onClose() }
    catch (e) { setError(responseMessage(e)) }
    finally { lock.current = false; setBusy(false) }
  }

  const close = () => { if (!dirty || window.confirm('Leave without saving your changes?')) onClose() }

  if (loading) return <p role="status" className="py-20 text-center">Opening your note…</p>
  if (!isNew && !note) return <div className="py-10"><p role="alert" className="mb-4">{error || 'Note not found.'}</p><button className={secondary} onClick={onClose}>Back to your library</button></div>

  return (
    <div>
      <button onClick={close} className="mb-6 inline-flex items-center gap-1.5 text-sm font-bold text-forest"><Icon name="undo" className="h-4 w-4" /> Back to your library</button>
      <label className="block">
        <span className="sr-only">Title</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={NOTE_TITLE_MAX} placeholder="Note title" disabled={busy} className="w-full rounded-xl border border-transparent bg-transparent text-3xl font-bold outline-none focus:border-forest/20 focus:bg-white sm:text-4xl" />
      </label>
      {note?.source?.startsWith('msg:') && <p className="mt-2 text-sm text-forest/60">Saved from a Jara AI answer · {day(note.createdAt)}</p>}

      <div className="mt-6 flex items-center gap-2" role="tablist" aria-label="Note view">
        <button role="tab" aria-selected={!preview} onClick={() => setPreview(false)} className={`rounded-full px-4 py-1.5 text-sm font-bold ${!preview ? 'bg-forest text-cream' : 'border border-forest/15 bg-white'}`}>Edit</button>
        <button role="tab" aria-selected={preview} onClick={() => setPreview(true)} className={`rounded-full px-4 py-1.5 text-sm font-bold ${preview ? 'bg-forest text-cream' : 'border border-forest/15 bg-white'}`}>Read</button>
        <span role="status" className="ml-auto text-sm text-forest/60">{busy ? 'Saving…' : dirty ? 'Unsaved changes' : status}</span>
      </div>

      {preview ? (
        <div className="mt-4 min-h-64 min-w-0 rounded-2xl border border-forest/10 bg-white p-5 [overflow-wrap:anywhere] sm:p-7">{body.trim() ? <Markdown>{body}</Markdown> : <p className="text-forest/50">This note is empty. Tap Edit to write.</p>}</div>
      ) : (
        <label className="mt-4 block">
          <span className="sr-only">Your note</span>
          <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={NOTE_BODY_MAX} disabled={busy} placeholder={'Write your notes here.\n\nTip: start a line with "## " for a heading and "- " for a bullet point.'} className="block min-h-96 w-full rounded-2xl border border-forest/20 bg-white p-5 leading-7" />
          <span className="mt-1 block text-right text-xs text-forest/50">{body.length.toLocaleString()} / {NOTE_BODY_MAX.toLocaleString()}</span>
        </label>
      )}

      {error && <p role="alert" className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-red-900">{error}</p>}
      <div className="mt-6 flex flex-wrap gap-3">
        <button className={primary} disabled={busy || !(title.trim() || body.trim()) || !dirty} onClick={() => void save()}>{note ? 'Save changes' : 'Save note'}</button>
        {note && !dirty && <a className={secondary} href={`/api/notes/${note.id}/pdf`}><Icon name="download" className="h-4 w-4" /> Download PDF</a>}
        {note && !dirty && body.trim().length >= 40 && <button className={secondary} onClick={() => onPractise({ title, body })}><Icon name="star" className="h-4 w-4" /> Practise from this note</button>}
        {note && <button className={`${secondary} ml-auto text-red-800`} disabled={busy} onClick={() => void remove()}>Delete</button>}
      </div>
      {note && body.trim().length >= 40 && <p className="mt-3 text-sm text-forest/60">“Practise from this note” makes an exam practice paper that tests what this note covers.</p>}
    </div>
  )
}
