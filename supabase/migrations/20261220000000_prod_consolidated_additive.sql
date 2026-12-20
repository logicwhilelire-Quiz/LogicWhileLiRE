-- ==============================================================================
-- LogicWhile LiRE — Consolidated Production Additive Migration (Revised)
-- File: supabase/migrations/20261220000000_prod_consolidated_additive.sql
--
-- CHANGES FROM PREVIOUS DRAFT:
--   * REMOVED invented `CREATE TABLE public.student_gate_passes` — the original
--     `20261125000000_add_student_gate_passes.sql` only adds two columns on
--     `public.students`, and ZERO code in server/src or client/src reads/writes
--     a `student_gate_passes` table.
--   * Wrapped in BEGIN; ... COMMIT; for atomic execution (rolls back on error).
--   * Added active read-only verification SELECT after COMMIT; (expects 10 rows).
--
-- SAFETY GUARANTEES:
--   * 100% additive & idempotent (IF NOT EXISTS everywhere).
--   * Zero DROP, zero DELETE, zero TRUNCATE, zero ALTER TYPE narrowing.
--   * Zero existing row changes.
-- ==============================================================================

BEGIN;

-- 1. Exact original definition from 20261125000000_add_student_gate_passes.sql
--    (both columns already exist in prod; IF NOT EXISTS keeps it idempotent)
ALTER TABLE IF EXISTS public.students
  ADD COLUMN IF NOT EXISTS student_gate_pass TEXT,
  ADD COLUMN IF NOT EXISTS candidate_gate_pass TEXT;

-- 2. Authoritative live time extension column on exam_code_attempts
--    (actively read/updated in examCodeController.ts lines 2710, 4080, 5936, 6418)
ALTER TABLE IF EXISTS public.exam_code_attempts
  ADD COLUMN IF NOT EXISTS time_extended_seconds INTEGER DEFAULT 0;

-- 3. Question Paper Library metadata columns on question_papers
--    (adds source_exam_code used by questionPaperController.ts; section_meta &
--     duration_minutes already exist in prod — kept with IF NOT EXISTS)
ALTER TABLE IF EXISTS public.question_papers
  ADD COLUMN IF NOT EXISTS source_exam_code TEXT,
  ADD COLUMN IF NOT EXISTS section_meta JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS duration_minutes INTEGER DEFAULT 120;

CREATE INDEX IF NOT EXISTS idx_question_papers_source_exam_code
  ON public.question_papers (source_exam_code)
  WHERE source_exam_code IS NOT NULL;

-- 4. Staff login telemetry columns on staff (real Last Login / Device / IP on /admin/staff)
ALTER TABLE IF EXISTS public.staff
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_device TEXT,
  ADD COLUMN IF NOT EXISTS last_ip TEXT;

COMMIT;

-- Read-only verification query — should return 10 rows:
--   exam_code_attempts.time_extended_seconds
--   exam_codes.paper_id
--   question_papers.duration_minutes
--   question_papers.section_meta
--   question_papers.source_exam_code
--   staff.last_device
--   staff.last_ip
--   staff.last_login_at
--   students.candidate_gate_pass
--   students.student_gate_pass
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (
    (table_name = 'students' AND column_name IN ('student_gate_pass', 'candidate_gate_pass')) OR
    (table_name = 'exam_code_attempts' AND column_name = 'time_extended_seconds') OR
    (table_name = 'exam_codes' AND column_name = 'paper_id') OR
    (table_name = 'question_papers' AND column_name IN ('source_exam_code', 'section_meta', 'duration_minutes')) OR
    (table_name = 'staff' AND column_name IN ('last_login_at', 'last_device', 'last_ip'))
  )
ORDER BY table_name, column_name;
