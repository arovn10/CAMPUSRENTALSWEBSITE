export const EXPENSE_KINDS = ['CAPEX', 'CLOSING', 'DRAW', 'OPEX', 'INCOME'] as const
export const EXPENSE_STATUSES = ['PAID', 'PENDING', 'UNVERIFIED', 'CANCELLED'] as const

const str = (v: unknown, max = 500) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

/**
 * Whitelist + validate an expense payload. `partial` allows updates that omit
 * required fields. Never spreads the body into Prisma.
 */
export function expenseData(raw: any, partial: boolean): { data: Record<string, unknown> } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'invalid body' }
  const out: Record<string, unknown> = {}
  if (raw.expenseDate !== undefined || !partial) {
    const d = new Date(raw.expenseDate)
    if (isNaN(d.getTime())) return { error: 'expenseDate is required (YYYY-MM-DD)' }
    out.expenseDate = d
  }
  if (raw.amount !== undefined || !partial) {
    const a = Number(raw.amount)
    if (!Number.isFinite(a)) return { error: 'amount must be a number' }
    out.amount = Math.round(a * 100) / 100
  }
  if (raw.description !== undefined || !partial) {
    const d = str(raw.description, 1000)
    if (!d) return { error: 'description is required' }
    out.description = d
  }
  if (raw.category !== undefined || !partial) out.category = str(raw.category, 120) ?? 'Other'
  if (raw.kind !== undefined || !partial) {
    const k = String(raw.kind ?? 'CAPEX').toUpperCase()
    if (!(EXPENSE_KINDS as readonly string[]).includes(k)) return { error: `kind must be one of ${EXPENSE_KINDS.join(', ')}` }
    out.kind = k
  }
  if (raw.status !== undefined || !partial) {
    const s = String(raw.status ?? 'PAID').toUpperCase()
    if (!(EXPENSE_STATUSES as readonly string[]).includes(s)) return { error: `status must be one of ${EXPENSE_STATUSES.join(', ')}` }
    out.status = s
  }
  for (const k of ['vendor', 'paymentMethod', 'reference', 'paidBy', 'receiptFileId', 'receiptUrl', 'source', 'notes'] as const) {
    if (raw[k] !== undefined) out[k] = str(raw[k], k === 'notes' ? 2000 : 500)
  }
  return { data: out }
}
