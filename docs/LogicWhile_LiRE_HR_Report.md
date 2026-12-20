# LogicWhile LiRE (Live Rank Engine) — Release & Operations Report

**Target Production Portal:** https://logicwhilelire.com  
**Target API:** https://logicwhilelire-api.onrender.com  
**Verification Labels Used Throughout:** `Verified live` | `Mock only` | `Not tested` | `Open`

---

## 1. Platform Portals Overview (Plain English)

1. **Admin Portal (`/admin`):** Master controller. Manages colleges, courses, branches, graduating batches (including `2026–2030`), sections, student rosters (fast chunked bulk import with per-field validation), direct-login settings, question banks, reusable papers, verified Excel templates (with `/question-images`), targeted exams, queued mail dispatch logs, nightly backups, and archives. Note: Live Leaderboard access is strictly restricted to the Inspector login.
2. **Inspector Portal (`/inspector`):** Live exam invigilation center. Monitors candidate states (`waiting`, `entering`, `writing`, `submitted`, `terminated`), starts/pauses/resumes/stops exams globally, holds **exclusive access to the live leaderboard** (enforced on all backend REST APIs and WebSocket rooms), sends warnings/broadcasts, reviews student issue reports, and restarts terminated students with mandatory logged reasons.
3. **Faculty Portal (`/faculty`):** Scoped academic workspace restricted strictly to allocated sections and assigned papers. Can review submissions, evaluate coding exercises, and override post-exam Essay ratings (`Average / Good / Very Good / Excellent`).
4. **Student Portal (`/login`, `/register`, `/enter-exam`):** Supports self-registration (with OTP verification), direct college login or roster onboarding, live pre-exam Readiness Check (webcam, Chrome/Edge browser, internet ping), synchronous waiting lobby, one-screen proctored assessment, issue reporting, and instant post-exam scorecard + historical dossiers.

---

## 2. Standard 7-Section Assessment Pattern

| Section | Questions | Marks | Time (Minutes) | Grading Method |
|---|---:|---:|---:|---|
| 01. Reasoning | 15 | 15 | 25 | Auto-graded by Option ID |
| 02. Technical | 10 | 10 | 35 | Auto-graded by Option ID |
| 03. Verbal | 20 | 20 | 20 | Auto-graded by Option ID |
| 04. Pseudocode | 5 | 10 | 10 | Auto-graded by Option ID |
| 05. Numerical Puzzle | 4 | 10 | 10 | Auto-graded by Option ID |
| 06. English Grammar | 5 | 10 | 10 | Auto-graded by Option ID |
| 07. Essay Writing | 1 | NA | 10 | Post-submission AI rubric + Faculty override |
| **Total** | **60** | **75 (excl. Essay)** | **120** | Server-authoritative section timers (no carry-forward) |

---

## 3. Single Exam vs. Multiple Simultaneous Exams

- **When multiple exams help:** Separate exam codes cleanly isolate different college sections, subjects, mock tests, batch-wise schedules (e.g., 2028 vs. 2029), re-tests, and longitudinal progress comparisons.
- **Important capacity rule:** Running multiple exams *at the exact same wall-clock time* still hits the **same shared API server, database connection pool, and WebSocket broker**. Total concurrent active candidates (e.g., 250 students × 4 simultaneous exams = 1,000 concurrent users) share the same infrastructure budget. Stagger start times by 5–10 minutes per cohort wherever possible.

---

## 4. Capacity, Staging Plan & Estimated Monthly Cost

- **Important Truthfulness Notice:** Production servers were **never** load tested. No capacity estimate is reported as a live pass.
- **What HAS been verified:**
  - `300 concurrent /start` calls in in-memory **Mock only** (`test-concurrency-and-mail.js`): **300 succeeded in 939ms**, `190 MB RSS`.
  - **100 / 300 / 500 / 1000 real PostgreSQL users on staging:** **`Not tested`** (no staging backend/database provisioned yet).
- **Recommended Staging & Exam-Day Architecture (Estimated Monthly Cost — Vendor Pricing Subject to Change):**
  - **Node/Express Backend (Render Starter/Standard or Pro, 2–4 GB RAM, `production` env):** ~\$25–\$85/month
  - **Supabase Pro (250+ Direct / Transaction Pooler connections via PgBouncer + daily WAL backups):** ~\$25/month
  - **Resend Email (Pro 50,000 emails/month for OTPs, Hall Tickets & Receipts):** ~\$20/month
  - **Netlify Pro + Cloudflare DNS (Global CDN/WAF, DDoS protection):** \$0–\$19/month
  - **Staging Copy Cost (short-lived during pre-exam week):** Duplicate Render Standard + Supabase Pro branch/project (~+\$30–\$50/month pro-rated) before running `server/test-load-staging-1000.js`.

---

## 5. Issues & Verification Matrix

