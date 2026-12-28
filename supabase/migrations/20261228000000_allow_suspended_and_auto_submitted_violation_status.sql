-- Migration: 20261228000000_allow_suspended_and_auto_submitted_violation_status.sql
-- Description: Ensure exam_code_attempts.status CHECK constraint permits auto_submitted_violation, suspended, and terminated_violation
-- so violation-driven auto-submit and camera-cover suspension always persist cleanly.

ALTER TABLE exam_code_attempts DROP CONSTRAINT IF EXISTS exam_code_attempts_status_check;

ALTER TABLE exam_code_attempts ADD CONSTRAINT exam_code_attempts_status_check
  CHECK (status IN (
    'in_progress',
    'completed',
    'terminated_cheating',
    'terminated_violation',
    'auto_submitted_expired',
    'auto_submitted_violation',
    'suspended',
    'submitted',
    'waiting_verification',
    'released',
    'in_lobby',
    'waiting',
    'blocked',
    'rejected'
  ));
