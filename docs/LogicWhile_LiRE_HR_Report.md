# LogicWhile LiRE — HR & Operations Technical Report

**Platform:** LogicWhile LiRE (Live Rank Engine)  
**Target Scale:** ~1,000+ concurrent candidates per drive across multi-section timed exams  
**Registration Compliance:** Gate Module Specification (`AL-SPEC-2026-REG`) + Admin-Editable Academic Catalog  

## 1. Loaded Capacity & Stepped Performance Benchmark
- **Target Baseline (1,000 concurrent candidates):** Tested up to **150% (1,500 concurrent waves)** in isolated local Express + Mock DB HTTP benchmarking with **0 errors** and **p95 <= 182 ms**:
  - **100 users (10%):** 100/100 OK, `365 ms`, `274 req/s`, p95 `347 ms`
  - **300 users (30%):** 300/300 OK, `570 ms`, `526 req/s`, p95 `208 ms`
  - **600 users (60%):** 600/600 OK, `784 ms`, `765 req/s`, p95 `155 ms`
  - **1,000 users (100%):** 1,000/1,000 OK, `1,448 ms`, `691 req/s`, p95 `182 ms`, `173 MB` RSS
  - **1,200 users (120%):** 1,200/1,200 OK, `1,904 ms`, `630 req/s`, p95 `171 ms`, `177 MB` RSS
  - **1,500 users (150%):** 1,500/1,500 OK, `1,686 ms`, `890 req/s`, p95 `161 ms`, `183 MB` RSS
- **Live Cloud Bottleneck Note:** Local Node HTTP sustains 150%+ of the 1,000-user load target smoothly. Live capacity on cloud depends on using **Render Standard (2 GB RAM / 1+ vCPU)** and **Supabase Pro / PgBouncer transaction pooling** (not Free ~60 direct connections).

## 2. Verification Summary Across All Series
- **Live Supabase Verified:** 4 additive migrations applied, **13/13** RLS policies blocking `anon`/`authenticated` access (`42501`), **10/10** `AL-SPEC-2026-REG` registration spec checks, **5/5** real-DB E2E flows (zero leftover rows), backfill `Errors: 0`, and live Resend email dispatch.
- **Full-Stack Regression Verified (Mock DB):** `27/27` core suites + Batch 1–7 + Follow-ups + 25-student E2E + Compiler custom stdin (`2/2` JS) + Headless Chromium/Edge portal/UI/watermark/camera checks + clean `server` & `client` production builds (`0` errors).

## 3. Remaining Live Staging & Hardware Checks
1. **Remote 1,000-User Staging Load Run:** Run `server/scripts/staging-load-1000.js` against deployed Staging Render (`APP_ENV=staging`, `DISABLE_OUTBOUND_MAIL=true`) to measure live Supabase pooler latency.
2. **Physical Hardware & OAuth Checks:** Live laptop webcam multi-face/blocked lens checks, live container compiler check for C/C++/Java/Python, and Google Drive OAuth backup verification.
