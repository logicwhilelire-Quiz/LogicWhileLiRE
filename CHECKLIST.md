# LogicWhile LiRE / GrowthRan Quiz — Full Audit Checklist

Generated on branch `fix/master-audit-phases-1-9` (Testing Stage Master Audit, Phases 1–9).

## Status Legend
- **working** — Verified functioning as designed
- **broken** — Confirmed defect or inconsistency found during audit
- **missing** — Required capability absent or incomplete
- **fixed** — Resolved and verified in this audit branch

---

## 1. Portals & Navigation

| Area | Component / Endpoint | Status | Notes / Fix |
|---|---|---|---|
| Landing & Exam Entry | `LandingPage.tsx`, `EnterExamPage.tsx` | working | Students enter exam codes and authenticate |
| Student Waiting Lobby | `WaitingLobbyPage.tsx`, `GET /api/exam-lobby/:code` | broken | Shows `Exam Format & Sections` panel with `47 SECTIONS` (grouped by `q.topic \|\| q.section` in `ultraRoutes.ts:2465`) and `1 Marks` grammar bug. Fix: simplify start flow (Phase 2) + group by `q.section` (Phase 8). |
| Student Exam Start / Instructions | `InstructionsPage.tsx` | broken | Contains extra detail panels (System Readiness grid, Live Dispatch banner, "What You Can Do" panel, countdown skip bar). Fix (Phase 2): keep ONLY warnings, concise instructions, and the Start button. |
| Student Exam Engine | `ExamCodeQuizPage.tsx`, `ExamPage.tsx` | working | Core quiz/coding/essay rendering, timer sync, auto-save, fullscreen proctoring |
| Student Result Page | `ResultECPage.tsx` | broken | Exposes Leaderboard button/podium when `is_leaderboard_public` is set. Fix (Phase 4): hide leaderboard completely from students. |
| Inspector Portal | `InstructorConsolePage.tsx`, `inspectorRoutes.ts` | broken | Submission receipt test endpoint hardcodes `15` questions (`inspectorRoutes.ts:781,876`). |
| Admin Dashboard & Create Exam | `AdminDashboardPage.tsx`, `CreateExamPage.tsx` | broken | Two shuffle toggles labeled ambiguously (`Swap / Shuffle Questions Per Student` & `Swap / Shuffle Options Per Student`); backend route `routes/examCode.ts` ignores both flags and `ultraRoutes.ts` unconditionally shuffles. |
| Admin Monitor & Mail Dispatch Hub | `AdminMonitorPage.tsx`, `MailLogsPage.tsx` | broken | Shows `0 Records` / no pending/failed queue visibility; dispatch input receives comma-separated emails; two competing mail services (`emailService.ts` vs `mailService.ts`). |
| Admin Student Management & Bulk Import | `StudentControl.tsx`, `bulkEnrollmentService.ts`, `adminController.ts` | broken | `bulkEnrollmentService.ts` inserts all rows in a single DB call without chunking; lacks college/section/batch mapping and rich per-row error reporting; admin student table needs fast search & pagination verification. |
| Admin Question Import | `ImportQuestionsPage.tsx`, `questionImportService.ts`, `docxQuestionParser.ts` | broken | Silently coerces invalid `correct_option` to `'a'` and missing options to `'Option A..D'`; ignores `section` column; Word `.docx` image extraction (`word/media/*`) not yet implemented for `Infosys_Completed_Test_Paper_1.docx`. |

---

## 2. Core Flows & Settings Audit

