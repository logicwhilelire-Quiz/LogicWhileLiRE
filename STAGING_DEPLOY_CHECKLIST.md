# Staging Deployment Checklist (`fix/prelaunch-round-2`)

> **Do NOT push, merge to `main`, or rename deployed services without explicit approval.**

---

## 1. Pre-Deployment Verification (Local Branch)
- Branch: `fix/prelaunch-round-2` (branched from `fix/master-audit-phases-1-9` @ `2a924a3`).
- Verify clean builds:
  - `cd server && npm run build` (`tsc` exits `0`)
  - `cd client && npm run build` (`tsc -b && vite build` exits `0`)
- Verify automated test suite:
  - `node server/test-load-1000-local.js` (1,000 `/start` + 1,000 `/save-answer` + 100 `/submit` Option-ID scoring + refresh stability + 23 distinct option orders)
  - `node server/test-shuffling-integrity.js` (7 invariants including sequential hall tickets & case-insensitive Section A preservation)
  - `node server/test-leaderboard-rbac.js` (4 endpoints × 7 auth states = 28 assertions)
  - `node server/test-mail-queue-500.js` (550 unique + 25 dupes queued non-blocking, retries, manual retry)
  - `node server/test-bulk-enrollment-validation.js` (600 valid rows + field-level errors)
  - `node server/test-question-import-validation.js` (60 valid rows + 5 images + bad row rejection)
- Confirm `client/public/question-images/image1.png`–`image5.png` and `client/public/templates/Infosys_Question_Import_Template.xlsx` are tracked in Git.

---

## 2. Environment Variables (Staging Backend & Frontend)
Keep existing deployed service names unchanged. Verify **names** exist (never commit real secret values):

### Backend (Staging API Service)
- Runtime & CORS: `NODE_ENV=production`, `DEMO_MODE=false`, `PORT`, `CLIENT_ORIGIN` (staging frontend URL), `FRONTEND_URL` (staging frontend URL), `BACKUP_DIR`, `VIOLATION_THRESHOLD`
- Supabase: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_JWKS_URL`
- Auth & Security: `JWT_SECRET` (64-char hex), `ADMIN_JWT_SECRET` (distinct 64-char hex), `TOTP_ENCRYPTION_KEY`, `SESSION_SECRET`, `JWT_EXPIRY`
- Staff Bootstrap: `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH`, `INITIAL_ADMIN_EMAIL`, `ADMIN_EMAIL`, `ADMIN_PHONE`, `INSPECTOR_USERNAME`, `INSPECTOR_PASSWORD_HASH`, `INSPECTOR_EMAIL`, `INSPECTOR_PHONE`, `INSPECTOR_ALERT_EMAIL`, `FACULTY_USERNAME`, `FACULTY_PASSWORD_HASH`, `FACULTY_EMAIL`, `FACULTY_PHONE`, `FACULTY_ALERT_EMAIL`
- Mail Worker: `RESEND_API_KEY`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_DOMAIN`, `EMAIL_FROM`, `ADMIN_EMAIL_FROM`, `INSPECTOR_EMAIL_FROM`, `OTP_FROM_EMAIL`, `ADMIN_ALERT_EMAIL`, `SUPPORT_EMAIL`, `MAIL_FROM_NOREPLY`, `MAIL_REPLY_TO`, `OTP_EXPIRY_MINUTES`, `MAIL_QUEUE_CONCURRENCY=10`

### Frontend (Staging Vite Build)
- `VITE_API_URL` → staging API URL
- `VITE_API_BASE_URL` → staging API URL
- `VITE_SOCKET_URL` → staging API URL
- `VITE_SUPABASE_URL` → staging Supabase URL
- `VITE_SUPABASE_ANON_KEY` → staging Supabase anon key

---

## 3. Database Backup & Additive Migrations (Supabase Staging)
Take a full backup (`pg_dump` or Supabase Dashboard snapshot) **before** applying migrations.

