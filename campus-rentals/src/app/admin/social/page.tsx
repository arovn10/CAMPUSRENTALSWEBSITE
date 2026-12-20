'use client'

import { useState, useEffect, useCallback } from 'react'
import InstagramConnectPanel from '@/components/social/InstagramConnectPanel'
import SocialControlsPanel, { type SocialSettingsResponse } from '@/components/social/SocialControlsPanel'
import { zonedTimeToUtc, SLOT_STALE_HOURS } from '@/lib/social/campaign'
import { appendedHashtags } from '@/lib/social/compliance'
import Image from 'next/image'
import {
  ArrowPathIcon,
  CheckCircleIcon,
  XCircleIcon,
  ExclamationTriangleIcon,
  PhotoIcon,
} from '@heroicons/react/24/outline'

/**
 * Instagram review queue for @campusrentalsllc.
 *
 * Nothing on this page publishes directly. Approving a post marks it APPROVED;
 * the publish cron picks it up on the next cycle, subject to the rolling cap
 * and the minimum gap. That separation is deliberate — an approval is a content
 * judgement, not a send button.
 */

interface ComplianceViolation {
  code: string
  match?: string
  message: string
}

interface SocialPostRow {
  id: string
  kind: string
  format: string
  status: string
  caption: string
  hashtags: string[]
  mediaUrls: string[]
  altText: string | null
  sourceRef: string | null
  scheduledFor: string | null
  publishedAt: string | null
  igPermalink: string | null
  failureReason: string | null
  rejectionReason: string | null
  reviewedAt: string | null
  reviewer: { firstName: string | null; lastName: string | null; email: string } | null
  createdAt: string
  updatedAt: string
  compliance: { ok: boolean; violations: ComplianceViolation[] }
  insights?: Array<{ reach: number; likes: number; saved: number; shares: number }>
}

interface JobRun {
  at: string
  ok: boolean
  summary: string
}

interface Stats {
  drafts: number
  approved: number
  published: number
  failed: number
  rejected: number
  followers: number | null
  followersAsOf: string | null
  followersFirst: { at: string; followers: number } | null
  runs: Record<'publish' | 'insights' | 'generate', JobRun | null>
  connectionProblem: { at: string; detail: string | null } | null
  followersChange30d: number | null
  hoursSinceLastPublish: number | null
  meanReachMature: number | null
  publishingEnabled: boolean
  instagramConfigured: boolean
  maxMediaPerWindow: number
  windowHours: number
  cadence: { allowed: number; reason?: string }
}

const STATUS_TABS = ['DRAFT', 'APPROVED', 'PUBLISHED', 'FAILED', 'REJECTED'] as const

const CT = 'America/Chicago'

