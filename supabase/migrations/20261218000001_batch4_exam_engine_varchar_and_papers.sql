-- ==============================================================================
-- LogicWhile LiRE — Batch 4: Exam Engine Schema Widening & Paper Types
-- Migration: 20261218000001_batch4_exam_engine_varchar_and_papers.sql
-- Purpose: Prevent "value too long for character varying" errors during exam
--          creation / Excel & DOCX uploads, and allow all normalized question types.
-- Safe to run multiple times (100% additive / widening, zero cascade deletes).
-- ==============================================================================

DO $$
DECLARE
  rec RECORD;
BEGIN
  -- 1. Widen narrow VARCHAR columns across exam_codes, questions, questions_ec,
  --    exam_code_attempts, question_papers, question_paper_items to TEXT.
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
        'exam_code',
        'college_code',
        'exam_name',
        'subject',
        'branch',
        'topic',
        'section',
        'difficulty',
        'question_type',
        'type',
        'correct_answer',
        'correct_option',
        'hall_ticket_no',
        'hall_ticket',
        'status',
        'paper_status',
        'department',
        'category'
      )
  LOOP
    EXECUTE format(
      'ALTER TABLE public.%I ALTER COLUMN %I TYPE TEXT',
      rec.table_name,
      rec.column_name
    );
  END LOOP;

  -- 2. Replace legacy restrictive CHECK constraint on questions_ec.question_type if present
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions_ec') THEN
    FOR rec IN
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'public.questions_ec'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) ILIKE '%question_type%'
    LOOP
      EXECUTE format('ALTER TABLE public.questions_ec DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;

    ALTER TABLE public.questions_ec
      ADD CONSTRAINT questions_ec_question_type_check
      CHECK (lower(question_type) IN ('mcq', 'coding', 'code', 'essay', 'aptitude', 'diagram', 'pseudocode'));
  END IF;
END $$;
