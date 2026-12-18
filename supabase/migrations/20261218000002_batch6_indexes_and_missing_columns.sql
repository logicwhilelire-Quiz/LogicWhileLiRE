-- ==============================================================================
-- LOGICWHILE LIRE — BATCH 6: PERFORMANCE INDEXES & MISSING LIVE DB COLUMNS
-- Migration: 20261218000002_batch6_indexes_and_missing_columns.sql
-- Fully guarded with table + column existence checks; 100% additive & idempotent.
-- ==============================================================================

DO $$
BEGIN
  -- 1. Missing live exam_codes columns
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exam_codes') THEN
    ALTER TABLE public.exam_codes
      ADD COLUMN IF NOT EXISTS server_start_time TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS server_end_time TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
  END IF;

  -- 2. Missing live staff columns
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'staff') THEN
    ALTER TABLE public.staff
      ADD COLUMN IF NOT EXISTS username TEXT,
      ADD COLUMN IF NOT EXISTS phone TEXT,
      ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT false;
  END IF;

  -- 3. Missing live questions_ec column
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions_ec') THEN
    ALTER TABLE public.questions_ec
      ADD COLUMN IF NOT EXISTS module_name TEXT;
  END IF;

  -- 4. Missing live telemetry columns on students
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'students') THEN
    ALTER TABLE public.students
      ADD COLUMN IF NOT EXISTS device_name TEXT,
      ADD COLUMN IF NOT EXISTS login_location TEXT,
      ADD COLUMN IF NOT EXISTS network_info JSONB;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'email') THEN
      CREATE INDEX IF NOT EXISTS idx_students_email_lower ON public.students (LOWER(email));
    END IF;
  END IF;

  -- 5. Missing columns & indexes on exam_code_attempts
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exam_code_attempts') THEN
    ALTER TABLE public.exam_code_attempts
      ADD COLUMN IF NOT EXISTS device_name TEXT,
      ADD COLUMN IF NOT EXISTS login_location TEXT,
      ADD COLUMN IF NOT EXISTS network_info TEXT,
      ADD COLUMN IF NOT EXISTS essay_override_log JSONB DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS essay_retry_count INTEGER DEFAULT 0;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'exam_code_attempts' AND column_name = 'exam_code')
       AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'exam_code_attempts' AND column_name = 'hall_ticket_no')
       AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'exam_code_attempts' AND column_name = 'created_at') THEN
      CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_code_ht_created
        ON public.exam_code_attempts (exam_code, hall_ticket_no, created_at DESC);
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'exam_code_attempts' AND column_name = 'session_token') THEN
      CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_session_token
        ON public.exam_code_attempts (session_token);
    END IF;
  END IF;

  -- 6. Guarded composite index on questions_ec
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'questions_ec' AND column_name = 'exam_code')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'questions_ec' AND column_name = 'section')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'questions_ec' AND column_name = 'created_at') THEN
    CREATE INDEX IF NOT EXISTS idx_questions_ec_code_section_created
      ON public.questions_ec (exam_code, section, created_at ASC);
  END IF;

  -- 7. Guarded index on proctor_logs
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'proctor_logs' AND column_name = 'exam_id')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'proctor_logs' AND column_name = 'created_at') THEN
    CREATE INDEX IF NOT EXISTS idx_proctor_logs_exam_created
      ON public.proctor_logs (exam_id, created_at DESC);
  END IF;

  -- 8. Guarded index on proctor_issues
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'proctor_issues' AND column_name = 'exam_code')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'proctor_issues' AND column_name = 'status')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'proctor_issues' AND column_name = 'created_at') THEN
    CREATE INDEX IF NOT EXISTS idx_proctor_issues_exam_status
      ON public.proctor_issues (exam_code, status, created_at DESC);
  END IF;
END $$;
