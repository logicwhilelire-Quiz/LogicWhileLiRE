-- ==============================================================================
-- LOGICWHILELIRE — PREVENT CASCADE DELETIONS (ON DELETE RESTRICT) & ARCHIVE SUPPORT
-- Migration: 20261211000002_restrict_deletes_and_archive.sql
-- Description:
--   1. Adds is_archived / archived_at columns to colleges, exam_codes, and exams
--      so institutions and assessments can be safely archived instead of deleted.
--   2. Replaces ON DELETE CASCADE / SET NULL foreign keys across colleges, exams,
--      exam_codes, questions, questions_ec, attempts, sessions, participants,
--      results, violations, proctor_logs, and student_roster with ON DELETE RESTRICT.
-- ==============================================================================

-- ─── 1. ARCHIVE COLUMNS ────────────────────────────────────────────────────────
ALTER TABLE IF EXISTS colleges
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

ALTER TABLE IF EXISTS exam_codes
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

ALTER TABLE IF EXISTS exams
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

-- ─── 2. REPLACE CASCADE FKs WITH ON DELETE RESTRICT ────────────────────────────
DO $$
DECLARE
  spec RECORD;
  existing_con RECORD;
BEGIN
  FOR spec IN
    SELECT * FROM (VALUES
      ('exam_codes',         'college_id',     'colleges',           'id',        'fk_exam_codes_college_restrict',         FALSE),
      ('exams',              'college_id',     'colleges',           'id',        'fk_exams_college_restrict',              FALSE),
      ('questions_ec',       'exam_code',      'exam_codes',         'exam_code', 'fk_questions_ec_exam_code_restrict',     TRUE),
      ('exam_code_attempts', 'exam_code',      'exam_codes',         'exam_code', 'fk_exam_code_attempts_exam_code_restrict', TRUE),
      ('questions',          'exam_id',        'exams',              'id',        'fk_questions_exam_restrict',             FALSE),
      ('participants',       'exam_id',        'exams',              'id',        'fk_participants_exam_restrict',          FALSE),
      ('exam_sessions',      'exam_id',        'exams',              'id',        'fk_exam_sessions_exam_restrict',         FALSE),
      ('exam_sessions',      'participant_id', 'participants',       'id',        'fk_exam_sessions_participant_restrict',  FALSE),
      ('session_answers',    'session_id',     'exam_sessions',      'id',        'fk_session_answers_session_restrict',    FALSE),
      ('results',            'session_id',     'exam_sessions',      'id',        'fk_results_session_restrict',            FALSE),
      ('results',            'participant_id', 'participants',       'id',        'fk_results_participant_restrict',        FALSE),
      ('proctor_logs',       'session_id',     'exam_sessions',      'id',        'fk_proctor_logs_session_restrict',       FALSE),
      ('proctor_logs',       'attempt_id',     'exam_code_attempts', 'id',        'fk_proctor_logs_attempt_restrict',       FALSE),
      ('proctor_logs',       'participant_id', 'participants',       'id',        'fk_proctor_logs_participant_restrict',   FALSE),
      ('violations',         'session_id',     'exam_sessions',      'id',        'fk_violations_session_restrict',         FALSE),
      ('violations',         'attempt_id',     'exam_code_attempts', 'id',        'fk_violations_attempt_restrict',         FALSE),
      ('violations',         'participant_id', 'participants',       'id',        'fk_violations_participant_restrict',     FALSE),
      ('student_roster',     'section_id',     'sections',           'id',        'fk_student_roster_section_restrict',     FALSE)
    ) AS t(tbl, col, ref_tbl, ref_col, new_name, allow_update_cascade)
  LOOP
    -- Skip safely if either table or column does not exist in this deployment
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = spec.tbl AND column_name = spec.col
    ) OR NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = spec.ref_tbl AND column_name = spec.ref_col
    ) THEN
      CONTINUE;
    END IF;

    -- Drop any existing FK constraints on (tbl, col)
    FOR existing_con IN
      SELECT c.conname
      FROM pg_constraint c
      JOIN pg_class cl ON cl.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = cl.relnamespace
      JOIN pg_attribute a ON a.attrelid = cl.oid AND a.attnum = ANY(c.conkey)
      WHERE n.nspname = 'public'
        AND cl.relname = spec.tbl
        AND c.contype = 'f'
        AND a.attname = spec.col
    LOOP
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I;', spec.tbl, existing_con.conname);
    END LOOP;

    -- Recreate with ON DELETE RESTRICT (NOT VALID skipped so existing clean refs are enforced immediately;
    -- use NOT VALID only if legacy orphan rows exist, then validate best-effort)
    BEGIN
      IF spec.allow_update_cascade THEN
        EXECUTE format(
          'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I(%I) ON UPDATE CASCADE ON DELETE RESTRICT;',
          spec.tbl, spec.new_name, spec.col, spec.ref_tbl, spec.ref_col
        );
      ELSE
        EXECUTE format(
          'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I(%I) ON DELETE RESTRICT;',
          spec.tbl, spec.new_name, spec.col, spec.ref_tbl, spec.ref_col
        );
      END IF;
    EXCEPTION WHEN foreign_key_violation THEN
      -- If legacy orphaned rows exist, attach constraint as NOT VALID so ALL new deletes are still strictly blocked
      IF spec.allow_update_cascade THEN
        EXECUTE format(
          'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I(%I) ON UPDATE CASCADE ON DELETE RESTRICT NOT VALID;',
          spec.tbl, spec.new_name, spec.col, spec.ref_tbl, spec.ref_col
        );
      ELSE
        EXECUTE format(
          'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I(%I) ON DELETE RESTRICT NOT VALID;',
          spec.tbl, spec.new_name, spec.col, spec.ref_tbl, spec.ref_col
        );
      END IF;
    END;
  END LOOP;
END $$;
