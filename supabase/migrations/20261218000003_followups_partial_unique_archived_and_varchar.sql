-- ==============================================================================
-- LOGICWHILE LIRE — FOLLOW-UPS & BATCH 4 ADDITIVE MIGRATION
-- Migration: 20261218000003_followups_partial_unique_archived_and_varchar.sql
-- Safe & Guarded:
--   1. Ensures students.is_archived exists BEFORE preflight & partial indexes.
--   2. Runs a preflight duplicate check over active rows and raises a clear error
--      listing up to 10 conflicting values instead of a raw index failure.
--   3. Dynamically finds & drops EVERY legacy UNIQUE constraint / unique index
--      on public.students covering email, (college_id, roll_number), or
--      hall_ticket (excluding PK and the target uq_students_active_* indexes),
--      logging each dropped name with RAISE NOTICE.
--   4. Creates partial unique indexes (WHERE COALESCE(is_archived, false) = false).
--   5. Widens remaining narrow VARCHAR columns across question tables to TEXT,
--      skipping any view-dependent or RLS-policy-dependent column cleanly.
-- ==============================================================================

DO $$
DECLARE
  rec RECORD;
  dep_view TEXT;
  dep_policy TEXT;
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

    -- Dynamically find and drop every UNIQUE constraint on public.students covering email, roll_number, or hall_ticket
    FOR rec IN
      SELECT c.conname, pg_get_constraintdef(c.oid) AS condef
      FROM pg_constraint c
      WHERE c.conrelid = 'public.students'::regclass
        AND c.contype = 'u'
        AND c.conname NOT IN ('uq_students_active_email', 'uq_students_active_college_roll', 'uq_students_active_hall_ticket')
        AND (
          pg_get_constraintdef(c.oid) ~* '\memail\M'
          OR pg_get_constraintdef(c.oid) ~* '\mroll_number\M'
          OR pg_get_constraintdef(c.oid) ~* '\mhall_ticket\M'
        )
    LOOP
      EXECUTE format('ALTER TABLE public.students DROP CONSTRAINT IF EXISTS %I', rec.conname);
      RAISE NOTICE 'DROPPED legacy unique constraint on public.students: % (%)', rec.conname, rec.condef;
    END LOOP;

    -- Dynamically find and drop every remaining standalone UNIQUE index on public.students covering email, roll_number, or hall_ticket
    FOR rec IN
      SELECT idx_cls.relname AS indexname, pg_get_indexdef(idx.indexrelid) AS indexdef
      FROM pg_index idx
      JOIN pg_class tbl ON tbl.oid = idx.indrelid
      JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
      JOIN pg_class idx_cls ON idx_cls.oid = idx.indexrelid
      LEFT JOIN pg_constraint con ON con.conindid = idx.indexrelid
      WHERE ns.nspname = 'public'
        AND tbl.relname = 'students'
        AND idx.indisunique = true
        AND idx.indisprimary = false
        AND con.oid IS NULL
        AND idx_cls.relname NOT IN ('uq_students_active_email', 'uq_students_active_college_roll', 'uq_students_active_hall_ticket')
        AND (
          pg_get_indexdef(idx.indexrelid) ~* '\memail\M'
          OR pg_get_indexdef(idx.indexrelid) ~* '\mroll_number\M'
          OR pg_get_indexdef(idx.indexrelid) ~* '\mhall_ticket\M'
        )
    LOOP
      EXECUTE format('DROP INDEX IF EXISTS public.%I', rec.indexname);
      RAISE NOTICE 'DROPPED legacy unique index on public.students: % (%)', rec.indexname, rec.indexdef;
    END LOOP;

    -- Create active-only partial unique indexes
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

  -- Widen narrow VARCHAR columns across question tables to TEXT, skipping view/RLS-policy-dependent columns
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
      CONTINUE;
    END IF;

    SELECT p.policyname
    INTO dep_policy
    FROM pg_policies p
    WHERE p.schemaname = 'public'
      AND p.tablename = rec.table_name
      AND (
        coalesce(p.qual, '') ~* ('\m' || rec.column_name || '\M')
        OR coalesce(p.with_check, '') ~* ('\m' || rec.column_name || '\M')
      )
    LIMIT 1;

    IF dep_policy IS NOT NULL THEN
      RAISE NOTICE 'SKIPPED RLS-policy-dependent column: %.% (referenced by policy %)', rec.table_name, rec.column_name, dep_policy;
      CONTINUE;
    END IF;

    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I TYPE TEXT', rec.table_name, rec.column_name);
  END LOOP;
END $$;
