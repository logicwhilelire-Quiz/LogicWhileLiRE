-- ==============================================================================
-- LogicWhile LiRE — Master Build Additive Schema Migration
-- Migration: 20261216000000_master_build_schema.sql
-- Safe to run multiple times (100% additive, idempotent, zero hard/cascade deletes).
-- ==============================================================================

-- 1. Questions & Questions_EC additive columns (option pinning, diagrams, essays, snapshots)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions') THEN
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS section TEXT DEFAULT 'General';
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS topic TEXT;
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS question_type TEXT DEFAULT 'mcq';
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS diagram_url TEXT;
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS pinned_options JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS word_limit_min INTEGER DEFAULT 150;
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS word_limit_max INTEGER DEFAULT 250;
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS paper_id TEXT;
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS snapshot_source_id TEXT;
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS college_id TEXT;
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS department TEXT;
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS category TEXT;
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS is_archived BOOLEAN DEFAULT false;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions_ec') THEN
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS section TEXT DEFAULT 'General';
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS topic TEXT;
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS question_type TEXT DEFAULT 'mcq';
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS diagram_url TEXT;
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS pinned_options JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS word_limit_min INTEGER DEFAULT 150;
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS word_limit_max INTEGER DEFAULT 250;
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS paper_id TEXT;
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS snapshot_source_id TEXT;
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS is_archived BOOLEAN DEFAULT false;
  END IF;
END $$;

-- 2. Exam Codes additive columns (watermark opacity, violation action, camera persistence, linked paper)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exam_codes') THEN
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS section_meta JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS watermark_opacity NUMERIC DEFAULT 0.08;
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS watermark_show_exam_code BOOLEAN DEFAULT true;
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS violation_action TEXT DEFAULT 'terminate';
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS camera_persistence_seconds INTEGER DEFAULT 4;
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS shuffle_questions BOOLEAN DEFAULT true;
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS shuffle_options BOOLEAN DEFAULT true;
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS allow_reentry BOOLEAN DEFAULT true;
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS paper_id TEXT;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exams') THEN
    ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS shuffle_options BOOLEAN DEFAULT true;
    ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS allow_reentry BOOLEAN DEFAULT true;
  END IF;
END $$;

-- 3. Exam Code Attempts additive columns (persisted question/option orders, opt-in location, AI essay rubric)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exam_code_attempts') THEN
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS question_order JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS option_orders JSONB DEFAULT '{}'::jsonb;
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS section_timers JSONB DEFAULT '{}'::jsonb;
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS client_location JSONB DEFAULT '{}'::jsonb;
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS location_consent BOOLEAN DEFAULT false;
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS essay_eval_status TEXT DEFAULT 'none';
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS essay_rating TEXT;
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS essay_rubric_reasons JSONB DEFAULT '{}'::jsonb;
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS essay_retry_count INTEGER DEFAULT 0;
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS essay_override_log JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS device_info JSONB DEFAULT '{}'::jsonb;
  END IF;
END $$;

-- 4. Reusable Immutable Question Papers & Snapshot Items (ON DELETE RESTRICT only)
CREATE TABLE IF NOT EXISTS public.question_papers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT,
  college_id TEXT,
  department TEXT,
  category TEXT,
  section TEXT,
  topic TEXT,
  total_questions INTEGER DEFAULT 0,
  total_marks NUMERIC DEFAULT 0,
  duration_minutes INTEGER DEFAULT 120,
  section_meta JSONB DEFAULT '[]'::jsonb,
  is_archived BOOLEAN DEFAULT false,
  created_by TEXT DEFAULT 'admin',
  source_paper_id UUID,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.question_paper_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  paper_id UUID NOT NULL REFERENCES public.question_papers(id) ON DELETE RESTRICT,
  source_question_id TEXT,
  question_order INTEGER DEFAULT 0,
  section TEXT DEFAULT 'General',
  topic TEXT,
  question_type TEXT DEFAULT 'mcq',
  question_text TEXT NOT NULL,
  option_a TEXT,
  option_b TEXT,
  option_c TEXT,
  option_d TEXT,
  correct_answer TEXT,
  marks NUMERIC DEFAULT 1,
  difficulty TEXT DEFAULT 'Medium',
  explanation TEXT,
  diagram_url TEXT,
  pinned_options JSONB DEFAULT '[]'::jsonb,
  word_limit_min INTEGER DEFAULT 150,
  word_limit_max INTEGER DEFAULT 250,
  starter_code TEXT,
  test_cases JSONB DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_question_papers_org
  ON public.question_papers (is_archived, college_id, department, category);

CREATE INDEX IF NOT EXISTS idx_question_paper_items_paper_order
  ON public.question_paper_items (paper_id, question_order);

-- Idempotent type fix if question_papers was previously created with UUID college_id/source_question_id
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'question_papers' AND column_name = 'college_id' AND data_type = 'uuid'
  ) THEN
    ALTER TABLE public.question_papers ALTER COLUMN college_id TYPE TEXT USING college_id::text;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'question_paper_items' AND column_name = 'source_question_id' AND data_type = 'uuid'
  ) THEN
    ALTER TABLE public.question_paper_items ALTER COLUMN source_question_id TYPE TEXT USING source_question_id::text;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'questions_ec' AND column_name = 'snapshot_source_id' AND data_type = 'uuid'
  ) THEN
    ALTER TABLE public.questions_ec ALTER COLUMN snapshot_source_id TYPE TEXT USING snapshot_source_id::text;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'questions_ec' AND column_name = 'paper_id' AND data_type = 'uuid'
  ) THEN
    ALTER TABLE public.questions_ec ALTER COLUMN paper_id TYPE TEXT USING paper_id::text;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_questions_ec_paper_section
  ON public.questions_ec (exam_code, section, created_at);

-- 5. Enable RLS & restrict anon/authenticated access on all tables in public schema
DO $$
DECLARE
  rec record;
BEGIN
  FOR rec IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
      AND tablename IN ('question_papers', 'question_paper_items')
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', rec.tablename);
    IF NOT EXISTS (
      SELECT 1
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = rec.tablename
        AND policyname = 'service_role_full_access'
    ) THEN
      EXECUTE format(
        'CREATE POLICY service_role_full_access ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true);',
        rec.tablename
      );
    END IF;
  END LOOP;
END $$;

REVOKE ALL ON TABLE public.question_papers FROM anon, authenticated;
REVOKE ALL ON TABLE public.question_paper_items FROM anon, authenticated;
GRANT ALL ON TABLE public.question_papers TO service_role;
GRANT ALL ON TABLE public.question_paper_items TO service_role;
