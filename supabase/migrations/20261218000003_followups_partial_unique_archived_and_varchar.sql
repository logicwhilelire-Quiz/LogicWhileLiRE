-- ==============================================================================
-- LOGICWHILE LIRE — FOLLOW-UPS & BATCH 4 ADDITIVE MIGRATION
-- Migration: 20261218000003_followups_partial_unique_archived_and_varchar.sql
-- Safe & Guarded:
--   1. Ensures students.is_archived exists BEFORE preflight & partial indexes.
--   2. Runs a preflight duplicate check over active rows and raises a clear error
--      listing up to 10 conflicting values instead of a cryptic index failure.
--   3. Replaces full-table unique constraints/indexes with partial unique indexes
--      (WHERE COALESCE(is_archived, false) = false).
--   4. Widens remaining narrow VARCHAR columns across question tables to TEXT,
--      skipping any view-dependent column cleanly.
-- ==============================================================================

DO $$
DECLARE
  rec RECORD;
  dep_view TEXT;
  dup_emails TEXT;
  dup_rolls TEXT;
  dup_hts TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'students') THEN
    -- Ensure soft-archive column exists first
    ALTER TABLE public.students
      ADD COLUMN IF NOT EXISTS is_archived BOOLEAN DEFAULT false;

    -- Preflight duplicate checks among active students
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'email') THEN
      SELECT string_agg(e, ', ')
      INTO dup_emails
      FROM (
        SELECT lower(email) AS e
        FROM public.students
        WHERE email IS NOT NULL AND COALESCE(is_archived, false) = false
        GROUP BY lower(email)
        HAVING count(*) > 1
        LIMIT 10
      ) sub;

      IF dup_emails IS NOT NULL THEN
        RAISE EXCEPTION 'PREFLIGHT ABORT: Active duplicate student email(s) found: %. Resolve or archive duplicates before creating partial unique index.', dup_emails;
      END IF;
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'college_id')
       AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'roll_number') THEN
      SELECT string_agg(r, ', ')
      INTO dup_rolls
      FROM (
        SELECT COALESCE(college_id::text, 'NULL') || ':' || upper(roll_number) AS r
        FROM public.students
        WHERE roll_number IS NOT NULL AND COALESCE(is_archived, false) = false
        GROUP BY college_id, upper(roll_number)
        HAVING count(*) > 1
        LIMIT 10
      ) sub;

      IF dup_rolls IS NOT NULL THEN
        RAISE EXCEPTION 'PREFLIGHT ABORT: Active duplicate (college_id:roll_number) pair(s) found: %. Resolve or archive duplicates before creating partial unique index.', dup_rolls;
      END IF;
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'hall_ticket') THEN
      SELECT string_agg(h, ', ')
      INTO dup_hts
      FROM (
        SELECT upper(hall_ticket) AS h
        FROM public.students
        WHERE hall_ticket IS NOT NULL AND COALESCE(is_archived, false) = false
        GROUP BY upper(hall_ticket)
        HAVING count(*) > 1
        LIMIT 10
      ) sub;

      IF dup_hts IS NOT NULL THEN
        RAISE EXCEPTION 'PREFLIGHT ABORT: Active duplicate hall_ticket(s) found: %. Resolve or archive duplicates before creating partial unique index.', dup_hts;
      END IF;
    END IF;

    -- Replace full-table unique constraints/indexes with active-only partial unique indexes
    ALTER TABLE public.students DROP CONSTRAINT IF EXISTS students_email_key;
    ALTER TABLE public.students DROP CONSTRAINT IF EXISTS uq_student_college_roll;
    DROP INDEX IF EXISTS public.students_email_key;
    DROP INDEX IF EXISTS public.uq_student_college_roll;
    DROP INDEX IF EXISTS public.idx_students_email_unique;
    DROP INDEX IF EXISTS public.idx_students_hall_ticket_unique;
    DROP INDEX IF EXISTS public.idx_students_roll_number_unique;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'email') THEN
      CREATE UNIQUE INDEX IF NOT EXISTS uq_students_active_email
        ON public.students (LOWER(email))
        WHERE COALESCE(is_archived, false) = false;
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'college_id')
       AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'roll_number') THEN
      CREATE UNIQUE INDEX IF NOT EXISTS uq_students_active_college_roll
        ON public.students (college_id, UPPER(roll_number))
        WHERE COALESCE(is_archived, false) = false;
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'hall_ticket') THEN
      CREATE UNIQUE INDEX IF NOT EXISTS uq_students_active_hall_ticket
        ON public.students (UPPER(hall_ticket))
        WHERE hall_ticket IS NOT NULL AND COALESCE(is_archived, false) = false;
    END IF;
  END IF;

  -- Widen narrow VARCHAR columns across question tables to TEXT, skipping view-dependent columns
  FOR rec IN
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN ('questions', 'questions_ec', 'question_paper_items')
      AND data_type = 'character varying'
      AND column_name IN (
        'question', 'question_text',
        'option_a', 'option_b', 'option_c', 'option_d',
        'explanation', 'section', 'topic', 'module_name', 'starter_code'
      )
  LOOP
    SELECT vcu.view_name
    INTO dep_view
    FROM information_schema.view_column_usage vcu
    WHERE vcu.view_schema = 'public'
      AND vcu.table_schema = 'public'
      AND vcu.table_name = rec.table_name
      AND vcu.column_name = rec.column_name
    LIMIT 1;

    IF dep_view IS NOT NULL THEN
      RAISE NOTICE 'SKIPPED view-dependent column: %.% (referenced by view %)', rec.table_name, rec.column_name, dep_view;
    ELSE
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I TYPE TEXT', rec.table_name, rec.column_name);
    END IF;
  END LOOP;
END $$;
