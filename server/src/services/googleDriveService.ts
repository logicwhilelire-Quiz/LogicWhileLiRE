import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { supabase } from '../db/supabase';
import { BACKUP_DIR } from './backupService';
import { encryptTotpSecret, decryptTotpSecret } from './totpService';

// ============================================================================
// GOOGLE DRIVE BACKUP INTEGRATION (OAUTH 2.0 + SERVICE ACCOUNT)
// ============================================================================
// Server-only environment variables (NEVER expose in client/Cloudflare Pages):
// - Personal Gmail / OAuth 2.0:
//   - GOOGLE_OAUTH_CLIENT_ID
//   - GOOGLE_OAUTH_CLIENT_SECRET
//   - GOOGLE_OAUTH_REFRESH_TOKEN (optional if connected via Admin UI OAuth flow)
//   - GOOGLE_OAUTH_REDIRECT_URI  (optional override)
//   - GOOGLE_DRIVE_FOLDER_ID     (optional; auto-creates "LogicWhile LiRE Backups" if omitted)
// - Service Account (Google Workspace Shared Drives):
//   - GOOGLE_SERVICE_ACCOUNT_EMAIL
//   - GOOGLE_PRIVATE_KEY
// ============================================================================

export interface GoogleDriveConfig {
  serviceAccountEmail: string | null;
  privateKey: string | null;
  rootFolderId: string | null;
}

export interface GoogleOAuthClientConfig {
  clientId: string | null;
  clientSecret: string | null;
  envRefreshToken: string | null;
  redirectUriOverride: string | null;
  loginHint: string | null;
}

interface StoredOAuthConnection {
  refreshToken: string;
  connectedEmail: string | null;
  rootFolderId: string | null;
  connectedAt: string | null;
}

const LOCAL_OAUTH_CACHE_FILE = path.join(BACKUP_DIR, 'google_drive_oauth.enc.json');
let cachedOAuthConnection: StoredOAuthConnection | null = null;
let dbSyncAttempted = false;

