/**
 * Single source of truth for property valuation and debt in the investor portal.
 *
 * Decided 2026-11-28 (Alec): every page and every investor statement values a
 * property at NOI ÷ cap rate — the same formula as the deal page's NOI calculator.
 * The stored `property.currentValue` is only a fallback when NOI or cap rate is missing.
 *
 * Prisma returns `Decimal` money fields, which serialize to JSON as STRINGS
 * ("12400"). Never do arithmetic on them directly — `"12400" + "0"` is "124000".
 * Everything here goes through `num()`.
 */

export const num = (v: unknown): number => {
  if (v == null || v === '') return 0
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

export interface ValuableProperty {
  monthlyRent?: unknown
  otherIncome?: unknown
  annualExpenses?: unknown
  capRate?: unknown
  currentValue?: unknown
  debtAmount?: unknown
  dealStatus?: string | null
}

/** Annual NOI = (monthly rent + monthly other income) × 12 − annual expenses, floored at 0. */
export function propertyNOI(p: ValuableProperty | null | undefined): number {
  if (!p) return 0
  return Math.max((num(p.monthlyRent) + num(p.otherIncome)) * 12 - num(p.annualExpenses), 0)
}

/** Gross asset value: NOI ÷ cap rate; falls back to the stored current value. */
export function estimatePropertyValue(p: ValuableProperty | null | undefined): number {
  if (!p) return 0
  const cap = num(p.capRate)
  const noi = propertyNOI(p)
  if (cap > 0 && noi > 0) return noi / (cap / 100)
  return num(p.currentValue)
}

export function calcMonthlyPayment(principal: number, annualRatePct: number, years: number): number {
  const n = Math.max(1, Math.round(years * 12))
  const r = annualRatePct / 100 / 12
  if (r === 0) return principal / n
  return (principal * r) / (1 - Math.pow(1 + r, -n))
}

export function calcRemainingBalance(
  principal: number,
  annualRatePct: number,
  years: number,
  monthsElapsed: number
): number {
  const n = Math.max(1, Math.round(years * 12))
  const r = annualRatePct / 100 / 12
  const k = Math.min(Math.max(0, monthsElapsed), n)
  if (r === 0) return principal * (1 - k / n)
  const pmt = calcMonthlyPayment(principal, annualRatePct, years)
  const balance = principal * Math.pow(1 + r, k) - (pmt * (Math.pow(1 + r, k) - 1)) / r
  return Math.max(balance, 0)
}

export interface LoanLike {
  originalAmount?: unknown
  currentBalance?: unknown
  interestRate?: unknown
  monthlyPayment?: unknown
  loanDate?: Date | string | null
  paymentType?: string | null
  amortizationYears?: number | null
}

export interface DebtEstimate {
  currentDebt: number
  originalDebt: number
  monthlyDebtService: number
  earliestLoanDate: Date | null
}

/** Estimated current balance + debt service across a property's active loans. */
export function estimateDebt(loans: LoanLike[], now: Date = new Date()): DebtEstimate {
  let currentDebt = 0
  let originalDebt = 0
  let monthlyDebtService = 0
  let earliestLoanDate: Date | null = null
  for (const loan of loans) {
    originalDebt += num(loan.originalAmount)
    const rate = num(loan.interestRate)
    const principal = loan.currentBalance != null ? num(loan.currentBalance) : num(loan.originalAmount)
    const start = loan.loanDate ? new Date(loan.loanDate) : null
    if (start && (!earliestLoanDate || start < earliestLoanDate)) earliestLoanDate = start
    const monthsElapsed = start
      ? Math.max(0, (now.getFullYear() - start.getFullYear()) * 12 + (now.getMonth() - start.getMonth()))
      : 0
    const paymentType = loan.paymentType || 'AMORTIZING'
    const amortYears = loan.amortizationYears || null
    if (paymentType !== 'IO' && amortYears) {
      currentDebt += calcRemainingBalance(principal, rate, amortYears, monthsElapsed)
      monthlyDebtService += num(loan.monthlyPayment) || calcMonthlyPayment(principal, rate, amortYears)
    } else {
      // Interest-only, or no amortization term recorded: principal unchanged. Use the recorded
      // monthly payment when there is one (non-IO); else interest-only at the stated rate.
      currentDebt += principal
      monthlyDebtService += paymentType !== 'IO' && num(loan.monthlyPayment) > 0
        ? num(loan.monthlyPayment)
        : rate > 0 ? (principal * (rate / 100)) / 12 : num(loan.monthlyPayment)
    }
  }
  return { currentDebt, originalDebt, monthlyDebtService, earliestLoanDate }
}

/** Current debt from active loans, falling back to the property's recorded debt amount. */
export function propertyCurrentDebt(p: ValuableProperty | null | undefined, loans: LoanLike[]): number {
  if (loans.length > 0) return estimateDebt(loans).currentDebt
  return num(p?.debtAmount)
}

/**
 * Equity value of the WHOLE property (100%): asset value − current debt, floored at 0.
 * Multiply by an investor's ownership fraction for their position value.
 */
export function propertyEquityValue(p: ValuableProperty | null | undefined, currentDebt: number): number {
  return Math.max(estimatePropertyValue(p) - currentDebt, 0)
}
