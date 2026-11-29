# Incident Playbook + Incident Log

## Triage by symptom

| Symptom | First check | Likely cause |
|---|---|---|
| Site shows **fake listings** ("1234 Magazine St", "5678 St. Charles Ave") or "No FAU/Tulane properties available" | `curl -w '%{http_code}' https://abodingo-backend.onrender.com/api/property/campusrentalsnola` | Abodingo backend returning 401/5xx → site fell back to `test-data.json`. See INC-2026-07-12 below. |
| Site completely down | `curl https://www.campusrentalsllc.com/api/health` · SSH to Lightsail, `pm2 status` | PM2 crash, failed deploy build, nginx |
| Deploy didn't take | Lightsail `auto-deploy.sh` log; GitHub webhook deliveries | webhook secret/signature, build failure |
| Investor numbers look wrong | Was a migration applied? `Decimal` vs `Float` arithmetic? | see hard rules 5–6 |
| Photos broken but data fine | CloudFront URL rewrite, S3 object ACLs | `s3ToCloudFrontUrl()`, bucket |

Escalation targets: backend data issues → AbodeBackend repo (Abodingo); hosting → Lightsail (`23.21.76.187`, bitnami); DB → Prisma Accelerate dashboard.

## After every incident

Add an entry below (newest first), then update any wiki page whose wrong/missing content contributed.

---

## Incident log

### INC-2026-11-28b — Overlapping deploys clobbered each other

- **Symptom:** Merging two PRs back-to-back started two `Auto Deploy Check` runs at once; the second failed with `ENOENT rename .next/export/500.html`.
- **Fix:** `concurrency: { group: lightsail-deploy, cancel-in-progress: false }` in `main.yml` — deploys queue. Re-running the failed run recovered it. (The "Dynamic server usage" lines in build logs are normal noise, not the failure.)

### INC-2026-11-28 — Investor dashboard showed $124M portfolio value; statements ignored debt

- **Symptom:** Dashboard "Current Value" $124,446,700 on ~$9.7M of real estate; capital accounts/PDF statements showed MOICs ~11× and IRRs ~100%; Portfolio/Performance/Properties showed $0 for every LLC-held investor.
- **Root causes:** (1) Prisma `Decimal` fields reach the browser as **strings** and the dashboard did `rent + otherIncome` → `"12400"+"0"="124000"`; (2) capital-account position value was gross `property.currentValue × ownership` — mortgage never subtracted; (3) `investments`/`stats` APIs read only direct `Investment` rows, but every holding is via Campus Rentals LLC; (4) proforma IRR solver capped at 100%; (5) two different valuations (stored vs NOI ÷ cap) on different pages.
- **Fix (PR #24):** `src/lib/valuation.ts` is the single valuation (NOI ÷ cap rate, decided by Alec) with Decimal-safe `num()`; capital account = (value − current debt) × ownership, under-construction at cost; investments/stats rebuilt on `buildCapitalAccount`.
- **Lessons:** never do arithmetic on API money fields without `num()`/`Number()` — `+` concatenates. Any new money metric must come from `valuation.ts` / `buildCapitalAccount`, not page-local math.

### INC-2026-07-13 — Deploy migrations silently never ran (months of drift)

- **Symptom:** IMS phase 3-5 features (capital calls, documents/data rooms, e-sign) 500'd in prod; found during test-admin E2E.
- **Root causes (two, stacked):** (1) `migrate:pending` ran in a bare SSH shell without `DATABASE_URL` — every deploy printed "non-critical" and skipped ALL migrations; (2) the runner's statement splitter skipped any statement *beginning* with a `--` comment — which is every `CREATE TABLE` in the legacy files — so even manual runs executed almost nothing ("✅ Executed 0 statements" still logs the file as applied!).
- **Fix:** runner now loads `campus-rentals/.env(.local)` itself, prefers `DIRECT_DATABASE_URL` (raw pg can't use the Accelerate `prisma://` URL), and only skips statements with no executable SQL. The 14-file backlog then applied cleanly; capital-calls/documents/signatures/announcements verified 200.
- **Lessons:** "✅ completed successfully" from this runner previously meant nothing — check "Executed N statements" ≥ 1; deploy-log migration failures are NOT non-critical.

### INC-2026-07-12 — Listings replaced by fake test data (weeks-long, silent)

- **Symptom:** campusrentalsllc.com showed placeholder listings ("1234 Magazine St", "5678 St. Charles Ave"); FAU/Tulane pages empty.
- **Root cause:** AbodeBackend's 2026-06-20 security hardening made auth-required the default (`FallbackPolicy` in `Program.cs`). Its grandfathered `[AllowAnonymous]` baseline included `photos/get/{id}` but **missed** `property/{username}`, `propertyfromID/{id}`, and `amenities/{propertyId}` → those returned 401. `fetchProperties()` swallowed the error → `[]` → route served `test-data.json` with real-looking cards.
- **Why it was silent:** the fallback renders convincingly; no alert existed on fallback activation.
- **Fix:** restored `[AllowAnonymous]` on the three endpoints + pinned all of them in AbodeBackend's `AllowAnonymousAllowlistTests` (commit `a25c480`, merged to `master` as `7ee91b6`; full 1052-test suite green). Endpoints verified 200 post-deploy.
- **Follow-ups:** ✅ DONE (2026-07-12) — test-data fallbacks removed from `/api/properties` and `clientApi.ts`. On backend failure the route now serves **stale real cache** (with `X-Data-Staleness: stale` header) or returns **503**, and the client returns `[]` so pages show their empty state. Fake listings can no longer render. Remaining nice-to-have: point `health-monitor.yml` at `/api/properties` (alert on 503/stale) in addition to `/api/health`.