| Item / Issue | Status | Impact & Notes | Workaround / Next Action |
|---|---|---|---|
| Production API health, `NODE_ENV=production` & 69/69 Supabase table/RLS checks | **Verified live** | Render `/api/health` returns `200`, `live_supabase`; `verify-prod` passed 69/69 checks | Keep duplicate `NODE_ENV=development` removed locally |
| Hardcoded fallback passwords `Student@123` & `Welcome@123` removed | **Mock only** *(code fixed & committed `8b9ab4d`)* | Prevents trivial default password reuse across all accounts | Deploy to Render; reset 3 unprovisioned roster rows via Roll-Number first-login + forced password change |
| Results showing `0 correct / 0 wrong` & past `0/0` attempts | **Mock only** *(verified with known answer sheet `76cd727` + Playwright E2E)* | `recomputeAttemptCountsFromSavedAnswers` calculates exact counts on submit, `/result`, & student dashboard; removed hardcoded `DEMO` score 85 | Deploy to Render so live historical attempts backfill automatically |
| UI Route Guards & API Role Checks (Admin / Inspector / Faculty / Student) | **Mock only** *(verified across 14 endpoints in `0bc6e4f` + Edge E2E)* | Students/logged-out get `401/403`; Faculty blocked from Admin/Inspector routes (`403`) | Deploy frontend to Netlify & backend to Render |
| Missing DB columns (`fullscreen_lock`, `tab_switch_detection`, `essay_feedback`) + long-value `22001` guards | **Mock only** *(code guarded in `ef5f107`)*; Live SQL columns **Open** | Live Supabase does not yet have those 3 columns (`42703` retry guard prevents HTTP 500 meanwhile) | Take full `pg_dump` + restore test DB, then apply `ADD COLUMN IF NOT EXISTS` SQL |
| Full 7-Section Browser Flow (Register, Login, Lobby, Disconnect/Reload, Submit, Result, Camera Off) | **Mock only** *(Playwright Chrome + Edge passed in `8c41d55`)* | All 7 sections, offline answer buffer + reload recovery, webcam release verified | Deploy build & re-run smoke check with 1 temporary test account |
| DB Dump & Restore Proof (`pg_dump` + `psql`) | **Open (Blocked)** | No `DATABASE_URL`, `TEST_DATABASE_URL`, or `pg_dump` CLI on workstation | Run via Supabase Dashboard backup/branch or supply `DATABASE_URL` |
| 100 / 300 / 500 / 1,000 User Staging Load Test | **Not tested** | Never run against production; requires dedicated staging Render + Supabase | Provision staging copy and run `node server/test-load-staging-1000.js` |

---

## 6. Honest Browser Security Limits & Exam-Day Plan

- **What browsers CANNOT prevent:** A student photographing questions with a second phone out of webcam frame, external HDMI splitters/second monitors, OS-level virtual machines, or reading institutional **Wi-Fi network names (SSID)** — modern browsers prohibit Wi-Fi SSID inspection by specification. Instead, login telemetry captures **device type/name, browser, OS, IP address, ISP (when provided by edge proxy headers), and consent-based approximate location**.
- **What LogicWhile LiRE enforces:** Single active session eviction, fullscreen exit & tab-switch violation tracking, copy/paste blocking, webcam frame-occlusion & multi-face warnings, zero answer keys sent to the browser, warnings-and-instructions-only exam start screen, independent deterministic per-student question/option shuffling with Option-ID grading, Inspector-only leaderboard RBAC (REST + Socket.IO + UI), queued/deduped/retrying email worker with section-wise result scorecards, and live Inspector termination/restart controls.

---

## 7. Master Testing Audit Updates (Phases 1–9)

- **Exam Start Screen:** Simplified `InstructionsPage.tsx` and `WaitingLobbyPage.tsx` to display warnings, instructions, and the Start button without extra section/hardware detail panels.
- **Deterministic Shuffling:** Split exam settings into two distinct toggles (*Shuffle question order per student* and *Shuffle answer options per student*). Verified across `examCode.ts`, `examCodeController.ts`, and `ultraRoutes.ts` (`server/test-shuffling-integrity.js`).
- **Inspector-Only Leaderboard:** Enforced `role === 'inspector'` on `GET /api/exam/:examId/leaderboard`, `GET /api/exam-code/:code/leaderboard`, `GET /api/leaderboard/:examCode`, `GET /api/live-leaderboard`, WebSocket `leaderboard:join`, and frontend routes/UI. Students receive no leaderboard snapshots or cohort standings.
- **Queued Mail Worker:** Upgraded `EmailQueue` with configurable concurrency (default `10`), dedupe keys, retry backoff, permanent failure buffer + manual retry endpoint, non-blocking batch enqueue (verified with 550 unique + 25 duplicates queued in 5ms via `server/test-mail-queue-500.js`), cleaned Admin Alert email formatting, 60s login alert dedupe, and section-wise marks in result emails.
- **Bulk Student Enrollment & Question Import:** Chunked bulk inserts (250 rows/batch) with college/branch/section/batch mapping and field-level error reporting (`server/test-bulk-enrollment-validation.js`). Extracted 5 embedded images from `Infosys_Completed_Test_Paper_1.docx` into `/question-images` & `/client/public/question-images`, generated verified `Infosys_Question_Import_Template.xlsx` (60 valid questions, 0 errors), and fixed silent coercion in `questionImportService.ts`.
- **Exam-Day Plan:** (1) Deploy latest commits to Render & Netlify 48h prior; (2) Verify Render `NODE_ENV=production` & Resend quota; (3) Have students run the Student Dashboard Readiness Check 24h early; (4) Open waiting lobby 15 min prior; (5) Use Inspector Console for real-time warnings/restarts and Download Results + Google Drive backup post-exam.
