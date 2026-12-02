import type { Metadata } from 'next'
import { BillsClient } from './BillsClient'

export const metadata: Metadata = { title: 'Processing bills — Jara', robots: { index: false } }

export default function BillsPage() {
  return <BillsClient />
}
