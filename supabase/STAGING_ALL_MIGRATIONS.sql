-- ============================================================================
-- LogicWhile LiRE — Combined Staging Migrations Bundle (24 files)
-- Run ONCE in STAGING Supabase SQL Editor (nfgwnxvrtgjvraxaveln.supabase.co)
-- NEVER run blindly against production without a full backup first.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- [1/24] 20261003000000_core_schema.sql
-- ----------------------------------------------------------------------------
-- ==============================================================================
-- LOGICWHILELIRE — CORE DATABASE SCHEMA (PRODUCTION SUPABASE / POSTGRESQL 15+)
-- Migration: 20261003000000_core_schema.sql
-- Description: Core tables, enums, triggers, and relational schemas.
-- ==============================================================================

-- ─── 0. EXTENSIONS ────────────────────────────────────────────────────────────
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ─── 1. CUSTOM ENUMS & TYPES ──────────────────────────────────────────────────
DO $$ BEGIN
  CREATE TYPE session_status AS ENUM ('not_started', 'in_progress', 'terminated', 'submitted');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE violation_type AS ENUM (
    'tab_switch',
    'window_blur',
    'fullscreen_exit',
    'devtools',
    'copy_paste',
    'multiple_faces',
    'no_face'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE staff_role AS ENUM (
    'super_admin',
    'faculty',
    'inspector',
    'college_admin',
    'exam_coordinator',
    'proctor'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ─── 2. TABLE: colleges ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS colleges (
  id                  SERIAL PRIMARY KEY,
  college_id          TEXT,
  college_name        VARCHAR(150) NOT NULL,
  college_code        VARCHAR(20) UNIQUE NOT NULL,
  city                VARCHAR(100),
  state               VARCHAR(100) DEFAULT 'Telangana',
  contact_email       TEXT,
  contact_phone       TEXT,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 3. TABLE: staff (Super Admins, Inspectors, Faculty) ──────────────────────
CREATE TABLE IF NOT EXISTS staff (
  id                      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name                    TEXT NOT NULL,
  email                   TEXT UNIQUE NOT NULL,
  password_hash           TEXT NOT NULL,
  role                    TEXT NOT NULL DEFAULT 'faculty' CHECK (role IN ('super_admin', 'inspector', 'faculty', 'college_admin', 'exam_coordinator', 'proctor')),
  college_id              INT REFERENCES colleges(id) ON DELETE SET NULL,
  failed_attempts         INTEGER NOT NULL DEFAULT 0,
  locked_until            TIMESTAMPTZ,
  reset_token_hash        TEXT,
  reset_token_expires     TIMESTAMPTZ,
  is_active               BOOLEAN NOT NULL DEFAULT TRUE,
  is_2fa_enabled          BOOLEAN NOT NULL DEFAULT FALSE,
  totp_secret             TEXT,
  two_factor_secret       TEXT,
  two_factor_backup_codes JSONB DEFAULT '[]'::jsonb,
  created_by              UUID REFERENCES staff(id) ON DELETE SET NULL,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 4. TABLE: students (Enrolled Student Directory) ──────────────────────────
CREATE TABLE IF NOT EXISTS students (
  id                      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  first_name              TEXT,
  last_name               TEXT,
  name                    TEXT NOT NULL,
  email                   TEXT UNIQUE NOT NULL,
  college_id              TEXT NOT NULL,
  college_name            TEXT,
  year_of_passing         INTEGER,
  roll_number             TEXT NOT NULL,
  hall_ticket             TEXT,
  branch_code             TEXT,
  section                 TEXT,
  section_id              TEXT,
  cohort_id               TEXT,
  academic_year_id        TEXT,
  batch_id                TEXT,
  batch                   TEXT,
  contact_number          TEXT,
  mobile                  TEXT,
  password_hash           TEXT NOT NULL,
  temp_password           TEXT,
  failed_attempts         INTEGER NOT NULL DEFAULT 0,
  locked_until            TIMESTAMPTZ,
  reset_token_hash        TEXT,
  reset_token_expires     TIMESTAMPTZ,
  is_active               BOOLEAN NOT NULL DEFAULT TRUE,
  is_verified             BOOLEAN NOT NULL DEFAULT FALSE,
  verification_otp        TEXT,
  verification_token      TEXT,
  verification_expires_at TIMESTAMPTZ,
  must_change_password    BOOLEAN NOT NULL DEFAULT FALSE,
  active_session_id       TEXT,
  is_2fa_enabled          BOOLEAN NOT NULL DEFAULT FALSE,
  two_factor_secret       TEXT,
  two_factor_backup_codes JSONB DEFAULT '[]'::jsonb,
  totp_secret             TEXT,
  is_blocked              BOOLEAN NOT NULL DEFAULT FALSE,
  block_reason            TEXT,
  allowed_attempts        INTEGER NOT NULL DEFAULT 1,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_student_college_roll UNIQUE (college_id, roll_number)
);

-- ─── 5. TABLE: platform_settings (Global Engine Configuration) ────────────────
CREATE TABLE IF NOT EXISTS platform_settings (
  id                    UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  platform_name         TEXT NOT NULL DEFAULT 'LogicWhileLiRE',
  tagline               TEXT NOT NULL DEFAULT 'Logic. While. LiRE.',
  college_name          TEXT NOT NULL DEFAULT 'Aerospace & Software Excellence Partner',
  logo_url              TEXT DEFAULT '/brand/logicwhilelire-logo-full.svg',
  primary_color         TEXT NOT NULL DEFAULT '#2B7FFF',
  secondary_color       TEXT NOT NULL DEFAULT '#050814',
  maintenance_mode      BOOLEAN NOT NULL DEFAULT FALSE,
  maintenance_message   TEXT DEFAULT 'Platform is undergoing scheduled administrative maintenance.',
  allowed_languages     TEXT[] NOT NULL DEFAULT ARRAY['python', 'javascript', 'cpp', 'java', 'go'],
  execution_timeout_ms  INTEGER NOT NULL DEFAULT 5000,
  memory_limit_mb       INTEGER NOT NULL DEFAULT 256,
  enable_plagiarism_chk BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 6. TABLE: exams (Traditional & Custom Examinations) ──────────────────────
CREATE TABLE IF NOT EXISTS exams (
  id                    UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  title                 TEXT NOT NULL,
  exam_code             TEXT UNIQUE,
  description           TEXT,
  duration_minutes      INTEGER NOT NULL CHECK (duration_minutes > 0),
  passing_percentage    NUMERIC NOT NULL DEFAULT 40,
  start_time            TIMESTAMPTZ,
  end_time              TIMESTAMPTZ,
  admin_email           TEXT,
  is_leaderboard_public BOOLEAN NOT NULL DEFAULT TRUE,
  is_active             BOOLEAN NOT NULL DEFAULT FALSE,
  is_launched           BOOLEAN NOT NULL DEFAULT FALSE,
  results_published     BOOLEAN NOT NULL DEFAULT FALSE,
  proctoring_enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  leaderboard_enabled   BOOLEAN NOT NULL DEFAULT TRUE,
  negative_marking      NUMERIC NOT NULL DEFAULT 0,
  shuffle_questions     BOOLEAN NOT NULL DEFAULT TRUE,
  fullscreen_lock       BOOLEAN NOT NULL DEFAULT TRUE,
  tab_switch_detection  BOOLEAN NOT NULL DEFAULT TRUE,
  college_id            INT REFERENCES colleges(id) ON DELETE SET NULL,
  created_by_staff_id   UUID REFERENCES staff(id) ON DELETE SET NULL,
  total_score           NUMERIC NOT NULL DEFAULT 100,
  session_id            TEXT,
  participant_id        TEXT,
  normalized_score      NUMERIC,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 7. TABLE: questions (Traditional Exam Bank) ──────────────────────────────
CREATE TABLE IF NOT EXISTS questions (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  exam_id           UUID REFERENCES exams(id) ON DELETE CASCADE,
  exam_code         TEXT,
  question          TEXT,
  question_text     TEXT,
  options           JSONB NOT NULL DEFAULT '{"a":"","b":"","c":"","d":""}',
  correct_option    TEXT,
  correct_answer    TEXT,
  marks             NUMERIC NOT NULL DEFAULT 1 CHECK (marks > 0),
  penalty           NUMERIC NOT NULL DEFAULT 0,
  negative_marks    NUMERIC NOT NULL DEFAULT 0,
  topic             TEXT NOT NULL DEFAULT 'General',
  section           TEXT NOT NULL DEFAULT 'General',
  difficulty        TEXT NOT NULL DEFAULT 'Medium' CHECK (difficulty IN ('Easy', 'Medium', 'Hard')),
  question_set      TEXT NOT NULL DEFAULT 'A',
  set_number        INTEGER NOT NULL DEFAULT 1,
  display_order     INTEGER,
  time_limit        INTEGER,
  type              TEXT DEFAULT 'mcq',
  explanation       TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 8. TABLE: participants (Exam Registrations & Hall Tickets) ───────────────
CREATE TABLE IF NOT EXISTS participants (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  participant_id    TEXT,
  exam_id           UUID REFERENCES exams(id) ON DELETE CASCADE,
  student_id        UUID REFERENCES students(id) ON DELETE SET NULL,
  name              TEXT NOT NULL,
  student_name      TEXT,
  hall_ticket       TEXT NOT NULL,
  mobile            TEXT,
  contact_number    TEXT,
  email             TEXT NOT NULL,
  branch            TEXT,
  branch_code       TEXT,
  section           TEXT,
  year_of_passing   INTEGER,
  is_blocked        BOOLEAN NOT NULL DEFAULT FALSE,
  extra_time_mins   INTEGER NOT NULL DEFAULT 0,
  enrolled_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  registered_at     TIMESTAMPTZ DEFAULT NOW(),
  timestamp         TIMESTAMPTZ DEFAULT NOW(),
  status            TEXT DEFAULT 'registered',
  otp_hash          TEXT,
  otp_expires_at    TIMESTAMPTZ,
  otp_verified      BOOLEAN NOT NULL DEFAULT FALSE,
  session_id        TEXT,
  question_id       TEXT,
  chosen_option     TEXT,
  answer_latency_ms INTEGER,
  total_score       NUMERIC DEFAULT 0,
  max_score         NUMERIC DEFAULT 0,
  time_taken_seconds INTEGER DEFAULT 0,
  ip_address        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 9. TABLE: exam_sessions (Active Exam Sessions) ───────────────────────────
CREATE TABLE IF NOT EXISTS exam_sessions (
  id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  session_id          TEXT,
  participant_id      UUID REFERENCES participants(id) ON DELETE CASCADE,
  exam_id             UUID REFERENCES exams(id) ON DELETE CASCADE,
  exam_code           TEXT,
  name                TEXT,
  student_name        TEXT,
  hall_ticket         TEXT,
  email               TEXT,
  token_hash          TEXT,
  session_token       TEXT,
  started_at          TIMESTAMPTZ,
  start_time          TIMESTAMPTZ DEFAULT NOW(),
  submitted_at        TIMESTAMPTZ,
  end_time            TIMESTAMPTZ,
  status              session_status NOT NULL DEFAULT 'not_started',
  termination_reason  TEXT,
  extended_minutes    INTEGER NOT NULL DEFAULT 0,
  question_order      JSONB,
  question_set        TEXT NOT NULL DEFAULT 'A',
  set_number          INTEGER NOT NULL DEFAULT 1,
  violation_count     INTEGER NOT NULL DEFAULT 0,
  ip_address          TEXT,
  browser_fingerprint TEXT,
  fingerprint         TEXT,
  suspicious_flags    JSONB DEFAULT '[]',
  score               NUMERIC DEFAULT 0,
  max_score           NUMERIC DEFAULT 0,
  percentage          NUMERIC DEFAULT 0,
  answers             JSONB DEFAULT '{}',
  code_answers        JSONB DEFAULT '{}',
  time_remaining_seconds INTEGER,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 10. TABLE: session_answers (Per-Question Answer Tracking) ────────────────
CREATE TABLE IF NOT EXISTS session_answers (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  session_id        UUID NOT NULL REFERENCES exam_sessions(id) ON DELETE CASCADE,
  question_id       UUID NOT NULL,
  chosen_option     TEXT NOT NULL,
  selected_option   TEXT,
  is_correct        BOOLEAN DEFAULT FALSE,
  marks_awarded     NUMERIC DEFAULT 0,
  answered_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  answer_latency_ms INTEGER,
  CONSTRAINT uq_session_question UNIQUE (session_id, question_id)
);

-- ─── 11. TABLE: results (Graded Institutional Performance Records) ───────────
CREATE TABLE IF NOT EXISTS results (
  id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  session_id          UUID REFERENCES exam_sessions(id) ON DELETE CASCADE,
  attempt_id          UUID,
  participant_id      UUID REFERENCES participants(id) ON DELETE CASCADE,
  exam_id             TEXT,
  exam_code           TEXT,
  student_id          TEXT,
  student_name        TEXT,
  name                TEXT,
  hall_ticket         TEXT,
  hall_ticket_no      TEXT,
  email               TEXT,
  mobile              TEXT,
  total_score         NUMERIC NOT NULL DEFAULT 0,
  score               NUMERIC NOT NULL DEFAULT 0,
  score_override      NUMERIC,
  grace_marks         NUMERIC NOT NULL DEFAULT 0,
  override_reason     TEXT,
  max_score           NUMERIC NOT NULL DEFAULT 0,
  percentage          NUMERIC NOT NULL DEFAULT 0,
  grade               TEXT,
  normalized_score    NUMERIC NOT NULL DEFAULT 0,
  correct_count       INTEGER NOT NULL DEFAULT 0,
  wrong_count         INTEGER NOT NULL DEFAULT 0,
  total_questions     INTEGER NOT NULL DEFAULT 0,
  time_taken_seconds  INTEGER NOT NULL DEFAULT 0,
  topic_breakdown     JSONB DEFAULT '{}',
  breakdown           JSONB DEFAULT '{}',
  answers             JSONB DEFAULT '{}',
  status              TEXT DEFAULT 'completed',
  is_published        BOOLEAN NOT NULL DEFAULT FALSE,
  graded_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 12. TABLE: exam_codes (Fast Portal Access Master Codes) ──────────────────
CREATE TABLE IF NOT EXISTS exam_codes (
  id                  SERIAL PRIMARY KEY,
  exam_code           VARCHAR(30) UNIQUE NOT NULL,
  college_id          INT REFERENCES colleges(id) ON DELETE CASCADE,
  college_code        VARCHAR(20),
  college             TEXT,
  exam_name           VARCHAR(150) NOT NULL,
  subject             VARCHAR(100),
  total_questions     INT NOT NULL DEFAULT 30,
  duration_minutes    INT NOT NULL DEFAULT 60,
  passing_percentage  NUMERIC NOT NULL DEFAULT 40,
  start_time          TIMESTAMPTZ NOT NULL,
  end_time            TIMESTAMPTZ NOT NULL,
  is_launched         BOOLEAN NOT NULL DEFAULT FALSE,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  results_published   BOOLEAN NOT NULL DEFAULT FALSE,
  proctoring_enabled  BOOLEAN NOT NULL DEFAULT TRUE,
  negative_marking    NUMERIC NOT NULL DEFAULT 0,
  total_marks         NUMERIC NOT NULL DEFAULT 100,
  score               NUMERIC NOT NULL DEFAULT 0,
  max_participants    INT NOT NULL DEFAULT 1000,
  max_violations      INT NOT NULL DEFAULT 5,
  auto_terminate      BOOLEAN NOT NULL DEFAULT TRUE,
  grace_period_seconds INT NOT NULL DEFAULT 60,
  allowed_languages   TEXT[] NOT NULL DEFAULT ARRAY['python', 'javascript', 'cpp', 'java'],
  created_by_staff_id UUID REFERENCES staff(id) ON DELETE SET NULL,
  created_by          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 13. TABLE: questions_ec (Questions Linked to Exam Codes) ─────────────────
CREATE TABLE IF NOT EXISTS questions_ec (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  exam_code       VARCHAR(30) NOT NULL REFERENCES exam_codes(exam_code) ON DELETE CASCADE,
  question        TEXT,
  question_text   TEXT,
  options         JSONB,
  option_a        TEXT NOT NULL,
  option_b        TEXT NOT NULL,
  option_c        TEXT NOT NULL,
  option_d        TEXT NOT NULL,
  correct_answer  TEXT NOT NULL,
  marks           NUMERIC NOT NULL DEFAULT 1,
  penalty         NUMERIC NOT NULL DEFAULT 0,
  negative_marks  NUMERIC NOT NULL DEFAULT 0,
  difficulty      TEXT DEFAULT 'Medium' CHECK (difficulty IN ('Easy', 'Medium', 'Hard')),
  topic           TEXT NOT NULL DEFAULT 'General',
  section         TEXT DEFAULT 'General',
  tags            JSONB DEFAULT '[]',
  display_order   INTEGER,
  order_index     INTEGER,
  explanation     TEXT,
  question_type   VARCHAR(20) NOT NULL DEFAULT 'mcq' CHECK (question_type IN ('mcq', 'coding')),
  starter_code    TEXT,
  test_cases      JSONB DEFAULT '[]',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 14. TABLE: exam_code_attempts (Candidate Live Attempts) ──────────────────
CREATE TABLE IF NOT EXISTS exam_code_attempts (
  id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  hall_ticket_no      TEXT NOT NULL,
  hall_ticket         TEXT,
  exam_code           VARCHAR(30) NOT NULL REFERENCES exam_codes(exam_code) ON DELETE CASCADE,
  student_name        TEXT,
  student_id          TEXT,
  college_name        TEXT,
  branch              TEXT,
  section             TEXT,
  year_of_passing     INTEGER,
  start_time          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  end_time            TIMESTAMPTZ,
  submitted_at        TIMESTAMPTZ,
  score               NUMERIC DEFAULT 0,
  score_override      NUMERIC,
  grace_marks         NUMERIC DEFAULT 0,
  override_reason     TEXT,
  max_score           NUMERIC DEFAULT 0,
  correct_count       INT DEFAULT 0,
  wrong_count         INT DEFAULT 0,
  status              TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed', 'terminated_cheating', 'auto_submitted_expired', 'submitted')),
  violation_count     INT NOT NULL DEFAULT 0,
  answers             JSONB DEFAULT '{}',
  code_answers        JSONB DEFAULT '{}',
  partial_answers     JSONB DEFAULT '{}',
  last_question_index INTEGER DEFAULT 0,
  time_taken_seconds  INT DEFAULT 0,
  topic_breakdown     JSONB DEFAULT '{}',
  session_token       TEXT,
  violation_timeline  JSONB DEFAULT '[]',
  violations          JSONB DEFAULT '[]',
  screen_thumbnails   JSONB DEFAULT '[]',
  ip_address          TEXT,
  client_fingerprint  TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_hall_ticket_exam_code UNIQUE (hall_ticket_no, exam_code)
);

-- ─── 15. TABLE: violations (Live Proctoring Infractions) ──────────────────────
CREATE TABLE IF NOT EXISTS violations (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  session_id      UUID REFERENCES exam_sessions(id) ON DELETE CASCADE,
  attempt_id      UUID REFERENCES exam_code_attempts(id) ON DELETE CASCADE,
  participant_id  UUID REFERENCES participants(id) ON DELETE CASCADE,
  participant     TEXT,
  hall_ticket     TEXT,
  exam_id         TEXT,
  exam_code       TEXT,
  type            TEXT,
  violation_type  TEXT,
  violation_count INTEGER DEFAULT 1,
  details         JSONB DEFAULT '{}'::jsonb,
  notes           TEXT,
  timestamp       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 16. TABLE: suspicious_activity (Proctoring & Conflict Tracking) ──────────
CREATE TABLE IF NOT EXISTS suspicious_activity (
  id                      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  exam_id                 TEXT,
  session_id              UUID REFERENCES exam_sessions(id) ON DELETE CASCADE,
  attempt_id              UUID REFERENCES exam_code_attempts(id) ON DELETE CASCADE,
  participant_id          UUID REFERENCES participants(id) ON DELETE CASCADE,
  hall_ticket             TEXT NOT NULL,
  conflict_session_id     UUID REFERENCES exam_sessions(id) ON DELETE SET NULL,
  conflict_participant_id UUID REFERENCES participants(id) ON DELETE SET NULL,
  conflict_hall_ticket    TEXT,
  activity_type           TEXT NOT NULL DEFAULT 'duplicate_fingerprint',
  fingerprint             TEXT,
  details                 JSONB,
  severity                TEXT DEFAULT 'medium',
  status                  TEXT NOT NULL DEFAULT 'pending_review',
  reviewed_by             TEXT,
  reviewed_at             TIMESTAMPTZ,
  detected_at             TIMESTAMPTZ DEFAULT NOW(),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 17. TABLE: proctor_logs (Inspector Telemetry & Event Stream) ─────────────
CREATE TABLE IF NOT EXISTS proctor_logs (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  candidate_id  TEXT,
  exam_id       TEXT,
  event_type    TEXT NOT NULL,
  metadata      JSONB DEFAULT '{}',
  created_at    TIMESTAMPTZ DEFAULT NOW()
);

-- ─── 18. TABLE: deliverable_failures (Email Queue Dead-Letter Store) ──────────
CREATE TABLE IF NOT EXISTS deliverable_failures (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  to_email        TEXT NOT NULL,
  recipient_email TEXT,
  email_type      TEXT NOT NULL,
  exam_id         TEXT,
  session_id      TEXT,
  participant_id  TEXT,
  subject         TEXT NOT NULL,
  error_message   TEXT NOT NULL,
  attempt_count   INTEGER NOT NULL DEFAULT 1,
  payload         JSONB DEFAULT '{}'::jsonb,
  metadata        JSONB DEFAULT '{}'::jsonb,
  status          TEXT NOT NULL DEFAULT 'failed',
  failed_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 19. TABLE: audit_log (Comprehensive Append-Only Security Trail) ──────────
CREATE TABLE IF NOT EXISTS audit_log (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  actor_id          TEXT,
  actor_email       TEXT,
  actor_role        TEXT,
  admin_id          TEXT,
  admin_name        TEXT,
  action            TEXT NOT NULL,
  resource_type     TEXT,
  resource_id       TEXT,
  target_table      TEXT,
  target_id         TEXT,
  before_state      JSONB,
  payload           JSONB,
  details           JSONB DEFAULT '{}'::jsonb,
  ip_address        TEXT,
  user_agent        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 20. TABLE: leaderboard (Cached Cross-College Standing Ranks) ──────────────
CREATE TABLE IF NOT EXISTS leaderboard (
  id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  exam_id             TEXT NOT NULL,
  exam_code           TEXT,
  rank                INTEGER,
  candidate_id        TEXT,
  hall_ticket         TEXT,
  student_name        TEXT,
  name                TEXT,
  score               NUMERIC NOT NULL DEFAULT 0,
  percentage          NUMERIC NOT NULL DEFAULT 0,
  time_taken_seconds  INTEGER NOT NULL DEFAULT 0,
  violations_count    INTEGER NOT NULL DEFAULT 0,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_leaderboard_exam_candidate UNIQUE (exam_id, candidate_id)
);

-- ─── 21. PERFORMANCE & HOT-PATH INDEXES ───────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_colleges_code ON colleges(college_code);
CREATE INDEX IF NOT EXISTS idx_colleges_active ON colleges(is_active);

CREATE INDEX IF NOT EXISTS idx_staff_email ON staff(email);
CREATE INDEX IF NOT EXISTS idx_staff_role ON staff(role);
CREATE INDEX IF NOT EXISTS idx_staff_college ON staff(college_id);

CREATE INDEX IF NOT EXISTS idx_students_college_roll ON students(college_id, roll_number);
CREATE INDEX IF NOT EXISTS idx_students_email ON students(email);
CREATE INDEX IF NOT EXISTS idx_students_hall_ticket ON students(hall_ticket);
CREATE INDEX IF NOT EXISTS idx_students_active ON students(is_active);

CREATE INDEX IF NOT EXISTS idx_exams_active ON exams(is_active, start_time, end_time);
CREATE INDEX IF NOT EXISTS idx_exams_code ON exams(exam_code);

CREATE INDEX IF NOT EXISTS idx_participants_exam_hall ON participants(exam_id, hall_ticket);
CREATE INDEX IF NOT EXISTS idx_participants_student ON participants(student_id);

CREATE INDEX IF NOT EXISTS idx_exam_sessions_part ON exam_sessions(participant_id);
CREATE INDEX IF NOT EXISTS idx_exam_sessions_exam ON exam_sessions(exam_id);
CREATE INDEX IF NOT EXISTS idx_exam_sessions_status ON exam_sessions(status);

CREATE INDEX IF NOT EXISTS idx_session_answers_session ON session_answers(session_id);
CREATE INDEX IF NOT EXISTS idx_questions_exam ON questions(exam_id);

CREATE INDEX IF NOT EXISTS idx_results_part ON results(participant_id);

CREATE INDEX IF NOT EXISTS idx_exam_codes_code ON exam_codes(exam_code);
CREATE INDEX IF NOT EXISTS idx_exam_codes_college ON exam_codes(college_id);
CREATE INDEX IF NOT EXISTS idx_exam_codes_active ON exam_codes(is_active, start_time, end_time);

CREATE INDEX IF NOT EXISTS idx_questions_ec_code ON questions_ec(exam_code);
CREATE INDEX IF NOT EXISTS idx_questions_ec_order ON questions_ec(exam_code, display_order);

CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_hall ON exam_code_attempts(hall_ticket_no, exam_code);
CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_exam ON exam_code_attempts(exam_code);
CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_status ON exam_code_attempts(status);
CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_token ON exam_code_attempts(session_token);
CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_submitted ON exam_code_attempts(end_time);

CREATE INDEX IF NOT EXISTS idx_audit_log_target ON audit_log(target_table, target_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC);



-- ----------------------------------------------------------------------------
-- [2/24] 20261004000000_hierarchy_roster_email_queue.sql
-- ----------------------------------------------------------------------------
-- ==============================================================================
-- LOGICWHILELIRE — HIERARCHY, ROSTERS & PERSISTED EMAIL QUEUE
-- Migration: 20261004000000_hierarchy_roster_email_queue.sql
-- Description: Institutional Hierarchy, Roster Imports, Email Queue & Views.
-- ==============================================================================

-- ─── 1. TABLE: academic_years ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS academic_years (
  id              TEXT PRIMARY KEY,
  college_id      TEXT NOT NULL,
  year            TEXT NOT NULL,
  yop             INTEGER,
  start_date      DATE,
  end_date        DATE,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 2. TABLE: cohorts (Year of Passing Cohorts) ──────────────────────────────
CREATE TABLE IF NOT EXISTS cohorts (
  id                  TEXT PRIMARY KEY,
  college_id          TEXT NOT NULL,
  academic_year_id    TEXT REFERENCES academic_years(id) ON DELETE SET NULL,
  name                TEXT NOT NULL,
  year_of_passing     INTEGER NOT NULL,
  yop                 INTEGER,
  degree              TEXT DEFAULT 'B.Tech',
  branch              TEXT DEFAULT 'CSE',
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 3. TABLE: sections ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS sections (
  id                  TEXT PRIMARY KEY,
  college_id          TEXT NOT NULL,
  cohort_id           TEXT REFERENCES cohorts(id) ON DELETE SET NULL,
  academic_year_id    TEXT REFERENCES academic_years(id) ON DELETE SET NULL,
  name                TEXT NOT NULL,
  section_name        TEXT,
  room_number         TEXT,
  capacity            INTEGER DEFAULT 60,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 4. TABLE: batches (Lab / Practical Cohort Batches) ───────────────────────
CREATE TABLE IF NOT EXISTS batches (
  id                  TEXT PRIMARY KEY,
  college_id          TEXT NOT NULL,
  cohort_id           TEXT REFERENCES cohorts(id) ON DELETE SET NULL,
  section_id          TEXT REFERENCES sections(id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  batch_name          TEXT,
  batch_code          TEXT,
  max_capacity        INTEGER DEFAULT 30,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 5. TABLE: student_roster (Admin Uploaded Roster Records) ─────────────────
CREATE TABLE IF NOT EXISTS student_roster (
  id                  UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  college_id          TEXT NOT NULL,
  roll_number         TEXT NOT NULL,
  name                TEXT NOT NULL,
  email               TEXT,
  phone               TEXT,
  section             TEXT,
  section_id          TEXT,
  cohort_id           TEXT,
  academic_year_id    TEXT,
  batch_id            TEXT,
  batch               TEXT,
  imported_by         TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_roster_college_roll UNIQUE (college_id, roll_number)
);

-- ─── 6. TABLE: email_queue (Durable Email Persistence Across Reboots) ─────────
CREATE TABLE IF NOT EXISTS email_queue (
  id                  TEXT PRIMARY KEY,
  type                TEXT NOT NULL,
  payload             JSONB NOT NULL,
  attempts            INTEGER NOT NULL DEFAULT 0,
  max_attempts        INTEGER NOT NULL DEFAULT 3,
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  error               TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 7. COMPATIBILITY VIEWS (security_invoker = true) ──────────────────────────
CREATE OR REPLACE VIEW candidates WITH (security_invoker = true) AS SELECT * FROM participants;
CREATE OR REPLACE VIEW sessions WITH (security_invoker = true) AS SELECT * FROM exam_sessions;
CREATE OR REPLACE VIEW audit_logs WITH (security_invoker = true) AS SELECT * FROM audit_log;

-- ─── 8. PERFORMANCE INDEXES ───────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_academic_years_college ON academic_years(college_id);
CREATE INDEX IF NOT EXISTS idx_cohorts_college ON cohorts(college_id);
CREATE INDEX IF NOT EXISTS idx_cohorts_ay ON cohorts(academic_year_id);
CREATE INDEX IF NOT EXISTS idx_sections_college ON sections(college_id);
CREATE INDEX IF NOT EXISTS idx_sections_cohort ON sections(cohort_id);
CREATE INDEX IF NOT EXISTS idx_batches_section ON batches(section_id);
CREATE INDEX IF NOT EXISTS idx_batches_college ON batches(college_id);
CREATE INDEX IF NOT EXISTS idx_roster_college_roll ON student_roster(college_id, roll_number);
CREATE INDEX IF NOT EXISTS idx_email_queue_status_created ON email_queue(status, created_at);
CREATE INDEX IF NOT EXISTS idx_students_college_roll ON students(college_id, roll_number);
CREATE INDEX IF NOT EXISTS idx_staff_email ON staff(email);
CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_lookup ON exam_code_attempts(exam_code, hall_ticket_no);
CREATE INDEX IF NOT EXISTS idx_results_attempt ON results(attempt_id);
CREATE INDEX IF NOT EXISTS idx_results_exam ON results(exam_id);


-- ----------------------------------------------------------------------------
-- [3/24] 20261004000001_enable_rls_and_policies.sql
-- ----------------------------------------------------------------------------
-- ==============================================================================
-- LOGICWHILELIRE — ROW LEVEL SECURITY (RLS) POLICIES & SCHEMA HARDENING
-- Migration: 20261004000001_enable_rls_and_policies.sql
-- Description:
--   1. Enables deny-by-default RLS across all 25 public tables.
--   2. Enforces security_invoker = true on all compatibility views.
--   3. REVOKES ALL permissions on all tables, views, and sequences from anon and authenticated.
--   4. Grants exclusive access to service_role (Node.js API backend).
-- ==============================================================================

-- ─── 1. ENABLE ROW LEVEL SECURITY ACROSS ALL TABLES ────────────────────────────
ALTER TABLE IF EXISTS academic_years ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS cohorts ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS colleges ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS deliverable_failures ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS email_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS exam_code_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS exam_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS exam_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS leaderboard ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS proctor_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS questions_ec ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS results ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS session_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS student_roster ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS students ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS suspicious_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS violations ENABLE ROW LEVEL SECURITY;

-- ─── 2. ENFORCE security_invoker = true ON COMPATIBILITY VIEWS ─────────────────
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_views WHERE schemaname = 'public' AND viewname = 'candidates') THEN
    ALTER VIEW candidates SET (security_invoker = true);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_views WHERE schemaname = 'public' AND viewname = 'sessions') THEN
    ALTER VIEW sessions SET (security_invoker = true);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_views WHERE schemaname = 'public' AND viewname = 'audit_logs') THEN
    ALTER VIEW audit_logs SET (security_invoker = true);
  END IF;
END $$;

-- ─── 3. DROP RESIDUAL PUBLIC POLICIES FOR ANON & AUTHENTICATED ─────────────────
DROP POLICY IF EXISTS "public_read_active_colleges" ON colleges;
DROP POLICY IF EXISTS "public_read_active_exam_codes" ON exam_codes;
DROP POLICY IF EXISTS "public_read_active_sections" ON sections;
DROP POLICY IF EXISTS "public_read_active_cohorts" ON cohorts;
DROP POLICY IF EXISTS "public_read_active_academic_years" ON academic_years;

-- ─── 4. REVOKE ALL FROM anon & authenticated (TABLES, VIEWS, SEQUENCES) ─────────
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL ROUTINES IN SCHEMA public FROM anon, authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ROUTINES FROM anon, authenticated;

-- ─── 5. GRANT EXCLUSIVE ACCESS TO service_role ─────────────────────────────────
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL ROUTINES IN SCHEMA public TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON ROUTINES TO service_role;

-- ─── 6. SERVICE ROLE FULL-ACCESS POLICIES FOR ALL 25 TABLES ────────────────────
DO $$
DECLARE
  tbl text;
  tables text[] := ARRAY[
    'academic_years',
    'audit_log',
    'batches',
    'cohorts',
    'colleges',
    'deliverable_failures',
    'email_queue',
    'exam_code_attempts',
    'exam_codes',
    'exam_sessions',
    'exams',
    'leaderboard',
    'participants',
    'platform_settings',
    'proctor_logs',
    'questions',
    'questions_ec',
    'results',
    'sections',
    'session_answers',
    'staff',
    'student_roster',
    'students',
    'suspicious_activity',
    'violations'
  ];
BEGIN
  FOREACH tbl IN ARRAY tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS "service_role_full_access" ON %I;', tbl);
    EXECUTE format('
      CREATE POLICY "service_role_full_access"
        ON %I
        FOR ALL
        TO service_role
        USING (true)
        WITH CHECK (true);
    ', tbl);
  END LOOP;
END $$;


-- ----------------------------------------------------------------------------
-- [4/24] 20261011000000_mail_logs.sql
-- ----------------------------------------------------------------------------
-- ==============================================================================
-- LOGICWHILELIRE — ROLE-BASED EMAIL LOGS (RESEND DISPATCH TRACKING)
-- Migration: 20261011000000_mail_logs.sql
-- Description: Audit and operational tracking for all outbound emails.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS mail_logs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  to_email        TEXT NOT NULL,
  template        TEXT NOT NULL,
  subject         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'delivered', 'failed', 'resending')),
  resend_id       TEXT,
  error_message   TEXT,
  metadata        JSONB DEFAULT '{}'::jsonb,
  html_content    TEXT,
  sent_by         TEXT DEFAULT 'system',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mail_logs_to_email ON mail_logs(to_email);
CREATE INDEX IF NOT EXISTS idx_mail_logs_template ON mail_logs(template);
CREATE INDEX IF NOT EXISTS idx_mail_logs_status ON mail_logs(status);
CREATE INDEX IF NOT EXISTS idx_mail_logs_created_at ON mail_logs(created_at DESC);

-- Enable RLS
ALTER TABLE mail_logs ENABLE ROW LEVEL SECURITY;

-- Allow service_role full access
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'mail_logs' AND policyname = 'Service role full access on mail_logs'
  ) THEN
    CREATE POLICY "Service role full access on mail_logs"
      ON mail_logs
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- Ensure must_change_password column exists on staff
ALTER TABLE staff ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT FALSE;


-- ----------------------------------------------------------------------------
-- [5/24] 20261011000001_staff_login_linking.sql
-- ----------------------------------------------------------------------------
-- ─────────────────────────────────────────────────────────────────────────────
-- Migration: 20261011000001_staff_login_linking.sql
-- Adds username, phone, and must_change_password columns to the staff table
-- to support admin/inspector login linking (Requirement A.1–A.6).
-- ─────────────────────────────────────────────────────────────────────────────

-- Add username column (unique, used for USERNAME+PASSWORD login)
ALTER TABLE IF EXISTS staff
  ADD COLUMN IF NOT EXISTS username TEXT;

-- Add unique constraint on username (case-insensitive via lowercased value)
CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_username_unique
  ON staff (LOWER(username))
  WHERE username IS NOT NULL;

-- Add index for fast username lookups
CREATE INDEX IF NOT EXISTS idx_staff_username
  ON staff (username)
  WHERE username IS NOT NULL;

-- Add phone column (linked contact for OTP / password reset)
ALTER TABLE IF EXISTS staff
  ADD COLUMN IF NOT EXISTS phone TEXT;

CREATE INDEX IF NOT EXISTS idx_staff_phone
  ON staff (phone)
  WHERE phone IS NOT NULL;

-- Add permissions JSONB used by the username/password backfill below.
ALTER TABLE IF EXISTS staff
  ADD COLUMN IF NOT EXISTS permissions JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Add must_change_password flag (force password change on first login)
ALTER TABLE IF EXISTS staff
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;

-- ─── Backfill: encode any existing permissions-based username hints ──────────
-- (Staff created via fallback path have user:<username> in permissions array)
-- This is a no-op if there are no such rows; runs safely.
UPDATE staff
SET
  username = split_part(perm, ':', 2),
  must_change_password = (permissions @> '["must_change_password:true"]'::jsonb)
FROM (
  SELECT id, elem AS perm
  FROM staff,
       jsonb_array_elements_text(
         CASE WHEN jsonb_typeof(permissions) = 'array' THEN permissions ELSE '[]'::jsonb END
       ) AS elem
  WHERE elem LIKE 'user:%'
    AND username IS NULL
) sub
WHERE staff.id = sub.id;


-- ----------------------------------------------------------------------------
-- [6/24] 20261011000002_update_attempt_status_check.sql
-- ----------------------------------------------------------------------------
-- Migration: 20261011000002_update_attempt_status_check.sql
-- Description: Allow waiting lobby, verification and invigilator release lifecycle statuses on exam_code_attempts

ALTER TABLE exam_code_attempts DROP CONSTRAINT IF EXISTS exam_code_attempts_status_check;

ALTER TABLE exam_code_attempts ADD CONSTRAINT exam_code_attempts_status_check 
  CHECK (status IN (
    'in_progress', 
    'completed', 
    'terminated_cheating', 
    'auto_submitted_expired', 
    'submitted', 
    'waiting_verification', 
    'released', 
    'in_lobby', 
    'waiting', 
    'blocked', 
    'rejected'
  ));

ALTER TABLE exam_code_attempts ALTER COLUMN start_time DROP NOT NULL;


-- ----------------------------------------------------------------------------
-- [7/24] 20261125000000_add_student_gate_passes.sql
-- ----------------------------------------------------------------------------
-- Add cryptographic gate pass columns to students table
ALTER TABLE IF EXISTS students
  ADD COLUMN IF NOT EXISTS student_gate_pass TEXT,
  ADD COLUMN IF NOT EXISTS candidate_gate_pass TEXT;


-- ----------------------------------------------------------------------------
-- [8/24] 20261211000000_batch1_schema_and_atomic_exam.sql
-- ----------------------------------------------------------------------------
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
SET search_path = public, extensions
AS $$
DECLARE
  v_exam_code TEXT := UPPER(TRIM(p_exam->>'exam_code'));
  v_exam_id BIGINT;
  v_q JSONB;
  v_idx INT := 0;
  v_inserted INT := 0;
  v_targeted_sections JSONB := '[]'::JSONB;
BEGIN
  IF v_exam_code IS NULL OR v_exam_code = '' THEN
    RAISE EXCEPTION 'exam_code is required';
  END IF;

  IF p_exam ? 'section_ids' AND jsonb_typeof(p_exam->'section_ids') = 'array' THEN
    v_targeted_sections := p_exam->'section_ids';
  ELSE
    v_targeted_sections := '[]'::JSONB;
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


-- ----------------------------------------------------------------------------
-- [9/24] 20261211000001_fix_atomic_rpc_section_ids_jsonb.sql
-- ----------------------------------------------------------------------------
-- ==============================================================================
-- LOGICWHILELIRE — FIX section_ids JSONB TYPE IN create_exam_with_questions RPC
-- Migration: 20261211000001_fix_atomic_rpc_section_ids_jsonb.sql
-- ==============================================================================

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
BEGIN
  IF v_exam_code IS NULL OR v_exam_code = '' THEN
    RAISE EXCEPTION 'exam_code is required';
  END IF;

  IF p_exam ? 'section_ids' AND jsonb_typeof(p_exam->'section_ids') = 'array' THEN
    v_targeted_sections := p_exam->'section_ids';
  ELSE
    v_targeted_sections := '[]'::JSONB;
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
        COALESCE((v_q->>'display_order')::INT, v_idx)
      );
      v_inserted := v_inserted + 1;
    END LOOP;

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

REVOKE EXECUTE ON FUNCTION public.create_exam_with_questions(JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_exam_with_questions(JSONB, JSONB, JSONB) TO service_role;


-- ----------------------------------------------------------------------------
-- [10/24] 20261211000002_restrict_deletes_and_archive.sql
-- ----------------------------------------------------------------------------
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


-- ----------------------------------------------------------------------------
-- [11/24] 20261211000003_google_drive_oauth.sql
-- ----------------------------------------------------------------------------
-- ==============================================================================
-- LOGICWHILELIRE — GOOGLE DRIVE OAUTH 2.0 SERVER-SIDE CONNECTION STORE
-- Migration: 20261211000003_google_drive_oauth.sql
-- Description:
--   Stores the encrypted Google OAuth refresh token for personal Google Drive
--   backups (e.g. logicwhilelire@gmail.com) strictly on the server (service_role only).
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.google_drive_connections (
  id                       TEXT PRIMARY KEY DEFAULT 'default',
  provider                 TEXT NOT NULL DEFAULT 'oauth2',
  connected_email          TEXT,
  encrypted_refresh_token  TEXT NOT NULL,
  root_folder_id           TEXT,
  connected_by             TEXT,
  connected_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.google_drive_connections ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.google_drive_connections FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.google_drive_connections TO service_role;


-- ----------------------------------------------------------------------------
-- [12/24] 20261211000004_performance_indexes.sql
-- ----------------------------------------------------------------------------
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


-- ----------------------------------------------------------------------------
-- [13/24] 20261212000000_exam_sections_and_metadata.sql
-- ----------------------------------------------------------------------------
-- ==============================================================================
-- LOGICWHILE LIRE — EXAM SECTIONS METADATA & INSTRUCTIONS SUPPORT
-- Migration: 20261212000000_exam_sections_and_metadata.sql
-- Non-destructive additive columns for per-exam instructions and section_meta.
-- ==============================================================================

ALTER TABLE IF EXISTS public.exam_codes
  ADD COLUMN IF NOT EXISTS instructions TEXT DEFAULT '';

ALTER TABLE IF EXISTS public.exam_codes
  ADD COLUMN IF NOT EXISTS section_meta JSONB DEFAULT '[]'::JSONB;

COMMENT ON COLUMN public.exam_codes.instructions IS 'Candidate instructions authored per exam';
COMMENT ON COLUMN public.exam_codes.section_meta IS 'Structured section blueprint metadata (name, focus type, marks, per-section instructions)';


-- ----------------------------------------------------------------------------
-- [14/24] 20261212000001_task4_archive_columns_and_no_hard_delete.sql
-- ----------------------------------------------------------------------------
-- ==============================================================================
-- LOGICWHILELIRE — TASK 4: ARCHIVE COLUMNS ACROSS ALL ENTITIES & SAFE SOFT-ARCHIVE
-- Migration: 20261212000001_task4_archive_columns_and_no_hard_delete.sql
-- Description:
--   Ensures every core admin entity supports non-destructive soft archiving
--   (is_archived, archived_at, updated_at) without hard or cascading deletes:
--   colleges, academic_years, cohorts (departments), sections, batches,
--   students, student_roster, exams, exam_codes, questions_ec, questions.
-- ==============================================================================

ALTER TABLE IF EXISTS public.colleges
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE IF EXISTS public.academic_years
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE IF EXISTS public.cohorts
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE IF EXISTS public.sections
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE IF EXISTS public.batches
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE IF EXISTS public.students
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE IF EXISTS public.student_roster
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE IF EXISTS public.exams
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE IF EXISTS public.exam_codes
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE IF EXISTS public.questions_ec
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE IF EXISTS public.questions
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();


-- ----------------------------------------------------------------------------
-- [15/24] 20261215000000_essay_and_diagram_support.sql
-- ----------------------------------------------------------------------------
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


-- ----------------------------------------------------------------------------
-- [16/24] 20261215000001_section_timers_and_essay_eval.sql
-- ----------------------------------------------------------------------------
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


-- ----------------------------------------------------------------------------
-- [17/24] 20261215000002_hardening_indexes_rls_and_issues.sql
-- ----------------------------------------------------------------------------
-- ==============================================================================
-- LogicWhile LiRE — Full Hardening, High-Scale Indexes, RLS & Unlimited Scale
-- Migration: 20261215000002_hardening_indexes_rls_and_issues.sql
-- Safe to run multiple times (100% idempotent, non-destructive).
-- ==============================================================================

-- 1. Remove any artificial 500-participant default cap on exam_codes
ALTER TABLE IF EXISTS public.exam_codes
  ALTER COLUMN max_participants SET DEFAULT 100000;

UPDATE public.exam_codes
  SET max_participants = 100000
  WHERE max_participants IS NULL OR max_participants <= 500;

-- 2. Add login telemetry / metadata indexes and high-concurrency exam indexes
--    Each index is guarded by schema column checks so schema variants never abort migration.
CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_code_status
  ON public.exam_code_attempts (exam_code, status);

CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_ht_code
  ON public.exam_code_attempts (hall_ticket_no, exam_code);

CREATE INDEX IF NOT EXISTS idx_proctor_logs_exam_type_created
  ON public.proctor_logs (exam_id, event_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_log_action_created
  ON public.audit_log (action, created_at DESC);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_log' AND column_name = 'actor_id'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_audit_log_actor_action
      ON public.audit_log (actor_id, action, created_at DESC);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_log' AND column_name = 'admin_id'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_audit_log_admin_action
      ON public.audit_log (admin_id, action, created_at DESC);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_log' AND column_name = 'user_id'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_audit_log_user_action
      ON public.audit_log (user_id, action, created_at DESC);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'mail_logs' AND column_name = 'to_email'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_mail_logs_template_to_created
      ON public.mail_logs (template, to_email, created_at DESC);
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'email_queue' AND column_name = 'type'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_email_queue_type_status_created
      ON public.email_queue (type, status, created_at DESC);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_students_hierarchy_lookup
  ON public.students (college_id, branch_code, section, year_of_passing);

CREATE INDEX IF NOT EXISTS idx_questions_ec_exam_code
  ON public.questions_ec (exam_code, created_at);

-- 3. Enforce Row-Level Security (RLS) across EVERY table in public schema
--    and revoke direct anon / authenticated table access (backend service_role only)
DO $$
DECLARE
  rec record;
BEGIN
  FOR rec IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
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

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;


-- ----------------------------------------------------------------------------
-- [18/24] 20261216000000_master_build_schema.sql
-- ----------------------------------------------------------------------------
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


-- ----------------------------------------------------------------------------
-- [19/24] 20261216000001_exam_settings_and_wizard_rpc.sql
-- ----------------------------------------------------------------------------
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


-- ----------------------------------------------------------------------------
-- [20/24] 20261218000000_batch2_student_portal_and_sectors.sql
-- ----------------------------------------------------------------------------
-- ==============================================================================
-- LogicWhile LiRE — Batch 2: Student Portal, Answer Reveal, Real Counts & Sectors
-- Migration: 20261218000000_batch2_student_portal_and_sectors.sql
-- Safe to run multiple times (100% additive, idempotent, zero cascade deletes).
-- ==============================================================================

DO $$
BEGIN
  -- 1. Exam-level admin-controlled answer reveal toggle for question-wise review
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exam_codes') THEN
    ALTER TABLE public.exam_codes ADD COLUMN IF NOT EXISTS show_answers_in_review BOOLEAN DEFAULT false;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exams') THEN
    ALTER TABLE public.exams ADD COLUMN IF NOT EXISTS show_answers_in_review BOOLEAN DEFAULT false;
  END IF;

  -- 2. Attempt-level real correct/wrong/unanswered & per-section timing columns
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exam_code_attempts') THEN
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS correct_count INTEGER DEFAULT 0;
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS wrong_count INTEGER DEFAULT 0;
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS unanswered INTEGER DEFAULT 0;
    ALTER TABLE public.exam_code_attempts ADD COLUMN IF NOT EXISTS section_times JSONB DEFAULT '{}'::jsonb;
  END IF;

  -- 3. Student profile header fields (course & canonical year_of_passing)
  --    Reuses existing public.students.year_of_passing (defined in core_schema.sql)
  --    rather than introducing a duplicate passout_year column.
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'students') THEN
    ALTER TABLE public.students ADD COLUMN IF NOT EXISTS course TEXT;
    ALTER TABLE public.students ADD COLUMN IF NOT EXISTS year_of_passing INTEGER;
  END IF;

  -- 4. Sector tagging column on questions & questions_ec for admin-uploaded sector practice questions
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions') THEN
    ALTER TABLE public.questions ADD COLUMN IF NOT EXISTS sector TEXT;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions_ec') THEN
    ALTER TABLE public.questions_ec ADD COLUMN IF NOT EXISTS sector TEXT;
  END IF;
END $$;


-- ----------------------------------------------------------------------------
-- [21/24] 20261218000001_batch4_exam_engine_varchar_and_papers.sql
-- ----------------------------------------------------------------------------
-- ==============================================================================
-- LogicWhile LiRE — Batch 4: Exam Engine Schema Widening & Paper Types
-- Migration: 20261218000001_batch4_exam_engine_varchar_and_papers.sql
-- Safe & Additive Only:
--   1. Skips any column referenced by an existing SQL view and logs a NOTICE.
--   2. Skips any column referenced by an RLS policy (pg_depend + pg_policies)
--      and logs a NOTICE.
--   3. Inspects all existing DISTINCT values in questions_ec.question_type
--      BEFORE replacing the CHECK constraint so legacy rows never fail.
-- ==============================================================================

DO $$
DECLARE
  rec RECORD;
  dep_view TEXT;
  dep_policy TEXT;
  existing_types TEXT[] := ARRAY['mcq', 'coding', 'code', 'essay', 'aptitude', 'diagram', 'pseudocode'];
  db_type TEXT;
  allowed_list_sql TEXT;
BEGIN
  -- 1. Widen narrow VARCHAR columns across exam tables to TEXT,
  --    skipping any column referenced by a view or RLS policy.
  FOR rec IN
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN (
        'exam_codes',
        'questions',
        'questions_ec',
        'exam_code_attempts',
        'question_papers',
        'question_paper_items'
      )
      AND data_type = 'character varying'
      AND column_name IN (
        'exam_code', 'college_code', 'exam_name', 'subject', 'branch',
        'topic', 'section', 'difficulty', 'question_type', 'type',
        'correct_answer', 'correct_option', 'hall_ticket_no', 'hall_ticket',
        'status', 'paper_status', 'department', 'category'
      )
  LOOP
    -- Check dependent views
    SELECT vcu.view_name
    INTO dep_view
    FROM information_schema.view_column_usage vcu
    WHERE vcu.view_schema = 'public'
      AND vcu.table_schema = 'public'
      AND vcu.table_name = rec.table_name
      AND vcu.column_name = rec.column_name
    LIMIT 1;

    IF dep_view IS NOT NULL THEN
      RAISE NOTICE 'SKIPPED view-dependent column: %.% (referenced by view %)', rec.table_name, rec.column_name, dep_view;
      CONTINUE;
    END IF;

    -- Check dependent RLS policies via pg_depend and pg_policies expressions
    SELECT pol.polname
    INTO dep_policy
    FROM pg_depend d
    JOIN pg_policy pol ON pol.oid = d.objid
    JOIN pg_class cls ON cls.oid = d.refobjid
    JOIN pg_namespace ns ON ns.oid = cls.relnamespace
    JOIN pg_attribute att ON att.attrelid = cls.oid AND att.attnum = d.refobjsubid
    WHERE d.classid = 'pg_policy'::regclass
      AND ns.nspname = 'public'
      AND cls.relname = rec.table_name
      AND att.attname = rec.column_name
    LIMIT 1;

    IF dep_policy IS NULL THEN
      SELECT p.policyname
      INTO dep_policy
      FROM pg_policies p
      WHERE p.schemaname = 'public'
        AND p.tablename = rec.table_name
        AND (
          coalesce(p.qual, '') ~* ('\m' || rec.column_name || '\M')
          OR coalesce(p.with_check, '') ~* ('\m' || rec.column_name || '\M')
        )
      LIMIT 1;
    END IF;

    IF dep_policy IS NOT NULL THEN
      RAISE NOTICE 'SKIPPED RLS-policy-dependent column: %.% (referenced by policy %)', rec.table_name, rec.column_name, dep_policy;
      CONTINUE;
    END IF;

    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I TYPE TEXT', rec.table_name, rec.column_name);
  END LOOP;

  -- 2. Safely update questions_ec.question_type CHECK constraint including all existing DB values
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'questions_ec' AND column_name = 'question_type'
  ) THEN
    FOR db_type IN
      SELECT DISTINCT lower(trim(question_type))
      FROM public.questions_ec
      WHERE question_type IS NOT NULL AND trim(question_type) <> ''
    LOOP
      IF NOT (db_type = ANY(existing_types)) THEN
        existing_types := array_append(existing_types, db_type);
      END IF;
    END LOOP;

    SELECT string_agg(quote_literal(t), ', ')
    INTO allowed_list_sql
    FROM unnest(existing_types) AS t;

    FOR rec IN
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'public.questions_ec'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) ILIKE '%question_type%'
    LOOP
      EXECUTE format('ALTER TABLE public.questions_ec DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;

    EXECUTE format(
      'ALTER TABLE public.questions_ec ADD CONSTRAINT questions_ec_question_type_check CHECK (question_type IS NULL OR lower(trim(question_type)) IN (%s))',
      allowed_list_sql
    );
  END IF;
END $$;


-- ----------------------------------------------------------------------------
-- [22/24] 20261218000002_batch6_indexes_and_missing_columns.sql
-- ----------------------------------------------------------------------------
-- ==============================================================================
-- LOGICWHILE LIRE — BATCH 6: PERFORMANCE INDEXES & MISSING LIVE DB COLUMNS
-- Migration: 20261218000002_batch6_indexes_and_missing_columns.sql
-- Fully guarded with table + column existence checks; 100% additive & idempotent.
-- ==============================================================================

DO $$
BEGIN
  -- 1. Missing live exam_codes columns
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exam_codes') THEN
    ALTER TABLE public.exam_codes
      ADD COLUMN IF NOT EXISTS server_start_time TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS server_end_time TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
  END IF;

  -- 2. Missing live staff columns
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'staff') THEN
    ALTER TABLE public.staff
      ADD COLUMN IF NOT EXISTS username TEXT,
      ADD COLUMN IF NOT EXISTS phone TEXT,
      ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT false;
  END IF;

  -- 3. Missing live questions_ec column
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'questions_ec') THEN
    ALTER TABLE public.questions_ec
      ADD COLUMN IF NOT EXISTS module_name TEXT;
  END IF;

  -- 4. Missing live telemetry columns on students
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'students') THEN
    ALTER TABLE public.students
      ADD COLUMN IF NOT EXISTS device_name TEXT,
      ADD COLUMN IF NOT EXISTS login_location TEXT,
      ADD COLUMN IF NOT EXISTS network_info JSONB;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'email') THEN
      CREATE INDEX IF NOT EXISTS idx_students_email_lower ON public.students (LOWER(email));
    END IF;
  END IF;

  -- 5. Missing columns & indexes on exam_code_attempts
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'exam_code_attempts') THEN
    ALTER TABLE public.exam_code_attempts
      ADD COLUMN IF NOT EXISTS device_name TEXT,
      ADD COLUMN IF NOT EXISTS login_location TEXT,
      ADD COLUMN IF NOT EXISTS network_info TEXT,
      ADD COLUMN IF NOT EXISTS essay_override_log JSONB DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS essay_retry_count INTEGER DEFAULT 0;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'exam_code_attempts' AND column_name = 'exam_code')
       AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'exam_code_attempts' AND column_name = 'hall_ticket_no')
       AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'exam_code_attempts' AND column_name = 'created_at') THEN
      CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_code_ht_created
        ON public.exam_code_attempts (exam_code, hall_ticket_no, created_at DESC);
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'exam_code_attempts' AND column_name = 'session_token') THEN
      CREATE INDEX IF NOT EXISTS idx_exam_code_attempts_session_token
        ON public.exam_code_attempts (session_token);
    END IF;
  END IF;

  -- 6. Guarded composite index on questions_ec
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'questions_ec' AND column_name = 'exam_code')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'questions_ec' AND column_name = 'section')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'questions_ec' AND column_name = 'created_at') THEN
    CREATE INDEX IF NOT EXISTS idx_questions_ec_code_section_created
      ON public.questions_ec (exam_code, section, created_at ASC);
  END IF;

  -- 7. Guarded index on proctor_logs
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'proctor_logs' AND column_name = 'exam_id')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'proctor_logs' AND column_name = 'created_at') THEN
    CREATE INDEX IF NOT EXISTS idx_proctor_logs_exam_created
      ON public.proctor_logs (exam_id, created_at DESC);
  END IF;

  -- 8. Guarded index on proctor_issues
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'proctor_issues' AND column_name = 'exam_code')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'proctor_issues' AND column_name = 'status')
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'proctor_issues' AND column_name = 'created_at') THEN
    CREATE INDEX IF NOT EXISTS idx_proctor_issues_exam_status
      ON public.proctor_issues (exam_code, status, created_at DESC);
  END IF;
