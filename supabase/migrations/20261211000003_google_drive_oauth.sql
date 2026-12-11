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