| Feature | Location | Status | Notes / Fix |
|---|---|---|---|
| **Question Shuffling Flag** | `CreateExamPage.tsx:1805`, `examCode.ts:285`, `examCodeController.ts:2605`, `ultraRoutes.ts:1385` | broken | `examCode.ts` and `ultraRoutes.ts` ignore `shuffle_questions` / `shuffle_options`; `examCodeController.ts:2729` hardcodes `server_shuffled: true, questions_shuffled: true`. Fix (Phase 3): honor both flags independently with deterministic per-student seed and tests. |
| **Option Shuffling Flag** | `CreateExamPage.tsx:1806`, `sectionShuffleAndTimers.ts` | broken | Duplicate "Swap / Shuffle" wording; `examCode.ts` always shuffles options regardless of flag. Fix (Phase 3): distinct labels + enforce flag + verify option-ID scoring. |
| **Leaderboard RBAC** | `examCode.ts:524`, `ultraRoutes.ts:898,1007`, `App.tsx:128-132,171`, `ResultECPage.tsx`, `Admin` / `Inspector` | broken | Public endpoints `/api/exam-code/:code/leaderboard` and `/api/leaderboard/:examCode` expose rankings when `is_leaderboard_public === true`; `/api/live-leaderboard` allows admin + inspector; UI routes allow admins/public. Fix (Phase 4): restrict leaderboard strictly to Inspector role on BOTH backend APIs and frontend routes/UI. |
| **Mail Queue & Retries** | `server/src/services/emailQueue.ts` | broken | No dedupe keys, concurrency fixed at 3, swallows DB queue failures, no pending/failed/sent admin summary API, not wired to `mailService.ts` bulk exam/submission sends. Fix (Phase 5). |
| **Exam Scheduled / Started Emails** | `ultraRoutes.ts:2051`, `adminController.ts:3904`, `mailService.ts` | broken | Synchronous blocking loop when sending to cohorts; not queued with dedupe/retry; not reliably triggered on exam start/schedule. Fix (Phase 5). |
| **Submission Result Email** | `mailService.ts:2682`, `inspectorRoutes.ts:781`, `examCodeController.ts:3345` | broken | Receipt email shows only `Questions Answered: 6 / 15` (hardcoded fallback `15`) without total score, marks, percentage, or section-wise breakdown. Fix (Phase 5). |
| **Admin Alert Email Template** | `mailService.ts:1774`, `adminController.ts:655` | broken | Duplicates `Timestamp` + `Recorded Timestamp` in raw ISO, uses `Ip:` instead of `IP:`, unreadable dark-blue email link on dark navy background, duplicate login alerts sent seconds apart. Fix (Phase 5). |
| **Hardcoded `|| 15` Question Fallbacks** | `examCode.ts:194,251`, `ultraRoutes.ts:1288,2541`, `inspectorRoutes.ts:781,876`, `examCodeController.ts:2084` | broken | Causes wrong total question counts (e.g. `6 / 15` on a 60-question paper). Fix (Phase 5 & 8). |
| **Section Grouping in Lobby** | `ultraRoutes.ts:2465` | broken | Uses `q.topic \|\| q.section` instead of `q.section \|\| q.topic` → produced 47 sections for 60 questions. Fix (Phase 8). |
| **Bulk Enrollment & Student Import** | `bulkEnrollmentService.ts`, `StudentControl.tsx`, `adminController.ts` | broken | Missing chunked inserts, college/branch/batch/section columns, detailed per-row error reporting, and fast pagination/search checks. Fix (Phase 6). |
| **Word to Excel Template + Images** | `Infosys_Completed_Test_Paper_1.docx`, `docxQuestionParser.ts`, `questionImportService.ts`, `ImportQuestionsPage.tsx` | missing | No generated `.xlsx` template with extracted `/question-images` references, no downloadable template button supporting that format, weak row validation. Fix (Phase 7). |
| **HR & Student Documentation** | `docs/LogicWhile_LiRE_HR_Report.md`, `README.md` | broken | Needs update reflecting current features, RBAC rules, mail pipeline, shuffle semantics, and Excel import format. Fix (Phase 8 & 9). |

---

## 3. Environment Variables Cross-Check

