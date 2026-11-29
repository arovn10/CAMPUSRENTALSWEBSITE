'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowDownTrayIcon, PaperClipIcon, PencilIcon, PlusIcon, TrashIcon } from '@heroicons/react/24/outline'

/**
 * Receipts, invoices, construction draws and closing costs for one property, with
 * totals by kind and category. Admin/manager can add, edit and delete; investors read.
 * Receipts link to files already in the property's folders.
 */

interface Expense {
  id: string
  expenseDate: string
  vendor: string | null
  category: string
  kind: string
  description: string
  amount: number
  paymentMethod: string | null
  reference: string | null
  paidBy: string | null
  status: string
  receiptFileId: string | null
  receiptUrl: string | null
  source: string | null
  notes: string | null
}

interface Totals {
  spend: number
  income: number
  byKind: Record<string, number>
  byCategory: Record<string, number>
  unverified: number
  unverifiedAmount?: number
  pendingAmount?: number
  missingReceipt: number
}

interface FileRow {
  id: string
  originalName?: string
  fileName?: string
  folder?: { name: string } | null
}

const KINDS: { v: string; label: string }[] = [
  { v: 'CAPEX', label: 'Improvements / capex' },
  { v: 'DRAW', label: 'Construction draw' },
  { v: 'CLOSING', label: 'Closing / acquisition' },
  { v: 'OPEX', label: 'Operating expense' },
  { v: 'INCOME', label: 'Income (rent)' },
]
const kindLabel = (k: string) => KINDS.find((x) => x.v === k)?.label ?? k
const STATUSES = ['PAID', 'PENDING', 'UNVERIFIED', 'CANCELLED']

const usd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 }).format(n)
const dateFmt = (d: string) => new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })

const EMPTY = {
  expenseDate: '',
  vendor: '',
  category: '',
  kind: 'CAPEX',
  description: '',
  amount: '',
  paymentMethod: '',
  reference: '',
  paidBy: '',
  status: 'PAID',
  receiptFileId: '',
  receiptUrl: '',
  notes: '',
}

