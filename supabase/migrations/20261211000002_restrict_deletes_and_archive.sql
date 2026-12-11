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
      ('participants',       'student_id',     'students',           'id',        'fk_participants_student_restrict',       FALSE),
      ('cohorts',            'academic_year_id', 'academic_years',   'id',        'fk_cohorts_academic_year_restrict',      FALSE),
      ('sections',           'cohort_id',      'cohorts',            'id',        'fk_sections_cohort_restrict',            FALSE),
      ('sections',           'academic_year_id', 'academic_years',   'id',        'fk_sections_academic_year_restrict',     FALSE),
      ('batches',            'cohort_id',      'cohorts',            'id',        'fk_batches_cohort_restrict',             FALSE),
      ('batches',            'section_id',     'sections',           'id',        'fk_batches_section_restrict',            FALSE),
      ('student_roster',     'academic_year_id', 'academic_years',   'id',        'fk_student_roster_year_restrict',        FALSE),
      ('student_roster',     'cohort_id',      'cohorts',            'id',        'fk_student_roster_cohort_restrict',      FALSE),
      ('student_roster',     'section_id',     'sections',           'id',        'fk_student_roster_section_restrict',     FALSE),
      ('student_roster',     'batch_id',       'batches',            'id',        'fk_student_roster_batch_restrict',       FALSE),
      ('students',           'academic_year_id', 'academic_years',   'id',        'fk_students_year_restrict',              FALSE),
      ('students',           'cohort_id',      'cohorts',            'id',        'fk_students_cohort_restrict',            FALSE),
      ('students',           'section_id',     'sections',           'id',        'fk_students_section_restrict',           FALSE),
      ('students',           'batch_id',       'batches',            'id',        'fk_students_batch_restrict',             FALSE)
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

-- ─── 3. TRIGGER TO BLOCK DIRECT COLLEGE DELETES WHEN TEXT-TYPED LINKS EXIST ───
-- academic_years, cohorts, sections, batches, students, and student_roster store
-- college_id as TEXT while colleges.id is INT, so native FKs cannot span the type mismatch.
CREATE OR REPLACE FUNCTION public.prevent_college_delete_when_linked()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  tbl_name TEXT;
  old_id_text TEXT := OLD.id::TEXT;
  old_alt_id TEXT := NULLIF(to_jsonb(OLD)->>'college_id', '');
  found_count BIGINT;
BEGIN
  FOREACH tbl_name IN ARRAY ARRAY[
    'students',
    'student_roster',
    'academic_years',
    'cohorts',
    'sections',
    'batches',
    'exam_codes',
    'exams'
  ]
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = tbl_name AND column_name = 'college_id'
    ) THEN
      EXECUTE format(
        'SELECT COUNT(*) FROM public.%I WHERE college_id::TEXT = $1 OR ($2 IS NOT NULL AND college_id::TEXT = $2)',
        tbl_name
      )
      INTO found_count
      USING old_id_text, old_alt_id;

      IF found_count > 0 THEN
        RAISE EXCEPTION 'Cannot delete college % (%): % linked row(s) still exist in %. Archive the college instead.',
          OLD.college_name, old_id_text, found_count, tbl_name
          USING ERRCODE = '23503';
      END IF;
    END IF;
  END LOOP;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_college_delete_when_linked ON public.colleges;
CREATE TRIGGER trg_prevent_college_delete_when_linked
  BEFORE DELETE ON public.colleges
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_college_delete_when_linked();