### Server (`server/.env`)
Present keys verified (values redacted):
- Runtime: `NODE_ENV`, `DEMO_MODE`, `PORT`, `CLIENT_ORIGIN`, `FRONTEND_URL`, `BACKUP_DIR`, `VIOLATION_THRESHOLD`
- Supabase: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `SUPABASE_JWKS_URL`
- Auth / Security: `JWT_SECRET`, `ADMIN_JWT_SECRET`, `TOTP_ENCRYPTION_KEY`, `JWT_EXPIRY`, `SESSION_SECRET`
- Staff bootstrap: `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH`, `INITIAL_ADMIN_EMAIL`, `ADMIN_EMAIL`, `ADMIN_PHONE`, `INSPECTOR_USERNAME`, `INSPECTOR_PASSWORD_HASH`, `INSPECTOR_EMAIL`, `INSPECTOR_PHONE`, `INSPECTOR_ALERT_EMAIL`, `FACULTY_USERNAME`, `FACULTY_PASSWORD_HASH`, `FACULTY_EMAIL`, `FACULTY_PHONE`, `FACULTY_ALERT_EMAIL`
- Mail: `RESEND_API_KEY`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_DOMAIN`, `EMAIL_FROM`, `ADMIN_EMAIL_FROM`, `INSPECTOR_EMAIL_FROM`, `OTP_FROM_EMAIL`, `ADMIN_ALERT_EMAIL`, `SUPPORT_EMAIL`, `OTP_EXPIRY_MINUTES`, `MAIL_FROM_NOREPLY`, `MAIL_REPLY_TO`

### Client (`client/.env`)
- `VITE_API_URL`, `VITE_API_BASE_URL`, `VITE_SOCKET_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`

### Root `.env.example` Gaps (to update in Phase 8)
- Missing documented keys: `JWT_EXPIRY`, `SESSION_SECRET`, `PORT`, `VIOLATION_THRESHOLD`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `ADMIN_EMAIL_FROM`, `INSPECTOR_EMAIL_FROM`, `OTP_FROM_EMAIL`, `ADMIN_ALERT_EMAIL`, `OTP_EXPIRY_MINUTES`, `MAIL_FROM_NOREPLY`, `MAIL_REPLY_TO`, `ADMIN_USERNAME`, `INSPECTOR_USERNAME`, `INSPECTOR_PASSWORD_HASH`, `INSPECTOR_EMAIL`, `FACULTY_USERNAME`, `FACULTY_PASSWORD_HASH`, `FACULTY_EMAIL`, `VITE_API_URL`, `VITE_API_BASE_URL`, `VITE_SOCKET_URL`.

---

## 4. Phase Progress Log
- **Phase 1**: Fixed/Completed — Full audit & `CHECKLIST.md` created.
- **Phase 2**: Fixed/Completed — Simplified `InstructionsPage.tsx` and `WaitingLobbyPage.tsx` to show warnings, instructions, and Start button only.
- **Phase 3**: Fixed/Completed — Distinct question/option shuffle toggles, honored across all backend routes (`examCode.ts`, `examCodeController.ts`, `ultraRoutes.ts`), verified by `server/test-shuffling-integrity.js`.
- **Phase 4**: Fixed/Completed — Leaderboard restricted strictly to `role === 'inspector'` across REST APIs, Socket.IO `leaderboard:join` / broadcast, routes, `AdminSidebar`, `LandingPage`, `SiteHeader`, and `ResultECPage`.
- **Phase 5**: Fixed/Completed — Upgraded `EmailQueue` (concurrency 10, dedupe keys, retry backoff, failure buffer + retry API), fixed Admin Alert template & 60s login dedupe, removed `|| 15` hardcoded fallbacks, added section-wise marks to student result emails (omitting cohort leaderboard), verified 550+25 batch in `server/test-mail-queue-500.js`.
- **Phase 6**: Fixed/Completed — Chunked 250-row bulk enrollment with college/branch/section/batch mapping and field-level error reporting, verified in `server/test-bulk-enrollment-validation.js`.
- **Phase 7**: Fixed/Completed — Extracted 5 images from `Infosys_Completed_Test_Paper_1.docx` into `/question-images` & `/client/public/question-images`, generated `Infosys_Question_Import_Template.xlsx` (60 valid rows, 0 errors), added download button in `ImportQuestionsPage.tsx`, removed silent coercion in `questionImportService.ts`, verified in `server/test-question-import-validation.js`.
- **Phase 8**: Fixed/Completed — Fixed lobby section grouping (`q.section || q.module_name || q.topic`), singular/plural marks label, updated `.env.example`, and updated `docs/LogicWhile_LiRE_HR_Report.md`.
- **Phase 9**: Fixed/Completed — Full server/client builds green, Phases 3–7 tests + 300-user concurrency load test passed, **18/18 live Playwright browser routes passed with 0 console/page/network errors**, and **2 real test emails sent via Resend API** to `logicwhilelire@gmail.com`. Staging deploy checklist created at `STAGING_DEPLOY_CHECKLIST.md`.

## 5. Live Continuation Verification Log
- **Real Email Delivery (Resend API → `logicwhilelire@gmail.com`):**
  - `exam_scheduled`: `sent` — ID `01a290ca-c3d7-7843-941f-576d8f01cd8c`
  - `result_report` (with section-wise marks, score `58/75`, `77%`, no cohort leaderboard): `sent` — ID `01a290ca-c640-72ae-8541-8eb81a841e8b`
- **Playwright Live Browser Walkthrough (Chrome headless, `http://localhost:5173` → `http://localhost:3001` isolated demo mode):**
  - Initial run: `16/18` passed, caught 2 real runtime issues:
    1. `ResultECPage.tsx`: fired `400 GET /api/exam-code/DEMO123/result?hallTicket=` when `hallTicket` was empty → **Fixed** (guarded request on non-empty `hallTicket`).
    2. `ultraRoutes.ts` / `socketService.ts` / `examCodeController.ts`: `new Date(NaN).toISOString()` threw `500` on `GET /api/admin/monitor/LW-VRSEC-2026/snapshot` when `started_at`/`start_time` was missing/invalid → **Fixed** (`Number.isFinite` guards before emitting/serializing).
  - Re-run after fixes: **`18/18` routes PASSED with 0 console errors, 0 page errors, and 0 failed network requests.**
  - Static assets verified: `/question-images/image1.png` (`200`), `/templates/Infosys_Question_Import_Template.xlsx` (`200`).
