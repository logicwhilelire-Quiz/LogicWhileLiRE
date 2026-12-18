# LogicWhile LiRE — Staging Deployment & Verification Runbook

> **CRITICAL:** Execute every migration, backfill dry-run, manual browser test, and load test on **STAGING** first (using a separate staging Supabase project). Never run `staging-load-1000.js` against production.

---

## 1. Environment Variables Required (Names Only — Never Commit Secret Values)

### Backend (`server` on Render — `logicwhile-quiz-server-staging`)
| Variable | Purpose & Exact Validation Rule |
|---|---|
| `NODE_ENV` | Set to `production` on staging/live Render services (forces strict boot guard checks) |
| `APP_ENV` | Set to `staging` on Staging (`live` on Production). Load test refuses any target whose `/api/health` `app_env` is not `staging` |
| `DISABLE_OUTBOUND_MAIL` | Set `true` during 1,000-user staging load testing to suppress external Resend/SMTP dispatches cleanly |
| `DEMO_MODE` | Strictly `false` |
| `PORT` | `3001` (or Render assigned port) |
| `SUPABASE_URL` | Separate Staging Supabase Project URL (non-placeholder) |
| `SUPABASE_SERVICE_ROLE_KEY` | Staging Supabase `service_role` key (non-placeholder; `SUPABASE_SECRET_KEY` alias supported) |
| `SUPABASE_ANON_KEY` | Staging Supabase `anon` key (`SUPABASE_PUBLISHABLE_KEY` alias supported) |
| `JWT_SECRET` | **BOOT-REQUIRED**: 32+ chars (`openssl rand -hex 64`), no weak words. Signs student/participant JWTs + deterministic Option IDs. Never rotate during an exam |
| `ADMIN_JWT_SECRET` | **BOOT-REQUIRED**: Distinct 32+ chars (`openssl rand -hex 64`) for staff tokens |
| `TOTP_ENCRYPTION_KEY` | **BOOT-REQUIRED**: 32+ chars (`openssl rand -hex 32`) without `REPLACE`/`change` |
| `ADMIN_PASSWORD_HASH` | **BOOT-REQUIRED**: Real 12-round bcrypt hash (`$2b$12$...`). Default `admin123` hash is rejected at boot |
| `ADMIN_USERNAME` / `INITIAL_ADMIN_EMAIL` | Admin account metadata |
| `CLIENT_ORIGIN` / `FRONTEND_URL` | **BOOT-REQUIRED**: Must start with `https://`, contain NO placeholder domains (`example.com`, `yourdomain.com`, `localhost`, `127.0.0.1`), and `CLIENT_ORIGIN` must include `FRONTEND_URL` |
| `MAIL_DOMAIN` | **BOOT-REQUIRED**: Non-placeholder mail domain. For custom domains (not `netlify.app`/`onrender.com`/`vercel.app`/`railway.app`), root domain must match root domain of `FRONTEND_URL` |
| `EMAIL_FROM` | **BOOT-REQUIRED**: Verified sender email; cannot use `onboarding@resend.dev` or placeholder domains. **During staging**: if frontend uses a Netlify/Render URL (`isCloudHost=true`), set `MAIL_DOMAIN` to your DNS-verified Resend domain (e.g. `mail.yourdomain.com`) and `EMAIL_FROM` to `staging-noreply@mail.yourdomain.com` |
| `SUPPORT_EMAIL` / `ADMIN_EMAIL` | **BOOT-REQUIRED**: Valid non-placeholder email addresses (`ADMIN_ALERT_EMAIL` accepted as alias for `ADMIN_EMAIL`) |
| `RESEND_API_KEY` | Resend transport key (not needed while `DISABLE_OUTBOUND_MAIL=true` during load test) |
| `BACKUP_DIR` | Absolute directory outside repo (e.g. `/var/backups/logicwhilelire`) |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI` | Staging Google Drive OAuth backup credentials |

### Frontend (`client` on Netlify — `staging` branch context)
| Variable | Purpose |
|---|---|
| `VITE_API_BASE_URL` | Staging Render API URL |
| `VITE_SUPABASE_URL` | Staging Supabase URL |
| `VITE_SUPABASE_ANON_KEY` | Staging Supabase anon key |

---

## 2. Startup Self-Check Before Deploying (`npm run check-env`)

Before deploying or restarting Render, run the non-destructive self-check against your environment (never starts Express, never connects to DB, and **never prints secret values**):

```bash
cd server
npm run build
npm run check-env
```
- Exit `0`: all 14 required boot variables passed `validateProductionEnvironment`.
- Exit `1`: lists exact missing or weak variable names cleanly so you can populate them in Render **before** deploying (since `runProductionBootGuard()` aborts server startup if any required production variable is missing or invalid).

---

## 3. Database Preflight, Migrations & Rollback Strategy (Staging First)

1. **Back up the database first** (Supabase snapshot/backup). **Emergency rollback = restore from pre-migration backup** rather than dropping columns that may have pre-existed (e.g. `students.course`).
2. **Run all SQL Preflight Queries** in the Staging Supabase SQL Editor (checking `is_archived`, active duplicates on email/roll/hall_ticket, existing `questions_ec.question_type` values, views, RLS policies, existing unique indexes/constraints on `students`, and `exam_code_attempts` columns).
3. **Run all 4 additive migrations in order:**
   1. `supabase/migrations/20261218000000_batch2_student_portal_and_sectors.sql`
   2. `supabase/migrations/20261218000001_batch4_exam_engine_varchar_and_papers.sql` *(skips view- and RLS-policy-dependent columns with NOTICE; retains all legacy `question_type` values)*
   3. `supabase/migrations/20261218000002_batch6_indexes_and_missing_columns.sql` *(every table/column/index statement guarded)*
   4. `supabase/migrations/20261218000003_followups_partial_unique_archived_and_varchar.sql` *(adds `is_archived` first, runs active-duplicate preflight, dynamically drops legacy unique constraints/indexes on `students` with NOTICE, creates active-only partial unique indexes)*
4. **Run the verification queries** (expect **25 rows** on column check + **3 partial unique indexes** on `students`).
5. **Run Backfill DRY-RUN first:**
   ```bash
   cd server
   node scripts/backfill-attempt-counts.js --dry-run
   ```
   Spot-check sample attempts and stored score mismatches before running `--apply`.

---

## 4. Infrastructure Sizing & 1,000-User Staging Load Test (STAGING ONLY)

### Check Infrastructure Limits First
- **Render Plan:** Free/Starter (512 MB RAM / 0.1–0.5 vCPU) may throttle or OOM under 1,000 simultaneous connections + code compilation. Use at least **Render Standard (2 GB RAM / 1 vCPU+)** for realistic 1,000-student load testing.
- **Supabase Connection Pool & PgBouncer:** Free Supabase direct limits (~60 direct / ~200 pooler connections) will exhaust quickly if direct Postgres connections are used. Verify Supabase **Transaction Pooler / PgBouncer** capacity and upgrade Staging Supabase to Pro (or ensure `max_connections` / pooler sizing matches expected peak HTTP workers).
- **Email Quota Protection:** Set `DISABLE_OUTBOUND_MAIL=true` and `APP_ENV=staging` on Staging Render before running the load test so 1,000 simulated candidates never send real emails or exhaust Resend quota.

### Run Staging Load Test
```bash
node server/scripts/staging-load-1000.js \
  --url=https://logicwhile-quiz-server-staging.onrender.com \
  --exam-code=STG-LOAD-1000 \
  --users=1000 \
  --concurrency=50 \
  --confirm-staging
```
- **Pre-flight built into script:** Refuses to run unless `GET /api/health` returns `app_env: "staging"` AND `outbound_mail_disabled: true` (unless `--allow-mail`), and blocks production hostnames.
- **Pass Criteria:**
  - Error rate `< 1.0%` (`0` HTTP 5xx responses)
  - Latency `p95 <= 800 ms` across verify-entry, lobby, start, autosave, and submit
  - Zero dropped/lost candidate answers (`answerLoss === 0`)
