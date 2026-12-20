/**
 * Last-run bookkeeping for the three scheduled jobs, kept in social_settings
 * (key `last_run_<job>`, no migration).
 *
 * Without it /admin/social could not say whether the Mon/Wed/Fri publish job
 * fired at all, or why a follower count stopped moving (friction log, Dec 18
 * 2026). Every write is best-effort: bookkeeping must never fail a job.
 */
import { getSetting, setSetting } from './settings'

export const JOB_NAMES = ['publish', 'insights', 'generate'] as const
export type JobName = (typeof JOB_NAMES)[number]

export interface JobRun {
  at: string
  ok: boolean
  summary: string
}

const key = (job: JobName) => `last_run_${job}`

export async function recordRun(job: JobName, ok: boolean, summary: string): Promise<void> {
  const value: JobRun = { at: new Date().toISOString(), ok, summary: summary.slice(0, 500) }
  try {
    await setSetting(key(job), JSON.stringify(value), 'cron')
  } catch (e) {
    console.error(`[social] could not record last run for ${job}:`, e)
  }
}

export function parseRun(raw: string | null): JobRun | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<JobRun>
    if (typeof v.at !== 'string' || !Number.isFinite(Date.parse(v.at))) return null
    return { at: v.at, ok: v.ok === true, summary: typeof v.summary === 'string' ? v.summary : '' }
  } catch {
    return null
  }
}

export async function loadRuns(): Promise<Record<JobName, JobRun | null>> {
  const entries = await Promise.all(JOB_NAMES.map(async (j) => [j, parseRun(await getSetting(key(j)))] as const))
  return Object.fromEntries(entries) as Record<JobName, JobRun | null>
}

/**
 * Meta's "this token no longer works" family: OAuthException code 190 (any
 * subcode — 460 is "password changed / session invalidated", 463 expired,
 * 467 logged out). Only a reconnect fixes these.
 */
export function isTokenInvalid(text: string | null | undefined): boolean {
  if (!text) return false
  return /"code"\s*:\s*190\b|\bcode[ =:]+190\b|OAuthException|session has been invalidated|Error validating access token/i.test(text)
}
