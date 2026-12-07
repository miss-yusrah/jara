import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { runAutoPayForAll } from '@/lib/auto-pay'
import { settlePendingBills } from '@/lib/bills'
import { serverConfig } from '@/lib/env'
import { finalizeExamWeek } from '@/lib/exam-week'
import { sendExamWeekReminders } from '@/lib/exam-week-reminders'
import { sendSelfClaimNudges } from '@/lib/self-claim-nudges'
import { MoneyBusyError } from '@/lib/money-lock'
import { settlePartnerOrders } from '@/lib/partner-airtime'
import { payDueReferralMilestones } from '@/lib/rewards'
import { finalizeWinners, settleEarnings } from '@/lib/streak/service'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function POST(req: Request) {
  const secret = serverConfig().cronSecret
  const got = Buffer.from(req.headers.get('authorization') ?? '')
  const want = Buffer.from(`Bearer ${secret}`)
  if (!secret || got.length !== want.length || !timingSafeEqual(got, want)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const results = await runAutoPayForAll()
    // Bills still processing (a slow provider, a missed webhook): resume each one from its saved state.
    const bills = await settlePendingBills().catch((err) => { console.warn('[bills] settlement will retry', err instanceof Error ? err.message : 'error'); return null })
    // Partner airtime orders (docs/partner-airtime.md) paid but not yet delivered or refunded.
    const partnerOrders = await settlePartnerOrders().catch((err) => { console.warn('[partner-airtime] settlement will retry', err instanceof Error ? err.message : 'error'); return null })
    // Referral milestones: G$ to the wallet of anyone who just reached 10, 20, 30… verified friends.
    const referralMilestones = await payDueReferralMilestones().catch(() => 0)
    // Once Jara Streak closes, its winners are frozen on the next run; they then claim their prizes.
    const streakPrizes = await finalizeWinners().catch((err) => { console.warn('[streak] prizes will retry', err instanceof Error ? err.message : 'error'); return null })
    // Jara Streak G$ per correct answer still to send (runs that were abandoned, or a failed send).
    const streakEarnings = await settleEarnings().catch((err) => { console.warn('[streak] earnings will retry', err instanceof Error ? err.message : 'error'); return null })
    // Exam Week reminders on Telegram (start of week, midweek, last day): a few per run until everyone has theirs.
    // Last week's Exam Week prizes, even if nobody opens the Exam Week screen (idempotent per person).
    const examWeekPrizes = await finalizeExamWeek().catch((err) => { console.warn('[exam-week] prizes will retry', err instanceof Error ? err.message : 'error'); return 0 })
    const examWeekReminders = await sendExamWeekReminders().catch((err) => { console.warn('[exam-week] reminders will retry', err instanceof Error ? err.message : 'error'); return 0 })
    // Reminders to claim from your own wallet once (it counts them as active users with GoodDollar).
    const selfClaimNudges = await sendSelfClaimNudges().catch((err) => { console.warn('[self-claim] reminders will retry', err instanceof Error ? err.message : 'error'); return 0 })
    return NextResponse.json({ ran: results.length, results, bills, partnerOrders, referralMilestones, streakPrizes, streakEarnings, examWeekPrizes, examWeekReminders, selfClaimNudges })
  } catch (err) {
    if (err instanceof MoneyBusyError) return NextResponse.json({ skipped: 'A check is already running' })
    console.warn('[auto-pay] sweep failed')
    return NextResponse.json({ error: 'Auto-pay check will retry next minute' }, { status: 503 })
  }
}