/** ISO instant → "YYYY-MM-DDTHH:MM" wall-clock in Central time, for a datetime-local input. */
function toCentralInput(iso: string | null): string {
  if (!iso) return ''
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CT,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(iso))
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}`
}

/** datetime-local value read as Central time → ISO instant ('' → null). */
function fromCentralInput(v: string): string | null {
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/)
  if (!m) return null
  const [, y, mo, d, h, mi] = m.map(Number)
  return zonedTimeToUtc(y, mo, d, h, mi, CT).toISOString()
}

function formatCentral(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: CT,
  })
}

function hoursAgo(iso: string): number {
  return (Date.now() - new Date(iso).getTime()) / 3_600_000
}

/** Followers card hint: freshness first, then change (30d, or since the series began). */
function followersHint(s: Stats): string {
  const parts: string[] = []
  if (s.followersAsOf) {
    const h = hoursAgo(s.followersAsOf)
    parts.push(h > 12 ? `stale: read ${formatCentral(s.followersAsOf)}` : `as of ${formatCentral(s.followersAsOf)}`)
  }
  if (s.followersChange30d !== null) {
    parts.push(`${s.followersChange30d >= 0 ? '+' : ''}${s.followersChange30d} in 30d`)
  } else if (s.followersFirst && s.followers !== null) {
    const d = s.followers - s.followersFirst.followers
    parts.push(`${d >= 0 ? '+' : ''}${d} since ${new Date(s.followersFirst.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: CT })}`)
  }
  return parts.join(' · ') || 'no reading yet'
}

const JOB_LABELS: Record<keyof Stats['runs'], string> = {
  publish: 'Publish job',
  insights: 'Insights job',
  generate: 'Draft generation',
}

const ALREADY_POSTED = 'Already posted on Instagram outside the queue'

function authHeaders(): HeadersInit {
  const token =
    sessionStorage.getItem('authToken') ||
    sessionStorage.getItem('token') ||
    localStorage.getItem('authToken') ||
    localStorage.getItem('token')
  return token ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' }
}

export default function SocialReviewPage() {
  const [tab, setTab] = useState<(typeof STATUS_TABS)[number]>('DRAFT')
  const [posts, setPosts] = useState<SocialPostRow[]>([])
  const [stats, setStats] = useState<Stats | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<Record<string, string>>({})
  /** Slot being edited alongside the caption, as a Central-time datetime-local value. */
  const [editingSlot, setEditingSlot] = useState<Record<string, string>>({})
  /** Hashtags being edited, space-separated, without '#'. */
  const [editingTags, setEditingTags] = useState<Record<string, string>>({})
  const [settings, setSettings] = useState<SocialSettingsResponse | null>(null)

  const loadSettings = useCallback(async () => {
    try {
      const res = await fetch('/api/social/settings', { headers: authHeaders() })
      setSettings(res.ok ? await res.json() : null)
    } catch {
      setSettings(null)
    }
  }, [])

  useEffect(() => {
    loadSettings()
  }, [loadSettings])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [postsRes, statsRes] = await Promise.all([
        fetch(`/api/social/drafts?status=${tab}&limit=100`, { headers: authHeaders() }),
        fetch('/api/social/stats', { headers: authHeaders() }),
      ])
      if (postsRes.status === 401 || postsRes.status === 403) {
        setError(
          postsRes.status === 401
            ? 'You are not signed in. Sign in through the Investor Portal with an admin account.'
            : 'Admin or manager access required.'
        )
        setPosts([])
        return
      }
      const postsJson = await postsRes.json()
      const statsJson = await statsRes.json()
      setPosts(postsJson.posts ?? [])
      setStats(statsRes.ok ? statsJson : null)
    } catch {
      setError('Could not load the review queue.')
    } finally {
      setLoading(false)
    }
  }, [tab])

  useEffect(() => {
    load()
  }, [load])

  async function act(id: string, action: 'approve' | 'reject' | 'reset', extra?: Record<string, unknown>) {
    const post = posts.find((p) => p.id === id)
    if (action === 'approve' && post?.scheduledFor && hoursAgo(post.scheduledFor) > 0) {
      const ok = window.confirm(
        `This post's slot (${formatCentral(post.scheduledFor)} CT) has already passed. Approving sends it at the next ` +
          `publish run. If it is already on Instagram, cancel and use "Already posted" instead.`
      )
      if (!ok) return
    }
    setBusyId(id)
    setError(null)
    try {
      const res = await fetch(`/api/social/drafts/${id}`, {
        method: 'PATCH',
        headers: authHeaders(),
        body: JSON.stringify({ action, ...extra }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(
          json.violations
            ? `Blocked: ${json.violations.map((v: ComplianceViolation) => v.message).join(' ')}`
            : json.error || 'Action failed'
        )
      } else {
        await load()
      }
    } catch {
      setError('Action failed.')
    } finally {
      setBusyId(null)
    }
  }

  function stopEditing(id: string) {
    setEditing((e) => {
      const next = { ...e }
      delete next[id]
      return next
    })
    setEditingSlot((e) => {
      const next = { ...e }
      delete next[id]
      return next
    })
    setEditingTags((e) => {
      const next = { ...e }
      delete next[id]
      return next
    })
  }

  async function saveCaption(id: string) {
    const caption = editing[id]
    if (caption === undefined) return
    const slot = editingSlot[id]
    const body: Record<string, unknown> = { caption }
    const tags = editingTags[id]
    if (tags !== undefined) {
      body.hashtags = tags
        .split(/[\s,]+/)
        .map((t) => t.replace(/^#+/, '').trim())
        .filter(Boolean)
    }
    // Caption and slot are saved together; the slot only when it was edited.
    if (slot !== undefined) {
      const post = posts.find((p) => p.id === id)
      if (slot !== toCentralInput(post?.scheduledFor ?? null)) body.scheduledFor = fromCentralInput(slot)
    }
    setBusyId(id)
    try {
      const res = await fetch(`/api/social/drafts/${id}`, {
        method: 'PATCH',
        headers: authHeaders(),
        body: JSON.stringify(body),
      })
      if (res.ok) {
        stopEditing(id)
        await load()
      } else {
        const json = await res.json().catch(() => ({}))
        setError(json.error || 'Could not save the caption.')
      }
    } finally {
      setBusyId(null)
    }
  }

  async function generate() {
    setLoading(true)
    try {
      await fetch('/api/social/drafts', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ generate: true }),
      })
      await Promise.all([load(), loadSettings()])
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 py-10">
      <div className="mx-auto max-w-5xl px-4">
        <header className="mb-8">
          <h1 className="text-3xl font-bold text-gray-900">Instagram review queue</h1>
          <p className="mt-2 text-sm text-gray-600">
            @campusrentalsllc.{' '}
            {settings?.autoApprove
              ? 'Drafts approve themselves 24h before their slot unless someone rejects them (switch under Schedule); an approved post goes out at its slot.'
              : 'Nothing publishes without approval here, and an approved post goes out at its slot.'}
          </p>
        </header>

        {stats && (
          <div className="mb-6 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Drafts" value={stats.drafts} />
            <Stat label="Approved" value={stats.approved} />
            <Stat label="Published" value={stats.published} />
            <Stat label="Failed" value={stats.failed} />
            <Stat label="Rejected" value={stats.rejected} />
            <Stat
              label="Followers"
              value={stats.followers ?? '—'}
              hint={followersHint(stats)}
              warn={Boolean(stats.followersAsOf && hoursAgo(stats.followersAsOf) > 12)}
            />
          </div>
        )}

        {stats?.connectionProblem && (
          <Banner tone="error">
            <strong>Instagram needs reconnecting.</strong> Meta rejected the saved token on{' '}
            {formatCentral(stats.connectionProblem.at)} CT, so nothing can publish (and follower counts stop updating) until an
            admin uses &ldquo;Reconnect with a new token&rdquo; below. &ldquo;Does not expire&rdquo; only means the token has no
            end date; a password change or Meta security reset still invalidates it.
            {stats.connectionProblem.detail && (
              <span className="mt-1 block text-xs opacity-80">{stats.connectionProblem.detail}</span>
            )}
          </Banner>
        )}

        <InstagramConnectPanel headers={authHeaders} onChange={load} />

        {stats && (
          <div className="mb-4 rounded-lg bg-white px-4 py-3 text-xs text-gray-600 ring-1 ring-gray-200">
            {(Object.keys(JOB_LABELS) as Array<keyof Stats['runs']>).map((job) => {
              const run = stats.runs?.[job]
              return (
                <p key={job} className="py-0.5">
                  <span className="font-medium text-gray-800">{JOB_LABELS[job]}:</span>{' '}
                  {run ? (
                    <>
                      last ran {formatCentral(run.at)} CT —{' '}
                      <span className={run.ok ? 'text-gray-600' : 'text-red-700'}>{run.summary}</span>
                    </>
                  ) : (
                    'no run recorded yet'
                  )}
                </p>
              )
            })}
          </div>
        )}

        {stats && !stats.publishingEnabled && (
          <Banner tone="warn">
            Publishing is OFF. Drafts can be reviewed and approved; nothing will reach Instagram until an admin
            turns publishing on.
          </Banner>
        )}
        {stats && !stats.instagramConfigured && (
          <Banner tone="warn">Instagram is not connected yet — an admin can connect it above.</Banner>
        )}
        {stats?.cadence.reason && stats.publishingEnabled && (
          <Banner tone="info">Publishing paused: {stats.cadence.reason}.</Banner>
        )}
        {error && (
          <Banner tone="error">
            {error}
            {error.startsWith('You are not signed in') && (
              <a href="/investors/login?next=%2Fadmin%2Fsocial" className="ml-2 font-medium underline">
                Sign in
              </a>
            )}
          </Banner>
        )}

        <SocialControlsPanel headers={authHeaders} settings={settings} onSaved={loadSettings} />

        <div className="mb-4 flex flex-wrap items-center gap-2">
          {STATUS_TABS.map((s) => (
            <button
              key={s}
              onClick={() => setTab(s)}
              className={`rounded-full px-4 py-1.5 text-sm font-medium transition ${
                tab === s ? 'bg-gray-900 text-white' : 'bg-white text-gray-700 hover:bg-gray-100'
              }`}
            >
              {s.charAt(0) + s.slice(1).toLowerCase()}
              {stats && (
                <span className="ml-1.5 opacity-70">
                  {{ DRAFT: stats.drafts, APPROVED: stats.approved, PUBLISHED: stats.published, FAILED: stats.failed, REJECTED: stats.rejected }[s]}
                </span>
              )}
            </button>
          ))}
          <button
            onClick={generate}
            className="ml-auto inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            <ArrowPathIcon className="h-4 w-4" />
            Generate drafts
          </button>
        </div>
        {settings && (
          <div className="mb-4 flex flex-wrap justify-end gap-x-4 gap-y-1 text-xs text-gray-500">
            <span>
              Last generated:{' '}
              {settings.lastGenerated
                ? `${formatCentral(settings.lastGenerated.at)} CT${
                    settings.lastGenerated.approximate
                      ? ' (approximate — newest draft)'
                      : settings.lastGenerated.queued !== null
                        ? ` · ${settings.lastGenerated.queued} draft${settings.lastGenerated.queued === 1 ? '' : 's'} created${
                            settings.lastGenerated.source === 'cron' ? ' (scheduled run)' : ''
                          }`
                        : ''
                  }`
                : 'never'}
            </span>
            <span>Cadence: {settings.cadence}</span>
          </div>
        )}

        {loading ? (
          <p className="py-12 text-center text-gray-500">Loading…</p>
        ) : posts.length === 0 ? (
          <p className="py-12 text-center text-gray-500">Nothing in {tab.toLowerCase()}.</p>
        ) : (
          <ul className="space-y-4">
            {posts.map((post) => (
              <li key={post.id} className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
                <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded bg-gray-100 px-2 py-1 font-medium text-gray-700">{post.kind}</span>
                  <span className="rounded bg-gray-100 px-2 py-1 text-gray-600">{post.format}</span>
                  {post.sourceRef && <span className="text-gray-400">#{post.sourceRef}</span>}
                  {post.scheduledFor && post.status !== 'PUBLISHED' && (
                    <span className="rounded bg-blue-50 px-2 py-1 font-medium text-blue-700">
                      Slot: {formatCentral(post.scheduledFor)} CT
                    </span>
                  )}
                  {post.scheduledFor &&
                    (post.status === 'DRAFT' || post.status === 'APPROVED') &&
                    hoursAgo(post.scheduledFor) > 0 && (
                      <span className="rounded bg-amber-100 px-2 py-1 font-medium text-amber-800">
                        {hoursAgo(post.scheduledFor) > SLOT_STALE_HOURS
                          ? 'Slot missed — set a new slot to use it'
                          : `Slot passed — goes out at the next run only if approved within ${SLOT_STALE_HOURS}h`}
                      </span>
                    )}
                  {post.status === 'APPROVED' && post.reviewedAt && !post.reviewer && (
                    <span className="rounded bg-green-50 px-2 py-1 font-medium text-green-700">Auto-approved</span>
                  )}
                  {post.status === 'DRAFT' &&
                    settings?.autoApprove &&
                    post.scheduledFor &&
                    hoursAgo(post.scheduledFor) < 0 && (
                      <span className="rounded bg-gray-100 px-2 py-1 text-gray-600">
                        Auto-approves {formatCentral(new Date(new Date(post.scheduledFor).getTime() - 24 * 3_600_000).toISOString())} CT
                        unless rejected
                      </span>
                    )}
                  {post.status === 'PUBLISHED' && (
                    <span className="rounded bg-green-50 px-2 py-1 font-medium text-green-700">
                      {post.publishedAt ? `Published ${formatCentral(post.publishedAt)} CT` : 'Published (time not recorded)'}
                    </span>
                  )}
                  {post.igPermalink && (
                    <a
                      href={post.igPermalink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-600 hover:underline"
                    >
                      View on Instagram
                    </a>
                  )}
                </div>

                {post.mediaUrls.length > 0 ? (
                  <div className="mb-3 flex gap-2 overflow-x-auto">
                    {post.mediaUrls.slice(0, 6).map((url) => (
                      <div key={url} className="relative h-24 w-24 shrink-0 overflow-hidden rounded-lg bg-gray-100">
                        <Image src={url} alt="" fill sizes="96px" className="object-cover" unoptimized />
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="mb-3 flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                    <PhotoIcon className="h-4 w-4" />
                    No media attached — add an image before this can be approved.
                  </div>
                )}

                {editing[post.id] !== undefined ? (
                  <div className="mb-3">
                    <textarea
                      value={editing[post.id]}
                      onChange={(e) => setEditing((s) => ({ ...s, [post.id]: e.target.value }))}
                      rows={6}
                      className="w-full rounded-lg border border-gray-300 p-3 text-sm"
                    />
                    <label className="mt-2 block text-sm text-gray-700">
                      Hashtags (added under the caption; space-separated)
                      <input
                        value={editingTags[post.id] ?? post.hashtags.join(' ')}
                        onChange={(e) => setEditingTags((s) => ({ ...s, [post.id]: e.target.value }))}
                        className="mt-1 w-full rounded border border-gray-300 px-2 py-1"
                        placeholder="none"
                      />
                    </label>
                    <label className="mt-2 flex flex-wrap items-center gap-2 text-sm text-gray-700">
                      Publish slot
                      <input
                        type="datetime-local"
                        value={editingSlot[post.id] ?? toCentralInput(post.scheduledFor)}
                        onChange={(e) => setEditingSlot((s) => ({ ...s, [post.id]: e.target.value }))}
                        className="rounded border border-gray-300 px-2 py-1"
                      />
                      <span className="text-xs text-gray-500">Central time · blank = no slot (goes out at the next publish run once approved)</span>
                    </label>
                    <div className="mt-2 flex gap-2">
                      <button
                        onClick={() => saveCaption(post.id)}
                        disabled={busyId === post.id}
                        className="rounded-lg bg-gray-900 px-3 py-1.5 text-sm text-white disabled:opacity-50"
                      >
                        Save
                      </button>
                      <button
                        onClick={() => stopEditing(post.id)}
                        className="rounded-lg px-3 py-1.5 text-sm text-gray-600"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="mb-3 whitespace-pre-wrap text-sm text-gray-800">{post.caption}</p>
                )}

                {editing[post.id] === undefined && appendedHashtags(post.caption, post.hashtags).length > 0 && (
                  <p className="mb-3 text-sm text-blue-600">
                    <span className="mr-1 text-xs text-gray-400">Added under the caption:</span>
                    {appendedHashtags(post.caption, post.hashtags).map((t) => `#${t}`).join(' ')}
                  </p>
                )}

                {post.status === 'REJECTED' && post.rejectionReason && (
                  <p className="mb-3 rounded-lg bg-gray-50 p-3 text-sm text-gray-600">Rejected: {post.rejectionReason}</p>
                )}

                {!post.compliance.ok && (
                  <div className="mb-3 rounded-lg bg-red-50 p-3">
                    <p className="flex items-center gap-2 text-sm font-medium text-red-800">
                      <ExclamationTriangleIcon className="h-4 w-4" />
                      Blocked by compliance
                    </p>
                    <ul className="mt-1 list-inside list-disc text-sm text-red-700">
                      {post.compliance.violations.map((v, i) => (
                        <li key={i}>
                          {v.message}
                          {v.match && <code className="ml-1 rounded bg-red-100 px-1">{v.match}</code>}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {post.failureReason && (
                  <p className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
                    Publish failed: {post.failureReason}
                  </p>
                )}

                {post.insights?.[0] && (
                  <p className="mb-3 text-sm text-gray-500">
                    Reach {post.insights[0].reach} · {post.insights[0].likes} likes ·{' '}
                    {post.insights[0].saved} saves · {post.insights[0].shares} shares
                  </p>
                )}

                {post.status !== 'PUBLISHED' && post.status !== 'PUBLISHING' && (
                  <div className="flex flex-wrap gap-2">
                    {post.status === 'DRAFT' && (
                      <>
                        <button
                          onClick={() => act(post.id, 'approve')}
                          disabled={busyId === post.id || !post.compliance.ok || post.mediaUrls.length === 0}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-40"
                        >
                          <CheckCircleIcon className="h-4 w-4" />
                          Approve
                        </button>
                        <button
                          onClick={() => act(post.id, 'reject')}
                          disabled={busyId === post.id}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-gray-700 ring-1 ring-gray-300 hover:bg-gray-50"
                        >
                          <XCircleIcon className="h-4 w-4" />
                          Reject
                        </button>
                      </>
                    )}
                    {(post.status === 'DRAFT' || post.status === 'APPROVED') && (
                      <button
                        onClick={() => act(post.id, 'reject', { rejectionReason: ALREADY_POSTED })}
                        disabled={busyId === post.id}
                        title="Takes it out of the queue so it can never be sent twice"
                        className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-gray-700 ring-1 ring-gray-300 hover:bg-gray-50"
                      >
                        Already posted
                      </button>
                    )}
                    {(post.status === 'APPROVED' || post.status === 'FAILED' || post.status === 'REJECTED') && (
                      <button
                        onClick={() => act(post.id, 'reset')}
                        disabled={busyId === post.id}
                        className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-gray-700 ring-1 ring-gray-300 hover:bg-gray-50"
                      >
                        Back to draft
                      </button>
                    )}
                    <button
                      onClick={() => setEditing((s) => ({ ...s, [post.id]: post.caption }))}
                      className="rounded-lg px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-50"
                    >
                      Edit caption / slot
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function Stat({ label, value, hint, warn }: { label: string; value: number | string; hint?: string; warn?: boolean }) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-gray-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-gray-900">{value}</p>
      {hint && <p className={`mt-0.5 text-xs ${warn ? 'text-amber-700' : 'text-gray-400'}`}>{hint}</p>}
    </div>
  )
}

function Banner({ tone, children }: { tone: 'warn' | 'info' | 'error'; children: React.ReactNode }) {
  const tones = {
    warn: 'bg-amber-50 text-amber-900 ring-amber-200',
    info: 'bg-blue-50 text-blue-900 ring-blue-200',
    error: 'bg-red-50 text-red-900 ring-red-200',
  }
  return <div className={`mb-4 rounded-lg px-4 py-3 text-sm ring-1 ${tones[tone]}`}>{children}</div>
}