- **Staging Readiness:** Created `STAGING_DEPLOY_CHECKLIST.md` (env vars, additive migrations, smoke checks, rollback steps). Branch **not pushed** and no deployed services renamed.
- **Still Pending (requires human/staging access):**
  - Visually verify the 2 delivered emails in Gmail (`logicwhilelire@gmail.com`) and inspect a few rows/images in `Infosys_Question_Import_Template.xlsx` against `Infosys_Completed_Test_Paper_1.docx`.
  - Push & deploy `fix/master-audit-phases-1-9` to staging after approval, then run `server/test-load-staging-1000.js` against staging PostgreSQL.
  - Perform the manual two-student shuffle check and live exam end-to-end email check on staging.

## 6. Pre-Launch Fix Round Log (`fix/prelaunch-round-2`)
- **Phase 1 (Exam-Taking Bugs & Error 141):**
  - Question jumping fixed: set `hasManualNavRef.current = true` on `handleAnswer`, `handleCodeAnswer`, `handleClearAnswer`, and `handleMarkAndNext` so async `resume-state` cannot overwrite `currentQ`.
  - Option shuffling upgraded: replaced weak 233280-modulo LCG with SHA-256 + Mulberry32 PRNG in `sectionShuffleAndTimers.ts`; checked `options_shuffled` flag on client; added warning log if remote DB schema misses shuffle columns.
  - Section A case-insensitive matching added in `syncServerSectionTimers` (`prevSections` & `action.fromSection` lookup).
  - Error 141 identified as POSIX SIGPIPE (code runner stdin close in `ultraRoutes.ts:94-102`) & sanitized in `ExamCodeQuizPage.tsx:693`; added exponential backoff auto-retry (up to 4 retries) in `syncPendingAnswers()`.
  - Verified by `server/test-shuffling-integrity.js` (7/7 invariants) and `server/test-load-1000-local.js` (23 distinct option orders, refresh stability, 100/100 exact Option-ID score 3/3).
- **Phase 2 (Camera & Proctoring):**
  - `InstructionsPage.tsx` now blocks exam start when camera is denied/blocked/disconnected and shows Retry Camera Check button.
  - `ExamCodeQuizPage.tsx` stops all `video`/`audio` tracks on `beforeunload`, `pagehide`, unmount, exit, and submit.
- **Phase 3 (Re-Entry & Bulk Admin Restart):**
  - Added `POST /api/admin/exam-codes/:code/bulk-restart-students` & `POST /api/exam-code/:code/bulk-restart-students` with mandatory `reason`, `restoreTime: 'preserve' | 'reset'`, and `BULK_RESTART_ATTEMPTS` audit logging.
  - Added explicit `display_status` (`Not started`, `In progress`, `Disconnected`, `Terminated`, `Submitted`) in `getAdminMonitorSnapshot`.
- **Phase 4 (Student Issue Reporting):**
  - Added "Report a Problem" button & modal on `StudentLoginPage.tsx` posting to `/api/v1/inspector/report-issue` with automatic timestamp & context (in-exam reporting & admin issues inbox already exist in `inspectorRoutes.ts` & `HoloProctorDeskModal`).
- **Phase 5 (Registration Lists & Passing Years):**
  - Expanded passing year dropdowns/validators in `academicCatalog.ts`, `assessmentGateData.ts`, and `CandidateRegisterGatePage.tsx` to include `2026–2032` (incl. `2028`, `2029`, `2030`).
- **Phase 6 (5,000+ Exports):**
  - Added chunked (1,000-row range loop) `GET /api/admin/students/export?format=xlsx|pdf` filtered by `college_id`, `course`, `branch`, `section`, `batch`, `passout_year`.
