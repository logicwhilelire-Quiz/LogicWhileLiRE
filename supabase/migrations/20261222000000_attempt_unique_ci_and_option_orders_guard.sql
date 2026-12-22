-- ==============================================================================
-- LogicWhile LiRE — Attempt Case-Insensitive Uniqueness & Option Orders Guard
-- Migration: 20261222000000_attempt_unique_ci_and_option_orders_guard.sql
--
-- FILE ONLY — DO NOT AUTO-APPLY. Review and execute manually in Supabase SQL
-- Editor only after verifying preflight duplicate check returns 0 rows.
--
-- PURPOSE:
--   1. Ensure `exam_code_attempts.option_orders` (JSONB) and
--      `exam_code_attempts.last_resumed_at` (TIMESTAMPTZ) exist idempotently.
--   2. Enforce database-level case-insensitive trimmed uniqueness on
--      (UPPER(TRIM(exam_code)), UPPER(TRIM(hall_ticket_no))) via unique index
--      `uq_exam_code_attempts_code_ht_ci`, protecting against duplicate lobby
--      attempts across multiple server instances (in-memory locks alone are
--      only per-process).
--
-- ROLLBACK:
--   DROP INDEX IF EXISTS public.uq_exam_code_attempts_code_ht_ci;
--   ALTER TABLE IF EXISTS public.exam_code_attempts
--     DROP COLUMN IF EXISTS last_resumed_at;
--   -- Note: keep option_orders if 20261216000000_master_build_schema.sql already owns it.
-- ==============================================================================

BEGIN;

-- 1. Additive, idempotent column guards on exam_code_attempts
ALTER TABLE IF EXISTS public.exam_code_attempts
  ADD COLUMN IF NOT EXISTS option_orders JSONB DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS last_resumed_at TIMESTAMPTZ;

-- 2. Preflight duplicate check before creating the case-insensitive unique index
DO $$
DECLARE
  dup_count INTEGER := 0;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'exam_code_attempts'
  ) THEN
    SELECT COUNT(*)
    INTO dup_count
    FROM (
      SELECT UPPER(TRIM(exam_code)) AS ec, UPPER(TRIM(hall_ticket_no)) AS ht
      FROM public.exam_code_attempts
      GROUP BY 1, 2
      HAVING COUNT(*) > 1
    ) dups;

    IF dup_count > 0 THEN
      RAISE EXCEPTION 'PREFLIGHT ABORT: % duplicate (exam_code, hall_ticket_no) pair(s) exist in exam_code_attempts. Deduplicate before creating uq_exam_code_attempts_code_ht_ci.', dup_count;
    END IF;
  END IF;
END $$;

-- 3. Case-insensitive, trimmed unique index across multiple server instances
CREATE UNIQUE INDEX IF NOT EXISTS uq_exam_code_attempts_code_ht_ci
  ON public.exam_code_attempts (UPPER(TRIM(exam_code)), UPPER(TRIM(hall_ticket_no)));

COMMIT;

-- Read-only verification query (run after COMMIT):
-- SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'exam_code_attempts';
