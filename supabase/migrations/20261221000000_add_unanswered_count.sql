-- ==============================================================================
-- LogicWhile LiRE — Additive Migration: Add unanswered_count
-- File: supabase/migrations/20261221000000_add_unanswered_count.sql
-- Safety: 100% additive & idempotent (IF NOT EXISTS). No DROP/DELETE/data edit.
-- Do NOT apply on production until approved.
-- ==============================================================================

BEGIN;

ALTER TABLE IF EXISTS public.exam_code_attempts
  ADD COLUMN IF NOT EXISTS unanswered_count INTEGER DEFAULT 0;

ALTER TABLE IF EXISTS public.results
  ADD COLUMN IF NOT EXISTS unanswered_count INTEGER DEFAULT 0;

COMMIT;

-- Verification query (expects 2 rows):
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('exam_code_attempts', 'results')
  AND column_name = 'unanswered_count'
ORDER BY table_name;
