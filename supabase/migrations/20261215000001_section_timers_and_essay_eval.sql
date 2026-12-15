-- ==============================================================================
-- LOGICWHILELIRE — SECTION TIMERS, MANUAL ESSAY/CODE EVALUATION & AI HOOK META
-- Migration: 20261215000001_section_timers_and_essay_eval.sql
-- Run AFTER 20261215000000_essay_and_diagram_support.sql
-- ==============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exam_code_attempts') THEN
    ALTER TABLE exam_code_attempts ADD COLUMN IF NOT EXISTS section_timers JSONB DEFAULT '{}'::jsonb;
    ALTER TABLE exam_code_attempts ADD COLUMN IF NOT EXISTS subjective_grades JSONB DEFAULT '{}'::jsonb;
    ALTER TABLE exam_code_attempts ADD COLUMN IF NOT EXISTS manual_score NUMERIC DEFAULT 0;
    ALTER TABLE exam_code_attempts ADD COLUMN IF NOT EXISTS evaluation_remarks TEXT;
    ALTER TABLE exam_code_attempts ADD COLUMN IF NOT EXISTS evaluated_by TEXT;
    ALTER TABLE exam_code_attempts ADD COLUMN IF NOT EXISTS evaluated_at TIMESTAMPTZ;
    ALTER TABLE exam_code_attempts ADD COLUMN IF NOT EXISTS ai_evaluation_meta JSONB DEFAULT '{}'::jsonb;
  END IF;
END $$;
