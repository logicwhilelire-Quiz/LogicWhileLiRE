-- ==============================================================================
-- LogicWhile LiRE — Batch 4: Exam Engine Schema Widening & Paper Types
-- Migration: 20261218000001_batch4_exam_engine_varchar_and_papers.sql
-- Safe & Additive Only:
--   1. Skips any column referenced by an existing SQL view and logs a NOTICE.
--   2. Inspects existing values in questions_ec.question_type BEFORE replacing the
--      CHECK constraint so legacy rows (e.g. 'short', 'fill') are preserved.
-- ==============================================================================

DO $$
DECLARE
  rec RECORD;
  dep_view TEXT;
  existing_types TEXT[] := ARRAY['mcq', 'coding', 'code', 'essay', 'aptitude', 'diagram', 'pseudocode'];
  db_type TEXT;
  allowed_list_sql TEXT;
BEGIN
  -- 1. Widen narrow VARCHAR columns across exam tables to TEXT, skipping view-dependent columns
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
