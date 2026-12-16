-- ==============================================================================
-- LogicWhile LiRE — Full Exam Integrity Toggles & Atomic Wizard RPC Upgrade
-- Migration: 20261216000001_exam_settings_and_wizard_rpc.sql
-- Safe to run multiple times (100% additive, idempotent, zero hard/cascade deletes).
-- ==============================================================================

-- 1. Ensure exam_codes and exams carry all per-exam integrity & watermark toggles
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exam_codes') THEN
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS instructions TEXT;
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS section_meta JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS shuffle_questions BOOLEAN DEFAULT true;
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS shuffle_options BOOLEAN DEFAULT true;
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS allow_reentry BOOLEAN DEFAULT true;
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS watermark_opacity NUMERIC DEFAULT 0.10;
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS watermark_show_exam_code BOOLEAN DEFAULT true;
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS is_leaderboard_public BOOLEAN DEFAULT true;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exams') THEN
    ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS shuffle_questions BOOLEAN DEFAULT true;
    ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS shuffle_options BOOLEAN DEFAULT true;
    ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS allow_reentry BOOLEAN DEFAULT true;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions_ec') THEN
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS diagram_url TEXT;
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS pinned_options JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS word_limit_min INTEGER DEFAULT 150;
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS word_limit_max INTEGER DEFAULT 250;
  END IF;
END $$;

