-- ==============================================================================
-- LOGICWHILE LIRE — BATCH 6: PERFORMANCE INDEXES & MISSING LIVE DB COLUMNS
-- Migration: 20261218000002_batch6_indexes_and_missing_columns.sql
-- Safe & Additive Only: Review and take a backup before running in Supabase.
-- Uses IF NOT EXISTS / DO $$ blocks and preserves zero cascade deletes.
-- ==============================================================================

-- 1. Missing live exam_codes columns (authoritative common start/end & timestamp)
ALTER TABLE public.exam_codes
  ADD COLUMN IF NOT EXISTS server_start_time TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS server_end_time TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- 2. Missing live staff columns (when staff rows pre-date username linking)
ALTER TABLE public.staff
  ADD COLUMN IF NOT EXISTS username TEXT,
  ADD COLUMN IF NOT EXISTS phone TEXT,
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT false;

-- 3. Missing live questions_ec column (module/sub-course grouping)
ALTER TABLE public.questions_ec
  ADD COLUMN IF NOT EXISTS module_name TEXT;

-- 4. Missing live telemetry & essay override columns on students & exam_code_attempts
ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS device_name TEXT,
  ADD COLUMN IF NOT EXISTS login_location TEXT,
  ADD COLUMN IF NOT EXISTS network_info JSONB;

ALTER TABLE public.exam_code_attempts
  ADD COLUMN IF NOT EXISTS device_name TEXT,
  ADD COLUMN IF NOT EXISTS login_location TEXT,
  ADD COLUMN IF NOT EXISTS network_info TEXT,
  ADD COLUMN IF NOT EXISTS essay_override_log JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS essay_retry_count INTEGER DEFAULT 0;

-- 5. High-concurrency (~1,000 simultaneous candidates) hot-path composite indexes
CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_code_ht_created
  ON public.exam_code_attempts (exam_code, hall_ticket_no, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_session_token
  ON public.exam_code_attempts (session_token);

CREATE INDEX IF NOT EXISTS idx_questions_ec_code_section_created
  ON public.questions_ec (exam_code, section, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_proctor_logs_exam_created
  ON public.proctor_logs (exam_id, created_at DESC);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'proctor_issues') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_proctor_issues_exam_status ON public.proctor_issues (exam_code, status, created_at DESC)';
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_students_email_lower
  ON public.students (LOWER(email));

-- Verification query (run after applying migration):
-- SELECT table_name, column_name FROM information_schema.columns
-- WHERE table_schema = 'public'
--   AND (
--     (table_name = 'exam_codes' AND column_name IN ('server_start_time', 'server_end_time', 'updated_at')) OR
--     (table_name = 'staff' AND column_name IN ('username', 'phone', 'must_change_password')) OR
--     (table_name = 'questions_ec' AND column_name = 'module_name') OR
--     (table_name = 'students' AND column_name IN ('device_name', 'login_location', 'network_info')) OR
--     (table_name = 'exam_code_attempts' AND column_name IN ('device_name', 'login_location', 'network_info', 'essay_override_log', 'essay_retry_count'))
--   )
-- ORDER BY table_name, column_name;