function encryptForStorage(plaintext: string): string {
  if (process.env.TOTP_ENCRYPTION_KEY) {
    return encryptTotpSecret(plaintext);
  }
  const secret = process.env.ADMIN_JWT_SECRET || process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('[GoogleDrive] Encryption key (TOTP_ENCRYPTION_KEY or ADMIN_JWT_SECRET) is required to store OAuth tokens.');
  }
  const key = crypto.createHash('sha256').update(secret).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `drv-gcm:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptFromStorage(stored: string): string {
  if (!stored) return '';
  if (stored.startsWith('gcm:')) {
    return decryptTotpSecret(stored);
  }
  if (stored.startsWith('drv-gcm:')) {
    const [, ivHex, tagHex, cipherHex] = stored.split(':');
    const secret = process.env.ADMIN_JWT_SECRET || process.env.JWT_SECRET || '';
    const key = crypto.createHash('sha256').update(secret).digest();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(cipherHex, 'hex')), decipher.final()]).toString('utf8');
  }
  return stored;
}

export function getGoogleDriveConfig(): GoogleDriveConfig {
  const serviceAccountEmail =
    process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL ||
    process.env.GOOGLE_CLIENT_EMAIL ||
    null;

  let rawKey = process.env.GOOGLE_PRIVATE_KEY || null;
  if (rawKey) {
    rawKey = rawKey.replace(/\\n/g, '\n');
  }

  const rootFolderId =
    process.env.GOOGLE_DRIVE_FOLDER_ID ||
    cachedOAuthConnection?.rootFolderId ||
    null;

  return {
    serviceAccountEmail,
    privateKey: rawKey,
    rootFolderId,
  };
}

export function getGoogleOAuthClientConfig(): GoogleOAuthClientConfig {
  return {
    clientId: process.env.GOOGLE_OAUTH_CLIENT_ID || null,
    clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET || null,
    envRefreshToken: process.env.GOOGLE_OAUTH_REFRESH_TOKEN || null,
    redirectUriOverride: process.env.GOOGLE_OAUTH_REDIRECT_URI || null,
    loginHint:
      process.env.GOOGLE_OAUTH_LOGIN_HINT ||
      process.env.INITIAL_ADMIN_EMAIL ||
      process.env.ADMIN_EMAIL ||
      'logicwhilelire@gmail.com',
  };
}

export function resolveGoogleOAuthRedirectUri(reqBaseUrl?: string | null): string {
  const oauth = getGoogleOAuthClientConfig();
  if (oauth.redirectUriOverride) {
    return oauth.redirectUriOverride.trim();
  }
  const base =
    process.env.PUBLIC_API_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    reqBaseUrl ||
    'https://logicwhilelire-api.onrender.com';
  return `${String(base).replace(/\/+$/, '')}/api/admin/backup/google/callback`;
}

function readLocalOAuthFallback(): StoredOAuthConnection | null {
  try {
    if (!fs.existsSync(LOCAL_OAUTH_CACHE_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(LOCAL_OAUTH_CACHE_FILE, 'utf8'));
    if (!raw?.encrypted_refresh_token) return null;
    const refreshToken = decryptFromStorage(raw.encrypted_refresh_token);
    if (!refreshToken) return null;
    return {
      refreshToken,
      connectedEmail: raw.connected_email || null,
      rootFolderId: raw.root_folder_id || null,
      connectedAt: raw.connected_at || null,
    };
  } catch {
    return null;
  }
}

export async function refreshGoogleDriveConnectionFromDb(): Promise<void> {
  if (!cachedOAuthConnection) {
    const localConn = readLocalOAuthFallback();
    if (localConn) cachedOAuthConnection = localConn;
  }

  try {
    const { data, error } = await supabase
      .from('google_drive_connections')
      .select('id, connected_email, encrypted_refresh_token, root_folder_id, connected_at')
      .eq('id', 'default')
      .maybeSingle();

    dbSyncAttempted = true;
    if (!error && data?.encrypted_refresh_token) {
      const refreshToken = decryptFromStorage(String(data.encrypted_refresh_token));
      if (refreshToken) {
        cachedOAuthConnection = {
          refreshToken,
          connectedEmail: data.connected_email || null,
          rootFolderId: data.root_folder_id || null,
          connectedAt: data.connected_at || null,
        };
      }
    }
  } catch {
    // Graceful no-op if google_drive_connections migration hasn't run yet
  }
}

function getEffectiveOAuthRefreshToken(): string | null {
  const oauth = getGoogleOAuthClientConfig();
  if (oauth.envRefreshToken) return oauth.envRefreshToken;
  if (!cachedOAuthConnection && !dbSyncAttempted) {
    cachedOAuthConnection = readLocalOAuthFallback();
  }
  return cachedOAuthConnection?.refreshToken || null;
}

export function isGoogleDriveConfigured(): boolean {
  const oauth = getGoogleOAuthClientConfig();
  const hasOAuth = Boolean(oauth.clientId && oauth.clientSecret && getEffectiveOAuthRefreshToken());
  const cfg = getGoogleDriveConfig();
  const hasServiceAccount = Boolean(cfg.serviceAccountEmail && cfg.privateKey);
  return hasOAuth || hasServiceAccount;
}

export function getGoogleDrivePublicStatus(reqBaseUrl?: string | null): {
  configured: boolean;
  auth_mode: 'oauth2' | 'service_account' | 'none';
  oauth_client_configured: boolean;
  connected_email: string | null;
  service_account_email: string | null;
  root_folder_id: string | null;
  redirect_uri: string;
} {
  const cfg = getGoogleDriveConfig();
  const oauth = getGoogleOAuthClientConfig();
  const oauthClientConfigured = Boolean(oauth.clientId && oauth.clientSecret);
  const oauthTokenPresent = Boolean(getEffectiveOAuthRefreshToken());
  const oauthActive = oauthClientConfigured && oauthTokenPresent;
  const saActive = Boolean(cfg.serviceAccountEmail && cfg.privateKey);

  const authMode: 'oauth2' | 'service_account' | 'none' = oauthActive
    ? 'oauth2'
    : saActive
    ? 'service_account'
    : 'none';

  const rawOAuthEmail =
    cachedOAuthConnection?.connectedEmail ||
    (oauthActive ? oauth.loginHint : null);

  return {
    configured: oauthActive || saActive,
    auth_mode: authMode,
    oauth_client_configured: oauthClientConfigured,
    connected_email: rawOAuthEmail ? maskEmail(rawOAuthEmail) : null,
    service_account_email: cfg.serviceAccountEmail ? maskEmail(cfg.serviceAccountEmail) : null,
    root_folder_id: cfg.rootFolderId
      ? `${cfg.rootFolderId.slice(0, 6)}...`
      : oauthActive
      ? 'LogicWhile LiRE Backups (Auto)'
      : null,
    redirect_uri: resolveGoogleOAuthRedirectUri(reqBaseUrl),
  };
}

function maskEmail(email: string): string {
  const parts = email.split('@');
  if (parts.length < 2) return email;
  const user = parts[0];
  const maskedUser = user.length > 3 ? `${user.slice(0, 3)}***` : `${user}***`;
  return `${maskedUser}@${parts[1]}`;
}

export function buildGoogleOAuthAuthorizeUrl(params: {
  state: string;
  redirectUri: string;
}): string {
  const oauth = getGoogleOAuthClientConfig();
  if (!oauth.clientId || !oauth.clientSecret) {
    throw new Error(
      'GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET must be configured in the server environment first.'
    );
  }
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', oauth.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set(
    'scope',
    'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email'
  );
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('include_granted_scopes', 'true');
  if (oauth.loginHint) {
    url.searchParams.set('login_hint', oauth.loginHint);
  }
  url.searchParams.set('state', params.state);
  return url.toString();
}

export async function exchangeGoogleOAuthCode(params: {
  code: string;
  redirectUri: string;
  connectedBy?: string | null;
}): Promise<{ connectedEmail: string | null; rootFolderId: string | null }> {
  const oauth = getGoogleOAuthClientConfig();
  if (!oauth.clientId || !oauth.clientSecret) {
    throw new Error('[GoogleDrive OAuth] Missing GOOGLE_OAUTH_CLIENT_ID or GOOGLE_OAUTH_CLIENT_SECRET.');
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: params.code,
      client_id: oauth.clientId,
      client_secret: oauth.clientSecret,
      redirect_uri: params.redirectUri,
      grant_type: 'authorization_code',
    }).toString(),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`[GoogleDrive OAuth] Code exchange failed (${tokenRes.status}): ${errText}`);
  }

  const tokenData = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
  };

  const refreshToken = tokenData.refresh_token || getEffectiveOAuthRefreshToken();
  if (!refreshToken) {
    throw new Error(
      '[GoogleDrive OAuth] Google did not return a refresh_token. Revoke previous app access in myaccount.google.com/permissions and reconnect.'
    );
  }

  let connectedEmail: string | null = oauth.loginHint;
  if (tokenData.access_token) {
    try {
      const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      });
      if (userRes.ok) {
        const userJson = (await userRes.json()) as { email?: string };
        if (userJson?.email) connectedEmail = userJson.email;
      }
    } catch {
      // Non-blocking: fallback to loginHint
    }
  }

  let rootFolderId = process.env.GOOGLE_DRIVE_FOLDER_ID || null;
  if (!rootFolderId && tokenData.access_token) {
    try {
      rootFolderId = await ensureRootBackupFolder(tokenData.access_token, null);
    } catch {
      // Folder will be ensured on first backup run
    }
  }

  const nowIso = new Date().toISOString();
  const encryptedRefreshToken = encryptForStorage(refreshToken);
  cachedOAuthConnection = {
    refreshToken,
    connectedEmail,
    rootFolderId,
    connectedAt: nowIso,
  };

  // Persist locally in dev/fallback
  try {
    if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.writeFileSync(
      LOCAL_OAUTH_CACHE_FILE,
      JSON.stringify(
        {
          connected_email: connectedEmail,
          encrypted_refresh_token: encryptedRefreshToken,
          root_folder_id: rootFolderId,
          connected_at: nowIso,
        },
        null,
        2
      ),
      'utf8'
    );
  } catch {
    // Ephemeral filesystems may ignore
  }

  // Persist durably in Supabase (service_role only)
  try {
    await supabase.from('google_drive_connections').upsert({
      id: 'default',
      provider: 'oauth2',
      connected_email: connectedEmail,
      encrypted_refresh_token: encryptedRefreshToken,
      root_folder_id: rootFolderId,
      connected_by: params.connectedBy || 'super_admin',
      connected_at: nowIso,
      updated_at: nowIso,
    });
  } catch (dbErr: any) {
    console.warn('[GoogleDrive OAuth] Could not persist to google_drive_connections table:', dbErr?.message || dbErr);
  }

  return { connectedEmail, rootFolderId };
}

export async function disconnectGoogleOAuth(): Promise<void> {
  cachedOAuthConnection = null;
  try {
    if (fs.existsSync(LOCAL_OAUTH_CACHE_FILE)) fs.unlinkSync(LOCAL_OAUTH_CACHE_FILE);
  } catch {}
  try {
    await supabase.from('google_drive_connections').delete().eq('id', 'default');
  } catch {}
}

export async function getGoogleOAuthAccessToken(): Promise<string> {
  await refreshGoogleDriveConnectionFromDb();
  const oauth = getGoogleOAuthClientConfig();
  const refreshToken = getEffectiveOAuthRefreshToken();
  if (!oauth.clientId || !oauth.clientSecret || !refreshToken) {
    throw new Error('[GoogleDrive OAuth] OAuth client credentials or refresh token not configured.');
  }

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: oauth.clientId,
      client_secret: oauth.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
  });

  if (!res.ok) {
    const errText = await res.text();
    if (errText.includes('invalid_grant')) {
      throw new Error(
        '[GoogleDrive OAuth] Refresh token expired or revoked. Make sure Google OAuth Consent Screen is set to "In production" (not Testing, which expires after 7 days), then reconnect in Admin Settings.'
      );
    }
    throw new Error(`[GoogleDrive OAuth] Access token refresh failed (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

/**
 * Generates an OAuth2 access token for Google Drive API using RS256 signed JWT (Service Account)
 */
export async function getGoogleServiceAccountToken(): Promise<string> {
  const cfg = getGoogleDriveConfig();
  if (!cfg.serviceAccountEmail || !cfg.privateKey) {
    throw new Error('[GoogleDrive] Service account credentials are not configured in environment.');
  }

  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const claimSet = {
    iss: cfg.serviceAccountEmail,
    scope: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive',
    aud: 'https://oauth2.googleapis.com/token',
    exp: now + 3600,
    iat: now,
  };

  const base64Url = (obj: any) =>
    Buffer.from(JSON.stringify(obj))
      .toString('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');

  const unsignedToken = `${base64Url(header)}.${base64Url(claimSet)}`;

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsignedToken);
  const signature = signer
    .sign(cfg.privateKey, 'base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const jwtAssertion = `${unsignedToken}.${signature}`;

  const tokenUrl = 'https://oauth2.googleapis.com/token';
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: jwtAssertion,
  });

  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`[GoogleDrive] Token exchange failed (${response.status}): ${errorText}`);
  }

  const data = (await response.json()) as { access_token: string };
  return data.access_token;
}