-- 2. Upgrade create_exam_with_questions RPC to save ALL extended fields atomically
CREATE OR REPLACE FUNCTION public.create_exam_with_questions(
  p_exam JSONB,
  p_questions JSONB DEFAULT '[]'::JSONB,
  p_mirror_questions JSONB DEFAULT '[]'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_exam_code TEXT := UPPER(TRIM(p_exam->>'exam_code'));
  v_exam_id BIGINT;
  v_q JSONB;
  v_idx INT := 0;
  v_inserted INT := 0;
  v_targeted_sections JSONB := '[]'::JSONB;
  v_section_meta JSONB := '[]'::JSONB;
BEGIN
  IF v_exam_code IS NULL OR v_exam_code = '' THEN
    RAISE EXCEPTION 'exam_code is required';
  END IF;

  IF p_exam ? 'section_ids' AND jsonb_typeof(p_exam->'section_ids') = 'array' THEN
    v_targeted_sections := p_exam->'section_ids';
  ELSE
    v_targeted_sections := '[]'::JSONB;
  END IF;

  IF p_exam ? 'section_meta' AND jsonb_typeof(p_exam->'section_meta') = 'array' THEN
    v_section_meta := p_exam->'section_meta';
  ELSE
    v_section_meta := '[]'::JSONB;
  END IF;

  INSERT INTO public.exam_codes (
    exam_code,
    exam_name,
    subject,
    college_id,
    branch,
    passout_year,
    section_id,
    section_ids,
    batch_id,
    assigned_faculty_id,
    assigned_inspector_id,
    is_locked,
    paper_status,
    duration_minutes,
    total_marks,
    passing_percentage,
    start_time,
    end_time,
    proctoring_enabled,
    max_violations,
    is_active,
    total_questions,
    instructions,
    section_meta,
    shuffle_questions,
    shuffle_options,
    allow_reentry,
    watermark_opacity,
    watermark_show_exam_code,
    is_leaderboard_public,
    updated_at
  )
  VALUES (
    v_exam_code,
    COALESCE(NULLIF(TRIM(p_exam->>'exam_name'), ''), v_exam_code),
    NULLIF(TRIM(p_exam->>'subject'), ''),
    NULLIF(p_exam->>'college_id', '')::INT,
    NULLIF(UPPER(TRIM(p_exam->>'branch')), ''),
    NULLIF(p_exam->>'passout_year', '')::INT,
    NULLIF(TRIM(p_exam->>'section_id'), ''),
    v_targeted_sections,
    NULLIF(TRIM(p_exam->>'batch_id'), ''),
    NULLIF(p_exam->>'assigned_faculty_id', '')::UUID,
    NULLIF(p_exam->>'assigned_inspector_id', '')::UUID,
    COALESCE((p_exam->>'is_locked')::BOOLEAN, FALSE),
    COALESCE(NULLIF(TRIM(p_exam->>'paper_status'), ''), 'active'),
    COALESCE((p_exam->>'duration_minutes')::INT, 60),
    COALESCE((p_exam->>'total_marks')::NUMERIC, 100),
    COALESCE((p_exam->>'passing_percentage')::NUMERIC, 40),
    COALESCE((p_exam->>'start_time')::TIMESTAMPTZ, NOW()),
    COALESCE((p_exam->>'end_time')::TIMESTAMPTZ, NOW() + INTERVAL '30 days'),
    COALESCE((p_exam->>'proctoring_enabled')::BOOLEAN, TRUE),
    COALESCE((p_exam->>'max_violations')::INT, 5),
    COALESCE((p_exam->>'is_active')::BOOLEAN, TRUE),
    COALESCE(jsonb_array_length(p_questions), 0),
    NULLIF(p_exam->>'instructions', ''),
    v_section_meta,
    COALESCE((p_exam->>'shuffle_questions')::BOOLEAN, TRUE),
    COALESCE((p_exam->>'shuffle_options')::BOOLEAN, TRUE),
    COALESCE((p_exam->>'allow_reentry')::BOOLEAN, TRUE),
    COALESCE((p_exam->>'watermark_opacity')::NUMERIC, 0.10),
    COALESCE((p_exam->>'watermark_show_exam_code')::BOOLEAN, TRUE),
    COALESCE((p_exam->>'is_leaderboard_public')::BOOLEAN, TRUE),
    NOW()
  )
  ON CONFLICT (exam_code) DO UPDATE SET
    exam_name = EXCLUDED.exam_name,
    subject = EXCLUDED.subject,
    college_id = EXCLUDED.college_id,
    branch = EXCLUDED.branch,
    passout_year = EXCLUDED.passout_year,
    section_id = EXCLUDED.section_id,
    section_ids = EXCLUDED.section_ids,
    batch_id = EXCLUDED.batch_id,
    assigned_faculty_id = EXCLUDED.assigned_faculty_id,
    assigned_inspector_id = EXCLUDED.assigned_inspector_id,
    paper_status = EXCLUDED.paper_status,
    duration_minutes = EXCLUDED.duration_minutes,
    total_marks = EXCLUDED.total_marks,
    passing_percentage = EXCLUDED.passing_percentage,
    start_time = EXCLUDED.start_time,
    end_time = EXCLUDED.end_time,
    proctoring_enabled = EXCLUDED.proctoring_enabled,
    max_violations = EXCLUDED.max_violations,
    is_active = EXCLUDED.is_active,
    total_questions = EXCLUDED.total_questions,
    instructions = COALESCE(EXCLUDED.instructions, public.exam_codes.instructions),
    section_meta = CASE WHEN jsonb_array_length(EXCLUDED.section_meta) > 0 THEN EXCLUDED.section_meta ELSE public.exam_codes.section_meta END,
    shuffle_questions = EXCLUDED.shuffle_questions,
    shuffle_options = EXCLUDED.shuffle_options,
    allow_reentry = EXCLUDED.allow_reentry,
    watermark_opacity = EXCLUDED.watermark_opacity,
    watermark_show_exam_code = EXCLUDED.watermark_show_exam_code,
    is_leaderboard_public = EXCLUDED.is_leaderboard_public,
    updated_at = NOW()
  RETURNING id INTO v_exam_id;

  IF p_questions IS NOT NULL AND jsonb_typeof(p_questions) = 'array' AND jsonb_array_length(p_questions) > 0 THEN
    DELETE FROM public.questions_ec WHERE exam_code = v_exam_code;

    FOR v_q IN SELECT * FROM jsonb_array_elements(p_questions) LOOP
      v_idx := v_idx + 1;
      INSERT INTO public.questions_ec (
        id,
        exam_code,
        question,
        question_text,
        options,
        option_a,
        option_b,
        option_c,
        option_d,
        correct_answer,
        marks,
        penalty,
        negative_marks,
        difficulty,
        topic,
        section,
        question_type,
        tags,
        explanation,
        starter_code,
        test_cases,
        diagram_url,
        pinned_options,
        word_limit_min,
        word_limit_max,
        display_order
      )
      VALUES (
        COALESCE(NULLIF(v_q->>'id', '')::UUID, gen_random_uuid()),
        v_exam_code,
        COALESCE(v_q->>'question', v_q->>'question_text', ''),
        COALESCE(v_q->>'question_text', v_q->>'question', ''),
        COALESCE(v_q->'options', '[]'::JSONB),
        COALESCE(v_q->>'option_a', ''),
        COALESCE(v_q->>'option_b', ''),
        COALESCE(v_q->>'option_c', ''),
        COALESCE(v_q->>'option_d', ''),
        COALESCE(NULLIF(UPPER(TRIM(v_q->>'correct_answer')), ''), 'A'),
        COALESCE((v_q->>'marks')::NUMERIC, 1),
        COALESCE((v_q->>'penalty')::NUMERIC, 0),
        COALESCE((v_q->>'negative_marks')::NUMERIC, 0),
        COALESCE(NULLIF(TRIM(v_q->>'difficulty'), ''), 'Medium'),
        COALESCE(NULLIF(TRIM(v_q->>'topic'), ''), 'General'),
        COALESCE(NULLIF(TRIM(v_q->>'section'), ''), 'General'),
        COALESCE(NULLIF(LOWER(TRIM(v_q->>'question_type')), ''), 'mcq'),
        COALESCE(v_q->'tags', '[]'::JSONB),
        NULLIF(v_q->>'explanation', ''),
        NULLIF(v_q->>'starter_code', ''),
        COALESCE(v_q->'test_cases', '[]'::JSONB),
        NULLIF(v_q->>'diagram_url', ''),
        COALESCE(v_q->'pinned_options', '[]'::JSONB),
        COALESCE((v_q->>'word_limit_min')::INT, 150),
        COALESCE((v_q->>'word_limit_max')::INT, 250),
        COALESCE((v_q->>'display_order')::INT, v_idx)
      );
      v_inserted := v_inserted + 1;
    END LOOP;

    DELETE FROM public.questions WHERE exam_code = v_exam_code;
    IF p_mirror_questions IS NOT NULL AND jsonb_typeof(p_mirror_questions) = 'array' AND jsonb_array_length(p_mirror_questions) > 0 THEN
      INSERT INTO public.questions (
        id,
        exam_code,
        question,
        question_text,
        options,
        correct_option,
        correct_answer,
        marks,
        penalty,
        negative_marks,
        topic,
        section,
        difficulty,
        question_set,
        set_number,
        type,
        display_order
      )
      SELECT
        COALESCE(NULLIF(m->>'id', '')::UUID, gen_random_uuid()),
        v_exam_code,
        COALESCE(m->>'question', m->>'question_text', ''),
        COALESCE(m->>'question_text', m->>'question', ''),
        COALESCE(m->'options', '[]'::JSONB),
        LOWER(COALESCE(NULLIF(TRIM(m->>'correct_option'), ''), 'a')),
        UPPER(COALESCE(NULLIF(TRIM(m->>'correct_answer'), ''), 'A')),
        COALESCE((m->>'marks')::NUMERIC, 1),
        COALESCE((m->>'penalty')::NUMERIC, 0),
        COALESCE((m->>'negative_marks')::NUMERIC, 0),
        COALESCE(NULLIF(TRIM(m->>'topic'), ''), 'General'),
        COALESCE(NULLIF(TRIM(m->>'section'), ''), 'General'),
        COALESCE(NULLIF(TRIM(m->>'difficulty'), ''), 'Medium'),
        COALESCE(NULLIF(TRIM(m->>'question_set'), ''), 'A'),
        COALESCE((m->>'set_number')::INT, 1),
        COALESCE(NULLIF(LOWER(TRIM(m->>'type')), ''), 'mcq'),
        COALESCE((m->>'display_order')::INT, 1)
      FROM jsonb_array_elements(p_mirror_questions) AS m;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'exam_id', v_exam_id,
    'exam_code', v_exam_code,
    'questions_count', v_inserted
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_exam_with_questions(jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_exam_with_questions(jsonb, jsonb, jsonb) TO service_role;
