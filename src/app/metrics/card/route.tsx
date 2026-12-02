import { ImageResponse } from 'next/og'
import { publicMetrics, S5_TARGET_VERIFIED } from '@/lib/metrics'

export const dynamic = 'force-dynamic'

// The GoodBuilders Season 5 stats card: a live 1200×630 PNG drawn from the same numbers as /metrics.

const FOREST = '#0f3d2a'
const DEEP = '#082a1c'
const CREST = '#ffc72c'
const CREAM = '#fff6e5'
const MANDARIN = '#ff6b00'

const fmt = (v: number) => v.toLocaleString('en-US')

export async function GET() {
  const m = await publicMetrics()
  const verified = m.users.goodDollar
  const today = m.daily.at(-1)?.signups ?? 0
  const pct = Math.min(100, Math.round((verified / S5_TARGET_VERIFIED) * 100))
  const date = new Date(m.updatedAt).toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', year: 'numeric' })

  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: `linear-gradient(135deg, ${FOREST} 0%, ${DEEP} 100%)`, color: CREAM, padding: '56px 64px', fontFamily: 'sans-serif' }}>
        {/* Team + product */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
            <div style={{ display: 'flex', width: 64, height: 64, borderRadius: 18, background: CREST, color: FOREST, alignItems: 'center', justifyContent: 'center', fontSize: 38, fontWeight: 800 }}>j</div>
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <div style={{ fontSize: 44, fontWeight: 800, letterSpacing: -1.5 }}>jara.</div>
              <div style={{ fontSize: 22, color: 'rgba(255,246,229,0.65)' }}>Jara team · Your G$, put to work</div>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
            <div style={{ display: 'flex', fontSize: 20, fontWeight: 700, color: FOREST, background: CREST, padding: '8px 18px', borderRadius: 999 }}>GoodBuilders Season 5</div>
            <div style={{ fontSize: 20, color: 'rgba(255,246,229,0.55)', marginTop: 10 }}>{`Live · ${date}`}</div>
          </div>
        </div>

        {/* Users and G$ */}
        <div style={{ display: 'flex', gap: 24, marginTop: 48 }}>
          <Tile label="Users today" value={fmt(m.users.total)} sub={`${fmt(verified)} GoodDollar verified · +${fmt(today)} today`} />
          <Tile label="G$ circulating through Jara" value={`G$ ${fmt(m.circulation.gd)}`} sub={`${fmt(m.circulation.movements)} G$ movements`} />
        </div>

        {/* S5 target */}
        <div style={{ display: 'flex', flexDirection: 'column', marginTop: 'auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <div style={{ fontSize: 24, fontWeight: 700 }}>{`S5 target: ${fmt(S5_TARGET_VERIFIED)} verified users`}</div>
            <div style={{ fontSize: 24, color: CREST, fontWeight: 700 }}>{`${fmt(verified)} / ${fmt(S5_TARGET_VERIFIED)} · ${pct}%`}</div>
          </div>
          <div style={{ display: 'flex', marginTop: 14, height: 22, borderRadius: 999, background: 'rgba(255,246,229,0.12)' }}>
            <div style={{ display: 'flex', width: `${Math.max(pct, 2)}%`, height: '100%', borderRadius: 999, background: `linear-gradient(90deg, ${CREST}, ${MANDARIN})` }} />
          </div>
          <div style={{ fontSize: 18, color: 'rgba(255,246,229,0.45)', marginTop: 16 }}>{'usejara.xyz/metrics · built on GoodDollar & Celo'}</div>
        </div>
      </div>
    ),
    { width: 1200, height: 630, headers: { 'cache-control': 'public, max-age=60' } },
  )
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, background: 'rgba(255,246,229,0.07)', border: '1px solid rgba(255,246,229,0.12)', borderRadius: 28, padding: '28px 32px' }}>
      <div style={{ fontSize: 22, color: 'rgba(255,246,229,0.65)', fontWeight: 600 }}>{label}</div>
      <div style={{ fontSize: 72, fontWeight: 800, letterSpacing: -2.5, marginTop: 10 }}>{value}</div>
      <div style={{ fontSize: 22, color: 'rgba(255,246,229,0.6)', marginTop: 8 }}>{sub}</div>
    </div>
  )
}