/**
 * Unified access token resolver: prefers OAuth2 user connection, falls back to Service Account.
 */
export async function getGoogleDriveAccessToken(): Promise<{
  token: string;
  authMode: 'oauth2' | 'service_account';
}> {
  await refreshGoogleDriveConnectionFromDb();
  const oauth = getGoogleOAuthClientConfig();
  if (oauth.clientId && oauth.clientSecret && getEffectiveOAuthRefreshToken()) {
    const token = await getGoogleOAuthAccessToken();
    return { token, authMode: 'oauth2' };
  }
  const token = await getGoogleServiceAccountToken();
  return { token, authMode: 'service_account' };
}

/**
 * Finds or creates "LogicWhile LiRE Backups" root folder when GOOGLE_DRIVE_FOLDER_ID is omitted.
 */
export async function ensureRootBackupFolder(
  token: string,
  configuredFolderId?: string | null
): Promise<string | null> {
  if (configuredFolderId) return configuredFolderId;

  const q = encodeURIComponent(
    "name='LogicWhile LiRE Backups' and mimeType='application/vnd.google-apps.folder' and trashed=false"
  );
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=1`,
    { headers: { Authorization: `Bearer ${token}` } }
  );

  if (searchRes.ok) {
    const searchJson = (await searchRes.json()) as { files?: Array<{ id: string; name: string }> };
    if (searchJson.files && searchJson.files.length > 0) {
      return searchJson.files[0].id;
    }
  }

  const created = await createDriveFolder(token, 'LogicWhile LiRE Backups', null);
  return created.id;
}

/**
 * Creates a folder in Google Drive
 */
export async function createDriveFolder(
  token: string,
  name: string,
  parentId?: string | null
): Promise<{ id: string; name: string }> {
  const metadata: any = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (parentId) {
    metadata.parents = [parentId];
  }

  const res = await fetch('https://www.googleapis.com/drive/v3/files', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(metadata),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`[GoogleDrive] Failed to create folder "${name}": ${err}`);
  }

  return (await res.json()) as { id: string; name: string };
}

/**
 * Uploads a file (Buffer or stream) to Google Drive via multipart upload
 */
export async function uploadFileToDrive(
  token: string,
  fileName: string,
  mimeType: string,
  content: Buffer,
  parentId?: string | null
): Promise<{ id: string; name: string }> {
  const metadata: any = {
    name: fileName,
  };
  if (parentId) {
    metadata.parents = [parentId];
  }

  const boundary = `-------LogicWhileLiREBoundary${Date.now()}`;
  const delimiter = `\r\n--${boundary}\r\n`;
  const closeDelimiter = `\r\n--${boundary}--`;

  const multipartBody = Buffer.concat([
    Buffer.from(
      `${delimiter}Content-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(
        metadata
      )}\r\n`
    ),
    Buffer.from(
      `${delimiter}Content-Type: ${mimeType}\r\nContent-Transfer-Encoding: base64\r\n\r\n`
    ),
    Buffer.from(content.toString('base64')),
    Buffer.from(closeDelimiter),
  ]);

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
        'Content-Length': String(multipartBody.length),
      },
      body: multipartBody,
    }
  );

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`[GoogleDrive] Failed to upload file "${fileName}": ${err}`);
  }

  return (await res.json()) as { id: string; name: string };
}

/**
 * Recursively uploads a local folder tree into Google Drive
 */
export async function uploadDirectoryToDrive(
  token: string,
  localDirPath: string,
  parentDriveFolderId: string
): Promise<number> {
  let count = 0;
  const entries = fs.readdirSync(localDirPath, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(localDirPath, entry.name);
    if (entry.isDirectory()) {
      const folder = await createDriveFolder(token, entry.name, parentDriveFolderId);
      count += await uploadDirectoryToDrive(token, fullPath, folder.id);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      let mimeType = 'application/octet-stream';
      if (ext === '.xlsx') mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      else if (ext === '.csv') mimeType = 'text/csv';
      else if (ext === '.pdf') mimeType = 'application/pdf';
      else if (ext === '.json') mimeType = 'application/json';
      else if (ext === '.zip') mimeType = 'application/zip';
      else if (ext === '.log' || ext === '.txt') mimeType = 'text/plain';

      const fileBuffer = fs.readFileSync(fullPath);
      await uploadFileToDrive(token, entry.name, mimeType, fileBuffer, parentDriveFolderId);
      count++;
    }
  }

  return count;
}
