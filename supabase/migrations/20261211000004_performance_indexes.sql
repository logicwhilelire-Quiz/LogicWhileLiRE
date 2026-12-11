-- ==============================================================================
-- LOGICWHILELIRE — DATABASE PERFORMANCE INDEXES
-- Migration: 20261211000004_performance_indexes.sql
-- Description:
--   Adds composite, lookup, and sort indexes on hot-path columns across
--   students, student_roster, colleges, exam_codes, questions, questions_ec,
--   exam_code_attempts, results, audit_log, and mail_logs.
-- ==============================================================================

-- Colleges (dropdowns & active/non-archived filtering)
CREATE INDEX IF NOT EXISTS idx_colleges_archived_name
  ON public.colleges (is_archived, college_name);

-- Students & Rosters (admin roster search, section targeting, login lookup)
CREATE INDEX IF NOT EXISTS idx_students_college_section_active
  ON public.students (college_id, section, is_active);

CREATE INDEX IF NOT EXISTS idx_students_hierarchy_refs
  ON public.students (academic_year_id, cohort_id, section_id, batch_id);

CREATE INDEX IF NOT EXISTS idx_students_created_desc
  ON public.students (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_students_lower_hall_ticket
  ON public.students (LOWER(hall_ticket));

CREATE INDEX IF NOT EXISTS idx_students_lower_roll_number
  ON public.students (LOWER(roll_number));

CREATE INDEX IF NOT EXISTS idx_student_roster_hierarchy
  ON public.student_roster (college_id, academic_year_id, cohort_id, section_id, batch_id);

-- Exam Codes (student eligibility filtering & admin exam lists)
CREATE INDEX IF NOT EXISTS idx_exam_codes_college_active_created
  ON public.exam_codes (college_id, is_active, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_exam_codes_branch_yop_active
  ON public.exam_codes (branch, passout_year, is_active);

-- Questions & Questions Bank (exam delivery & bank filtering/sorting)
CREATE INDEX IF NOT EXISTS idx_questions_ec_created_desc
  ON public.questions_ec (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_questions_ec_code_created
  ON public.questions_ec (exam_code, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_questions_ec_topic_diff
  ON public.questions_ec (topic, difficulty);

CREATE INDEX IF NOT EXISTS idx_questions_exam_code_order
  ON public.questions (exam_code, display_order);

-- Live Monitor & Attempts (real-time status polling, lobby stats, student reports)
CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_code_status_upd
  ON public.exam_code_attempts (exam_code, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_ht_submitted
  ON public.exam_code_attempts (hall_ticket_no, submitted_at DESC);

-- Results & Scoreboards (leaderboards, student history, analytics)
CREATE INDEX IF NOT EXISTS idx_results_exam_code_score
  ON public.results (exam_code, score DESC);

CREATE INDEX IF NOT EXISTS idx_results_hall_ticket_created
  ON public.results (hall_ticket_no, created_at DESC);

-- Audit Logs & Mail Logs (admin logs & rate/delivery checks)
CREATE INDEX IF NOT EXISTS idx_audit_log_action_created
  ON public.audit_log (action, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_mail_logs_email_created
  ON public.mail_logs (to_email, created_at DESC);
