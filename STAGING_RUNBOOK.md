# LogicWhile LiRE — Staging Deployment & Verification Runbook

> **CRITICAL:** Execute every migration, backfill dry-run, manual browser test, and load test on **STAGING** first. Never run the 1,000-user load script (`staging-load-1000.js`) against production.

---

## 1. Environment Variables Required (No Secret Values Here)

### Backend (`server` on Render — `logicwhile-quiz-server-staging`)
| Variable | Purpose |
|---|---|
| `NODE_ENV` | Set to `production` on staging/live Render services (forces strict boot guard checks; never `DEMO_MODE=true`) |
| `DEMO_MODE` | Strictly `false` |
| `PORT` | `3001` (or Render assigned port) |
| `SUPABASE_URL` | Staging Supabase Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Staging Supabase `service_role` key (server-only) |
| `SUPABASE_ANON_KEY` | Staging Supabase `anon` key |
| `JWT_SECRET` | **BOOT-REQUIRED**: 64+ hex random string (`openssl rand -hex 64`) — signs student/participant JWTs and option-ID HMACs (never rotate during a live exam) |
| `ADMIN_JWT_SECRET` | **BOOT-REQUIRED**: Distinct 64+ hex random string (`openssl rand -hex 64`) |
| `SESSION_SECRET` | 64+ hex random string |
| `TOTP_ENCRYPTION_KEY` | **BOOT-REQUIRED**: 32+ char hex key for AES-256-GCM 2FA secrets (`openssl rand -hex 32`) |
| `ADMIN_USERNAME` | Initial Super Admin username |
| `ADMIN_PASSWORD_HASH` | **BOOT-REQUIRED**: Bcrypt hash (`$2b$12$...`) — default `admin123` hash is rejected at boot |
| `INITIAL_ADMIN_EMAIL` | Admin alert/login email |
| `CLIENT_ORIGIN` / `FRONTEND_URL` | **BOOT-REQUIRED**: Exact staging Netlify `https://` origin (non-placeholder) |
| `MAIL_DOMAIN` | **BOOT-REQUIRED**: Platform domain (must match custom `FRONTEND_URL` root domain) |
| `EMAIL_FROM` / `SUPPORT_EMAIL` / `ADMIN_EMAIL` | **BOOT-REQUIRED**: Non-placeholder sender, support, and admin alert emails |
| `RESEND_API_KEY` | Email transport API key |
| `MAIL_FROM_NOREPLY` / `OTP_FROM_EMAIL` / `ADMIN_ALERT_EMAIL` | Verified domain sender and alert email aliases |
| `BACKUP_DIR` | Absolute server path outside repo (e.g. `/var/backups/logicwhilelire`) |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI` | Staging Google Drive backup OAuth credentials |

### Frontend (`client` on Netlify — `staging` branch context)
| Variable | Purpose |
|---|---|
| `VITE_API_BASE_URL` | Staging Render API URL (`https://logicwhile-quiz-server-staging.onrender.com`) |
| `VITE_SUPABASE_URL` | Staging Supabase URL |
| `VITE_SUPABASE_ANON_KEY` | Staging Supabase public anon key |

---

## 2. Database Migration & Backfill Order (Staging First)

1. **Take a full Supabase backup / snapshot** before making any schema change.
2. **Run the SQL Preflight Check** in Staging Supabase SQL Editor:
   - Check `students.is_archived`, active duplicates on email / `(college_id, upper(roll_number))` / `hall_ticket`, existing `questions_ec.question_type` values, and views on exam/question tables.
   - If active duplicates appear, archive or resolve them first.
3. **Run the 4 additive migrations in exact numerical order:**
   1. `supabase/migrations/20261218000000_batch2_student_portal_and_sectors.sql`
   2. `supabase/migrations/20261218000001_batch4_exam_engine_varchar_and_papers.sql`
   3. `supabase/migrations/20261218000002_batch6_indexes_and_missing_columns.sql`
   4. `supabase/migrations/20261218000003_followups_partial_unique_archived_and_varchar.sql`
4. **Verify migration success** in SQL Editor (confirming columns and partial unique indexes `uq_students_active_email`, `uq_students_active_college_roll`, `uq_students_active_hall_ticket`).
5. **Run the Backfill in DRY-RUN Mode first:**
   ```bash
   cd server
   node scripts/backfill-attempt-counts.js --dry-run
   ```
   - Inspect `Attempts needing count fix` and `Stored score mismatches`. Spot-check 5 sample attempts in SQL before running:
   ```bash
   node scripts/backfill-attempt-counts.js --apply
   ```

---

## 3. Deploy Code to Staging
1. Deploy staging backend branch (`feat/lire-batches` or `staging`) to Render (`logicwhile-quiz-server-staging`).
2. Deploy staging frontend build to Netlify staging preview/branch URL.
3. Run **Post-Deploy Smoke Tests**:
   - `GET https://<STAGING_API>/api/health` -> expects `200 OK` and `demo_mode: false`.
   - Sign in as Admin at `/staff/login` -> verify OTP / 2FA & confirm `GET /api/admin/health-telemetry` reports `database.connected: true`.
   - Run **Issue Passwords + Send Mail** preview in Admin -> confirm existing students without `password_hash` receive valid credentials.
   - Test CSV/Excel student bulk import & re-registration of a soft-archived student (`is_archived = true`).

---

## 4. 1,000-User Staging Load Test (STAGING ONLY)

Create a dedicated staging test exam (e.g. `STG-LOAD-1000`, untargeted or pre-seeded, **launched/started** by Inspector on Staging) and execute:

```bash
node server/scripts/staging-load-1000.js \
  --url=https://logicwhile-quiz-server-staging.onrender.com \
  --exam-code=STG-LOAD-1000 \
  --users=1000 \
  --concurrency=50 \
  --confirm-staging
```

### Flow Simulated per Virtual Candidate
1. **Verify / Entry (`POST /api/verify-exam-entry`)**
2. **Lobby Polling (`GET /api/exam-code/:code/lobby-stats`)**
3. **Start Attempt (`POST /api/exam-code/:code/start`)**
4. **Batched Autosave (`POST /api/exam-code/:code/save-answer`)**
5. **Submit Exam (`POST /api/exam-code/:code/submit`)** & verify saved answers persisted

### Strict Pass Criteria (Must ALL pass before Live Launch)
- **Error Rate**: `< 1.0%` across all HTTP calls (`0` unhandled HTTP 5xx errors).
- **End-to-End p95 Latency**: `<= 800 ms` per phase under 50 concurrent worker waves (`1,000` users total).
- **Data Loss Check**: `100%` of submitted attempts record non-null answers/score (`0` dropped saves or orphaned attempts).
- **Post-Test Cleanup**: Archive/remove staging load test exam `STG-LOAD-1000` cleanly after inspecting `/admin/health-telemetry`.

---

## 5. Manual Staging Checklist Before Production Promotion
- [ ] Mobile & desktop home page responsiveness + Staff / Candidate Portal split
- [ ] Live 2-tab Leaderboard publish/unpublish + realtime rank updates
- [ ] Full student run: instructions lock -> lobby wait -> synchronous start -> per-section countdown -> shuffled options -> section lock -> question palette -> fullscreen + copy/paste block
- [ ] Physical camera states (1 face green, 0 face prompt, 2+ faces strike/terminate, covered lens shield, camera LED off on exit)
- [ ] Terminated student re-entry approved by Inspector with remaining time & answers preserved
- [ ] Coding question execution with custom `stdin`
- [ ] Real inbox OTP + credential mail delivery + Google Drive OAuth backup upload
