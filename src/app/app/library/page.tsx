import type { Metadata } from 'next'
import { StudyLibrary } from '@/components/StudyLibrary'

export const metadata: Metadata = { title: 'Study library — Jara' }

export default async function LibraryPage({ searchParams }: { searchParams: Promise<{ note?: string }> }) {
  const { note } = await searchParams
  return <StudyLibrary initialNote={note && /^(new|n_[0-9a-f]{16})$/.test(note) ? note : null} />
}