Apply additive SQL files from `supabase/migrations/` in chronological order (skip any already recorded in schema history):
1. `20261003000000_core_schema.sql`
2. `20261004000000_hierarchy_roster_email_queue.sql`
3. `20261004000001_enable_rls_and_policies.sql`
4. `20261011000000_mail_logs.sql`
5. `20261011000001_staff_login_linking.sql`
6. `20261011000002_update_attempt_status_check.sql`
7. `20261125000000_add_student_gate_passes.sql`
8. `20261211000000_batch1_schema_and_atomic_exam.sql`
9. `20261211000001_fix_atomic_rpc_section_ids_jsonb.sql`
10. `20261211000002_restrict_deletes_and_archive.sql`
11. `20261211000003_google_drive_oauth.sql`
12. `20261211000004_performance_indexes.sql`
13. `20261212000000_exam_sections_and_metadata.sql`
14. `20261212000001_task4_archive_columns_and_no_hard_delete.sql`
15. `20261215000000_essay_and_diagram_support.sql`
16. `20261215000001_section_timers_and_essay_eval.sql`
17. `20261215000002_hardening_indexes_rls_and_issues.sql`
18. `20261216000000_master_build_schema.sql`
19. `20261216000001_exam_settings_and_wizard_rpc.sql`
20. `20261218000000_batch2_student_portal_and_sectors.sql`
21. `20261218000001_batch4_exam_engine_varchar_and_papers.sql`
22. `20261218000002_batch6_indexes_and_missing_columns.sql`
23. `20261218000003_followups_partial_unique_archived_and_varchar.sql`
24. `20261219000000_questions_marks_non_negative.sql`

> **Verify after migration:** `questions_ec.section`, `questions_ec.diagram_url`, `email_queue`, `mail_logs`, and `exam_codes.shuffle_questions` / `shuffle_options` exist.

---

## 4. Post-Deploy Smoke Checks (Staging)
- [ ] `GET /api/health` returns `200` with `database: live_supabase`.
- [ ] Admin login succeeds; `GET /api/admin/mail-logs/queue-status` returns `200` with `{ pending, processing, completed, failed, skippedDuplicates }`.
- [ ] Admin login receives **at most 1** security alert email per user+IP within 60s, with readable `#38bdf8` email link, `IP Address:` label, and single IST timestamp.
- [ ] Download Verified Question Template button (`/templates/Infosys_Question_Import_Template.xlsx`) returns HTTP `200` and imports 60 rows / 5 images (`/question-images/image1.png`–`image5.png`) with 0 errors.
- [ ] Exam created with both shuffle toggles ON gives two different students distinct deterministic question & option orders, preserves order on refresh, and grades accurately via Option ID.
- [ ] Exam created with both shuffle toggles OFF keeps fixed display order and A–D order.
- [ ] Student waiting lobby & instructions screen show **only** warnings, instructions, and the Start button (no section breakdown panel).
- [ ] Leaderboard RBAC:
  - Unauthenticated / Student: `401`/`403` on all 4 endpoints; link hidden in header/result page; URL redirects.
  - Admin / Super Admin / Faculty: `403` on all 4 endpoints; `/admin/leaderboard` redirects to `/admin/dashboard`.
  - Inspector: `200` on REST + Socket.IO `leaderboard:join`.
- [ ] Schedule a test exam for a small batch containing your own email → verify `exam_scheduled` arrives.
- [ ] Complete the test exam → verify `result_report` arrives with total score, marks, percentage, **section-wise marks**, and **no** cohort leaderboard snapshot.
- [ ] Run staging load test: `node server/test-load-staging-1000.js` against staging URL (never production).

---

## 5. Rollback Steps
1. **Application rollback:** Redeploy the previous known-good commit/tag on both staging API and staging frontend services (e.g., revert from `fix/master-audit-phases-1-9` to prior release SHA on `main`).
2. **Environment rollback:** Revert `MAIL_QUEUE_CONCURRENCY` or any modified env vars in the host dashboard and restart the API service.
3. **Database rollback:** All listed migrations are additive (`IF NOT EXISTS` / nullable columns / indexes). If a rollback is strictly required, restore from the pre-deployment Supabase snapshot or `pg_dump` backup taken in Step 3.
4. **Mail queue drain/clear:** Inspect `GET /api/admin/mail-logs/queue-status` and verify no stuck retry jobs remain after rollback.
