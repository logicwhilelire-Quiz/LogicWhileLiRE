-- ==============================================================================
-- LOGICWHILELIRE — ESSAY WRITING, DIAGRAM ASSETS & PER-SECTION TIMING SUPPORT
-- Migration: 20261215000000_essay_and_diagram_support.sql
-- ==============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions_ec') THEN
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'questions_ec' AND column_name = 'question_type'
    ) THEN
      ALTER TABLE questions_ec DROP CONSTRAINT IF EXISTS questions_ec_question_type_check;
      ALTER TABLE questions_ec ADD CONSTRAINT questions_ec_question_type_check
        CHECK (question_type IN ('mcq', 'coding', 'code', 'aptitude', 'diagram', 'essay'));
    END IF;

    ALTER TABLE questions_ec ADD COLUMN IF NOT EXISTS word_limit_min INTEGER DEFAULT 0;
    ALTER TABLE questions_ec ADD COLUMN IF NOT EXISTS word_limit_max INTEGER DEFAULT 0;
    ALTER TABLE questions_ec ADD COLUMN IF NOT EXISTS diagram_url TEXT;
    ALTER TABLE questions_ec ADD COLUMN IF NOT EXISTS image_url TEXT;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions') THEN
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'questions' AND column_name = 'question_type'
    ) THEN
      ALTER TABLE questions DROP CONSTRAINT IF EXISTS questions_question_type_check;
      ALTER TABLE questions ADD CONSTRAINT questions_question_type_check
        CHECK (question_type IS NULL OR question_type IN ('mcq', 'coding', 'code', 'aptitude', 'diagram', 'essay'));
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'questions' AND column_name = 'type'
    ) THEN
      ALTER TABLE questions DROP CONSTRAINT IF EXISTS questions_type_check;
      ALTER TABLE questions ADD CONSTRAINT questions_type_check
        CHECK (type IS NULL OR type IN ('mcq', 'coding', 'code', 'aptitude', 'diagram', 'essay'));
    END IF;

    ALTER TABLE questions ADD COLUMN IF NOT EXISTS word_limit_min INTEGER DEFAULT 0;
    ALTER TABLE questions ADD COLUMN IF NOT EXISTS word_limit_max INTEGER DEFAULT 0;
    ALTER TABLE questions ADD COLUMN IF NOT EXISTS diagram_url TEXT;
    ALTER TABLE questions ADD COLUMN IF NOT EXISTS image_url TEXT;
  END IF;
END $$;
