-- ==============================================================================
-- LOGICWHILE LIRE — RELAX questions.marks CHECK FOR NON-SCORED ESSAY QUESTIONS
-- Migration: 20261219000000_questions_marks_non_negative.sql
-- Safe & Additive / Guarded:
--   Allows marks = 0 (NA / AI-evaluated Essay) in public.questions and
--   public.questions_ec without deleting or altering any existing rows.
-- ==============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions') THEN
    ALTER TABLE public.questions DROP CONSTRAINT IF EXISTS questions_marks_check;
    ALTER TABLE public.questions ADD CONSTRAINT questions_marks_check CHECK (marks >= 0);
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions_ec') THEN
    ALTER TABLE public.questions_ec DROP CONSTRAINT IF EXISTS questions_ec_marks_check;
    ALTER TABLE public.questions_ec ADD CONSTRAINT questions_ec_marks_check CHECK (marks >= 0);
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'students') THEN
    ALTER TABLE public.students ADD COLUMN IF NOT EXISTS address TEXT;
  END IF;
END $$;