- **Phase 7 (Scale & 1,000-Student Load Test):**
  - Audited hard query limits and ran `server/test-load-1000-local.js`: `1000/1000` `/start` in `2680ms`, `1000/1000` `/save-answer` in `2240ms`, `100/100` `/submit` (`3/3` exact Option-ID score) in `329ms`, RSS `297MB`.
- **Phase 8 (Device & Network Telemetry):**
  - Extended `loginTelemetry.ts` with `device_type`, `isp` (via proxy headers/client payload), and `location_consent`; documented clearly in `docs/LogicWhile_LiRE_HR_Report.md` that browsers cannot read Wi-Fi SSID names.
- **Phase 9 (Mail Draft Placeholders):**
  - Added `hall_ticket_custom_draft`, `todays_exam_custom_draft`, and `issue_notice_custom_draft` placeholder entries in `mailService.ts` template catalog, ready for custom text drop-in.
- **Phase 10 & 11 (Verification):**
  - All 6 server tests green (1k load, shuffle 7/7, RBAC 28/28, mail queue 550+25, bulk enroll 600, question import 60+5 images).
  - Real PostgreSQL staging load test (`test-load-staging-1000.js`), manual 2-student staging exam check, and custom mail draft text drop-in remain pending user/staging access.

## 7. Round-2 Gap Closure Verification (`fix/prelaunch-round-2`)
1. **Restart / Allow Re-Entry UI (single & bulk, reason required):**
   - `AdminMonitorPage.tsx`: single button `#admin-restart-exam-btn` labeled `Restart / Allow Re-Entry` + new `#admin-bulk-restart-btn` modal calling `POST /api/admin/exam-codes/:code/bulk-restart-students` (`preserve` / `reset`, mandatory audit reason).
   - `StudentControl.tsx`: new `#bulk-restart-selected-btn` button + modal calling `POST /api/admin/exam-codes/:code/bulk-restart-students`.
2. **Admin-Managed Registration Lists (course, branch, section, batch, passing year, college):**
   - Backend CRUD confirmed at `GET/PUT /api/admin/catalog` + added public read-only `GET /api/public/catalog` (`batches` added, `passing_years` updated to `2026–2032`).
   - `StudentControl.tsx` hosts catalog editing inputs & `CandidateRegisterGatePage.tsx` consumes admin-managed sections/metadata.
3. **Results Export (`.xlsx` & `.pdf`) for 5,000+ students:**
   - Verified `GET /api/admin/results/export` uses chunked `fetchAllRows`, filtered by `college_id`, `course`, `branch`, `section`, `batch`, `year`/`passout_year`, wired to `ResultControl.tsx`.
   - Resolved duplicate `GET /api/admin/students/export` route collision by renaming legacy batch route to `GET /api/admin/students/export-batch`.
4. **Admin Device & Network History UI:**
   - Added `GET /api/admin/students/:id/device-history` returning `device_name`, `device_type`, `browser`, `os`, `ip_address`, `isp`, `location`, `location_consent`, `multi_device_flagged`, and timestamped history.
   - Added **Devices** button per row + full **Login Device & Network History** modal in `StudentControl.tsx` (with multi-device warning banner and Wi-Fi SSID limitation note).
5. **In-Exam "Report a Problem" & Admin Issues Inbox:**
   - Confirmed live: `ExamCodeQuizPage.tsx` (`HoloProctorDeskModal` → `POST /api/v1/inspector/report-issue`), `StudentLoginPage.tsx` (`#student-login-report-problem-btn`), and `InstructorConsolePage.tsx` Student Issues Inbox (live open/total counts, reply, resolve).
6. **Full Codebase Search for `"141"`:**
   - Confirmed only **2 occurrences** in all of `client/src` and `server/src`: `server/src/routes/ultraRoutes.ts:94-102` (POSIX SIGPIPE exit code `141` in the code runner, already handled) and `client/src/pages/ExamCodeQuizPage.tsx:719` (error sanitizer regex `\b141\b`).
- **Automated Verification:** `server/test-gaps-verification.js` passed all 5 API groups (bulk restart reason validation, catalog CRUD `2026–2032` + batches, results/students `.xlsx` & `.pdf` exports, device history, issue reporting & inbox).

## 8. Complete Portal-by-Portal Setup & Test Checklist (Start → End)

