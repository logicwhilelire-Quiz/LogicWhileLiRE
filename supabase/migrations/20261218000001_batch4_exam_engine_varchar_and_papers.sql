-- ==============================================================================
-- LogicWhile LiRE — Batch 4: Exam Engine Schema Widening & Paper Types
-- Migration: 20261218000001_batch4_exam_engine_varchar_and_papers.sql
-- Safe & Additive Only:
--   1. Skips any column referenced by an existing SQL view and logs a NOTICE.
--   2. Skips any column referenced by an RLS policy (pg_depend + pg_policies)
--      and logs a NOTICE.
--   3. Inspects all existing DISTINCT values in questions_ec.question_type
--      BEFORE replacing the CHECK constraint so legacy rows never fail.
-- ==============================================================================

DO $$
DECLARE
  rec RECORD;
  dep_view TEXT;
  dep_policy TEXT;
  existing_types TEXT[] := ARRAY['mcq', 'coding', 'code', 'essay', 'aptitude', 'diagram', 'pseudocode'];
  db_type TEXT;
  allowed_list_sql TEXT;
BEGIN
  -- 1. Widen narrow VARCHAR columns across exam tables to TEXT,
  --    skipping any column referenced by a view or RLS policy.
  FOR rec IN
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN (
        'exam_codes',
        'questions',
        'questions_ec',
        'exam_code_attempts',
        'question_papers',
        'question_paper_items'
      )
      AND data_type = 'character varying'
      AND column_name IN (
        'exam_code', 'college_code', 'exam_name', 'subject', 'branch',
        'topic', 'section', 'difficulty', 'question_type', 'type',
        'correct_answer', 'correct_option', 'hall_ticket_no', 'hall_ticket',
        'status', 'paper_status', 'department', 'category'
      )
  LOOP
    -- Check dependent views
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

    -- Check dependent RLS policies via pg_depend and pg_policies expressions
    SELECT pol.polname
    INTO dep_policy
    FROM pg_depend d
    JOIN pg_policy pol ON pol.oid = d.objid
    JOIN pg_class cls ON cls.oid = d.refobjid
    JOIN pg_namespace ns ON ns.oid = cls.relnamespace
    JOIN pg_attribute att ON att.attrelid = cls.oid AND att.attnum = d.refobjsubid
    WHERE d.classid = 'pg_policy'::regclass
      AND ns.nspname = 'public'
      AND cls.relname = rec.table_name
      AND att.attname = rec.column_name
    LIMIT 1;

    IF dep_policy IS NULL THEN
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
    END IF;

    IF dep_policy IS NOT NULL THEN
      RAISE NOTICE 'SKIPPED RLS-policy-dependent column: %.% (referenced by policy %)', rec.table_name, rec.column_name, dep_policy;
      CONTINUE;
    END IF;

    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I TYPE TEXT', rec.table_name, rec.column_name);
  END LOOP;

  -- 2. Safely update questions_ec.question_type CHECK constraint including all existing DB values
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'questions_ec' AND column_name = 'question_type'
  ) THEN
    FOR db_type IN
      SELECT DISTINCT lower(trim(question_type))
      FROM public.questions_ec
      WHERE question_type IS NOT NULL AND trim(question_type) <> ''
    LOOP
      IF NOT (db_type = ANY(existing_types)) THEN
        existing_types := array_append(existing_types, db_type);
      END IF;
    END LOOP;

    SELECT string_agg(quote_literal(t), ', ')
    INTO allowed_list_sql
    FROM unnest(existing_types) AS t;

    FOR rec IN
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'public.questions_ec'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) ILIKE '%question_type%'
    LOOP
      EXECUTE format('ALTER TABLE public.questions_ec DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;

    EXECUTE format(
      'ALTER TABLE public.questions_ec ADD CONSTRAINT questions_ec_question_type_check CHECK (question_type IS NULL OR lower(trim(question_type)) IN (%s))',
      allowed_list_sql
    );
  END IF;
END $$;
