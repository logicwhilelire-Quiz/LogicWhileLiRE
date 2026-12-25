-- Additive Performance Indexes for High-Concurrency Assessment Paths (2026-12-25)
-- Safe to run repeatedly (`CREATE INDEX IF NOT EXISTS`).

CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_code_ht
  ON exam_code_attempts (exam_code, hall_ticket_no);

CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_status_created
  ON exam_code_attempts (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_questions_ec_exam_code_order
  ON questions_ec (exam_code, display_order);

CREATE INDEX IF NOT EXISTS idx_students_college_branch_sec_yop
  ON students (college_id, branch_code, section, year_of_passing);

CREATE INDEX IF NOT EXISTS idx_audit_log_created_action
  ON audit_log (created_at DESC, action);