| # | Portal / Subsystem | Key Routes / Endpoints | Status | Verified By |
|---|---|---|---|---|
| 1 | **Landing & Public Pages** | `/`, `/about`, `/practice`, `/forgot-password` | ✅ fixed & verified | 40/40 Playwright sweep (0 console errors) |
| 2 | **Student Auth & Registration** | `/login`, `/register`, `/verify-email`, `GET /api/public/catalog` | ✅ fixed & verified | 40/40 sweep + `#student-login-report-problem-btn` + YOP `2026–2032` + device/IP/ISP telemetry |
| 3 | **Student Exam Entry & Waiting Lobby** | `/enter-exam`, `/waiting-lobby/:code` | ✅ fixed & verified | Removed `Exam Format & Sections` / `47 SECTIONS` & Infosys details; removed hardcoded `15` fallback; `1 Mark`/`2 Marks` grammar fixed |
| 4 | **Exam Start / Instructions** | `/instructions/:code` | ✅ fixed & verified | Warnings, instructions & **Start Exam** button only; **blocks start if camera is denied/blocked/disconnected** |
| 5 | **Live Exam Engine** | `/quiz/:code`, `/api/exam-code/:code/start`, `/save-answer`, `/submit` | ✅ fixed & verified | No question jumping (`hasManualNavRef`); SHA-256 + Mulberry32 option/question shuffling (23 distinct permutations, refresh-stable); Option-ID grading (`100/100` exact `3/3`); autosave retry backoff; SIGPIPE `141` handled; camera tracks stopped on exit/submit/tab close |
| 6 | **Student Result & Privacy** | `/result-ec/:code`, `/leaderboard` | ✅ fixed & verified | Empty `hallTicket` guard (no 400); leaderboard hidden & backend returns `401/403` to students/non-Inspector staff |
| 7 | **Inspector Portal** | `/inspector`, `/inspector/console`, `/leaderboard`, `/inspector/monitor`, `/inspector/results` | ✅ fixed & verified | Exclusive leaderboard RBAC (REST + Socket.IO + UI); live Student Issues inbox (open/total counts, reply, resolve) |
| 8 | **Admin Portal (17 sections)** | `/admin/dashboard`, `/colleges`, `/hierarchy`, `/students`, `/exams`, `/create-exam`, `/exam-codes`, `/questions`, `/import`, `/monitor`, `/results`, `/analytics`, `/activity`, `/mail-logs`, `/staff`, `/health`, `/settings` | ✅ fixed & verified | 40/40 sweep (fixed Admin Monitor `403` on `/api/live-leaderboard`); single & bulk **Restart / Allow Re-Entry** buttons (required reason + audit log); **Devices** modal + history table; distinct shuffle checkboxes; Verified Excel Template download button; accurate Mail Hub delivery rate |
| 9 | **Faculty Portal** | `/faculty`, scoped `/admin/exams`, `/questions`, `/results` | ✅ verified | 40/40 sweep + `403` RBAC on leaderboards |
| 10 | **Mail Engine & Templates** | `EmailQueue`, `mailService.ts`, `emailService.ts`, `/api/admin/mail-logs/queue-status` | ✅ fixed & verified | Non-blocking queue (concurrency 10), dedupe, retry backoff, manual retry; 550+25 batch test passed; **2 real Resend emails sent**; polished `60×60` logo, stacked unsplit Audit Hash, IST timestamp, completion % bar on receipt email, section-wise marks on result email, 3 custom draft placeholders ready |
| 11 | **Bulk Import & Exports** | `bulkEnrollmentService.ts`, `questionImportService.ts`, `/api/admin/students/export`, `/api/admin/results/export` | ✅ fixed & verified | 600-row roster + field errors passed; 60-question Infosys `.xlsx` + 5 `/question-images` passed; chunked 5,000+ `.xlsx`/`.pdf` exports; duplicate route resolved |
| 12 | **Ports, Cloudflare Pages Isolation & Rollback** | `server` `:3001`, `client` `:5173`, `netlify.toml`, `write-redirects.mjs`, tag `pre-prelaunch-rollback` | ✅ fixed & verified | Unified `.env.example` to `3001`; staging/previews never proxy to prod API; `pre-prelaunch-rollback` pushed on `origin/main` (`ce66d77`); `seed-staging.js` safety-guarded |
| 13 | **Pending (Requires Staging Render / User Input)** | Staging Render service + custom mail drafts + real-device staging smoke check | ⏳ pending | Staging Supabase `nfgwnxvrtgjvraxaveln.supabase.co` created & reachable; waiting on migrations + Render service creation + custom mail draft text |
