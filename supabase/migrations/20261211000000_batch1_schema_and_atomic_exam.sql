-- ==============================================================================
-- LOGICWHILELIRE — BATCH 1 SCHEMA HARDENING & ATOMIC EXAM CREATION
-- Migration: 20261211000000_batch1_schema_and_atomic_exam.sql
-- Description:
--   1. Widens constrained VARCHAR columns (including exam_code, question, options,
--      code/starter_code, explanation, topic, section, subject, branch, exam_name,
--      module_name) to TEXT to prevent "value too long for type character varying".
--   2. Aligns check constraints on questions_ec and questions with app values.
--   3. Adds atomic PL/pgSQL RPC create_exam_with_questions() so exam metadata
--      and questions commit or roll back in a single PostgreSQL transaction.
-- ==============================================================================

-- ─── 1. WIDEN VARCHAR COLUMNS TO TEXT SAFELY ───────────────────────────────────
DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND data_type = 'character varying'
      AND table_name IN (
        'exam_codes',
        'questions_ec',
        'questions',
        'exams',
        'exam_code_attempts',
        'colleges',
        'students',
        'cohorts',
        'sections',
        'batches'
      )
      AND column_name IN (
        'exam_code',
        'college_code',
        'college_name',
        'exam_name',
        'title',
        'subject',
        'branch',
        'city',
        'state',
        'question',
        'question_text',
        'option_a',
        'option_b',
        'option_c',
        'option_d',
        'correct_answer',
        'correct_option',
        'topic',
        'section',
        'module_name',
        'difficulty',
        'question_type',
        'type',
        'explanation',
        'starter_code',
        'hall_ticket_no',
        'hall_ticket',
        'student_name'
      )
  LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE TEXT;', rec.table_name, rec.column_name);
  END LOOP;
END $$;

-- Ensure optional module_name column exists as TEXT if referenced by imports
ALTER TABLE IF EXISTS questions_ec ADD COLUMN IF NOT EXISTS module_name TEXT;
ALTER TABLE IF EXISTS questions ADD COLUMN IF NOT EXISTS module_name TEXT;

-- ─── 2. ALIGN CHECK CONSTRAINTS ON questions_ec & questions ────────────────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions_ec') THEN
    ALTER TABLE questions_ec DROP CONSTRAINT IF EXISTS questions_ec_difficulty_check;
    ALTER TABLE questions_ec ADD CONSTRAINT questions_ec_difficulty_check
      CHECK (difficulty IN ('Easy', 'Medium', 'Hard'));

    ALTER TABLE questions_ec DROP CONSTRAINT IF EXISTS questions_ec_question_type_check;
    ALTER TABLE questions_ec ADD CONSTRAINT questions_ec_question_type_check
      CHECK (question_type IN ('mcq', 'coding', 'code', 'aptitude', 'diagram'));
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions') THEN
    ALTER TABLE questions DROP CONSTRAINT IF EXISTS questions_difficulty_check;
    ALTER TABLE questions ADD CONSTRAINT questions_difficulty_check
      CHECK (difficulty IS NULL OR difficulty IN ('Easy', 'Medium', 'Hard'));
  END IF;
END $$;

-- ─── 3. SINGLE-TRANSACTION ATOMIC EXAM + QUESTIONS RPC ─────────────────────────
CREATE OR REPLACE FUNCTION public.create_exam_with_questions(
  p_exam JSONB,
  p_questions JSONB DEFAULT '[]'::JSONB,
  p_mirror_questions JSONB DEFAULT '[]'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_exam_code TEXT := UPPER(TRIM(p_exam->>'exam_code'));
  v_exam_id BIGINT;
  v_q JSONB;
  v_idx INT := 0;
  v_inserted INT := 0;
  v_targeted_sections TEXT[];
BEGIN
  IF v_exam_code IS NULL OR v_exam_code = '' THEN
    RAISE EXCEPTION 'exam_code is required';
  END IF;

  IF p_exam ? 'section_ids' AND jsonb_typeof(p_exam->'section_ids') = 'array' THEN
    SELECT COALESCE(ARRAY_AGG(val), ARRAY[]::TEXT[])
    INTO v_targeted_sections
    FROM jsonb_array_elements_text(p_exam->'section_ids') AS val;
  ELSE
    v_targeted_sections := ARRAY[]::TEXT[];
  END IF;

  INSERT INTO exam_codes (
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
    updated_at = NOW()
  RETURNING id INTO v_exam_id;

  IF p_questions IS NOT NULL AND jsonb_typeof(p_questions) = 'array' AND jsonb_array_length(p_questions) > 0 THEN
    DELETE FROM questions_ec WHERE exam_code = v_exam_code;

    FOR v_q IN SELECT * FROM jsonb_array_elements(p_questions) LOOP
      v_idx := v_idx + 1;
      INSERT INTO questions_ec (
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
        display_order
      )
      VALUES (
        COALESCE(NULLIF(v_q->>'id', '')::UUID, uuid_generate_v4()),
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
        COALESCE((v_q->>'display_order')::INT, v_idx)
      );
      v_inserted := v_inserted + 1;
    END LOOP;

    -- Keep shared questions table synchronized inside the same transaction
    DELETE FROM questions WHERE exam_code = v_exam_code;
    IF p_mirror_questions IS NOT NULL AND jsonb_typeof(p_mirror_questions) = 'array' AND jsonb_array_length(p_mirror_questions) > 0 THEN
      INSERT INTO questions (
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
        COALESCE(NULLIF(m->>'id', '')::UUID, uuid_generate_v4()),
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
        (m->>'display_order')::INT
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

REVOKE ALL ON FUNCTION public.create_exam_with_questions(JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.create_exam_with_questions(JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_exam_with_questions(JSONB, JSONB, JSONB) TO service_role;