END $$;


-- ----------------------------------------------------------------------------
-- [23/24] 20261218000003_followups_partial_unique_archived_and_varchar.sql
-- ----------------------------------------------------------------------------
-- ==============================================================================
-- LOGICWHILE LIRE — FOLLOW-UPS & BATCH 4 ADDITIVE MIGRATION
-- Migration: 20261218000003_followups_partial_unique_archived_and_varchar.sql
-- Safe & Guarded:
--   1. Ensures students.is_archived exists BEFORE preflight & partial indexes.
--   2. Runs a preflight duplicate check over active rows and raises a clear error
--      listing up to 10 conflicting values instead of a raw index failure.
--   3. Dynamically finds & drops EVERY legacy UNIQUE constraint / unique index
--      on public.students covering email, (college_id, roll_number), or
--      hall_ticket (excluding PK and the target uq_students_active_* indexes),
--      logging each dropped name with RAISE NOTICE.
--   4. Creates partial unique indexes (WHERE COALESCE(is_archived, false) = false).
--   5. Widens remaining narrow VARCHAR columns across question tables to TEXT,
--      skipping any view-dependent or RLS-policy-dependent column cleanly.
-- ==============================================================================

DO $$
DECLARE
  rec RECORD;
  dep_view TEXT;
  dep_policy TEXT;
  dup_emails TEXT;
  dup_rolls TEXT;
  dup_hts TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'students') THEN
    -- Ensure soft-archive column exists first
    ALTER TABLE public.students
      ADD COLUMN IF NOT EXISTS is_archived BOOLEAN DEFAULT false;

    -- Preflight duplicate checks among active students
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'email') THEN
      SELECT string_agg(e, ', ')
      INTO dup_emails
      FROM (
        SELECT lower(email) AS e
        FROM public.students
        WHERE email IS NOT NULL AND COALESCE(is_archived, false) = false
        GROUP BY lower(email)
        HAVING count(*) > 1
        LIMIT 10
      ) sub;

      IF dup_emails IS NOT NULL THEN
        RAISE EXCEPTION 'PREFLIGHT ABORT: Active duplicate student email(s) found: %. Resolve or archive duplicates before creating partial unique index.', dup_emails;
      END IF;
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'college_id')
       AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'roll_number') THEN
      SELECT string_agg(r, ', ')
      INTO dup_rolls
      FROM (
        SELECT COALESCE(college_id::text, 'NULL') || ':' || upper(roll_number) AS r
        FROM public.students
        WHERE roll_number IS NOT NULL AND COALESCE(is_archived, false) = false
        GROUP BY college_id, upper(roll_number)
        HAVING count(*) > 1
        LIMIT 10
      ) sub;

      IF dup_rolls IS NOT NULL THEN
        RAISE EXCEPTION 'PREFLIGHT ABORT: Active duplicate (college_id:roll_number) pair(s) found: %. Resolve or archive duplicates before creating partial unique index.', dup_rolls;
      END IF;
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'hall_ticket') THEN
      SELECT string_agg(h, ', ')
      INTO dup_hts
      FROM (
        SELECT upper(hall_ticket) AS h
        FROM public.students
        WHERE hall_ticket IS NOT NULL AND COALESCE(is_archived, false) = false
        GROUP BY upper(hall_ticket)
        HAVING count(*) > 1
        LIMIT 10
      ) sub;

      IF dup_hts IS NOT NULL THEN
        RAISE EXCEPTION 'PREFLIGHT ABORT: Active duplicate hall_ticket(s) found: %. Resolve or archive duplicates before creating partial unique index.', dup_hts;
      END IF;
    END IF;

    -- Dynamically find and drop every UNIQUE constraint on public.students covering email, roll_number, or hall_ticket
    FOR rec IN
      SELECT c.conname, pg_get_constraintdef(c.oid) AS condef
      FROM pg_constraint c
      WHERE c.conrelid = 'public.students'::regclass
        AND c.contype = 'u'
        AND c.conname NOT IN ('uq_students_active_email', 'uq_students_active_college_roll', 'uq_students_active_hall_ticket')
        AND (
          pg_get_constraintdef(c.oid) ~* '\memail\M'
          OR pg_get_constraintdef(c.oid) ~* '\mroll_number\M'
          OR pg_get_constraintdef(c.oid) ~* '\mhall_ticket\M'
        )
    LOOP
      EXECUTE format('ALTER TABLE public.students DROP CONSTRAINT IF EXISTS %I', rec.conname);
      RAISE NOTICE 'DROPPED legacy unique constraint on public.students: % (%)', rec.conname, rec.condef;
    END LOOP;

    -- Dynamically find and drop every remaining standalone UNIQUE index on public.students covering email, roll_number, or hall_ticket
    FOR rec IN
      SELECT idx_cls.relname AS indexname, pg_get_indexdef(idx.indexrelid) AS indexdef
      FROM pg_index idx
      JOIN pg_class tbl ON tbl.oid = idx.indrelid
      JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
      JOIN pg_class idx_cls ON idx_cls.oid = idx.indexrelid
      LEFT JOIN pg_constraint con ON con.conindid = idx.indexrelid
      WHERE ns.nspname = 'public'
        AND tbl.relname = 'students'
        AND idx.indisunique = true
        AND idx.indisprimary = false
        AND con.oid IS NULL
        AND idx_cls.relname NOT IN ('uq_students_active_email', 'uq_students_active_college_roll', 'uq_students_active_hall_ticket')
        AND (
          pg_get_indexdef(idx.indexrelid) ~* '\memail\M'
          OR pg_get_indexdef(idx.indexrelid) ~* '\mroll_number\M'
          OR pg_get_indexdef(idx.indexrelid) ~* '\mhall_ticket\M'
        )
    LOOP
      EXECUTE format('DROP INDEX IF EXISTS public.%I', rec.indexname);
      RAISE NOTICE 'DROPPED legacy unique index on public.students: % (%)', rec.indexname, rec.indexdef;
    END LOOP;

    -- Create active-only partial unique indexes
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'email') THEN
      CREATE UNIQUE INDEX IF NOT EXISTS uq_students_active_email
        ON public.students (LOWER(email))
        WHERE COALESCE(is_archived, false) = false;
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'college_id')
       AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'roll_number') THEN
      CREATE UNIQUE INDEX IF NOT EXISTS uq_students_active_college_roll
        ON public.students (college_id, UPPER(roll_number))
        WHERE COALESCE(is_archived, false) = false;
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'hall_ticket') THEN
      CREATE UNIQUE INDEX IF NOT EXISTS uq_students_active_hall_ticket
        ON public.students (UPPER(hall_ticket))
        WHERE hall_ticket IS NOT NULL AND COALESCE(is_archived, false) = false;
    END IF;
  END IF;

  -- Widen narrow VARCHAR columns across question tables to TEXT, skipping view/RLS-policy-dependent columns
  FOR rec IN
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN ('questions', 'questions_ec', 'question_paper_items')
      AND data_type = 'character varying'
      AND column_name IN (
        'question', 'question_text',
        'option_a', 'option_b', 'option_c', 'option_d',
        'explanation', 'section', 'topic', 'module_name', 'starter_code'
      )
  LOOP
    SELECT vcu.view_name
    INTO dep_view
    FROM information_schema.view_column_usage vcu
    WHERE vcu.view_schema = 'public'
      AND vcu.table_schema = 'public'
      AND vcu.table_name = rec.table_name
      AND vcu.column_name = rec.column_name
    LIMIT 1;

    IF dep_view IS NOT NULL THEN
      RAISE NOTICE 'SKIPPED view-dependent column: %.% (referenced by view %)', rec.table_name, rec.column_name, dep_view;
      CONTINUE;
    END IF;

    SELECT p.policyname
    INTO dep_policy
    FROM pg_policies p
    WHERE p.schemaname = 'public'
      AND p.tablename = rec.table_name
      AND (
        coalesce(p.qual, '') ~* ('\m' || rec.column_name || '\M')
        OR coalesce(p.with_check, '') ~* ('\m' || rec.column_name || '\M')
      )
    LIMIT 1;

    IF dep_policy IS NOT NULL THEN
      RAISE NOTICE 'SKIPPED RLS-policy-dependent column: %.% (referenced by policy %)', rec.table_name, rec.column_name, dep_policy;
      CONTINUE;
    END IF;

    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I TYPE TEXT', rec.table_name, rec.column_name);
  END LOOP;
END $$;


-- ----------------------------------------------------------------------------
-- [24/24] 20261219000000_questions_marks_non_negative.sql
-- ----------------------------------------------------------------------------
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


