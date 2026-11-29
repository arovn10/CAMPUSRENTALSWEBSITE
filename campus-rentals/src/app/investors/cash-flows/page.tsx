'use client'

import { Suspense, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { ArrowDownTrayIcon, ArrowLeftIcon, XMarkIcon } from '@heroicons/react/24/outline'

/**
 * Drill-down for every dollar in or out of the portfolio. Opened from the Overview
 * KPI cards: ?view=distributions | contributions, plus optional ?property= ?investor=
 * ?category= ?year= filters. All numbers come from /api/investors/capital-account,
 * the same engine behind Overview, Banking, Capital Account and the PDF statements.
 */

interface LedgerEntry {
  type: 'CONTRIBUTION' | 'DISTRIBUTION'
  amount: number
  date: string
  category?: string
  note?: string | null
  returnOfCapital?: number
  profit?: number
  investorId?: string
  investorName?: string
}

interface Account {
  propertyId: string
  propertyName: string
  linkId: string | null
  dealStatus: string | null
  ownershipPercent: number
  metrics: { totalContributed: number; totalDistributed: number; unreturnedCapital: number; irr: number | null; moic: number | null }
  ledger: LedgerEntry[]
}

interface Payload {
  asOf: string
  consolidated: { totalContributed: number; totalDistributed: number; unreturnedCapital: number; currentValue: number; irr: number | null; moic: number | null; dpi: number | null }
  accounts: Account[]
}

interface Row extends LedgerEntry {
  key: string
  propertyId: string
  propertyName: string
  linkId: string | null
  year: string
}

type View = 'distributions' | 'contributions'
type Dim = 'category' | 'property' | 'investor' | 'year'

const CATEGORY_LABEL: Record<string, string> = {
  RENTAL_INCOME: 'Cash flow (rental income)',
  REFINANCE: 'Refinance proceeds',
  SALE_PROCEEDS: 'Sale proceeds',
  INSURANCE_SETTLEMENT: 'Insurance settlement',
  OTHER: 'Other',
  WATERFALL: 'Waterfall payout',
  DEAL_OWNERSHIP: 'Direct deal ownership',
  VIA_ENTITY: 'Through an LLC',
  ENTITY_MEMBER: 'LLC member (pro rata)',
  DIRECT: 'Direct investment',
}
const catLabel = (c?: string) => (c ? CATEGORY_LABEL[c] ?? c.replace(/_/g, ' ').toLowerCase() : 'Uncategorized')

const usd = (n: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n)
const pct = (n: number) => `${(n * 100).toFixed(1)}%`
const dateFmt = (d: string) =>
  new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })

function token() {
  if (typeof window === 'undefined') return ''
  return sessionStorage.getItem('authToken') || sessionStorage.getItem('token') || localStorage.getItem('authToken') || ''
}

function Kpi({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: string }) {
  return (
    <div className="rounded-2xl bg-white p-5 shadow-soft ring-1 ring-ink-900/5">
      <p className="text-xs font-medium uppercase tracking-[0.15em] text-ink-500">{label}</p>
      <p className={`mt-2 text-2xl font-semibold tracking-tight ${tone ?? 'text-ink-900'}`}>{value}</p>
      {hint && <p className="mt-1 text-xs text-ink-500">{hint}</p>}
    </div>
  )
}