export default function PropertyExpensesManager({
  propertyId,
  authToken,
  readOnly,
}: {
  propertyId: string
  authToken: string | null
  readOnly?: boolean
}) {
  const [rows, setRows] = useState<Expense[]>([])
  const [totals, setTotals] = useState<Totals | null>(null)
  const [files, setFiles] = useState<FileRow[]>([])
  const [loading, setLoading] = useState(true)
  const [kindFilter, setKindFilter] = useState<string>('ALL')
  const [catFilter, setCatFilter] = useState<string | null>(null)
  const [editing, setEditing] = useState<Expense | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState({ ...EMPTY })
  const [saving, setSaving] = useState(false)

  const headers = useMemo<Record<string, string>>(
    () => ({ 'Content-Type': 'application/json', ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) }),
    [authToken]
  )

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [e, f] = await Promise.all([
        fetch(`/api/investors/properties/${propertyId}/expenses`, { headers, credentials: 'include' }).then((r) => (r.ok ? r.json() : null)),
        fetch(`/api/investors/properties/${propertyId}/files`, { headers, credentials: 'include' }).then((r) => (r.ok ? r.json() : null)),
      ])
      setRows(e?.expenses ?? [])
      setTotals(e?.totals ?? null)
      setFiles(f?.files ?? [])
    } finally {
      setLoading(false)
    }
  }, [propertyId, headers])

  useEffect(() => {
    load()
  }, [load])

  const visible = rows.filter((r) => (kindFilter === 'ALL' || r.kind === kindFilter) && (!catFilter || r.category === catFilter))
  const visibleTotal = visible.filter((r) => r.status === 'PAID').reduce((s, r) => s + r.amount, 0)
  const fileName = (id: string | null) => {
    const f = files.find((x) => x.id === id)
    return f ? f.originalName || f.fileName || 'Receipt' : null
  }

  const openNew = () => {
    setEditing(null)
    setForm({ ...EMPTY, expenseDate: new Date().toISOString().slice(0, 10) })
    setShowForm(true)
  }
  const openEdit = (r: Expense) => {
    setEditing(r)
    setForm({
      expenseDate: r.expenseDate.slice(0, 10),
      vendor: r.vendor ?? '',
      category: r.category,
      kind: r.kind,
      description: r.description,
      amount: String(r.amount),
      paymentMethod: r.paymentMethod ?? '',
      reference: r.reference ?? '',
      paidBy: r.paidBy ?? '',
      status: r.status,
      receiptFileId: r.receiptFileId ?? '',
      receiptUrl: r.receiptUrl ?? '',
      notes: r.notes ?? '',
    })
    setShowForm(true)
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    try {
      const url = editing
        ? `/api/investors/properties/${propertyId}/expenses/${editing.id}`
        : `/api/investors/properties/${propertyId}/expenses`
      const res = await fetch(url, { method: editing ? 'PUT' : 'POST', headers, credentials: 'include', body: JSON.stringify(form) })
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        alert(j.error || 'Could not save')
        return
      }
      setShowForm(false)
      await load()
    } finally {
      setSaving(false)
    }
  }

  const remove = async (r: Expense) => {
    if (!confirm(`Delete "${r.description}" (${usd(r.amount)})? This cannot be undone.`)) return
    await fetch(`/api/investors/properties/${propertyId}/expenses/${r.id}`, { method: 'DELETE', headers, credentials: 'include' })
    await load()
  }

  const openReceipt = async (r: Expense) => {
    if (r.receiptUrl) {
      window.open(r.receiptUrl, '_blank')
      return
    }
    if (!r.receiptFileId) return
    const res = await fetch(`/api/investors/properties/${propertyId}/files/${r.receiptFileId}/download`, { headers, credentials: 'include' })
    if (!res.ok) return
    const ct = res.headers.get('content-type') || ''
    if (ct.includes('application/json')) {
      const j = await res.json()
      if (j.url) window.open(j.url, '_blank')
      return
    }
    const blob = await res.blob()
    window.open(URL.createObjectURL(blob), '_blank')
  }

  const exportCsv = () => {
    const head = ['Date', 'Kind', 'Category', 'Vendor', 'Description', 'Amount', 'Status', 'Payment', 'Reference', 'Paid by', 'Receipt', 'Source', 'Notes']
    const lines = visible.map((r) =>
      [dateFmt(r.expenseDate), kindLabel(r.kind), r.category, r.vendor ?? '', r.description, r.amount.toFixed(2), r.status, r.paymentMethod ?? '', r.reference ?? '', r.paidBy ?? '', fileName(r.receiptFileId) ?? r.receiptUrl ?? '', r.source ?? '', r.notes ?? '']
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(',')
    )
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv' }))
    a.download = `expenses-${propertyId}.csv`
    a.click()
  }

  const categories = totals ? Object.entries(totals.byCategory).sort((a, b) => b[1] - a[1]) : []
  const maxCat = categories.length ? categories[0][1] : 0

  return (
    <div className="bg-white rounded-2xl shadow-soft ring-1 ring-ink-900/5 p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h3 className="text-lg font-semibold text-ink-900">Expenses, receipts &amp; invoices</h3>
          <p className="text-sm text-ink-500">Closing costs, construction draws, improvements and operating bills, with the receipt for each.</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={exportCsv} className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-sm ring-1 ring-ink-900/10 hover:bg-ink-50">
            <ArrowDownTrayIcon className="h-4 w-4" /> CSV
          </button>
          {!readOnly && (
            <button type="button" onClick={openNew} className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-white hover:opacity-90">
              <PlusIcon className="h-4 w-4" /> Add
            </button>
          )}
        </div>
      </div>

      {loading && <p className="text-sm text-ink-500">Loading…</p>}

      {!loading && totals && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
            <div className="rounded-xl bg-ink-50 p-3">
              <p className="text-xs uppercase tracking-wider text-ink-500">Spent (confirmed)</p>
              <p className="text-xl font-semibold text-ink-900">{usd(totals.spend)}</p>
              {!!totals.unverifiedAmount && <p className="text-xs text-amber-700">+ {usd(totals.unverifiedAmount)} unverified</p>}
            </div>
            {['CLOSING', 'DRAW', 'CAPEX', 'OPEX', 'INCOME']
              .filter((k) => totals.byKind[k])
              .slice(0, 3)
              .map((k) => (
                <button key={k} type="button" onClick={() => setKindFilter(kindFilter === k ? 'ALL' : k)} className={`rounded-xl p-3 text-left ${kindFilter === k ? 'bg-accent/15 ring-1 ring-accent' : 'bg-ink-50 hover:bg-ink-100'}`}>
                  <p className="text-xs uppercase tracking-wider text-ink-500">{kindLabel(k)}</p>
                  <p className={`text-xl font-semibold ${k === 'INCOME' ? 'text-emerald-600' : 'text-ink-900'}`}>{usd(totals.byKind[k])}</p>
                </button>
              ))}
          </div>
          {(totals.unverified > 0 || totals.missingReceipt > 0) && (
            <p className="text-xs text-amber-700 mb-4">
              {totals.unverified > 0 && `${totals.unverified} amount${totals.unverified === 1 ? '' : 's'} not yet verified against a statement. `}
              {totals.missingReceipt > 0 && `${totals.missingReceipt} item${totals.missingReceipt === 1 ? '' : 's'} without a receipt attached.`}
            </p>
          )}

          {categories.length > 0 && (
            <div className="mb-5 grid sm:grid-cols-2 gap-x-6 gap-y-1.5">
              {categories.map(([c, v]) => (
                <button key={c} type="button" onClick={() => setCatFilter(catFilter === c ? null : c)} className={`text-left rounded-lg px-2 py-1 ${catFilter === c ? 'bg-accent/15' : 'hover:bg-ink-50'}`}>
                  <div className="flex justify-between text-sm">
                    <span className="text-ink-700 truncate">{c}</span>
                    <span className="tabular-nums text-ink-900">{usd(v)}</span>
                  </div>
                  <div className="h-1 rounded-full bg-ink-100 mt-1">
                    <div className="h-1 rounded-full bg-accent" style={{ width: `${maxCat ? Math.max((v / maxCat) * 100, 1) : 0}%` }} />
                  </div>
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 mb-3">
            {['ALL', ...KINDS.map((k) => k.v)].map((k) => (
              <button key={k} type="button" onClick={() => setKindFilter(k)} className={`rounded-full px-3 py-1 text-xs ${kindFilter === k ? 'bg-ink-900 text-white' : 'bg-ink-100 text-ink-700'}`}>
                {k === 'ALL' ? 'All' : kindLabel(k)}
              </button>
            ))}
            {catFilter && (
              <button type="button" onClick={() => setCatFilter(null)} className="rounded-full bg-accent/15 px-3 py-1 text-xs text-ink-800">
                {catFilter} ✕
              </button>
            )}
            <span className="ml-auto text-sm text-ink-500">
              {visible.length} item{visible.length === 1 ? '' : 's'} · {usd(visibleTotal)} confirmed
            </span>
          </div>

          <div className="overflow-x-auto -mx-5 sm:mx-0">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wider text-ink-500 border-b border-ink-100">
                  <th className="px-3 py-2 font-medium">Date</th>
                  <th className="px-3 py-2 font-medium">Vendor / item</th>
                  <th className="px-3 py-2 font-medium">Category</th>
                  <th className="px-3 py-2 font-medium text-right">Amount</th>
                  <th className="px-3 py-2 font-medium">Receipt</th>
                  {!readOnly && <th className="px-3 py-2" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {visible.map((r) => (
                  <tr key={r.id} className={r.status === 'CANCELLED' ? 'opacity-50' : ''}>
                    <td className="px-3 py-2 whitespace-nowrap text-ink-700">{dateFmt(r.expenseDate)}</td>
                    <td className="px-3 py-2 min-w-[14rem]">
                      <p className="text-ink-900">{r.description}</p>
                      <p className="text-xs text-ink-500">
                        {[r.vendor, r.reference && `#${r.reference}`, r.paidBy && `paid by ${r.paidBy}`, r.paymentMethod].filter(Boolean).join(' · ')}
                      </p>
                      {r.notes && <p className="text-xs text-ink-400 mt-0.5">{r.notes}</p>}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span className="text-ink-700">{r.category}</span>
                      <p className="text-xs text-ink-400">{kindLabel(r.kind)}</p>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                      <span className={r.kind === 'INCOME' ? 'text-emerald-700' : 'text-ink-900'}>{usd(r.amount)}</span>
                      {r.status !== 'PAID' && <p className={`text-xs ${r.status === 'UNVERIFIED' ? 'text-amber-600' : 'text-ink-400'}`}>{r.status.toLowerCase()}</p>}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {r.receiptFileId || r.receiptUrl ? (
                        <button type="button" onClick={() => openReceipt(r)} className="inline-flex items-center gap-1 text-accent hover:underline max-w-[12rem] truncate">
                          <PaperClipIcon className="h-4 w-4 shrink-0" />
                          <span className="truncate">{fileName(r.receiptFileId) ?? 'Open'}</span>
                        </button>
                      ) : (
                        <span className="text-xs text-ink-400">—</span>
                      )}
                    </td>
                    {!readOnly && (
                      <td className="px-3 py-2 whitespace-nowrap text-right">
                        <button type="button" onClick={() => openEdit(r)} className="p-1 text-ink-500 hover:text-ink-900" aria-label="Edit">
                          <PencilIcon className="h-4 w-4" />
                        </button>
                        <button type="button" onClick={() => remove(r)} className="p-1 text-ink-500 hover:text-red-600" aria-label="Delete">
                          <TrashIcon className="h-4 w-4" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
                {visible.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-center text-ink-500">
                      No expenses recorded{kindFilter !== 'ALL' || catFilter ? ' for this filter' : ''}.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setShowForm(false)}>
          <form onSubmit={save} onClick={(e) => e.stopPropagation()} className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white p-6 space-y-3">
            <h4 className="text-lg font-semibold text-ink-900">{editing ? 'Edit expense' : 'Add expense'}</h4>
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="text-sm">Date *<input type="date" required value={form.expenseDate} onChange={(e) => setForm({ ...form, expenseDate: e.target.value })} className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2" /></label>
              <label className="text-sm">Amount *<input type="number" step="0.01" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2" /></label>
              <label className="text-sm sm:col-span-2">Description *<input required value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2" /></label>
              <label className="text-sm">Kind<select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })} className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2">{KINDS.map((k) => <option key={k.v} value={k.v}>{k.label}</option>)}</select></label>
              <label className="text-sm">Category<input list="expense-cats" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="e.g. Plumbing" className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2" /></label>
              <datalist id="expense-cats">{Object.keys(totals?.byCategory ?? {}).map((c) => <option key={c} value={c} />)}</datalist>
              <label className="text-sm">Vendor<input value={form.vendor} onChange={(e) => setForm({ ...form, vendor: e.target.value })} className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2" /></label>
              <label className="text-sm">Order / invoice #<input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2" /></label>
              <label className="text-sm">Paid by<input value={form.paidBy} onChange={(e) => setForm({ ...form, paidBy: e.target.value })} placeholder="e.g. Alec, lender draw" className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2" /></label>
              <label className="text-sm">Payment method<input value={form.paymentMethod} onChange={(e) => setForm({ ...form, paymentMethod: e.target.value })} className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2" /></label>
              <label className="text-sm">Status<select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })} className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2">{STATUSES.map((s) => <option key={s} value={s}>{s.toLowerCase()}</option>)}</select></label>
              <label className="text-sm">Receipt (from property files)<select value={form.receiptFileId} onChange={(e) => setForm({ ...form, receiptFileId: e.target.value })} className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2"><option value="">None</option>{files.map((f) => <option key={f.id} value={f.id}>{(f.folder?.name ? f.folder.name + ' / ' : '') + (f.originalName || f.fileName)}</option>)}</select></label>
              <label className="text-sm sm:col-span-2">Receipt link (optional)<input value={form.receiptUrl} onChange={(e) => setForm({ ...form, receiptUrl: e.target.value })} placeholder="https://…" className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2" /></label>
              <label className="text-sm sm:col-span-2">Notes<textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2} className="mt-1 w-full rounded-lg border border-ink-200 px-3 py-2" /></label>
            </div>
            <p className="text-xs text-ink-500">Upload a new receipt in the property&apos;s Files section first, then pick it here.</p>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowForm(false)} className="rounded-lg px-4 py-2 text-sm ring-1 ring-ink-900/10">Cancel</button>
              <button type="submit" disabled={saving} className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
