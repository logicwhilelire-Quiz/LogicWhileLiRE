-- ==============================================================================
-- LOGICWHILE LIRE — FOLLOW-UPS & BATCH 4 ADDITIVE MIGRATION
-- Migration: 20261218000003_followups_partial_unique_archived_and_varchar.sql
-- Safe & Additive Only: Review and take a backup before running in Supabase.
-- 1. Replaces full-table unique indexes/constraints on public.students with
--    partial unique indexes (WHERE COALESCE(is_archived, false) = false) so
--    soft-archived students never block future re-registration.
-- 2. Widens option/question/explanation/section columns across questions,
--    questions_ec, and question_paper_items from VARCHAR to TEXT.
-- ==============================================================================

DO $$
DECLARE
  rec RECORD;
BEGIN
  -- 1. Replace blocking full-table UNIQUE constraints on students with partial unique indexes
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'students') THEN
    ALTER TABLE public.students DROP CONSTRAINT IF EXISTS students_email_key;
    ALTER TABLE public.students DROP CONSTRAINT IF EXISTS uq_student_college_roll;
    DROP INDEX IF EXISTS public.students_email_key;
    DROP INDEX IF EXISTS public.uq_student_college_roll;
    DROP INDEX IF EXISTS public.idx_students_email_unique;
    DROP INDEX IF EXISTS public.idx_students_hall_ticket_unique;
    DROP INDEX IF EXISTS public.idx_students_roll_number_unique;

    CREATE UNIQUE INDEX IF NOT EXISTS uq_students_active_email
      ON public.students (LOWER(email))
      WHERE COALESCE(is_archived, false) = false;

    CREATE UNIQUE INDEX IF NOT EXISTS uq_students_active_college_roll
      ON public.students (college_id, UPPER(roll_number))
      WHERE COALESCE(is_archived, false) = false;

    CREATE UNIQUE INDEX IF NOT EXISTS uq_students_active_hall_ticket
      ON public.students (UPPER(hall_ticket))
      WHERE hall_ticket IS NOT NULL AND COALESCE(is_archived, false) = false;
  END IF;

  -- 2. Ensure all question/option/explanation columns are TEXT (prevent value too long errors)
  FOR rec IN
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN ('questions', 'questions_ec', 'question_paper_items')
      AND data_type = 'character varying'
      AND column_name IN (
        'question',
        'question_text',
        'option_a',
        'option_b',
        'option_c',
        'option_d',
        'explanation',
        'section',
        'topic',
        'module_name',
        'starter_code'
      )
  LOOP
    EXECUTE format(
      'ALTER TABLE public.%I ALTER COLUMN %I TYPE TEXT',
      rec.table_name,
      rec.column_name
    );
  END LOOP;
END $$;

-- Verification query (run after applying migration):
-- SELECT indexname, indexdef
-- FROM pg_indexes
-- WHERE schemaname = 'public'
--   AND tablename = 'students'
--   AND indexname IN ('uq_students_active_email', 'uq_students_active_college_roll', 'uq_students_active_hall_ticket')
-- ORDER BY indexname;
