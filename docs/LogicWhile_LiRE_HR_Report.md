# LogicWhile LiRE — HR & Operations Technical Report

**Platform:** LogicWhile LiRE (Live Rank Engine)  
**Target Scale:** ~1,000 concurrent students per drive across multiple timed sections  

## 1. Students Per Test & Concurrency Design
- **Authoritative Server Engine:** Exam start time, per-section timers, auto-submission, scoring, and option/question shuffling run strictly on the server.
- **Hot-Path Caching & Indexes:** In-memory TTL caching covers exam metadata, full question sets, candidate eligibility, and leaderboards, backed by composite indexes (`supabase/migrations/20261218000002_batch6_indexes_and_missing_columns.sql`).
- **Offline Buffering:** Candidates write without interruption during brief network drops via IndexedDB/localStorage offline answer buffering and automatic batched sync retries; POSIX SIGPIPE exit `141` is cleanly normalized on code execution.
- **Local Mock Benchmark Result:** Simulated 1,000 concurrent candidate batched autosaves (`server/test-batch6-performance-and-load.js` in mock DB mode) completed **1,000/1,000 OK in 1,396 ms** (p50: 61 ms, p95: 201 ms, p99: 203 ms, 0 errors).

## 2. Running Multiple Tests & Academic Controls
- **Reusable Exam Papers Library:** Papers auto-save on upload and can be cloned, edited, previewed, and re-allocated to new exams across colleges/courses/sections/passing years.
- **Multi-Section Timed Engine:** Supports 7-section Infosys preset (Reasoning 15Q/15M/25m, Technical 10Q/10M/35m, Verbal 20Q/20M/20m, Pseudocode 5Q/10M/10m, Numerical Puzzle 4Q/10M/10m, English Grammar 5Q/10M/10m, Essay AI-rated 1Q/10m) or any custom section layout.
- **Equal Admin & Inspector Controls:** Start/end exam together, view live webcam/violation warnings, approve candidate re-entry (preserving answers & time), respond in the shared student issue inbox, and toggle live Leaderboard publication.
- **Safe Data Governance:** Zero cascade deletes; college/exam/student removals archive safely, and batch-clear creates an automatic backup first.

## 3. Known Issues & Pending Staging Checks
1. **Staging Database Migration & Backfill:** Run additive SQL migrations (`20261218000000`, `20261218000001`, `20261218000002`) on Supabase staging after taking a backup, then review & execute `server/scripts/backfill-attempt-counts.js` for historical attempts.
2. **Live Staging Load Test:** Local 1,000-user mock benchmark passed; full staging test against live PostgreSQL/Supabase connection pooler must still be executed on staging before launch.
3. **External OAuth & Mail Credentials:** Google Drive automated cloud upload and live Resend/SMTP mail dispatch require staging/production environment secrets and live OAuth callback verification.