function Breakdown({
  title,
  items,
  total,
  active,
  onPick,
}: {
  title: string
  items: { key: string; label: string; amount: number; count: number }[]
  total: number
  active: string | null
  onPick: (key: string | null) => void
}) {
  return (
    <div className="rounded-2xl bg-white p-5 shadow-soft ring-1 ring-ink-900/5">
      <h3 className="text-sm font-semibold text-ink-900 mb-3">{title}</h3>
      {items.length === 0 && <p className="text-sm text-ink-500">Nothing to show.</p>}
      <ul className="space-y-2">
        {items.map((it) => {
          const share = total > 0 ? it.amount / total : 0
          const isActive = active === it.key
          return (
            <li key={it.key}>
              <button
                type="button"
                onClick={() => onPick(isActive ? null : it.key)}
                className={`w-full text-left rounded-xl px-3 py-2 transition-colors ${isActive ? 'bg-accent/15 ring-1 ring-accent' : 'hover:bg-ink-50'}`}
              >
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="text-ink-800 truncate">{it.label}</span>
                  <span className="font-semibold text-ink-900 tabular-nums whitespace-nowrap">{usd(it.amount)}</span>
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  <div className="h-1.5 flex-1 rounded-full bg-ink-100 overflow-hidden">
                    <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(share * 100, 1)}%` }} />
                  </div>
                  <span className="text-xs text-ink-500 tabular-nums w-24 text-right">
                    {pct(share)} · {it.count}
                  </span>
                </div>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function CashFlowsInner() {
  const router = useRouter()
  const params = useSearchParams()
  const view: View = params.get('view') === 'contributions' ? 'contributions' : 'distributions'
  const filters: Record<Dim, string | null> = {
    category: params.get('category'),
    property: params.get('property'),
    investor: params.get('investor'),
    year: params.get('year'),
  }

  const [data, setData] = useState<Payload | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const t = token()
    fetch('/api/investors/capital-account', { credentials: 'include', headers: t ? { Authorization: `Bearer ${t}` } : {} })
      .then(async (r) => {
        if (!r.ok) throw new Error(r.status === 401 ? 'Please sign in again.' : 'Could not load cash flows.')
        return r.json()
      })
      .then(setData)
      .catch((e) => setError(e.message))
  }, [])

  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(params.toString())
    if (v == null) next.delete(k)
    else next.set(k, v)
    router.replace(`/investors/cash-flows?${next.toString()}`, { scroll: false })
  }

  const allRows: Row[] = useMemo(() => {
    if (!data) return []
    const type = view === 'distributions' ? 'DISTRIBUTION' : 'CONTRIBUTION'
    return data.accounts.flatMap((a) =>
      a.ledger
        .filter((l) => l.type === type)
        .map((l, i) => ({
          ...l,
          key: `${a.propertyId}-${i}-${l.date}`,
          propertyId: a.propertyId,
          propertyName: a.propertyName,
          linkId: a.linkId,
          year: String(new Date(l.date).getUTCFullYear()),
        }))
    )
  }, [data, view])

  const dimKey = (r: Row, d: Dim) =>
    d === 'category' ? r.category ?? 'UNCATEGORIZED' : d === 'property' ? r.propertyId : d === 'investor' ? r.investorId ?? 'unknown' : r.year

  // Each breakdown is computed over rows matching every OTHER filter, so the bars
  // show what clicking would leave you with.
  const matches = (r: Row, except?: Dim) =>
    (Object.keys(filters) as Dim[]).every((d) => d === except || !filters[d] || dimKey(r, d) === filters[d])

  const rows = useMemo(
    () => allRows.filter((r) => matches(r)).sort((a, b) => +new Date(b.date) - +new Date(a.date)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allRows, params]
  )

  const group = (d: Dim) => {
    const m = new Map<string, { key: string; label: string; amount: number; count: number }>()
    for (const r of allRows) {
      if (!matches(r, d)) continue
      const key = dimKey(r, d)
      const label =
        d === 'category' ? catLabel(r.category) : d === 'property' ? r.propertyName : d === 'investor' ? r.investorName ?? 'Unknown' : r.year
      const g = m.get(key) ?? { key, label, amount: 0, count: 0 }
      g.amount += r.amount
      g.count += 1
      m.set(key, g)
    }
    const out = Array.from(m.values())
    return d === 'year' ? out.sort((a, b) => b.key.localeCompare(a.key)) : out.sort((a, b) => b.amount - a.amount)
  }

  const total = rows.reduce((s, r) => s + r.amount, 0)
  const roc = rows.reduce((s, r) => s + (r.returnOfCapital ?? 0), 0)
  const profit = rows.reduce((s, r) => s + (r.profit ?? 0), 0)
  const thisYear = String(new Date().getUTCFullYear())
  const ytd = rows.filter((r) => r.year === thisYear).reduce((s, r) => s + r.amount, 0)
  const largest = rows.reduce<Row | null>((m, r) => (!m || r.amount > m.amount ? r : m), null)
  const showInvestor = new Set(allRows.map((r) => r.investorId)).size > 1

  const exportCsv = () => {
    const head = ['Date', 'Property', 'Investor', 'Type', 'Amount', 'Return of capital', 'Profit', 'Note']
    const lines = rows.map((r) =>
      [dateFmt(r.date), r.propertyName, r.investorName ?? '', catLabel(r.category), r.amount.toFixed(2), (r.returnOfCapital ?? 0).toFixed(2), (r.profit ?? 0).toFixed(2), r.note ?? '']
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(',')
    )
    const blob = new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${view}-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
  }

  const activeChips = (Object.keys(filters) as Dim[]).filter((d) => filters[d])
  const chipLabel = (d: Dim) => {
    const v = filters[d]!
    const r = allRows.find((x) => dimKey(x, d) === v)
    return d === 'category' ? catLabel(v) : d === 'property' ? r?.propertyName ?? v : d === 'investor' ? r?.investorName ?? v : v
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <Link href="/investors/dashboard" className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-800 mb-4">
        <ArrowLeftIcon className="h-4 w-4" /> Overview
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-ink-900">{view === 'distributions' ? 'Distributions' : 'Contributions'}</h1>
          <p className="text-ink-500 mt-1">
            {view === 'distributions'
              ? 'Every payout, what it was (cash flow, refinance, sale) and how much was return of capital vs. profit.'
              : 'Every dollar of capital put in, by deal, investor and year.'}
            {data && <> · as of {dateFmt(data.asOf)}</>}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl bg-ink-100 p-1">
            {(['distributions', 'contributions'] as View[]).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setParam('view', v)}
                className={`px-3 py-1.5 text-sm rounded-lg ${view === v ? 'bg-white shadow-soft text-ink-900 font-semibold' : 'text-ink-600'}`}
              >
                {v === 'distributions' ? 'Distributions' : 'Contributions'}
              </button>
            ))}
          </div>
          <button type="button" onClick={exportCsv} className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-2 text-sm font-medium ring-1 ring-ink-900/10 hover:bg-ink-50">
            <ArrowDownTrayIcon className="h-4 w-4" /> CSV
          </button>
        </div>
      </div>

      {error && <div className="rounded-xl bg-red-50 p-4 text-red-700 mb-6">{error}</div>}
      {!data && !error && <div className="text-ink-500">Loading…</div>}

      {data && (
        <>
          {activeChips.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 mb-4">
              {activeChips.map((d) => (
                <button key={d} type="button" onClick={() => setParam(d, null)} className="inline-flex items-center gap-1 rounded-full bg-accent/15 px-3 py-1 text-sm text-ink-800">
                  {chipLabel(d)} <XMarkIcon className="h-4 w-4" />
                </button>
              ))}
              <button type="button" onClick={() => router.replace(`/investors/cash-flows?view=${view}`)} className="text-sm text-ink-500 underline">
                Clear all
              </button>
            </div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
            <Kpi label={view === 'distributions' ? 'Total distributed' : 'Total contributed'} value={usd(total)} hint={`${rows.length} transaction${rows.length === 1 ? '' : 's'}`} tone={view === 'distributions' ? 'text-emerald-600' : undefined} />
            {view === 'distributions' ? (
              <>
                <Kpi label="Return of capital" value={usd(roc)} hint={total > 0 ? `${pct(roc / total)} of payouts` : undefined} />
                <Kpi label="Profit above capital" value={usd(profit)} hint={total > 0 ? `${pct(profit / total)} of payouts` : undefined} tone="text-emerald-600" />
                <Kpi label={`${thisYear} YTD`} value={usd(ytd)} hint={largest ? `Largest: ${usd(largest.amount)} · ${largest.propertyName}` : undefined} />
              </>
            ) : (
              <>
                <Kpi label="Still unreturned" value={usd(data.consolidated.unreturnedCapital)} hint="Portfolio-wide" />
                <Kpi label="Returned so far" value={usd(Math.max(data.consolidated.totalContributed - data.consolidated.unreturnedCapital, 0))} hint={`DPI ${data.consolidated.dpi != null ? data.consolidated.dpi.toFixed(2) + 'x' : '—'}`} />
                <Kpi label={`${thisYear} YTD`} value={usd(ytd)} hint={largest ? `Largest: ${usd(largest.amount)} · ${largest.propertyName}` : undefined} />
              </>
            )}
          </div>

          <div className={`grid gap-4 mb-8 ${showInvestor ? 'md:grid-cols-2 xl:grid-cols-4' : 'md:grid-cols-3'}`}>
            <Breakdown title={view === 'distributions' ? 'What it was for' : 'How it was invested'} items={group('category')} total={total} active={filters.category} onPick={(k) => setParam('category', k)} />
            <Breakdown title="By property" items={group('property')} total={total} active={filters.property} onPick={(k) => setParam('property', k)} />
            {showInvestor && <Breakdown title={view === 'distributions' ? 'Paid to' : 'Funded by'} items={group('investor')} total={total} active={filters.investor} onPick={(k) => setParam('investor', k)} />}
            <Breakdown title="By year" items={group('year')} total={total} active={filters.year} onPick={(k) => setParam('year', k)} />
          </div>

          <div className="rounded-2xl bg-white shadow-soft ring-1 ring-ink-900/5 overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wider text-ink-500 border-b border-ink-100">
                  <th className="px-4 py-3 font-medium">Date</th>
                  <th className="px-4 py-3 font-medium">Property</th>
                  {showInvestor && <th className="px-4 py-3 font-medium">{view === 'distributions' ? 'Paid to' : 'Investor'}</th>}
                  <th className="px-4 py-3 font-medium">Type</th>
                  <th className="px-4 py-3 font-medium text-right">Amount</th>
                  {view === 'distributions' && <th className="px-4 py-3 font-medium text-right">Return of capital</th>}
                  {view === 'distributions' && <th className="px-4 py-3 font-medium text-right">Profit</th>}
                  <th className="px-4 py-3 font-medium">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {rows.map((r) => (
                  <tr key={r.key} className="hover:bg-ink-50/60">
                    <td className="px-4 py-3 whitespace-nowrap text-ink-700">{dateFmt(r.date)}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {r.linkId ? (
                        <Link href={`/investors/investments/${r.linkId}`} className="text-ink-900 hover:text-accent font-medium">
                          {r.propertyName}
                        </Link>
                      ) : (
                        r.propertyName
                      )}
                    </td>
                    {showInvestor && <td className="px-4 py-3 whitespace-nowrap text-ink-700">{r.investorName ?? '—'}</td>}
                    <td className="px-4 py-3 whitespace-nowrap">
                      <button type="button" onClick={() => setParam('category', r.category ?? 'UNCATEGORIZED')} className="rounded-lg bg-ink-100 px-2 py-1 text-xs text-ink-700 hover:bg-accent/15">
                        {catLabel(r.category)}
                      </button>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap font-semibold text-ink-900">{usd(r.amount)}</td>
                    {view === 'distributions' && <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap text-ink-700">{usd(r.returnOfCapital ?? 0)}</td>}
                    {view === 'distributions' && <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap text-emerald-700">{usd(r.profit ?? 0)}</td>}
                    <td className="px-4 py-3 text-ink-500 min-w-[16rem]">{r.note ?? ''}</td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-ink-500">
                      No {view} match these filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}

export default function CashFlowsPage() {
  return (
    <Suspense fallback={<div className="p-8 text-ink-500">Loading…</div>}>
      <CashFlowsInner />
    </Suspense>
  )
}
