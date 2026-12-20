'use client'

import { useCallback, useEffect, useState } from 'react'

/**
 * Admin controls for draft generation on /admin/social: publishing schedule,
 * caption templates (+ question and DM CTA), and the unit exclusion list.
 * Everything saves through /api/social/settings, which validates server-side.
 * Nothing here publishes or approves anything — it only shapes future drafts.
 */

export interface SocialSettingsResponse {
  schedule: { days: number[]; time: string; timezone: string }
  scheduleSaved: boolean
  cadence: string
  templates: Array<{
    key: string
    label: string
    tokens: Record<string, string>
    default: string
    override: string | null
    listingType: boolean
    requiresOpening: boolean
  }>
  question: string
  cta: string
  defaults: { question: string; cta: string; lineupKeyword: string }
  /** Compliant drafts approve themselves 24h before their slot. */
  autoApprove: boolean
  excludedUnits: Array<{ propertyId?: number; address?: string; reason?: string }>
  excludedUnitsDefault: boolean
  campaignUnits: Array<{ propertyId: number; label: string }>
  lastGenerated: { at: string; queued: number | null; source: string | null; approximate: boolean } | null
}

const DAYS = [
  { d: 1, label: 'Mon' },
  { d: 2, label: 'Tue' },
  { d: 3, label: 'Wed' },
  { d: 4, label: 'Thu' },
  { d: 5, label: 'Fri' },
  { d: 6, label: 'Sat' },
  { d: 0, label: 'Sun' },
]

type Section = 'schedule' | 'templates' | 'exclusions' | null

