-- ==============================================================================
-- LogicWhile LiRE — Batch 2: Student Portal, Answer Reveal, Real Counts & Sectors
-- Migration: 20261218000000_batch2_student_portal_and_sectors.sql
-- Safe to run multiple times (100% additive, idempotent, zero cascade deletes).
-- ==============================================================================

DO $$
BEGIN
  -- 1. Exam-level admin-controlled answer reveal toggle for question-wise review
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exam_codes') THEN
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS show_answers_in_review BOOLEAN DEFAULT false;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exams') THEN
    ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS show_answers_in_review BOOLEAN DEFAULT false;
  END IF;

  -- 2. Attempt-level real correct/wrong/unanswered & per-section timing columns
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exam_code_attempts') THEN
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS correct_count INTEGER DEFAULT 0;
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS wrong_count INTEGER DEFAULT 0;
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS unanswered INTEGER DEFAULT 0;
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS section_times JSONB DEFAULT '{}'::jsonb;
  END IF;

  -- 3. Student profile header fields (course & canonical year_of_passing)
  --    Reuses existing public.students.year_of_passing (defined in core_schema.sql)
  --    rather than introducing a duplicate passout_year column.
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'students') THEN
    ALTER TABLE public.students ADD COLUMN IF NOT EXISTS course TEXT;
    ALTER TABLE public.students ADD COLUMN IF NOT EXISTS year_of_passing INTEGER;
  END IF;

  -- 4. Sector tagging column on questions & questions_ec for admin-uploaded sector practice questions
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions') THEN
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS sector TEXT;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions_ec') THEN
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS sector TEXT;
  END IF;
END $$;
