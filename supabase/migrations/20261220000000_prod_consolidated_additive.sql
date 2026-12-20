-- ==============================================================================
-- LogicWhile LiRE — Consolidated Production Additive Migration
-- File: supabase/migrations/20261220000000_prod_consolidated_additive.sql
--
-- SAFETY GUARANTEES:
--   * 100% additive & idempotent (IF NOT EXISTS everywhere).
--   * Zero DROP, zero DELETE, zero TRUNCATE, zero ALTER TYPE narrowing.
--   * Safe to run in Supabase SQL Editor on production AFTER taking a full backup.
--   * Safe to re-run multiple times.
-- ==============================================================================

-- 1. Gate pass columns on students (actively used) + optional student_gate_passes table
ALTER TABLE IF EXISTS public.students
  ADD COLUMN IF NOT EXISTS student_gate_pass TEXT,
  ADD COLUMN IF NOT EXISTS candidate_gate_pass TEXT;

CREATE TABLE IF NOT EXISTS public.student_gate_passes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hall_ticket TEXT NOT NULL,
  exam_code TEXT,
  gate_pass_code TEXT,
  issued_at TIMESTAMPTZ DEFAULT now(),
  expires_at TIMESTAMPTZ,
  is_revoked BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_student_gate_passes_ht
  ON public.student_gate_passes (hall_ticket);

ALTER TABLE public.student_gate_passes ENABLE ROW LEVEL SECURITY;

-- 2. Authoritative live time extension column on exam_code_attempts
--    (actively read/updated in examCodeController.ts lines 2710, 4080, 5936, 6418)
ALTER TABLE IF EXISTS public.exam_code_attempts
  ADD COLUMN IF NOT EXISTS time_extended_seconds INTEGER DEFAULT 0;

-- 3. Question Paper Library metadata columns on question_papers
--    (fixes silent primary-insert error on source_exam_code in questionPaperController.ts)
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

-- ==============================================================================
-- POST-RUN VERIFICATION QUERY (optional, read-only):
--   SELECT table_name, column_name, data_type
--   FROM information_schema.columns
--   WHERE table_schema = 'public'
--     AND (
--       (table_name = 'student_gate_passes') OR
--       (table_name = 'exam_code_attempts' AND column_name = 'time_extended_seconds') OR
--       (table_name = 'question_papers' AND column_name IN ('source_exam_code','section_meta','duration_minutes')) OR
--       (table_name = 'staff' AND column_name IN ('last_login_at','last_device','last_ip'))
--     )
--   ORDER BY table_name, column_name;
-- ==============================================================================
