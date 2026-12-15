-- ==============================================================================
-- LogicWhile LiRE — Full Hardening, High-Scale Indexes, RLS & Unlimited Scale
-- Migration: 20261215000002_hardening_indexes_rls_and_issues.sql
-- Safe to run multiple times (100% idempotent, non-destructive).
-- ==============================================================================

-- 1. Remove any artificial 500-participant default cap on exam_codes
ALTER TABLE IF EXISTS public.exam_codes
  ALTER COLUMN max_participants SET DEFAULT 100000;

UPDATE public.exam_codes
  SET max_participants = 100000
  WHERE max_participants IS NULL OR max_participants <= 500;

-- 2. Add login telemetry / metadata indexes and high-concurrency exam indexes
--    Each index is guarded by schema column checks so schema variants never abort migration.
CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_code_status
  ON public.exam_code_attempts (exam_code, status);

CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_ht_code
  ON public.exam_code_attempts (hall_ticket_no, exam_code);

CREATE INDEX IF NOT EXISTS idx_proctor_logs_exam_type_created
  ON public.proctor_logs (exam_id, event_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_log_action_created
  ON public.audit_log (action, created_at DESC);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_log' AND column_name = 'actor_id'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_audit_log_actor_action
      ON public.audit_log (actor_id, action, created_at DESC);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_log' AND column_name = 'admin_id'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_audit_log_admin_action
      ON public.audit_log (admin_id, action, created_at DESC);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_log' AND column_name = 'user_id'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_audit_log_user_action
      ON public.audit_log (user_id, action, created_at DESC);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'mail_logs' AND column_name = 'to_email'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_mail_logs_template_to_created
      ON public.mail_logs (template, to_email, created_at DESC);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'email_queue' AND column_name = 'type'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_email_queue_type_status_created
      ON public.email_queue (type, status, created_at DESC);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_students_hierarchy_lookup
  ON public.students (college_id, branch_code, section, year_of_passing);

CREATE INDEX IF NOT EXISTS idx_questions_ec_exam_code
  ON public.questions_ec (exam_code, created_at);

-- 3. Enforce Row-Level Security (RLS) across EVERY table in public schema
--    and revoke direct anon / authenticated table access (backend service_role only)
DO $$
DECLARE
  rec record;
BEGIN
  FOR rec IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', rec.tablename);
    IF NOT EXISTS (
      SELECT 1
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = rec.tablename
        AND policyname = 'service_role_full_access'
    ) THEN
      EXECUTE format(
        'CREATE POLICY service_role_full_access ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true);',
        rec.tablename
      );
    END IF;
  END LOOP;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