export default function SocialControlsPanel({
  headers,
  settings,
  onSaved,
}: {
  headers: () => HeadersInit
  settings: SocialSettingsResponse | null
  onSaved: () => void
}) {
  const [open, setOpen] = useState<Section>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string; problems?: string[] } | null>(null)

  // Local form state, re-seeded whenever fresh settings arrive.
  const [days, setDays] = useState<number[]>([])
  const [time, setTime] = useState('08:00')
  const [templates, setTemplates] = useState<Record<string, string>>({})
  const [question, setQuestion] = useState('')
  const [cta, setCta] = useState('')
  const [excluded, setExcluded] = useState<SocialSettingsResponse['excludedUnits']>([])
  const [newExclusion, setNewExclusion] = useState({ propertyId: '', address: '', reason: '' })

  const seed = useCallback((s: SocialSettingsResponse) => {
    setDays(s.schedule.days)
    setTime(s.schedule.time)
    setTemplates(Object.fromEntries(s.templates.map((t) => [t.key, t.override ?? t.default])))
    setQuestion(s.question)
    setCta(s.cta)
    setExcluded(s.excludedUnits)
  }, [])

  useEffect(() => {
    if (settings) seed(settings)
  }, [settings, seed])

  if (!settings) return null

  async function save(body: Record<string, unknown>, okText: string) {
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch('/api/social/settings', { method: 'POST', headers: headers(), body: JSON.stringify(body) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMessage({ tone: 'error', text: json.error || 'Could not save', problems: json.problems })
      } else {
        setMessage({ tone: 'ok', text: okText })
        onSaved()
      }
    } catch {
      setMessage({ tone: 'error', text: 'Could not save' })
    } finally {
      setBusy(false)
    }
  }

  function saveTemplates() {
    if (!settings) return
    // Send '' for a template left at its default, so it keeps tracking the built-in text.
    const payload = Object.fromEntries(
      settings.templates.map((t) => {
        const v = templates[t.key] ?? ''
        return [t.key, v.trim() === t.default.trim() ? '' : v]
      }),
    )
    save({ templates: payload, question, cta }, 'Templates saved — they apply to the next generation run.')
  }

  const toggle = (s: Section) => {
    setMessage(null)
    setOpen((o) => (o === s ? null : s))
  }

  return (
    <div className="mb-6 rounded-xl border border-gray-200 bg-white">
      <div className="flex flex-wrap gap-2 border-b border-gray-100 p-3">
        <span className="mr-2 self-center text-sm font-semibold text-gray-900">Generation settings</span>
        {(
          [
            ['schedule', 'Schedule'],
            ['templates', 'Caption templates'],
            ['exclusions', `Excluded units (${settings.excludedUnits.length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => toggle(key)}
            className={`rounded-full px-3 py-1 text-sm ${open === key ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {message && (
        <div className={`mx-4 mt-3 rounded-lg px-3 py-2 text-sm ${message.tone === 'ok' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-800'}`}>
          {message.text}
          {message.problems && (
            <ul className="mt-1 list-inside list-disc">
              {message.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {open === 'schedule' && (
        <div className="space-y-3 p-4 text-sm">
          <p className="text-gray-600">
            Which days drafts are planned for, and the slot time. Roles follow the chosen days in week order (Monday first):
            first day = unit post, second = feature, third = lineup, then repeating.
            {!settings.scheduleSaved && ' Nothing saved yet — using the default Mon/Wed/Fri morning cadence.'}
          </p>
          <div className="flex flex-wrap gap-3">
            {DAYS.map(({ d, label }) => (
              <label key={d} className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={days.includes(d)}
                  onChange={(e) => setDays((cur) => (e.target.checked ? [...cur, d] : cur.filter((x) => x !== d)))}
                />
                {label}
              </label>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="rounded border border-gray-300 px-2 py-1" />
            <span className="text-gray-500">America/Chicago (CT)</span>
          </div>
          <p className="text-xs text-gray-500">No slots are drafted on Dec 24–25 or Dec 31–Jan 1.</p>
          <label className="flex items-start gap-2 rounded-lg bg-gray-50 p-3">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={settings.autoApprove}
              disabled={busy}
              onChange={(e) =>
                save(
                  { autoApprove: e.target.checked },
                  e.target.checked ? 'Auto-approval on.' : 'Auto-approval off — drafts wait for a manual Approve.',
                )
              }
            />
            <span>
              <span className="font-medium text-gray-800">Auto-approve 24h before the slot</span>
              <span className="block text-xs text-gray-500">
                A draft nobody has rejected approves itself 24 hours before its slot if it passes the fair-housing check and
                has photos. Reject or edit it before then to stop it.
              </span>
            </span>
          </label>
          <p className="text-xs text-amber-700">
            The publish job checks every hour from 7 AM to 6 PM CT (6 AM–5 PM in winter) and sends an approved post once its
            slot time arrives, so a slot inside those hours goes out within the hour. A post that misses its slot by more
            than 48h is skipped and marked as a missed slot. Drafts already queued keep their slots — re-date or reject them
            if they no longer fit.
          </p>
          <button
            disabled={busy || days.length === 0}
            onClick={() => save({ schedule: { days, time, timezone: 'America/Chicago' } }, 'Schedule saved — it applies to the next generation run.')}
            className="rounded-lg bg-gray-900 px-3 py-1.5 text-white disabled:opacity-40"
          >
            Save schedule
          </button>
        </div>
      )}

      {open === 'templates' && (
        <div className="space-y-5 p-4 text-sm">
          <p className="text-gray-600">
            Placeholders in <code>{'{braces}'}</code> are filled from the live listing. A line whose placeholder has no value
            is left out. Unknown placeholders are rejected. Every generated caption still has to pass the fair-housing /
            compliance check, and campaign templates must start with <code>{'{opening}'}</code> so openings never repeat.
          </p>
          <button onClick={saveTemplates} disabled={busy} className="rounded-lg bg-gray-900 px-3 py-1.5 text-white disabled:opacity-40">
            Save templates
          </button>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="font-medium text-gray-800">Closing questions</span>
              <textarea
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                rows={5}
                className="mt-1 w-full rounded border border-gray-300 px-2 py-1"
                placeholder={settings.defaults.question}
              />
              <span className="text-xs text-gray-500">
                One per line. Each listing post uses one, least recently used first. Blank = no question.
              </span>
            </label>
            <label className="block">
              <span className="font-medium text-gray-800">DM call to action</span>
              <input
                value={cta}
                onChange={(e) => setCta(e.target.value)}
                className="mt-1 w-full rounded border border-gray-300 px-2 py-1"
                placeholder={settings.defaults.cta}
              />
              <span className="text-xs text-gray-500">
                <code>{'{keyword}'}</code> = the home&apos;s house number (e.g. 2422); lineup posts use &quot;{settings.defaults.lineupKeyword}&quot;.
                Blank = no CTA.
              </span>
            </label>
          </div>
          {settings.templates.map((t) => (
            <div key={t.key}>
              <div className="flex items-baseline justify-between">
                <span className="font-medium text-gray-800">{t.label}</span>
                <button
                  onClick={() => setTemplates((cur) => ({ ...cur, [t.key]: t.default }))}
                  className="text-xs text-blue-600 hover:underline"
                >
                  Reset to default
                </button>
              </div>
              <textarea
                value={templates[t.key] ?? ''}
                onChange={(e) => setTemplates((cur) => ({ ...cur, [t.key]: e.target.value }))}
                rows={Math.min(10, (templates[t.key] ?? '').split('\n').length + 1)}
                className="mt-1 w-full rounded-lg border border-gray-300 p-2 font-mono text-xs"
              />
              <p className="mt-1 text-xs text-gray-500">
                {Object.entries(t.tokens).map(([tok, desc]) => (
                  <span key={tok} className="mr-3 inline-block">
                    <code className="rounded bg-gray-100 px-1">{`{${tok}}`}</code> {desc}
                  </span>
                ))}
              </p>
            </div>
          ))}
          <button onClick={saveTemplates} disabled={busy} className="rounded-lg bg-gray-900 px-3 py-1.5 text-white disabled:opacity-40">
            Save templates
          </button>
        </div>
      )}

      {open === 'exclusions' && (
        <div className="space-y-3 p-4 text-sm">
          <p className="text-gray-600">
            Units listed here are never drafted, whatever the listing feed says, and any unpublished draft that shows one is
            withdrawn on the next generation run. Use it for homes that are leased before the lease is entered in Abodingo.
            {settings.excludedUnitsDefault && ' (Showing the built-in default list — nothing saved yet.)'}
          </p>
          <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
            {excluded.length === 0 && <li className="px-3 py-2 text-gray-500">No exclusions.</li>}
            {excluded.map((e, i) => (
              <li key={`${e.propertyId ?? ''}-${e.address ?? ''}-${i}`} className="flex items-center justify-between gap-3 px-3 py-2">
                <span>
                  <span className="font-medium">{e.address ?? `Property #${e.propertyId}`}</span>
                  {e.propertyId !== undefined && <span className="ml-2 text-gray-400">#{e.propertyId}</span>}
                  {e.reason && <span className="ml-2 text-gray-500">— {e.reason}</span>}
                </span>
                <button onClick={() => setExcluded((cur) => cur.filter((_, j) => j !== i))} className="text-xs text-red-600 hover:underline">
                  Remove
                </button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-end gap-2">
            <label className="block">
              <span className="text-xs text-gray-600">Campaign unit</span>
              <select
                value={newExclusion.propertyId}
                onChange={(e) => {
                  const unit = settings.campaignUnits.find((u) => String(u.propertyId) === e.target.value)
                  setNewExclusion((n) => ({ ...n, propertyId: e.target.value, address: unit?.label ?? n.address }))
                }}
                className="mt-1 block rounded border border-gray-300 px-2 py-1"
              >
                <option value="">— or type an address —</option>
                {settings.campaignUnits.map((u) => (
                  <option key={u.propertyId} value={u.propertyId}>
                    {u.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-xs text-gray-600">Address</span>
              <input
                value={newExclusion.address}
                onChange={(e) => setNewExclusion((n) => ({ ...n, address: e.target.value }))}
                className="mt-1 block rounded border border-gray-300 px-2 py-1"
                placeholder="2424 Joseph St"
              />
            </label>
            <label className="block flex-1">
              <span className="text-xs text-gray-600">Reason</span>
              <input
                value={newExclusion.reason}
                onChange={(e) => setNewExclusion((n) => ({ ...n, reason: e.target.value }))}
                className="mt-1 block w-full rounded border border-gray-300 px-2 py-1"
                placeholder="Leased for June 1, 2027"
              />
            </label>
            <button
              disabled={!newExclusion.propertyId && !newExclusion.address.trim()}
              onClick={() => {
                setExcluded((cur) => [
                  ...cur,
                  {
                    ...(newExclusion.propertyId ? { propertyId: Number(newExclusion.propertyId) } : {}),
                    ...(newExclusion.address.trim() ? { address: newExclusion.address.trim() } : {}),
                    ...(newExclusion.reason.trim() ? { reason: newExclusion.reason.trim() } : {}),
                  },
                ])
                setNewExclusion({ propertyId: '', address: '', reason: '' })
              }}
              className="rounded-lg bg-white px-3 py-1.5 ring-1 ring-gray-300 disabled:opacity-40"
            >
              Add
            </button>
          </div>
          <button
            disabled={busy}
            onClick={() => save({ excludedUnits: excluded }, 'Exclusion list saved — it applies to the next generation run.')}
            className="rounded-lg bg-gray-900 px-3 py-1.5 text-white disabled:opacity-40"
          >
            Save exclusions
          </button>
        </div>
      )}
    </div>
  )
}
