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
