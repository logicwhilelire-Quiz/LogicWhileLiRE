# LogicWhile LiRE — Production Backup & Rollback Runbook

## 1. Automated Backups
- **Schedule:** Nightly cron (`BACKUP_CRON_SCHEDULE`, default `0 2 * * *` / 02:00 IST/server TZ) via `server/src/services/backupScheduler.ts`.
- **Contents:** 10 core tables exported as both CSV and JSON (with credential sanitizer stripping all passwords, hashes, and auth tokens) + batch-wise student rosters + exam result sheets.
- **Retention:** 30 days local retention (`pruneOldBackups`).
- **Admin-Only Endpoints** (`super_admin` / `admin` only — `inspector`, `faculty`, and `student` receive `403`):
  - `GET / POST /api/admin/backup` — run manual backup and return manifest
  - `GET /api/admin/backup/download` — download verified ZIP archive
  - `GET /api/admin/backup/history` — list backup manifests
  - `POST /api/admin/backup/restore-test` — run non-destructive integrity & restore dry-run
  - `GET /api/admin/backup/drive-status` — check Google Drive OAuth sync state
  - `GET /api/admin/backup/google/auth-url` — start Google Drive OAuth linking
  - `POST /api/admin/backup/google/disconnect` — disconnect Google Drive OAuth

## 2. Google Drive Off-Site Sync (Optional)
1. Configure `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, and `TOTP_ENCRYPTION_KEY` in Render env vars.
2. Sign in as `super_admin` → **System & Backups** → **Connect Google Drive**.
3. Verify `GET /api/admin/backup/drive-status` reports `connected: true`.

## 3. Pre-Migration Backup Procedure (Mandatory)
1. **If on Supabase Pro:** Confirm latest automated daily backup / PITR snapshot in Supabase Dashboard → *Database → Backups*.
2. **If on Supabase Free (no automatic backups):** Run `pg_dump` or trigger `POST /api/admin/backup` and download the ZIP archive via `GET /api/admin/backup/download` **before** running any SQL migration.
3. Verify the downloaded ZIP opens cleanly and contains non-empty CSV/JSON files for `colleges`, `students`, `exam_codes`, `questions_ec`, and `exam_code_attempts`.

## 4. Restore Dry-Run & Recovery
1. Call `POST /api/admin/backup/restore-test` (or run `node server/test-backup.js` in staging/CI) to verify archive checksums, JSON/CSV parseability, and zero credential leakage.
2. For full disaster recovery:
   - Create a fresh Supabase project and apply `supabase/STAGING_ALL_MIGRATIONS.sql`.
   - Restore tables in FK order: `colleges` → `staff` → `students` → `exam_codes` → `questions_ec` → `exam_code_attempts` → `results` → `mail_logs`.
   - Verify `/api/health` shows `database: live_supabase` and spot-check exam counts + student counts.

## 5. Application Rollback Procedure
- **Rollback tag on `origin/main`:** `pre-prelaunch-rollback` (`ce66d77`)
- **To roll back backend & frontend immediately:**
  1. In Render dashboard, trigger a manual deploy of commit/tag `pre-prelaunch-rollback` (`ce66d77`).
  2. In Netlify dashboard, revert/publish the previous production deploy matching `ce66d77`.
  3. Verify `GET /api/health` returns `200` and test 1 login + 1 exam entry.
- **Database migrations:** All 24 migrations in `supabase/STAGING_ALL_MIGRATIONS.sql` are **additive** (`IF NOT EXISTS`, `TEXT` widening, `is_archived` columns, `ON DELETE RESTRICT`), so rolling back application code does not require destructive schema drops.
