/**
 * Admin controls for the social pipeline, stored as JSON/text in the existing
 * social_settings key/value table (no migration):
 *
 *   publish_schedule   { days, time, timezone }        — campaign.ts
 *   caption_templates  { [TemplateKey]: string }        — captions.ts
 *   caption_question   string ('' = off)
 *   caption_cta        string with {keyword} ('' = off)
 *   excluded_units     [{ propertyId?, address?, reason? }] — eligibility.ts
 *   last_generated_at  { at, queued, source }           — written by both generation paths
 *
 * Every loader falls back to the built-in default when a key is unset or
 * unreadable, so a bad row degrades to today's behaviour instead of breaking
 * generation.
 */
import { getSetting, setSetting } from './settings'
import { parseSchedule, SCHEDULE_SETTING, type PublishSchedule } from './campaign'
import {
  DEFAULT_CTA,
  DEFAULT_QUESTIONS,
  TEMPLATE_DEFS,
  type CaptionSettings,
  type TemplateKey,
} from './captions'
import { DEFAULT_EXCLUDED_UNITS, EXCLUDED_UNITS_SETTING, parseExcludedUnits, type ExcludedUnit } from './eligibility'

export const TEMPLATES_SETTING = 'caption_templates'
export const QUESTION_SETTING = 'caption_question'
export const CTA_SETTING = 'caption_cta'
export const LAST_GENERATED_SETTING = 'last_generated_at'

function parseJson(raw: string | null): unknown {
  if (raw === null) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

/** The saved schedule, or null = legacy Mon/Wed/Fri 14:00 UTC (never saved). */
export async function loadSchedule(): Promise<PublishSchedule | null> {
  return parseSchedule(parseJson(await getSetting(SCHEDULE_SETTING)))
}

/** Only known template keys with string values survive. */
export function sanitizeTemplates(raw: unknown): Partial<Record<TemplateKey, string>> {
  const out: Partial<Record<TemplateKey, string>> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k in TEMPLATE_DEFS && typeof v === 'string' && v.trim()) out[k as TemplateKey] = v
  }
  return out
}

export async function loadCaptionSettings(): Promise<CaptionSettings> {
  const [templates, question, cta] = await Promise.all([
    getSetting(TEMPLATES_SETTING),
    getSetting(QUESTION_SETTING),
    getSetting(CTA_SETTING),
  ])
  return {
    templates: sanitizeTemplates(parseJson(templates)),
    question: question ?? DEFAULT_QUESTIONS.join('\n'),
    cta: cta ?? DEFAULT_CTA,
  }
}

/** The exclusion list; the seeded default (2424 Joseph St) until an admin saves one. */
export async function loadExcludedUnits(): Promise<{ units: ExcludedUnit[]; isDefault: boolean }> {
  const raw = await getSetting(EXCLUDED_UNITS_SETTING)
  const parsed = raw === null ? null : parseExcludedUnits(parseJson(raw))
  // An unreadable saved value falls back to the seed rather than to "exclude nothing".
  return parsed ? { units: parsed, isDefault: false } : { units: DEFAULT_EXCLUDED_UNITS, isDefault: true }
}

export interface LastGenerated {
  at: string
  queued: number
  source: 'manual' | 'cron'
}

export async function recordGeneration(queued: number, source: LastGenerated['source'], by?: string): Promise<void> {
  const value: LastGenerated = { at: new Date().toISOString(), queued, source }
  try {
    await setSetting(LAST_GENERATED_SETTING, JSON.stringify(value), by)
  } catch (e) {
    // Bookkeeping must never fail a generation run that already queued drafts.
    console.error('[social] could not record last_generated_at:', e)
  }
}

export async function loadLastGenerated(): Promise<LastGenerated | null> {
  const v = parseJson(await getSetting(LAST_GENERATED_SETTING)) as Partial<LastGenerated> | undefined
  if (!v || typeof v.at !== 'string' || !Number.isFinite(Date.parse(v.at))) return null
  return { at: v.at, queued: Number(v.queued) || 0, source: v.source === 'cron' ? 'cron' : 'manual' }
}
