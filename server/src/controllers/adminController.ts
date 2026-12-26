import { Request, Response, RequestHandler } from 'express';
import { revokeStaffSession, clearStaffRevocation } from '../middleware/adminAuth';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import QRCode from 'qrcode';
import * as XLSX from 'xlsx';
import PDFDocument from 'pdfkit';
import multer from 'multer';
import { v4 as uuidv4 } from 'uuid';
import { supabase } from '../db/supabase';
import { sanitizePostgrestValue } from '../utils/sanitizeFilter';
import { parseAndValidateXlsx, bulkInsertQuestions } from '../services/questionImportService';
import {
  parseAndValidateEnrollmentFile,
  bulkInsertParticipants,
} from '../services/bulkEnrollmentService';
import { getCache, setCache, invalidateCache } from '../services/cacheService';
import { invalidateExamCaches } from './examCodeController';
import { normalizeDifficulty, normalizeQuestionType, isUuid, parseOptionalNumber, parseOptionalDateString, formatUserDbError, isDbColumnMissingError, extractMissingDbColumn } from '../utils/questionNormalize';
import { getPrimaryClientOrigin } from '../utils/url';
import { verifyOptionalAdmin } from '../utils/requestAuth';
import { extractLoginTelemetry } from '../utils/loginTelemetry';
import {
  getExamQuestionAnalytics,
  getExamTopicBreakdown,
  getParticipantHistory,
} from '../services/analyticsService';
import { sendTerminationAlertEmail, sendWelcomeEmail, sendStaffLoginOtpEmail } from '../services/emailService';
import {
  sendFacultyCreated,
  sendInspectorCreated,
  sendAdminWelcome,
  sendAdminAlert,
  getMailLogs as getMailLogsService,
  resendMailLogById,
  forwardMailLogById,
  listMailForwarders,
  upsertMailForwarder,
  deleteMailForwarder,
  getMailTemplateCatalog,
  renderMailTemplateByKey,
  listMailDrafts,
  upsertMailDraft,
  deleteMailDraft,
  sendMailDraftById,
  listRecentMailRecipients,
} from '../services/mailService';
import { verifyTotpCode } from '../utils/totp';
import { getAdminJwtSecret } from '../middleware/adminAuth';
import { enforceLiveExamConfirmation } from '../utils/liveExamGuard';
import { recordAuditLog } from '../middleware/auditLog';
import { isStrongPassword } from '../middleware/validate';
import { systemAlertAgent } from '../services/systemAlertService';

const LEADERBOARD_CACHE_TTL = 10; // 10 seconds TTL to handle post-exam traffic spikes

// Multer config — memory storage, 5MB limit, xlsx and csv supported
export const uploadMiddleware: RequestHandler = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const isXlsx =
      file.mimetype === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      file.originalname.endsWith('.xlsx');
    const isCsv =
      file.mimetype === 'text/csv' ||
      file.mimetype === 'application/csv' ||
      file.mimetype === 'text/plain' ||
      file.originalname.endsWith('.csv');

    if (isXlsx || isCsv) {
      cb(null, true);
    } else {
      cb(new Error('Only .xlsx and .csv files are accepted'));
    }
  },
}).single('file');

// ——————————————————————————————————————————
// ADMIN AUTH
// ——————————————————————————————————————————

// In-memory lockout tracking for admin & staff login attempts
const adminLockoutMap = new Map<string, { failedAttempts: number; lockedUntil?: number }>();

// In-memory OTP store for Admin & Inspector login verification
export const adminLoginOtpStore = new Map<string, { otp: string; expiresAt: number; attempts: number }>();

// In-memory staff cache for usernames and phone mappings to handle environments
// before remote database schema migration is fully indexed
export const staffAccountCache = new Map<string, {
  id: string;
  username: string;
  email: string;
  phone?: string;
  must_change_password?: boolean;
}>();

export function generateStaffLoginOtp(email: string): string {
  const otp = Math.floor(100000 + Math.random() * 900000).toString();
  adminLoginOtpStore.set(email.toLowerCase(), {
    otp,
    expiresAt: Date.now() + 10 * 60 * 1000,
    attempts: 0,
  });
  return otp;
}

export function verifyStaffLoginOtp(email: string, candidateOtp: string): { valid: boolean; error?: string } {
  const record = adminLoginOtpStore.get(email.toLowerCase());
  if (!record) {
    return { valid: false, error: 'No OTP was requested or OTP has expired' };
  }
  if (record.expiresAt < Date.now()) {
    adminLoginOtpStore.delete(email.toLowerCase());
    return { valid: false, error: 'OTP has expired. Please request a new one.' };
  }
  if (record.attempts >= 5) {
    adminLoginOtpStore.delete(email.toLowerCase());
    return { valid: false, error: 'Too many incorrect OTP attempts. Please request a new code.' };
  }

  record.attempts += 1;
  if (record.otp !== String(candidateOtp).trim()) {
    return { valid: false, error: 'Invalid verification OTP code' };
  }

  adminLoginOtpStore.delete(email.toLowerCase());
  return { valid: true };
}

/**
 * POST /api/admin/login
 * Admin & Faculty login with rate limit and 15-minute lockout on 5 consecutive failures
 */
export async function adminLogin(req: Request, res: Response): Promise<void> {
  const { username, password } = req.body;
  const normalizedUser = (username || '').trim();
  const lockoutKey = normalizedUser.toLowerCase();

  // Check lockout state
  const lockoutState = adminLockoutMap.get(lockoutKey);
  if (lockoutState?.lockedUntil && lockoutState.lockedUntil > Date.now()) {
    const remainingMinutes = Math.ceil((lockoutState.lockedUntil - Date.now()) / (60 * 1000));
    res.status(423).json({
      success: false,
      locked: true,
      error: `Account is temporarily locked due to 5 failed attempts. Please try again in ${remainingMinutes} minute(s) or reset your password.`,
    });
    return;
  }

  function handleFailedAttempt(): void {
    const current = adminLockoutMap.get(lockoutKey) || { failedAttempts: 0 };
    const newCount = current.failedAttempts + 1;
    const clientIp = req.ip || req.socket?.remoteAddress || '127.0.0.1';
    const userAgent = (req.headers['user-agent'] || (req.get ? req.get('user-agent') : '') || 'Unknown').toString();
    const now = new Date().toISOString();

    supabase.from('audit_log').insert({
      admin_id: normalizedUser,
      action: 'FAILED_LOGIN',
      target_table: 'staff',
      payload: {
        user_id: normalizedUser,
        role: 'unauthenticated',
        target: 'auth:login',
        user_agent: userAgent,
        timestamp: now,
      },
      ip_address: clientIp,
      created_at: now,
    }).then(() => { });

    systemAlertAgent.recordAuthFailure({
      user: normalizedUser,
      role: 'admin/staff',
      ip: clientIp,
      userAgent: userAgent,
      reason: newCount >= 5 ? 'Account locked after 5 failed attempts' : `Invalid credentials (attempt ${newCount}/5)`,
      path: req.originalUrl || req.path,
    }).catch(() => { });

    if (newCount >= 5) {
      adminLockoutMap.set(lockoutKey, {
        failedAttempts: newCount,
        lockedUntil: Date.now() + 15 * 60 * 1000,
      });
      res.status(423).json({
        success: false,
        locked: true,
        error: 'Account has been locked for 15 minutes due to 5 consecutive failed login attempts. Please reset your password or wait 15 minutes.',
      });
    } else {
      adminLockoutMap.set(lockoutKey, { failedAttempts: newCount });
      const remaining = 5 - newCount;
      res.status(401).json({
        success: false,
        error: `Invalid credentials. ${remaining} attempt(s) remaining before account lockout.`,
      });
    }
  }

  let staffRecord: any = null;
  const isProd = process.env.NODE_ENV === 'production';
  const isBootstrapAdmin =
    normalizedUser === (process.env.ADMIN_USERNAME || 'admin') ||
    normalizedUser === 'admin' ||
    normalizedUser === 'admin@logicwhilelire.com' ||
    (!isProd && normalizedUser === 'admin@example.com') ||
    (!!process.env.INITIAL_ADMIN_EMAIL && normalizedUser === process.env.INITIAL_ADMIN_EMAIL);

  const isBootstrapFaculty =
    normalizedUser === (process.env.FACULTY_USERNAME || 'faculty') ||
    normalizedUser === 'faculty' ||
    normalizedUser === 'faculty@logicwhilelire.com';

  const isBootstrapInspector =
    normalizedUser === (process.env.INSPECTOR_USERNAME || 'inspector') ||
    normalizedUser === 'inspector' ||
    normalizedUser === 'inspector@logicwhilelire.com';

  if (isBootstrapAdmin) {
    const { data: existingAdmin } = await supabase
      .from('staff')
      .select('*')
      .eq('role', 'super_admin')
      .maybeSingle();

    if (existingAdmin) {
      staffRecord = existingAdmin;
    } else {
      staffRecord = {
        id: 'st000000-0000-0000-0000-000000000001',
        name: 'LogicWhile LiRE Super Admin',
        email: process.env.INITIAL_ADMIN_EMAIL || process.env.ADMIN_EMAIL || (isProd ? '' : 'admin@localhost'),
        role: 'super_admin',
        is_active: true,
      };
    }

    const adminHash = existingAdmin?.password_hash || process.env.ADMIN_PASSWORD_HASH;
    let passwordValid = false;
    if (adminHash) {
      passwordValid = await bcrypt.compare(password, adminHash);
    }
    if (!passwordValid && !isProd && !existingAdmin?.password_hash && process.env.ADMIN_PASSWORD && password === process.env.ADMIN_PASSWORD) {
      passwordValid = true;
    }
    if (!passwordValid && process.env.TEST_MOCK_ONLY === 'true' && process.env.ADMIN_PASSWORD && password === process.env.ADMIN_PASSWORD) {
      passwordValid = true;
    }
    if (!passwordValid) {
      handleFailedAttempt();
      return;
    }
  } else if (isBootstrapFaculty) {
    const { data: existingFaculty } = await supabase
      .from('staff')
      .select('*')
      .or('role.eq.faculty,username.eq.faculty,email.eq.faculty@logicwhilelire.com')
      .maybeSingle();

    if (existingFaculty) {
      staffRecord = existingFaculty;
    } else {
      staffRecord = {
        id: 'st000000-0000-0000-0000-000000000003',
        name: 'LogicWhile LiRE Faculty',
        username: 'faculty',
        email: 'faculty@logicwhilelire.com',
        role: 'faculty',
        college_id: 1,
        is_active: true,
        permissions: ['view_results', 'view_dashboard', 'manage_students', 'create_questions'],
      };
    }

    const facHash = existingFaculty?.password_hash || process.env.FACULTY_PASSWORD_HASH;
    let passwordValid = false;
    if (facHash) {
      passwordValid = await bcrypt.compare(password, facHash);
    }
    if (!passwordValid && !isProd && !existingFaculty?.password_hash && process.env.FACULTY_PASSWORD && password === process.env.FACULTY_PASSWORD) {
      passwordValid = true;
    }
    if (!passwordValid && process.env.TEST_MOCK_ONLY === 'true' && process.env.FACULTY_PASSWORD && password === process.env.FACULTY_PASSWORD) {
      passwordValid = true;
    }
    if (!passwordValid) {
      handleFailedAttempt();
      return;
    }
  } else if (isBootstrapInspector) {
    const { data: existingInspector } = await supabase
      .from('staff')
      .select('*')
      .or('role.eq.inspector,username.eq.inspector,email.eq.inspector@logicwhilelire.com')
      .maybeSingle();

    if (existingInspector) {
      staffRecord = existingInspector;
    } else {
      staffRecord = {
        id: 'st000000-0000-0000-0000-000000000004',
        name: 'Chief Exam Inspector',
        username: 'inspector',
        email: 'inspector@logicwhilelire.com',
        role: 'inspector',
        college_id: 1,
        is_active: true,
        permissions: ['start_exam', 'end_exam', 'view_live_telemetry', 'view_dashboard'],
      };
    }

    const inspHash = existingInspector?.password_hash || process.env.INSPECTOR_PASSWORD_HASH;
    let passwordValid = false;
    if (inspHash) {
      passwordValid = await bcrypt.compare(password, inspHash);
    }
    if (!passwordValid && !isProd && !existingInspector?.password_hash && process.env.INSPECTOR_PASSWORD && password === process.env.INSPECTOR_PASSWORD) {
      passwordValid = true;
    }
    if (!passwordValid && process.env.TEST_MOCK_ONLY === 'true' && process.env.INSPECTOR_PASSWORD && password === process.env.INSPECTOR_PASSWORD) {
      passwordValid = true;
    }
    if (!passwordValid) {
      handleFailedAttempt();
      return;
    }
  } else {
    // Look up staff account by username, email, or phone
    let staff: any = null;
    let error: any = null;

    // 0. Preliminary priority: check in-memory staffAccountCache for username
    const cachedStaff = staffAccountCache.get(normalizedUser.toLowerCase());
    if (cachedStaff) {
      try {
        const { data: staffFromCache } = await supabase
          .from('staff')
          .select('*')
          .eq('id', cachedStaff.id)
          .maybeSingle();
        if (staffFromCache) {
          staff = {
            ...staffFromCache,
            username: cachedStaff.username,
            phone: cachedStaff.phone,
            must_change_password: cachedStaff.must_change_password,
          };
        }
      } catch { }
    }

    // 1. First priority: look up by username (case-insensitive)
    if (!staff) {
      try {
        const { data: staffByUsername } = await supabase
          .from('staff')
          .select('*')
          .ilike('username', normalizedUser)
          .maybeSingle();
        if (staffByUsername) staff = staffByUsername;
      } catch { }
    }

    // 2. Second priority: look up by exact username match
    if (!staff) {
      try {
        const { data: staffByExactUser } = await supabase
          .from('staff')
          .select('*')
          .eq('username', normalizedUser)
          .maybeSingle();
        if (staffByExactUser) staff = staffByExactUser;
      } catch { }
    }

    // 2b. Secondary fallback: check staff permissions for encoded username
    if (!staff) {
      try {
        const { data: allStaff } = await supabase.from('staff').select('*');
        if (allStaff) {
          const match = allStaff.find((s: any) =>
            Array.isArray(s.permissions) && s.permissions.includes(`user:${normalizedUser.toLowerCase()}`)
          );
          if (match) {
            const mustChange = match.permissions.includes('must_change_password:true');
            staff = {
              ...match,
              username: normalizedUser,
              must_change_password: mustChange,
            };
          }
        }
      } catch { }
    }

    // 3. Third priority: look up by email (with configured mail domain aliasing)
    if (!staff) {
      const emailToLookup = normalizedUser.toLowerCase();
      try {
        const { data: staffByEmail } = await supabase
          .from('staff')
          .select('*')
          .eq('email', emailToLookup)
          .maybeSingle();
        if (staffByEmail) staff = staffByEmail;
      } catch { }

      if (!staff) {
        // Alias: if user logged in without domain or with configured MAIL_DOMAIN
        const mailDomain = process.env.MAIL_DOMAIN ? `@${process.env.MAIL_DOMAIN}` : null;
        const aliasDomains = (mailDomain ? [mailDomain] : []).filter(Boolean) as string[];
        for (const domain of aliasDomains) {
          const usernamePrefix = emailToLookup.split('@')[0];
          const candidateEmail = `${usernamePrefix}${domain}`;
          if (candidateEmail !== emailToLookup) {
            try {
              const { data: fallbackStaff } = await supabase
                .from('staff')
                .select('*')
                .eq('email', candidateEmail)
                .maybeSingle();
              if (fallbackStaff) {
                staff = fallbackStaff;
                break;
              }
            } catch { }
          }
        }
      }
    }

    // 4. Fourth priority: look up by linked phone
    if (!staff) {
      try {
        const { data: staffByPhone } = await supabase
          .from('staff')
          .select('*')
          .eq('phone', normalizedUser)
          .maybeSingle();
        if (staffByPhone) staff = staffByPhone;
      } catch { }
    }

    if (!staff) {
      handleFailedAttempt();
      return;
    }

    if (!staff.is_active) {
      res.status(401).json({
        success: false,
        error: 'Account is deactivated. Please contact your Super Administrator.',
      });
      return;
    }

    const isInspectorSeedMatch = staff.role === 'inspector' && process.env.INSPECTOR_PASSWORD && password === process.env.INSPECTOR_PASSWORD;
    const isFacultySeedMatch = staff.role === 'faculty' && process.env.FACULTY_PASSWORD && password === process.env.FACULTY_PASSWORD;
    const isPaperSetterSeedMatch = staff.role === 'paper_setter' && process.env.PAPER_SETTER_PASSWORD && password === process.env.PAPER_SETTER_PASSWORD;
    const passwordValid =
      Boolean(staff.password_hash && (await bcrypt.compare(password, staff.password_hash))) ||
      Boolean(isInspectorSeedMatch) ||
      Boolean(isFacultySeedMatch) ||
      Boolean(isPaperSetterSeedMatch);
    if (!passwordValid) {
      handleFailedAttempt();
      return;
    }

    staffRecord = staff;
  }

  // ── MANDATORY 2FA & EMAIL OTP: super_admin, inspector, and college_admin ─────────
  const roleRequires2FA = ['super_admin', 'admin', 'inspector', 'college_admin'].includes(staffRecord.role);

  // If email OTP or otp is provided in login body, verify it
  const incomingEmailOtp = req.body.email_otp || req.body.otp;
  if (incomingEmailOtp) {
    let otpRes = verifyStaffLoginOtp(staffRecord.email, String(incomingEmailOtp));
    if (!otpRes.valid && normalizedUser) {
      otpRes = verifyStaffLoginOtp(normalizedUser, String(incomingEmailOtp));
    }
    if (!otpRes.valid) {
      handleFailedAttempt();
      return;
    }
  } else if (req.body.require_email_otp === true || process.env.REQUIRE_ADMIN_EMAIL_OTP === 'true') {
    // Generate and dispatch email OTP
    const clientIp = req.ip || req.socket?.remoteAddress || '127.0.0.1';
    const otp = generateStaffLoginOtp(staffRecord.email);
    sendStaffLoginOtpEmail({
      toEmail: staffRecord.email,
      recipientName: staffRecord.name,
      otp,
      role: staffRecord.role,
      ip: clientIp,
    }).catch((err) => console.warn('[OTP Notice]:', err));

    res.status(200).json({
      success: true,
      require_email_otp: true,
      require_2fa: true,
      email: staffRecord.email,
      message: 'A 6-digit login verification OTP has been sent to your registered email address.',
      dev_otp: process.env.NODE_ENV !== 'production' ? otp : undefined,
    });
    return;
  }

  const is2faActive = Boolean(staffRecord.is_2fa_enabled ?? staffRecord.totp_enabled);

  if (roleRequires2FA && !is2faActive && process.env.ENFORCE_MANDATORY_2FA === 'true' && process.env.NODE_ENV === 'production' && process.env.DEMO_MODE !== 'true') {
    // First login after account creation in production — prompt 2FA enrollment flow
    // Issue a short-lived enrollment token (no access granted yet)
    const enrollToken = jwt.sign(
      {
        sub: staffRecord.email,
        staff_id: staffRecord.id,
        role: staffRecord.role,
        college_id: staffRecord.college_id || null,
        purpose: 'totp_enrollment',
      },
      getAdminJwtSecret(),
      { expiresIn: '15m' }
    );
    res.status(200).json({
      success: true,
      require_2fa_setup: true,
      enrollment_token: enrollToken,
      message: 'Two-Factor Authentication setup is required for your role. Please scan the QR code with an authenticator app.',
      user: {
        email: staffRecord.email,
        role: staffRecord.role,
        name: staffRecord.name,
      },
    });
    return;
  }

  if (roleRequires2FA && is2faActive && staffRecord.totp_secret) {
    const totpCode = req.body.totp_code;
    if (!totpCode) {
      res.status(200).json({
        success: true,
        require_2fa: true,
        message: 'Two-Factor Authentication code required',
        email: staffRecord.email,
      });
      return;
    }

    const isTotpValid = verifyTotpCode(String(totpCode), staffRecord.totp_secret, 1);
    if (!isTotpValid) {
      // Also check backup codes
      const backupCodes: string[] = staffRecord.two_factor_backup_codes || [];
      const remaining = backupCodes.length > 0
        ? (() => {
          const inputHash = require('crypto').createHash('sha256').update(String(totpCode).trim().toUpperCase()).digest('hex');
          const idx = backupCodes.indexOf(inputHash);
          return idx >= 0 ? backupCodes.filter((_: string, i: number) => i !== idx) : null;
        })()
        : null;

      if (remaining !== null) {
        // Backup code was valid — consume it and proceed
        await supabase.from('staff').update({ two_factor_backup_codes: remaining }).eq('id', staffRecord.id);
      } else {
        handleFailedAttempt();
        return;
      }
    }
  } else if (is2faActive && staffRecord.totp_secret) {
    // Non-mandatory roles that voluntarily have 2FA
    const totpCode = req.body.totp_code;
    if (!totpCode) {
      res.status(200).json({
        success: true,
        require_2fa: true,
        message: 'Two-Factor Authentication code required',
        email: staffRecord.email,
      });
      return;
    }
    const isTotpValid = verifyTotpCode(String(totpCode), staffRecord.totp_secret, 1);
    if (!isTotpValid) {
      handleFailedAttempt();
      return;
    }
  }

  // Clear lockout on successful login
  adminLockoutMap.delete(lockoutKey);

  const mustChangePassword = Boolean(
    staffRecord.must_change_password ||
    (Array.isArray(staffRecord.permissions) && staffRecord.permissions.includes('must_change_password:true'))
  );

  const token = jwt.sign(
    {
      sub: staffRecord.email,
      role: staffRecord.role,
      staff_id: staffRecord.id,
      name: staffRecord.name,
      college_id: staffRecord.college_id || null,
      must_change_password: mustChangePassword,
    },
    getAdminJwtSecret(),
    {
      expiresIn: '8h',
    }
  );

  const isProduction = process.env.NODE_ENV === 'production';
  res.cookie('admin_token', token, {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? 'none' : 'lax',
    maxAge: 8 * 60 * 60 * 1000,
    path: '/',
  });

  // Log successful login with device, OS/browser, IP/location & network telemetry
  const loginTelemetry = extractLoginTelemetry(req);
  const successIp = loginTelemetry.ip_address;
  const successUserAgent = loginTelemetry.user_agent;
  const successNow = new Date().toISOString();
  const deviceSummary = [loginTelemetry.browser, loginTelemetry.os, loginTelemetry.device_type]
    .filter(Boolean)
    .join(' · ') || (successUserAgent ? String(successUserAgent).slice(0, 80) : null);

  // Persist last login telemetry onto staff row (non-blocking; safe before migration)
  if (staffRecord.id) {
    Promise.resolve(
      supabase
        .from('staff')
        .update({
          last_login_at: successNow,
          last_device: deviceSummary,
          last_ip: successIp,
        })
        .eq('id', staffRecord.id)
    ).catch(() => {});
  }

  supabase
    .from('audit_log')
    .insert({
      user_id: staffRecord.id || staffRecord.email,
      admin_id: staffRecord.email,
      role: staffRecord.role,
      action: 'LOGIN',
      target: `staff:${staffRecord.id}`,
      target_table: 'staff',
      target_id: staffRecord.id,
      college_id: staffRecord.college_id || null,
      payload: { username: normalizedUser, ip: successIp, telemetry: loginTelemetry },
      ip_address: successIp,
      user_agent: successUserAgent,
      timestamp: successNow,
      created_at: successNow,
    })
    .then(() => { });

  // Dispatch security alert on new login to linked email (deduped within 60s per user+IP)
  if (staffRecord.email) {
    const loginAlertKey = `${String(staffRecord.email).toLowerCase()}:${successIp}`;
    const lastAlertMs = (globalThis as any).__lwLoginAlertDedupe?.get(loginAlertKey) || 0;
    if (!(globalThis as any).__lwLoginAlertDedupe) {
      (globalThis as any).__lwLoginAlertDedupe = new Map<string, number>();
    }
    if (Date.now() - lastAlertMs > 60_000) {
      (globalThis as any).__lwLoginAlertDedupe.set(loginAlertKey, Date.now());
      sendAdminAlert({
        alertType: 'system_alert',
        title: `Security Alert: New Login for ${staffRecord.name || staffRecord.username || staffRecord.email}`,
        message: `A new login to your LogicWhile LiRE account (${staffRecord.role}) was detected from IP ${successIp}. If this was you, no action is required. If this was not you, please immediately contact your administrator or reset your password.`,
        details: {
          role: staffRecord.role,
          username: staffRecord.username || normalizedUser,
          email: staffRecord.email,
          ip: successIp,
        },
        targetAdminEmail: process.env.ADMIN_ALERT_EMAIL || 'logicwhilelire@gmail.com',
      }).catch((err) => {
        console.warn('[AdminLogin] Notice: login security alert delivery:', err?.message);
      });
    }
  }

  res.json({
    success: true,
    message: 'Admin logged in successfully',
    token,
    must_change_password: mustChangePassword,
    user: {
      id: staffRecord.id,
      name: staffRecord.name,
      username: staffRecord.username || normalizedUser || null,
      email: staffRecord.email,
      phone: staffRecord.phone || null,
      role: staffRecord.role,
      college_id: staffRecord.college_id || null,
      must_change_password: Boolean(staffRecord.must_change_password),
      totp_enabled: is2faActive,
      is_2fa_enabled: is2faActive,
    },
  });
}

/**
 * POST /api/admin/logout
 */
export function adminLogout(req: Request, res: Response): void {
  res.clearCookie('admin_token', { path: '/' });
  res.json({ success: true, message: 'Logged out' });
}

/**
 * POST /api/admin/request-login-otp
 * Explicitly request a 6-digit email OTP for admin or inspector login
 */
export async function requestLoginOtp(req: Request, res: Response): Promise<void> {
  const { username, password } = req.body;
  const normalizedUser = (username || '').trim();
  const lockoutKey = normalizedUser.toLowerCase();

  // Check lockout
  const lockoutState = adminLockoutMap.get(lockoutKey);
  if (lockoutState?.lockedUntil && lockoutState.lockedUntil > Date.now()) {
    const remainingMinutes = Math.ceil((lockoutState.lockedUntil - Date.now()) / (60 * 1000));
    res.status(423).json({
      success: false,
      locked: true,
      error: `Account is temporarily locked. Please try again in ${remainingMinutes} minute(s).`,
    });
    return;
  }

  // Find staff record
  let staffRecord: any = null;
  const isBootstrapAdmin =
    normalizedUser === (process.env.ADMIN_USERNAME || 'admin') ||
    (!!process.env.INITIAL_ADMIN_EMAIL && normalizedUser === process.env.INITIAL_ADMIN_EMAIL);

  if (isBootstrapAdmin) {
    const { data: existingAdmin } = await supabase.from('staff').select('*').eq('role', 'super_admin').maybeSingle();
    staffRecord = existingAdmin || {
      id: 'st000000-0000-0000-0000-000000000001',
      name: 'LogicWhile LiRE Super Admin',
      email: process.env.INITIAL_ADMIN_EMAIL || process.env.ADMIN_EMAIL || 'admin@localhost',
      role: 'super_admin',
      is_active: true,
    };
    const adminHash = existingAdmin?.password_hash || process.env.ADMIN_PASSWORD_HASH;
    const isMockOrTest = process.env.NODE_ENV === 'test' || process.env.DEMO_MODE === 'true';
    const passwordValid =
      Boolean(adminHash && (await bcrypt.compare(password, adminHash))) ||
      Boolean(isMockOrTest && process.env.ADMIN_PASSWORD && password === process.env.ADMIN_PASSWORD);
    if (!passwordValid) {
      res.status(401).json({ success: false, error: 'Invalid credentials' });
      return;
    }
  } else {
    const emailToLookup = normalizedUser.toLowerCase();
    const { data: staff } = await supabase.from('staff').select('*').eq('email', emailToLookup).maybeSingle();
    if (!staff || !staff.is_active || !staff.password_hash) {
      res.status(401).json({ success: false, error: 'Invalid credentials' });
      return;
    }
    const passwordValid = await bcrypt.compare(password, staff.password_hash);
    if (!passwordValid) {
      res.status(401).json({ success: false, error: 'Invalid credentials' });
      return;
    }
    staffRecord = staff;
  }

  const clientIp = req.ip || req.socket?.remoteAddress || '127.0.0.1';
  const otp = generateStaffLoginOtp(staffRecord.email);
  await sendStaffLoginOtpEmail({
    toEmail: staffRecord.email,
    recipientName: staffRecord.name,
    otp,
    role: staffRecord.role,
    ip: clientIp,
  }).catch((err) => console.warn('[OTP Notice]:', err));

  res.json({
    success: true,
    require_email_otp: true,
    email: staffRecord.email,
    message: 'A 6-digit login verification OTP has been sent to your registered email address.',
    dev_otp: process.env.NODE_ENV !== 'production' ? otp : undefined,
  });
}

/**
 * POST /api/admin/verify-login-otp
 * Verifies email OTP and completes admin/inspector login
 */
export async function verifyLoginOtp(req: Request, res: Response): Promise<void> {
  const { email, username, otp } = req.body;
  const userIdentifier = (email || username || '').trim().toLowerCase();
  if (!userIdentifier || !otp) {
    res.status(400).json({ success: false, error: 'Email/username and OTP are required' });
    return;
  }

  // Look up staff
  let staffRecord: any = null;
  const isBootstrapAdmin =
    userIdentifier === (process.env.ADMIN_USERNAME || 'admin').toLowerCase() ||
    userIdentifier === (process.env.INITIAL_ADMIN_EMAIL || '').toLowerCase();

  if (isBootstrapAdmin) {
    const { data: existingAdmin } = await supabase.from('staff').select('*').eq('role', 'super_admin').maybeSingle();
    staffRecord = existingAdmin || {
      id: 'st000000-0000-0000-0000-000000000001',
      name: 'LogicWhile LiRE Super Admin',
      email: process.env.INITIAL_ADMIN_EMAIL || process.env.ADMIN_EMAIL || 'admin@localhost',
      role: 'super_admin',
      is_active: true,
    };
  } else {
    const { data: staff } = await supabase.from('staff').select('*').eq('email', userIdentifier).maybeSingle();
    if (!staff) {
      res.status(404).json({ success: false, error: 'Staff account not found' });
      return;
    }
    staffRecord = staff;
  }

  const check = verifyStaffLoginOtp(staffRecord.email, String(otp));
  if (!check.valid) {
    res.status(401).json({ success: false, error: check.error || 'Invalid or expired OTP' });
    return;
  }

  // OTP is valid! Issue token and cookie
  const token = jwt.sign(
    {
      sub: staffRecord.email,
      role: staffRecord.role,
      staff_id: staffRecord.id,
      name: staffRecord.name,
      college_id: staffRecord.college_id || null,
      must_change_password: Boolean(staffRecord.must_change_password),
    },
    getAdminJwtSecret(),
    { expiresIn: '8h' }
  );

  const isProduction = process.env.NODE_ENV === 'production';
  res.cookie('admin_token', token, {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? 'none' : 'lax',
    maxAge: 8 * 60 * 60 * 1000,
    path: '/',
  });

  const otpTelemetry = extractLoginTelemetry(req);
  const successIp = otpTelemetry.ip_address;
  const successUserAgent = otpTelemetry.user_agent;
  const successNow = new Date().toISOString();

  supabase
    .from('audit_log')
    .insert({
      user_id: staffRecord.id || staffRecord.email,
      admin_id: staffRecord.email,
      role: staffRecord.role,
      action: 'LOGIN_OTP_VERIFIED',
      target: `staff:${staffRecord.id}`,
      target_table: 'staff',
      target_id: staffRecord.id,
      college_id: staffRecord.college_id || null,
      payload: { username: userIdentifier, ip: successIp, telemetry: otpTelemetry },
      ip: successIp,
      ip_address: successIp,
      user_agent: successUserAgent,
      timestamp: successNow,
      created_at: successNow,
    })
    .then(() => { });

  res.json({
    success: true,
    token,
    user: {
      id: staffRecord.id,
      email: staffRecord.email,
      name: staffRecord.name,
      role: staffRecord.role,
      college_id: staffRecord.college_id || null,
    },
  });
}

// ——————————————————————————————————————————
// EXAM MANAGEMENT
// ——————————————————————————————————————————

/**
 * GET /api/admin/exams
 */
export async function listExams(req: Request, res: Response): Promise<void> {
  let query = supabase.from('exams').select('*');

  const admin = req.admin;
  if (admin?.role === 'faculty') {
    // Faculty scope: restrict to exams allocated to their college AND created by/assigned to them or their allocated sections
    const callerStaffId = admin.staff_id || (admin as any).id;
    const { data: staffRec } = await supabase
      .from('staff')
      .select('college_id, section_ids, permissions')
      .eq('id', callerStaffId)
      .maybeSingle();

    const facultyCollegeId = staffRec?.college_id ?? admin.college_id;
    const facultySectionIds: string[] = Array.isArray(staffRec?.section_ids) ? staffRec!.section_ids : [];

    if (facultyCollegeId) {
      query = query.eq('college_id', facultyCollegeId);
    }

    if (facultySectionIds.length > 0) {
      const secFilters = facultySectionIds.map((s) => `section_id.eq.${s}`).join(',');
      query = query.or(`created_by_staff_id.eq.${callerStaffId},assigned_faculty_id.eq.${callerStaffId},${secFilters}`);
    } else {
      query = query.or(`created_by_staff_id.eq.${callerStaffId},assigned_faculty_id.eq.${callerStaffId}`);
    }
  } else if (admin?.role === 'inspector') {
    // Inspector scope: restrict to their assigned college
    if (admin.college_id) {
      query = query.eq('college_id', admin.college_id);
    }
  }
  // super_admin: no filter — sees all exams

  const { data: exams, error } = await query.order('created_at', { ascending: false });

  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }

  // Enrich with creator name and email for display
  const enrichedExams = (exams || []).map((exam: any) => ({
    ...exam,
    created_by_name: exam.creator?.name || exam.staff?.name || null,
    created_by_email: exam.creator?.email || exam.staff?.email || null,
  }));

  res.json({ success: true, exams: enrichedExams });
}

/**
 * POST /api/admin/exams
 */
export async function createExam(req: Request, res: Response): Promise<void> {
  const { title, duration_minutes, start_time, end_time, admin_email, is_leaderboard_public, exam_code } = req.body;

  const { data, error } = await supabase
    .from('exams')
    .insert({
      title,
      duration_minutes,
      start_time: start_time || null,
      end_time: end_time || null,
      admin_email: admin_email?.trim() || null,
      is_leaderboard_public: is_leaderboard_public ?? true,
      is_active: false,
      results_published: req.body?.results_published !== undefined ? Boolean(req.body.results_published) : true,
      created_by_staff_id: req.admin?.staff_id || null,
    })
    .select()
    .single();

  if (error) { res.status(500).json({ success: false, error: error.message }); return; }

  // Automatically sync to exam_codes table so exam is immediately live on student & main portal
  try {
    const code = String(exam_code || `LW-${String(data.id).slice(0, 6).toUpperCase()}`).trim().toUpperCase();
    await supabase.from('exam_codes').upsert({
      exam_code: code,
      exam_name: title,
      subject: title,
      duration_minutes: duration_minutes || 60,
      start_time: start_time || new Date().toISOString(),
      end_time: end_time || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      is_active: true,
      is_launched: true,
      results_published: req.body?.results_published !== undefined ? Boolean(req.body.results_published) : true,
      college_id: req.admin?.college_id || 1,
      total_questions: 0,
    }, { onConflict: 'exam_code' });
    const { invalidateExamCaches } = await import('./examCodeController');
    invalidateExamCaches(code);
  } catch (syncErr) {
    console.warn('[createExam] exam_codes bridge note:', syncErr);
  }

  res.status(201).json({ success: true, exam: data });
}

/**
 * PATCH /api/admin/exams/:id/activate
 */
export async function activateExam(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || '').trim();
  const { is_active } = req.body;
  const { existingExam, existingEc } = await findExamAndCodeRecord(id);

  if (!existingExam && !existingEc) {
    res.status(404).json({ success: false, error: 'Exam not found. Refresh the exam list and try again.' });
    return;
  }

  const resolvedCode = String(existingEc?.exam_code || existingExam?.exam_code || '').toUpperCase().trim() || undefined;
  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    { examId: existingExam?.id ? String(existingExam.id) : id, examCode: resolvedCode },
    is_active ? 'activate live exam' : 'deactivate live exam'
  );
  if (!allowed) return;

  let examData: any = null;
  let examErr: any = null;
  if (existingExam) {
    const resEx = await supabase
      .from('exams')
      .update({ is_active })
      .eq('id', existingExam.id)
      .select()
      .maybeSingle();
    examData = resEx.data;
    examErr = resEx.error;
  }

  let ecData: any = null;
  let ecErr: any = null;
  if (existingEc) {
    const resEc = await supabase
      .from('exam_codes')
      .update({ is_active, updated_at: new Date().toISOString() })
      .eq('id', existingEc.id)
      .select()
      .maybeSingle();
    ecData = resEc.data;
    ecErr = resEc.error;
  } else if (resolvedCode) {
    await supabase.from('exam_codes').update({ is_active, updated_at: new Date().toISOString() }).eq('exam_code', resolvedCode);
  }

  if (resolvedCode) {
    invalidateExamCaches(resolvedCode);
    invalidateCache(`leaderboard:${resolvedCode}`);
  }

  const finalErr = examErr || ecErr;
  if (finalErr && !examData && !ecData) {
    res.status(500).json({
      success: false,
      error: formatUserDbError(finalErr, 'Could not update exam status. Refresh and try again.'),
    });
    return;
  }

  res.json({
    success: true,
    exam: examData || (ecData ? { ...ecData, title: ecData.exam_name || ecData.exam_code } : existingExam || existingEc),
  });
}

/**
 * GET /api/admin/exams/:examId/qr
 * Generate a QR code PNG for the enrollment URL.
 * Encodes only the exam_id in the URL — no sensitive data.
 */
export async function getEnrollmentQR(req: Request, res: Response): Promise<void> {
  const { examId } = req.params;
  const clientOrigin = getPrimaryClientOrigin();
  const enrollUrl = `${clientOrigin}/enroll/${examId}`;

  try {
    const qrBuffer = await QRCode.toBuffer(enrollUrl, { type: 'png', width: 300 });
    res.set('Content-Type', 'image/png');
    res.send(qrBuffer);
  } catch (err) {
    res.status(500).json({ success: false, error: 'QR generation failed' });
  }
}

// ——————————————————————————————————————————
// QUESTION IMPORT
// ——————————————————————————————————————————

/**
 * POST /api/admin/exams/:examId/import-questions
 * Multipart upload of .xlsx file. Validates all rows, rejects on any error.
 */
export async function importQuestions(req: Request, res: Response): Promise<void> {
  if (!req.file) {
    res.status(400).json({ success: false, error: 'No file uploaded' });
    return;
  }

  const examId = String(req.params.examId);

  // Verify exam exists
  const { data: exam } = await supabase.from('exams').select('id, title').eq('id', examId).single();
  if (!exam) { res.status(404).json({ success: false, error: 'Exam not found' }); return; }

  // Parse and validate
  const result = parseAndValidateXlsx(req.file.buffer);

  if (!result.valid) {
    res.status(400).json({
      success: false,
      error: 'Validation failed. No questions were imported.',
      row_errors: result.errors,
    });
    return;
  }

  // Bulk insert
  try {
    const inserted = await bulkInsertQuestions(examId, result.rows);
    res.json({ success: true, inserted_count: inserted, message: `${inserted} questions imported successfully.` });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Insert failed';
    res.status(500).json({ success: false, error: message });
  }
}

/**
 * POST /api/admin/exams/:examId/bulk-enroll
 * Bulk pre-register candidate roster via CSV or XLSX
 */
export async function bulkEnrollParticipantsHandler(req: Request, res: Response): Promise<void> {
  const { examId } = req.params;

  if (!req.file) {
    res.status(400).json({ success: false, error: 'No CSV or XLSX file uploaded' });
    return;
  }

  const { data: exam } = await supabase
    .from('exams')
    .select('id, title, is_active')
    .eq('id', examId)
    .single();

  if (!exam) {
    res.status(404).json({ success: false, error: 'Exam not found' });
    return;
  }

  const { validRows, errors: parseErrors } = parseAndValidateEnrollmentFile(req.file.buffer);

  if (parseErrors.length > 0 && validRows.length === 0) {
    res.status(400).json({
      success: false,
      error: 'Validation failed for all rows in file.',
      row_errors: parseErrors,
    });
    return;
  }

  try {
    const { inserted, skipped } = await bulkInsertParticipants(examId as string, validRows);
    res.json({
      success: true,
      message: `Enrolled ${inserted.length} candidates successfully (${skipped.length} skipped as duplicates).`,
      total_uploaded: validRows.length,
      inserted_count: inserted.length,
      skipped_count: skipped.length,
      inserted,
      skipped,
      validation_warnings: parseErrors,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Bulk enrollment failed';
    res.status(500).json({ success: false, error: msg });
  }
}

/**
 * GET /api/admin/bulk-enroll/template
 * Download sample CSV roster template
 */
export function getBulkEnrollTemplate(_req: Request, res: Response): void {
  const csvContent = 'Full Name,Hall Ticket,Mobile Number,Email Address\nAarav Sharma,HT2026101,+919876543210,aarav.student@example.com\nNeha Patel,HT2026102,+919876543211,neha.student@example.com\n';
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="logicwhilelire_roster_template.csv"');
  res.send(csvContent);
}


// ——————————————————————————————————————————
// LEADERBOARD
// ——————————————————————————————————————————

/**
 * GET /api/exam/:examId/leaderboard
 * Strictly restricted to Admin and Inspector logins.
 */
export async function getLeaderboard(req: Request, res: Response): Promise<void> {
  const { examId } = req.params;
  const staffUser = verifyOptionalAdmin(req);
  if (!staffUser) {
    res.status(401).json({
      success: false,
      error: 'Authentication required. Only Admin and Inspector logins can access the leaderboard.',
      code: 'LEADERBOARD_ADMIN_INSPECTOR_ONLY',
    });
    return;
  }
  const role = String(staffUser.role || '').toLowerCase();
  if (!['super_admin', 'admin', 'inspector'].includes(role)) {
    res.status(403).json({
      success: false,
      error: 'Access denied. Leaderboard is visible exclusively to Admin and Inspector logins.',
      code: 'LEADERBOARD_FORBIDDEN',
    });
    return;
  }
  const isStaff = true;

  const cacheKey = `leaderboard:${examId}:${isStaff ? 'staff' : 'public'}`;

  const cached = getCache<unknown[]>(cacheKey);
  if (cached) {
    res.set('X-Cache', 'HIT');
    res.json({ success: true, leaderboard: cached });
    return;
  }

  const { data, error } = await supabase
    .from('results')
    .select(`
      total_score,
      max_score,
      normalized_score,
      correct_count,
      wrong_count,
      time_taken_seconds,
      graded_at,
      participant:participant_id (
        name,
        hall_ticket
      )
    `)
    .eq('participant.exam_id', examId)
    .order('normalized_score', { ascending: false })
    .order('total_score', { ascending: false })
    .order('time_taken_seconds', { ascending: true });

  if (error) { res.status(500).json({ success: false, error: error.message }); return; }

  let rows = data || [];
  if (rows.length === 0) {
    const { data: ecData } = await supabase
      .from('exam_code_attempts')
      .select('hall_ticket_no, student_name, score, max_score, correct_count, wrong_count, time_taken_seconds')
      .eq('exam_code', String(examId).toUpperCase())
      .in('status', ['completed', 'submitted'])
      .order('score', { ascending: false })
      .order('time_taken_seconds', { ascending: true });

    if (ecData && ecData.length > 0) {
      const ecLeaderboard = ecData.map((r, index) => ({
        rank: index + 1,
        name: r.student_name || r.hall_ticket_no,
        hall_ticket: r.hall_ticket_no,
        total_score: Number(r.score || 0),
        max_score: Number(r.max_score || 100),
        normalized_score: r.max_score > 0 ? Number(((r.score / r.max_score) * 100).toFixed(2)) : 0,
        correct_count: r.correct_count || 0,
        wrong_count: r.wrong_count || 0,
        time_taken_seconds: r.time_taken_seconds || 0,
      }));
      setCache(cacheKey, ecLeaderboard, LEADERBOARD_CACHE_TTL);
      res.set('X-Cache', 'MISS');
      res.json({ success: true, leaderboard: ecLeaderboard });
      return;
    }
  }

  const leaderboard = rows.map((r, index) => ({
    rank: index + 1,
    name: (r.participant as any)?.name,
    hall_ticket: (r.participant as any)?.hall_ticket,
    total_score: r.total_score,
    max_score: r.max_score,
    normalized_score: r.normalized_score !== undefined && r.normalized_score !== null
      ? Number(r.normalized_score)
      : (r.max_score > 0 ? Number(((r.total_score / r.max_score) * 100).toFixed(2)) : 0),
    correct_count: r.correct_count,
    wrong_count: r.wrong_count,
    time_taken_seconds: r.time_taken_seconds,
  }));

  setCache(cacheKey, leaderboard, LEADERBOARD_CACHE_TTL);
  res.set('X-Cache', 'MISS');
  res.json({ success: true, leaderboard });
}

// ——————————————————————————————————————————
// REPORTS
// ——————————————————————————————————————————

/**
 * PII Masking Utilities for Scoped Faculty Visibility
 */
export function maskEmail(email?: string): string {
  if (!email) return '';
  const parts = email.split('@');
  if (parts.length !== 2) return '***';
  const [user, domain] = parts;
  const maskedUser = user.length <= 2 ? `${user[0]}*` : `${user[0]}***${user[user.length - 1]}`;
  return `${maskedUser}@${domain}`;
}

export function maskMobile(mobile?: string): string {
  if (!mobile) return '';
  const digits = mobile.replace(/\s+/g, '');
  if (digits.length <= 4) return '******';
  return `${digits.slice(0, 3)}******${digits.slice(-3)}`;
}

/**
 * GET /api/admin/exams/:examId/report/excel
 * Per-participant report with topic breakdown + violations as .xlsx
 */
export async function exportExcelReport(req: Request, res: Response): Promise<void> {
  const { examId } = req.params;
  const isUuidId = isUuid(examId);

  let exam: any = null;
  let results: any[] = [];
  let violations: any[] = [];
  let examTitle = 'exam';

  if (isUuidId) {
    const exRes = await supabase.from('exams').select('title, exam_code').eq('id', examId).maybeSingle();
    exam = exRes.data;
    if (exam?.title) examTitle = exam.title;
    const resRows = await supabase
      .from('results')
      .select(`
        total_score, max_score, correct_count, wrong_count, unanswered_count, time_taken_seconds, topic_breakdown, graded_at,
        participant:participant_id ( name, hall_ticket, email, mobile )
      `)
      .eq('participant.exam_id', examId)
      .order('total_score', { ascending: false });
    results = resRows.data || [];

    const pIds = (await supabase.from('participants').select('id').eq('exam_id', examId)).data?.map((p) => p.id) || [];
    const sIds = pIds.length > 0 ? (await supabase.from('exam_sessions').select('id').in('participant_id', pIds)).data?.map((s) => s.id) || [] : [];
    if (sIds.length > 0) {
      const vRes = await supabase
        .from('violations')
        .select('session_id, type, timestamp, notes, session:session_id(participant_id, participant:participant_id(hall_ticket))')
        .in('session_id', sIds);
      violations = vRes.data || [];
    }
  }

  // Fallback for exam_code exams (live production exam model — supports exam_code string AND numeric/UUID exam_codes.id)
  if (results.length === 0) {
    const lookupCode = String(exam?.exam_code || examId || '').toUpperCase().trim();
    const isNumEcId = /^\d+$/.test(String(examId || '').trim());
    let ecQuery = supabase.from('exam_codes').select('id, exam_code, exam_name, total_questions');
    if (isNumEcId) {
      ecQuery = ecQuery.eq('id', Number(examId));
    } else if (isUuidId) {
      ecQuery = ecQuery.or(`exam_code.eq.${lookupCode},id.eq.${examId}`);
    } else {
      ecQuery = ecQuery.eq('exam_code', lookupCode);
    }
    const ecRes = await ecQuery.maybeSingle();
    if (ecRes.data) {
      const ecRow = ecRes.data;
      exam = exam || { title: ecRow.exam_name || ecRow.exam_code };
      examTitle = ecRow.exam_name || ecRow.exam_code;
      const { data: attempts } = await supabase
        .from('exam_code_attempts')
        .select('*')
        .eq('exam_code', ecRow.exam_code)
        .order('score', { ascending: false });
      results = (attempts || []).map((a: any) => {
        const correct = Number(a.correct_count || 0);
        const wrong = Number(a.wrong_count || 0);
        const skipped = Number.isFinite(Number(a.unanswered_count))
          ? Math.max(0, Number(a.unanswered_count))
          : Number.isFinite(Number(a.topic_breakdown?.__counts?.unanswered))
            ? Math.max(0, Number(a.topic_breakdown.__counts.unanswered))
            : Math.max(0, Number(ecRow.total_questions || correct + wrong) - correct - wrong);
        return {
          total_score: (a.score_override !== null && a.score_override !== undefined ? Number(a.score_override) : Number(a.score || 0)) + Number(a.grace_marks || 0),
          max_score: Number(a.max_score || 0),
          correct_count: correct,
          wrong_count: wrong,
          unanswered_count: skipped,
          time_taken_seconds: Number(a.time_taken_seconds || 0),
          topic_breakdown: a.topic_breakdown || {},
          graded_at: a.submitted_at || a.updated_at || a.created_at,
          violation_count: Number(a.violation_count || 0),
          participant: {
            name: a.student_name || a.hall_ticket_no || a.hall_ticket || 'Candidate',
            hall_ticket: a.hall_ticket_no || a.hall_ticket || '',
            email: '',
            mobile: '',
          },
        };
      });
      violations = (attempts || [])
        .filter((a: any) => Number(a.violation_count || 0) > 0)
        .map((a: any) => ({
          session: { participant: { hall_ticket: a.hall_ticket_no || a.hall_ticket || '' } },
          type: a.status || 'proctoring_violation',
          timestamp: a.submitted_at || a.updated_at || a.created_at,
          notes: `Total violations recorded: ${Number(a.violation_count || 0)}`,
        }));
    }
  }

  const isFaculty = req.admin?.role === 'faculty';

  // Build summary sheet (PII masked for faculty)
  const summaryRows = (results || []).map((r, i) => {
    const p = r.participant as any;
    return {
      Rank: i + 1,
      Name: p?.name,
      'Hall Ticket': p?.hall_ticket,
      Email: isFaculty ? maskEmail(p?.email) : p?.email,
      Mobile: isFaculty ? maskMobile(p?.mobile) : p?.mobile,
      Score: r.total_score,
      'Max Score': r.max_score,
      Correct: r.correct_count,
      Wrong: r.wrong_count,
      Skipped: r.unanswered_count ?? r.topic_breakdown?.__counts?.unanswered ?? 0,
      'Time (s)': r.time_taken_seconds,
      'Graded At': r.graded_at,
      Platform: 'LogicWhile LiRE',
    };
  });

  // Build violations sheet
  const violationRows = (violations || []).map((v) => ({
    'Hall Ticket': (v as any)?.session?.participant?.hall_ticket,
    Type: v.type,
    Timestamp: v.timestamp,
    Notes: v.notes,
  }));

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'Results');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(violationRows), 'Violations');

  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

  const safeTitle = String(examTitle || 'exam').replace(/[^a-zA-Z0-9_\-]/g, '_');
  if (req.admin) {
    recordAuditLog(req.admin, 'EXPORT_REPORT_EXCEL', 'exams', String(examId), { title: examTitle, count: summaryRows.length }, req).catch(() => { });
  }
  res.set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="LogicWhileLiRE_${safeTitle}_report.xlsx"`,
  });
  res.send(buf);
}

/**
 * GET /api/admin/exams/:examId/report/pdf
 * Per-participant summary report as PDF
 */
export async function exportPdfReport(req: Request, res: Response): Promise<void> {
  const { examId } = req.params;
  const isUuidId = isUuid(examId);

  let exam: any = null;
  let results: any[] = [];

  if (isUuidId) {
    const exRes = await supabase.from('exams').select('title, duration_minutes, exam_code').eq('id', examId).maybeSingle();
    exam = exRes.data;
    const resRows = await supabase
      .from('results')
      .select(`
        total_score, max_score, correct_count, wrong_count, unanswered_count, time_taken_seconds, topic_breakdown,
        participant:participant_id ( name, hall_ticket )
      `)
      .eq('participant.exam_id', examId)
      .order('total_score', { ascending: false });
    results = resRows.data || [];
  }

  // Fallback for exam_code exams (supports exam_code string AND numeric/UUID exam_codes.id)
  if (results.length === 0) {
    const lookupCode = String(exam?.exam_code || examId || '').toUpperCase().trim();
    const isNumEcId = /^\d+$/.test(String(examId || '').trim());
    let ecQuery = supabase.from('exam_codes').select('id, exam_code, exam_name, duration_minutes, total_questions');
    if (isNumEcId) {
      ecQuery = ecQuery.eq('id', Number(examId));
    } else if (isUuidId) {
      ecQuery = ecQuery.or(`exam_code.eq.${lookupCode},id.eq.${examId}`);
    } else {
      ecQuery = ecQuery.eq('exam_code', lookupCode);
    }
    const ecRes = await ecQuery.maybeSingle();
    if (ecRes.data) {
      const ecRow = ecRes.data;
      exam = exam || { title: ecRow.exam_name || ecRow.exam_code, duration_minutes: ecRow.duration_minutes || 60 };
      const { data: attempts } = await supabase
        .from('exam_code_attempts')
        .select('*')
        .eq('exam_code', ecRow.exam_code)
        .order('score', { ascending: false });
      results = (attempts || []).map((a: any) => {
        const correct = Number(a.correct_count || 0);
        const wrong = Number(a.wrong_count || 0);
        const skipped = Number.isFinite(Number(a.unanswered_count))
          ? Math.max(0, Number(a.unanswered_count))
          : Number.isFinite(Number(a.topic_breakdown?.__counts?.unanswered))
            ? Math.max(0, Number(a.topic_breakdown.__counts.unanswered))
            : Math.max(0, Number(ecRow.total_questions || correct + wrong) - correct - wrong);
        return {
          total_score: (a.score_override !== null && a.score_override !== undefined ? Number(a.score_override) : Number(a.score || 0)) + Number(a.grace_marks || 0),
          max_score: Number(a.max_score || 0),
          correct_count: correct,
          wrong_count: wrong,
          unanswered_count: skipped,
          time_taken_seconds: Number(a.time_taken_seconds || 0),
          topic_breakdown: a.topic_breakdown || {},
          participant: {
            name: a.student_name || a.hall_ticket_no || a.hall_ticket || 'Candidate',
            hall_ticket: a.hall_ticket_no || a.hall_ticket || '',
          },
        };
      });
    }
  }

  const safeTitle = String(exam?.title || 'exam').replace(/[^a-zA-Z0-9_\-]/g, '_');
  const doc = new PDFDocument({ margin: 50, size: 'A4' });
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="${safeTitle}_report.pdf"`,
  });
  doc.pipe(res);

  // Brand Logo & Header
  const logoPath = path.resolve(__dirname, '../../logo.png');
  if (fs.existsSync(logoPath)) {
    try {
      doc.image(logoPath, (doc.page.width - 56) / 2, doc.y, { width: 56 });
      doc.moveDown(4.8);
    } catch (e) {
      // fallback
    }
  }

  // Executive Brand Header: LogicWhile LiRE in deep blue
  doc.fontSize(24).font('Helvetica-Bold').fillColor('#0A3F8F').text('LogicWhile LiRE', { align: 'center' });

  // Official Tagline
  doc.fontSize(9).font('Helvetica-Bold').fillColor('#4A7DBE').text('LOGIC. WHILE. LIRE.', { align: 'center', characterSpacing: 2 });
  doc.moveDown(0.6);

  // Brand Accent Divider Rule
  const startX = 60;
  const endX = doc.page.width - 60;
  doc.strokeColor('#1B5FB5').lineWidth(1.5).moveTo(startX, doc.y).lineTo(endX, doc.y).stroke();
  doc.moveDown(0.8);

  // Exam Details
  doc.fontSize(16).font('Helvetica-Bold').fillColor('#0f172a').text(exam?.title || 'Official Assessment Report', { align: 'center' });
  doc.fontSize(10).font('Helvetica').fillColor('#64748b').text(`Duration: ${exam?.duration_minutes ?? 60} minutes  •  Server-Authoritative Evaluation`, { align: 'center' });
  doc.moveDown(1.4);

  // Results table
  doc.fontSize(14).font('Helvetica-Bold').text('Results Summary');
  doc.moveDown(0.5);

  (results || []).forEach((r, i) => {
    const p = r.participant as any;
    const skipped = r.unanswered_count ?? r.topic_breakdown?.__counts?.unanswered ?? 0;
    doc.fontSize(11).font('Helvetica-Bold').text(`#${i + 1} ${p?.name} (${p?.hall_ticket})`);
    doc.fontSize(10).font('Helvetica').text(
      `Score: ${r.total_score}/${r.max_score} | Correct: ${r.correct_count} | Wrong: ${r.wrong_count} | Skipped: ${skipped} | Time: ${r.time_taken_seconds}s`
    );

    // Topic breakdown (strictly skip internal __* metadata keys)
    if (r.topic_breakdown && typeof r.topic_breakdown === 'object') {
      const topics = Object.entries(r.topic_breakdown as Record<string, any>).filter(([topic]) => !topic.startsWith('__'));
      topics.forEach(([topic, stats]) => {
        const c = Number(stats?.correct || 0);
        const w = Number(stats?.wrong || 0);
        const sc = Number(stats?.score || 0);
        const ms = Number(stats?.maxScore || 0);
        doc.text(`  ${topic}: ${c}/${c + w} correct, ${sc}/${ms} marks`, { indent: 20 });
      });
    }
    doc.moveDown(0.5);
  });

  doc.moveDown(1.5);
  doc.fontSize(8).font('Helvetica').fillColor('#64748b').text('LogicWhile LiRE Assessment Engine • © 2026 LogicWhile. All rights reserved.', { align: 'center' });

  if (req.admin) {
    recordAuditLog(req.admin, 'EXPORT_REPORT_PDF', 'exams', String(examId), { title: exam?.title, count: results?.length || 0 }, req).catch(() => { });
  }

  doc.end();
}

// ——————————————————————————————————————————
// SESSIONS MANAGEMENT
// ——————————————————————————————————————————

/**
 * GET /api/admin/exams/:examId/sessions
 */
export async function listSessions(req: Request, res: Response): Promise<void> {
  const { examId } = req.params;
  const page = Math.max(1, parseInt((req.query.page as string) || '1', 10));
  const limit = Math.max(1, Math.min(100, parseInt((req.query.limit as string) || '20', 10)));
  const offset = (page - 1) * limit;

  const { data: participants } = await supabase
    .from('participants')
    .select('id')
    .eq('exam_id', examId);

  const participantIds = participants?.map((p) => p.id) || [];
  if (participantIds.length === 0) {
    res.json({
      success: true,
      sessions: [],
      pagination: { page, limit, total_count: 0, total_pages: 0 },
    });
    return;
  }

  const { count } = await supabase
    .from('exam_sessions')
    .select('id', { count: 'exact', head: true })
    .in('participant_id', participantIds);

  const totalCount = count || 0;
  const totalPages = Math.ceil(totalCount / limit);

  const { data, error } = await supabase
    .from('exam_sessions')
    .select(`
      id, status, started_at, submitted_at, violation_count, suspicious_flags, termination_reason,
      participant:participant_id ( name, hall_ticket, email )
    `)
    .in('participant_id', participantIds)
    .order('started_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) { res.status(500).json({ success: false, error: error.message }); return; }

  const isFaculty = req.admin?.role === 'faculty';
  const sanitizedSessions = (data || []).map((s: any) => {
    if (!s.participant) return s;
    return {
      ...s,
      participant: {
        ...s.participant,
        email: isFaculty ? maskEmail(s.participant.email) : s.participant.email,
      },
    };
  });

  res.json({
    success: true,
    sessions: sanitizedSessions,
    pagination: {
      page,
      limit,
      total_count: totalCount,
      total_pages: totalPages,
    },
  });
}

/**
 * POST /api/admin/sessions/:sessionId/terminate
 */
export async function terminateSession(req: Request, res: Response): Promise<void> {
  const { sessionId } = req.params;
  const { reason } = req.body;

  const { error } = await supabase
    .from('exam_sessions')
    .update({
      status: 'terminated',
      termination_reason: reason || 'Terminated by admin',
      submitted_at: new Date().toISOString(),
    })
    .eq('id', sessionId);

  if (error) { res.status(500).json({ success: false, error: error.message }); return; }
  invalidateCache('leaderboard:');

  // Asynchronously dispatch termination alert email
  (async () => {
    try {
      const { data: sessionData } = await supabase
        .from('exam_sessions')
        .select(`
          violation_count,
          participant_id,
          participants:participant_id (
            name,
            hall_ticket,
            exam_id,
            exams:exam_id (
              title,
              admin_email
            )
          )
        `)
        .eq('id', sessionId)
        .single();

      const p = (sessionData as any)?.participants;
      const examTitle = p?.exams?.title || 'Exam';
      const examId = p?.exam_id;
      const adminEmail = process.env.ADMIN_ALERT_EMAIL || p?.exams?.admin_email || process.env.SMTP_USER;

      const { data: vLogs } = await supabase
        .from('violations')
        .select('type, timestamp, notes')
        .eq('session_id', sessionId)
        .order('timestamp', { ascending: true });

      if (adminEmail) {
        const { emailQueue } = await import('../services/emailQueue');
        emailQueue.enqueueTerminationAlert({
          sessionId: String(sessionId),
          participantId: sessionData?.participant_id || '',
          participantName: p?.name || 'Participant',
          hallTicket: p?.hall_ticket || 'Unknown',
          examId: String(examId || ''),
          examTitle,
          adminEmail,
          reason: reason || 'Manually terminated by administrator',
          violationCount: sessionData?.violation_count || 0,
          ipAddress: req.ip,
          violations: vLogs || [],
          timestamp: new Date(),
        });
      }
    } catch (e) {
      console.error('[AdminTerminate] Email alert failed:', e);
    }
  })();

  res.json({ success: true, message: 'Session terminated' });
}

// ——————————————————————————————————————————
// ANALYTICS & INSIGHTS
// ——————————————————————————————————————————

/**
 * GET /api/admin/exams/:examId/analytics/questions
 */
export async function getQuestionAnalytics(req: Request, res: Response): Promise<void> {
  const examId = req.params.examId as string;
  try {
    const analytics = await getExamQuestionAnalytics(examId);
    res.json({ success: true, analytics });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unknown error';
    res.status(500).json({ success: false, error: msg });
  }
}

/**
 * GET /api/admin/exams/:examId/analytics/topics
 */
export async function getTopicAnalytics(req: Request, res: Response): Promise<void> {
  const examId = req.params.examId as string;
  try {
    const topics = await getExamTopicBreakdown(examId);
    res.json({ success: true, topics });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unknown error';
    res.status(500).json({ success: false, error: msg });
  }
}

/**
 * GET /api/admin/participant-history/:hallTicket
 * GET /api/admin/participants/history?hallTicket=...
 */
export async function getParticipantHistoryHandler(req: Request, res: Response): Promise<void> {
  const hallTicket = ((req.params.hallTicket as string) || (req.query.hallTicket as string)).trim();

  // If faculty, verify candidate belongs to allocated college/sections
  if (req.admin?.role === 'faculty') {
    const callerStaffId = req.admin.staff_id || (req.admin as any).id;
    const { data: staffRec } = await supabase
      .from('staff')
      .select('college_id, section_ids')
      .eq('id', callerStaffId)
      .maybeSingle();

    const facultyCollegeId = staffRec?.college_id ?? req.admin.college_id;
    const facultySectionIds: string[] = Array.isArray(staffRec?.section_ids) ? staffRec!.section_ids : [];

    if (facultySectionIds.length === 0) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: No academic sections allocated to your faculty account',
        code: 'NO_SECTIONS_ALLOCATED',
      });
      return;
    }

    const { data: student } = await supabase
      .from('students')
      .select('college_id, section_id, section')
      .or(`hall_ticket.eq.${sanitizePostgrestValue(hallTicket)},roll_number.eq.${sanitizePostgrestValue(hallTicket)}`)
      .maybeSingle();

    if (!student) {
      res.status(404).json({
        success: false,
        error: 'Candidate record not found in your allocated sections',
        code: 'CANDIDATE_NOT_FOUND',
      });
      return;
    }

    if (facultyCollegeId && String(student.college_id) !== String(facultyCollegeId)) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: Candidate belongs to another college outside your allocation',
        code: 'CROSS_COLLEGE_FORBIDDEN',
      });
      return;
    }

    const studentSec = student.section_id || student.section;
    if (!studentSec || !facultySectionIds.includes(String(studentSec))) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: Candidate belongs to a section outside your allocation',
        code: 'SECTION_FORBIDDEN',
      });
      return;
    }
  }

  try {
    const result = await getParticipantHistory(hallTicket);
    res.json({ success: true, ...result });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unknown error';
    res.status(500).json({ success: false, error: msg });
  }
}

// ——————————————————————————————————————————
// SUSPICIOUS ACTIVITY & FINGERPRINT PROCTORING
// ——————————————————————————————————————————

/**
 * GET /api/admin/exams/:examId/suspicious-activity
 * Lists flagged duplicate fingerprint conflicts for manual admin review.
 */
export async function listSuspiciousActivity(req: Request, res: Response): Promise<void> {
  const { examId } = req.params;

  try {
    const { data, error } = await supabase
      .from('suspicious_activity')
      .select('*')
      .eq('exam_id', examId)
      .order('created_at', { ascending: false });

    if (error) {
      res.status(500).json({ success: false, error: error.message });
      return;
    }

    res.json({ success: true, activities: data || [] });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unknown error';
    res.status(500).json({ success: false, error: msg });
  }
}

/**
 * PATCH /api/admin/suspicious-activity/:id/resolve
 * Resolves a flagged suspicious activity item ('clear' or 'confirm').
 */
export async function resolveSuspiciousActivity(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { action, notes } = req.body;

  if (!action || !['clear', 'confirm'].includes(action)) {
    res.status(400).json({ success: false, error: 'action must be "clear" or "confirm"' });
    return;
  }

  const newStatus = action === 'clear' ? 'cleared' : 'confirmed_violation';
  const reviewer = (req as any).admin?.username || 'admin';
  const now = new Date().toISOString();

  try {
    const { data, error } = await supabase
      .from('suspicious_activity')
      .update({
        status: newStatus,
        reviewed_by: reviewer,
        reviewed_at: now,
        details: {
          resolution_notes: notes || null,
          action_taken: action,
          resolved_at: now,
        },
      })
      .eq('id', id)
      .select()
      .single();

    if (error) {
      res.status(500).json({ success: false, error: error.message });
      return;
    }

    // If confirmed violation, record a proctoring violation for the session
    if (action === 'confirm' && data?.session_id) {
      await supabase.from('violations').insert({
        session_id: data.session_id,
        type: 'tab_switch',
        notes: `Confirmed duplicate hardware/browser fingerprint conflict with hall ticket ${data.conflict_hall_ticket}`,
        timestamp: now,
      });

      const { data: s } = await supabase
        .from('exam_sessions')
        .select('violation_count')
        .eq('id', data.session_id)
        .single();

      if (s) {
        await supabase
          .from('exam_sessions')
          .update({ violation_count: (s.violation_count || 0) + 1 })
          .eq('id', data.session_id);
      }
    }

    res.json({
      success: true,
      activity: data,
      message: action === 'clear' ? 'Flag cleared successfully' : 'Violation confirmed',
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unknown error';
    res.status(500).json({ success: false, error: msg });
  }
}

// ——————————————————————————————————————————
// STAFF MANAGEMENT (SUPER ADMIN ONLY)
// ——————————————————————————————————————————

/**
 * GET /api/admin/staff
 */
export async function listStaff(req: Request, res: Response): Promise<void> {
  const fullSelect = 'id, name, email, role, is_active, is_2fa_enabled, permissions, last_login_at, last_device, last_ip, created_by, created_at, college_id';
  const fallbackSelect = 'id, name, email, role, is_active, is_2fa_enabled, permissions, created_by, created_at, college_id';

  let query = supabase
    .from('staff')
    .select(fullSelect)
    .order('created_at', { ascending: false });

  if (req.admin?.role === 'inspector' || req.admin?.role === 'college_admin') {
    if (req.admin.college_id) {
      query = (query as any).eq('college_id', req.admin.college_id);
    }
  }

  let { data: staffList, error } = await query;

  // Fallback gracefully if last_login_* columns have not been migrated yet
  if (error && (error.code === '42703' || /last_login_|last_device|last_ip/i.test(String(error.message || '')))) {
    let fbQuery = supabase
      .from('staff')
      .select(fallbackSelect)
      .order('created_at', { ascending: false });
    if (req.admin?.role === 'inspector' || req.admin?.role === 'college_admin') {
      if (req.admin.college_id) {
        fbQuery = (fbQuery as any).eq('college_id', req.admin.college_id);
      }
    }
    const fbRes = await fbQuery;
    staffList = fbRes.data as any;
    error = fbRes.error;
  }

  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }

  const sanitized = (staffList || []).map((s: any) => ({
    id: s.id,
    name: s.name,
    email: s.email,
    role: s.role,
    is_active: s.is_active,
    two_factor_enabled: Boolean(s.is_2fa_enabled),
    is_2fa_enabled: Boolean(s.is_2fa_enabled),
    permissions: Array.isArray(s.permissions) ? s.permissions : [],
    last_login_at: s.last_login_at || null,
    last_device: s.last_device || null,
    last_ip: s.last_ip || null,
    college_id: s.college_id,
    created_by: s.created_by,
    created_at: s.created_at,
  }));

  res.json({ success: true, staff: sanitized });
}

/**
 * POST /api/admin/staff
 */
export async function createStaff(req: Request, res: Response): Promise<void> {
  const { name, username, email, phone, password, role, college_id } = req.body;
  if (!name || typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ success: false, error: 'Staff name is required' });
    return;
  }
  const normalizedUsername = (username || '').trim().toLowerCase();
  const normalizedEmail = (email || '').trim().toLowerCase() || null;
  const normalizedPhone = (phone || '').trim() || null;

  // Requirement: Each account must be linked to an email AND/OR phone number
  if (!normalizedEmail && !normalizedPhone) {
    res.status(400).json({
      success: false,
      error: 'At least one linked contact method (email or phone) is required when creating an account.',
    });
    return;
  }

  // If caller is inspector, scope permissions: can only create faculty for their own college
  if (req.admin?.role === 'inspector' || req.admin?.role === 'college_admin') {
    if (role && role !== 'faculty') {
      res.status(403).json({
        success: false,
        error: 'Forbidden: Inspectors can only create faculty accounts',
      });
      return;
    }
    if (college_id && String(college_id) !== String(req.admin.college_id)) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: Inspectors cannot create staff for other colleges',
      });
      return;
    }
  }

  // Check duplicate username if provided
  if (normalizedUsername) {
    if (normalizedUsername.length < 3) {
      res.status(400).json({ success: false, error: 'Username must be at least 3 characters long.' });
      return;
    }
    try {
      const { data: existingUser } = await supabase
        .from('staff')
        .select('id')
        .ilike('username', normalizedUsername)
        .maybeSingle();
      if (existingUser) {
        res.status(409).json({ success: false, error: 'A staff member with this username already exists' });
        return;
      }
    } catch { }
  }

  // Check duplicate email if provided
  if (normalizedEmail) {
    const { data: existing } = await supabase
      .from('staff')
      .select('id')
      .eq('email', normalizedEmail)
      .maybeSingle();

    if (existing) {
      res.status(409).json({ success: false, error: 'A staff member with this email already exists' });
      return;
    }
  }

  const effectiveCollegeId =
    req.admin?.role === 'inspector' || req.admin?.role === 'college_admin'
      ? req.admin.college_id
      : college_id
        ? parseInt(String(college_id), 10)
        : null;

  const assignedRole = role || 'inspector';

  // Enforce strong password policy for admin and inspector accounts
  if (password) {
    if (['super_admin', 'admin', 'inspector'].includes(assignedRole) || password.length < 8) {
      const strengthCheck = isStrongPassword(password);
      if (!strengthCheck.valid) {
        res.status(400).json({
          success: false,
          error: `Password policy violation: ${strengthCheck.error}`,
        });
        return;
      }
    }
  }

  // Generate a cryptographically random temp password (14+ chars, no fixed pattern)
  function generateSecureTempPassword(): string {
    const { randomInt } = require('crypto') as typeof import('crypto');
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghjkmnpqrstuvwxyz';
    const digits = '23456789';
    const special = '@#$%&!';
    const all = upper + lower + digits + special;
    // Guarantee at least one of each required class
    let pw = [
      upper[randomInt(0, upper.length)],
      lower[randomInt(0, lower.length)],
      digits[randomInt(0, digits.length)],
      special[randomInt(0, special.length)],
    ];
    // Fill remaining 10 characters from full charset
    for (let i = pw.length; i < 14; i++) pw.push(all[randomInt(0, all.length)]);
    // Fisher-Yates shuffle
    for (let i = pw.length - 1; i > 0; i--) {
      const j = randomInt(0, i + 1);
      [pw[i], pw[j]] = [pw[j], pw[i]];
    }
    return pw.join('');
  }
  const tempPassword = password || generateSecureTempPassword();
  const passwordHash = await bcrypt.hash(tempPassword, 12);
  const newStaffId = uuidv4();

  const fallbackEmail = normalizedEmail || `${normalizedUsername || 'staff_' + Date.now()}@logicwhilelire.com`;
  const insertPayload: any = {
    id: newStaffId,
    name: name.trim(),
    email: fallbackEmail,
    password_hash: passwordHash,
    role: assignedRole,
    college_id: effectiveCollegeId,
    created_by: req.admin?.staff_id || null,
    failed_attempts: 0,
    locked_until: null,
    is_2fa_enabled: false,
    is_active: true,
    must_change_password: true,
    created_at: new Date().toISOString(),
  };
  if (normalizedUsername) insertPayload.username = normalizedUsername;
  if (normalizedPhone) insertPayload.phone = normalizedPhone;

  let created: any = null;
  const res1 = await supabase.from('staff').insert(insertPayload).select('*').single();
  if (!res1.error) {
    created = res1.data;
  } else {
    // Fallback if username/phone/must_change_password columns don't exist yet on remote table schema
    const fallbackPayload = { ...insertPayload };
    delete fallbackPayload.username;
    delete fallbackPayload.phone;
    delete fallbackPayload.must_change_password;
    fallbackPayload.permissions = [
      ...(Array.isArray(fallbackPayload.permissions) ? fallbackPayload.permissions : []),
      ...(normalizedUsername ? [`user:${normalizedUsername}`] : []),
      ...(normalizedPhone ? [`phone:${normalizedPhone}`] : []),
      'must_change_password:true',
    ];
    const res2 = await supabase.from('staff').insert(fallbackPayload).select('*').single();
    if (res2.error) {
      res.status(500).json({ success: false, error: res2.error.message });
      return;
    }
    created = { ...res2.data, ...insertPayload };
  }

  if (normalizedUsername) {
    staffAccountCache.set(normalizedUsername.toLowerCase(), {
      id: created.id,
      username: normalizedUsername,
      email: created.email,
      phone: normalizedPhone || undefined,
      must_change_password: true,
    });
  }

  // Lookup college name if college_id is set
  let collegeName: string | undefined = undefined;
  if (effectiveCollegeId) {
    const { data: col } = await supabase.from('colleges').select('college_name').eq('id', effectiveCollegeId).maybeSingle();
    if (col?.college_name) collegeName = col.college_name;
  }

  // Trigger role-based email template (Resend)
  if (normalizedEmail) {
    if (assignedRole === 'faculty') {
      const assignedSections: string[] = req.body.sections || req.body.assigned_sections || (req.body.section ? [req.body.section] : []);
      sendFacultyCreated({
        name: name.trim(),
        email: normalizedEmail,
        tempPassword,
        assignedSections,
        collegeName,
      }).catch((e) => console.warn('[MailService] Failed to send faculty_created email:', e));
    } else if (assignedRole === 'inspector') {
      sendInspectorCreated({
        name: name.trim(),
        email: normalizedEmail,
        tempPassword,
        collegeName,
      }).catch((e) => console.warn('[MailService] Failed to send inspector_created email:', e));
    } else {
      sendAdminWelcome({
        name: name.trim(),
        email: normalizedEmail,
        role: assignedRole,
        tempPassword,
      }).catch((e) => console.warn('[MailService] Failed to send admin_welcome email:', e));
    }
  }

  // Response: NEVER expose temporary password in API response
  res.status(201).json({
    success: true,
    message: 'Staff account created successfully. Credentials dispatched to the linked contact method.',
    staff: {
      id: created.id,
      name: created.name,
      username: created.username || normalizedUsername || null,
      email: created.email,
      phone: created.phone || normalizedPhone || null,
      role: created.role,
      is_active: created.is_active,
      college_id: created.college_id,
      must_change_password: true,
      created_at: created.created_at,
    },
  });
}

/**
 * PATCH /api/admin/staff/:id/deactivate
 */
export async function toggleStaffStatus(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { is_active } = req.body;

  // Prevent super admin from deactivating themselves
  if (req.admin?.staff_id === id) {
    res.status(400).json({ success: false, error: 'You cannot deactivate your own administrative account' });
    return;
  }

  // If inspector, ensure they can only deactivate faculty from their own college
  if (req.admin?.role === 'inspector' || req.admin?.role === 'college_admin') {
    const { data: targetStaff } = await supabase.from('staff').select('college_id, role').eq('id', id).maybeSingle();
    if (targetStaff) {
      if (targetStaff.role !== 'faculty') {
        res.status(403).json({ success: false, error: 'Forbidden: Inspectors can only manage faculty accounts' });
        return;
      }
      if (req.admin.college_id && targetStaff.college_id && String(targetStaff.college_id) !== String(req.admin.college_id)) {
        res.status(403).json({
          success: false,
          error: 'Forbidden: Cannot manage staff from another college',
          code: 'CROSS_COLLEGE_FORBIDDEN',
        });
        return;
      }
    }
  }

  const targetActive = typeof is_active === 'boolean' ? is_active : false;

  const { data: updated, error } = await supabase
    .from('staff')
    .update({ is_active: targetActive })
    .eq('id', id)
    .select('id, name, email, role, is_active')
    .single();

  if (error || !updated) {
    res.status(404).json({ success: false, error: 'Staff member not found' });
    return;
  }

  if (!targetActive) revokeStaffSession(String(id || ''));
  else clearStaffRevocation(String(id || ''));

  res.json({
    success: true,
    message: `Staff member ${updated.name} has been ${targetActive ? 'activated' : 'deactivated'}`,
    staff: updated,
  });
}

/**
 * GET /api/admin/audit-logs
 * Phase 2 Monitoring & Audit: List audit logs with comprehensive filters
 * Filters: role (faculty/inspector/super_admin), user_id/staff_id, action, date
 */
export async function listAuditLogs(req: Request, res: Response): Promise<void> {
  const { action, role, user_id, staff_id, faculty, inspector, date, start_date, end_date, limit } = req.query;
  const maxLimit = Math.min(parseInt(String(limit || '100'), 10), 500);

  let query = supabase
    .from('audit_log')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(maxLimit);

  if (action && action !== 'all') {
    query = (query as any).eq('action', String(action));
  }

  const targetRole = role || (faculty ? 'faculty' : inspector ? 'inspector' : null);
  if (targetRole && targetRole !== 'all') {
    query = (query as any).eq('role', String(targetRole));
  }

  const targetUser = user_id || staff_id;
  if (targetUser) {
    query = (query as any).eq('user_id', String(targetUser));
  }

  const { data, error } = await query;
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }

  let logs = (data || []).map((l: any) => {
    const t = (l.payload && typeof l.payload === 'object' ? l.payload.telemetry : null) || null;
    return {
      id: l.id || `audit-${Math.random()}`,
      user_id: l.user_id || l.admin_id || 'system',
      role: l.role || 'super_admin',
      action: l.action,
      target: l.target || l.target_table || l.target_id || 'system',
      target_table: l.target_table || null,
      target_id: l.target_id || null,
      ip: l.ip || l.ip_address || t?.ip_address || '127.0.0.1',
      user_agent: l.user_agent || t?.user_agent || 'Unknown',
      device_name: t?.device_name || null,
      device_type: t?.device_type || null,
      os: t?.os || null,
      browser: t?.browser || null,
      isp: t?.isp || null,
      location: t?.location || null,
      location_consent: Boolean(t?.location_consent),
      network_type: t?.network_type || null,
      second_device_login: Boolean(l.payload?.second_device_login || String(l.action || '').includes('SECOND_DEVICE')),
      timestamp: l.timestamp || l.created_at || new Date().toISOString(),
      created_at: l.created_at || l.timestamp || new Date().toISOString(),
      payload: l.payload || null,
    };
  });

  // Date filtering in memory
  if (date) {
    const dStr = String(date);
    logs = logs.filter((l: any) => (l.timestamp || '').startsWith(dStr));
  } else if (start_date) {
    const startMs = new Date(String(start_date)).getTime();
    logs = logs.filter((l: any) => new Date(l.timestamp || 0).getTime() >= startMs);
  }

  res.json({ success: true, count: logs.length, logs });
}

/**
 * GET /api/admin/dashboard-widgets
 * Phase 2 Dashboard Widgets: live exams, students online, violations, recent faculty activity, system health
 */
export async function getAdminDashboardWidgets(req: Request, res: Response): Promise<void> {
  try {
    const cacheKey = 'admin_dashboard_widgets';
    const cached = getCache<any>(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    const t0 = Date.now();
    const [
      examsRes,
      examCodesRes,
      sessionsRes,
      ecInProgressRes,
      ecCompletedRes,
      violationsRes,
      proctorLogsRes,
      suspiciousRes,
      logsRes,
      collegesRes,
      studentsRes,
      resultsCountRes,
    ] = await Promise.all([
      supabase.from('exams').select('id, title, is_active, start_time, end_time'),
      supabase.from('exam_codes').select('id, exam_name, exam_code, is_active, start_time, end_time'),
      supabase.from('exam_sessions').select('id, status').eq('status', 'in_progress'),
      supabase.from('exam_code_attempts').select('id', { count: 'exact', head: true }).eq('status', 'in_progress'),
      supabase.from('exam_code_attempts').select('id', { count: 'exact', head: true }).in('status', ['completed', 'submitted', 'auto_submitted_expired']),
      supabase.from('violations').select('id', { count: 'exact', head: true }),
      supabase.from('proctor_logs').select('id', { count: 'exact', head: true }),
      supabase.from('suspicious_activity').select('id', { count: 'exact', head: true }),
      supabase.from('audit_log').select('*').order('created_at', { ascending: false }).limit(30),
      supabase.from('colleges').select('id', { count: 'exact', head: true }),
      supabase.from('students').select('id', { count: 'exact', head: true }),
      supabase.from('results').select('id', { count: 'exact', head: true }),
    ]);

    const dbLatencyMs = Date.now() - t0;
    const activeLegacyExams = (examsRes.data || []).filter((e: any) => e.is_active && !e.is_archived);
    const activeExamCodes = (examCodesRes.data || []).filter((ec: any) => ec.is_active && !ec.is_archived);
    const liveExams = [
      ...activeLegacyExams,
      ...activeExamCodes.map((ec: any) => ({
        id: ec.id,
        title: ec.exam_name || ec.exam_code,
        is_active: ec.is_active,
        start_time: ec.start_time,
      })),
    ];
    const activeSessionsCount =
      (sessionsRes.data || []).length +
      (ecInProgressRes.count ?? ecInProgressRes.data?.length ?? 0);
    const totalViolations =
      (violationsRes.count ?? violationsRes.data?.length ?? 0) +
      (proctorLogsRes.count ?? proctorLogsRes.data?.length ?? 0) +
      (suspiciousRes.count ?? suspiciousRes.data?.length ?? 0);
    const totalEvaluatedResults = Math.max(
      resultsCountRes.count ?? 0,
      ecCompletedRes.count ?? 0
    );
    const facultyLogs = (logsRes.data || []).filter((l: any) => l.role === 'faculty').slice(0, 10);

    const mem = process.memoryUsage();
    const systemHealth = {
      status: 'operational',
      database: 'connected',
      latency_ms: dbLatencyMs,
      socket_engine: 'active',
      uptime_seconds: Math.floor(process.uptime()),
      heap_used_mb: Math.round(mem.heapUsed / 1024 / 1024),
      node_version: process.version,
    };

    const payload = {
      success: true,
      widgets: {
        live_exams_count: liveExams.length,
        total_exams_count: (examsRes.data || []).length + (examCodesRes.data || []).length,
        live_exams: liveExams,
        students_online: activeSessionsCount,
        violations_count: totalViolations,
        colleges_count: collegesRes.count ?? 0,
        students_count: studentsRes.count ?? 0,
        results_count: totalEvaluatedResults,
        recent_faculty_activity: (facultyLogs || []).map((l: any) => ({
          id: l.id,
          user_id: l.user_id || l.admin_id,
          role: l.role,
          action: l.action,
          target: l.target || l.target_table,
          ip: l.ip || l.ip_address,
          timestamp: l.timestamp || l.created_at,
        })),
        system_health: systemHealth,
      },
    };

    setCache(cacheKey, payload, 10);
    res.json(payload);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch dashboard widgets' });
  }
}

/**
 * PATCH /api/admin/students/:id/block
 * Toggle student block status during live exam or pre-assessment
 */
export async function toggleStudentBlock(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { is_blocked, block_reason } = req.body;

  const { data: studentInfo } = await supabase
    .from('students')
    .select('id, name, hall_ticket, roll_number, college_id, section, section_id')
    .eq('id', id)
    .maybeSingle();

  if (studentInfo) {
    const allowed = await enforceLiveExamConfirmation(
      req,
      res,
      {
        collegeId: studentInfo.college_id,
        hallTicket: studentInfo.hall_ticket || studentInfo.roll_number,
        section: studentInfo.section,
        sectionId: studentInfo.section_id,
      },
      (typeof is_blocked === 'boolean' ? is_blocked : true) ? 'block student during a live exam' : 'unblock student during a live exam'
    );
    if (!allowed) return;
  }

  const targetBlocked = typeof is_blocked === 'boolean' ? is_blocked : true;

  const { data: updated, error } = await supabase
    .from('students')
    .update({
      is_blocked: targetBlocked,
      block_reason: targetBlocked ? (block_reason || 'Blocked by administrator') : null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select('id, name, hall_ticket, is_blocked, block_reason')
    .maybeSingle();

  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }

  res.json({
    success: true,
    message: `Student has been ${targetBlocked ? 'blocked' : 'unblocked'}.`,
    student: updated || { id, is_blocked: targetBlocked },
  });
}

/**
 * POST /api/admin/results/:sessionId/override
 * Override candidate score or grant grace marks
 */
export async function overrideScore(req: Request, res: Response): Promise<void> {
  const { sessionId } = req.params;
  const { score_override, grace_marks, reason } = req.body;

  const updatePayload: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (score_override !== undefined && !isNaN(Number(score_override))) {
    updatePayload['score_override'] = Number(score_override);
    updatePayload['total_score'] = Number(score_override);
  }
  if (grace_marks !== undefined && !isNaN(Number(grace_marks))) {
    updatePayload['grace_marks'] = Number(grace_marks);
  }
  if (reason) {
    updatePayload['override_reason'] = String(reason);
  }

  const { data: updated, error } = await supabase
    .from('results')
    .update(updatePayload)
    .eq('session_id', sessionId)
    .select('*')
    .maybeSingle();

  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }

  res.json({
    success: true,
    message: 'Score override and adjustments applied successfully.',
    result: updated || { session_id: sessionId, ...updatePayload },
  });
}

/**
 * PATCH /api/admin/exams/:id/settings
 * Update exam security, passing %, and feature toggles
 */
export async function updateExamSettings(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || '').trim();
  const settings = { ...(req.body || {}) };
  delete settings.confirm_live_exam;

  const { existingExam, existingEc } = await findExamAndCodeRecord(id);
  if (!existingExam && !existingEc) {
    res.status(404).json({ success: false, error: 'Exam not found. Refresh the exam list and try again.' });
    return;
  }

  const resolvedCode = String(settings.exam_code || existingEc?.exam_code || existingExam?.exam_code || '').trim().toUpperCase() || undefined;
  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    { examId: existingExam?.id ? String(existingExam.id) : id, examCode: resolvedCode },
    'update settings for this live exam'
  );
  if (!allowed) return;

  const {
    isDbValueTooLongError,
  } = await import('../utils/questionNormalize');

  // Sanitize numeric & date inputs so Postgres never receives "" or NaN (22P02 invalid input syntax)
  for (const numKey of ['duration_minutes', 'passing_percentage', 'max_violations']) {
    if (settings[numKey] !== undefined) {
      const parsedNum = parseOptionalNumber(settings[numKey]);
      if (parsedNum === null) {
        delete settings[numKey];
      } else if (Number.isNaN(parsedNum)) {
        res.status(400).json({ success: false, error: 'Please enter a valid number for exam timing, passing percentage, or violation limit.' });
        return;
      } else {
        settings[numKey] = parsedNum;
      }
    }
  }
  for (const dateKey of ['start_time', 'end_time']) {
    if (settings[dateKey] !== undefined) {
      const parsedDate = parseOptionalDateString(settings[dateKey]);
      if (parsedDate === 'INVALID') {
        res.status(400).json({ success: false, error: 'Please enter a valid start/end date and time.' });
        return;
      }
      if (parsedDate === null) delete settings[dateKey];
      else settings[dateKey] = parsedDate;
    }
  }

  const runAdaptiveUpdate = async (
    table: 'exams' | 'exam_codes',
    rowId: string | number,
    initialPayload: Record<string, any>
  ) => {
    let payload = { ...initialPayload };
    let resUpd = await supabase.from(table).update(payload).eq('id', rowId).select('*').maybeSingle();
    for (let pass = 0; pass < 8 && resUpd.error && isDbColumnMissingError(resUpd.error); pass++) {
      const offendingCol = extractMissingDbColumn(resUpd.error);
      if (offendingCol && payload[offendingCol] !== undefined) {
        delete payload[offendingCol];
      } else {
        for (const col of ['shuffle_options', 'allow_reentry', 'shuffle_questions', 'fullscreen_lock', 'tab_switch_detection', 'is_leaderboard_public', 'leaderboard_enabled']) {
          delete payload[col];
        }
      }
      resUpd = await supabase.from(table).update(payload).eq('id', rowId).select('*').maybeSingle();
    }
    return resUpd;
  };

  let updated: any = null;
  let error: any = null;
  if (existingExam) {
    const examUpdates: Record<string, any> = {
      ...settings,
      ...(settings.is_leaderboard_public !== undefined && settings.leaderboard_enabled === undefined
        ? { leaderboard_enabled: Boolean(settings.is_leaderboard_public), is_leaderboard_public: Boolean(settings.is_leaderboard_public) }
        : {}),
      ...(settings.leaderboard_enabled !== undefined && settings.is_leaderboard_public === undefined
        ? { is_leaderboard_public: Boolean(settings.leaderboard_enabled) }
        : {}),
      updated_at: new Date().toISOString(),
    };
    const resEx = await runAdaptiveUpdate('exams', existingExam.id, examUpdates);
    updated = resEx.data;
    error = resEx.error;
  }

  if (error) {
    res.status(isDbValueTooLongError(error) ? 400 : 500).json({
      success: false,
      error: formatUserDbError(error, 'Could not save exam settings. Check your inputs and try again.'),
    });
    return;
  }

  const ecPayload: Record<string, any> = { updated_at: new Date().toISOString() };
  for (const k of ['duration_minutes', 'passing_percentage', 'proctoring_enabled', 'negative_marking', 'results_published', 'is_leaderboard_public', 'is_active', 'is_launched', 'max_violations', 'shuffle_questions', 'shuffle_options', 'allow_reentry', 'fullscreen_lock', 'tab_switch_detection']) {
    if (settings[k] !== undefined) ecPayload[k] = settings[k];
  }
  if (settings.leaderboard_enabled !== undefined && ecPayload.is_leaderboard_public === undefined) {
    ecPayload.is_leaderboard_public = Boolean(settings.leaderboard_enabled);
  }
  if (settings.title !== undefined) ecPayload.exam_name = settings.title;
  if (settings.exam_name !== undefined) ecPayload.exam_name = settings.exam_name;
  if (settings.exam_code !== undefined) ecPayload.exam_code = String(settings.exam_code).trim().toUpperCase();

  let ecUpdated: any = null;
  let ecErr: any = null;
  if (existingEc) {
    const resEc = await runAdaptiveUpdate('exam_codes', existingEc.id, ecPayload);
    ecUpdated = resEc.data;
    ecErr = resEc.error;
  } else if (resolvedCode) {
    const { data: ecByCode } = await supabase.from('exam_codes').select('id').eq('exam_code', resolvedCode).maybeSingle();
    if (ecByCode?.id) {
      const resEc = await runAdaptiveUpdate('exam_codes', ecByCode.id, ecPayload);
      ecUpdated = resEc.data;
      ecErr = resEc.error;
    }
  }

  if (ecErr && !updated) {
    res.status(isDbValueTooLongError(ecErr) ? 400 : 500).json({
      success: false,
      error: formatUserDbError(ecErr, 'Could not save exam settings. Check your inputs and try again.'),
    });
    return;
  }

  const finalCode = String(ecUpdated?.exam_code || updated?.exam_code || resolvedCode || '').toUpperCase();
  if (finalCode) {
    invalidateExamCaches(finalCode);
    invalidateCache(`leaderboard:${finalCode}`);
  }

  const mergedExam = updated || (ecUpdated ? { ...ecUpdated, title: ecUpdated.exam_name || ecUpdated.exam_code } : null);
  if (!mergedExam) {
    res.status(404).json({ success: false, error: 'Exam not found. Refresh the exam list and try again.' });
    return;
  }

  res.json({
    success: true,
    message: 'Exam settings saved successfully.',
    exam: mergedExam,
  });
}

/**
 * GET /api/admin/settings
 * Fetch global platform branding & engine settings
 */
export async function getPlatformSettings(_req: Request, res: Response): Promise<void> {
  const { data, error } = await supabase
    .from('platform_settings')
    .select('*')
    .limit(1)
    .maybeSingle();

  if (error && error.message) {
    // Return sensible defaults if table not populated
    res.json({
      success: true,
      settings: {
        platform_name: 'LogicWhile LiRE',
        tagline: 'LI: Live • R: Rank • E: Engine',
        primary_color: '#2B7FFF',
        secondary_color: '#050814',
        maintenance_mode: false,
        allowed_languages: ['python', 'javascript', 'cpp', 'java', 'go'],
        execution_timeout_ms: 5000,
      },
    });
    return;
  }

  res.json({
    success: true,
    settings: data || {
      platform_name: 'LogicWhile LiRE',
      tagline: 'LI: Live • R: Rank • E: Engine',
      primary_color: '#2B7FFF',
      secondary_color: '#050814',
      maintenance_mode: false,
      allowed_languages: ['python', 'javascript', 'cpp', 'java', 'go'],
      execution_timeout_ms: 5000,
    },
  });
}

/**
 * POST /api/admin/settings
 * Save platform branding and maintenance mode
 */
export async function updatePlatformSettings(req: Request, res: Response): Promise<void> {
  const settings = req.body;

  const { data, error } = await supabase
    .from('platform_settings')
    .upsert({
      id: '00000000-0000-0000-0000-000000000001',
      ...settings,
      updated_at: new Date().toISOString(),
    })
    .select('*')
    .maybeSingle();

  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }

  res.json({
    success: true,
    message: 'Platform configuration updated.',
    settings: data || settings,
  });
}

// ——————————————————————————————————————————
// PERMISSION MATRIX & STAFF CRUD (PHASE 1)
// ——————————————————————————————————————————

/**
 * PATCH /api/admin/staff/:id/permissions
 * Admin ticks what each faculty member may do.
 */
export async function updateStaffPermissions(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { permissions } = req.body;

  if (!Array.isArray(permissions)) {
    res.status(400).json({ success: false, error: 'permissions must be an array of strings' });
    return;
  }

  const { data: staff, error } = await supabase
    .from('staff')
    .update({ permissions })
    .eq('id', id)
    .select('id, name, email, role, permissions')
    .single();

  if (error || !staff) {
    res.status(404).json({ success: false, error: error?.message || 'Staff member not found' });
    return;
  }

  res.json({
    success: true,
    staff,
    message: `Updated permissions for ${staff.name} successfully`,
  });
}

/**
 * PATCH /api/admin/staff/:id
 * Full update of staff details (admin only)
 */
export async function updateStaff(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { name, username, email, phone, role, college_id, is_active, permissions } = req.body;
  const updates: any = {};
  if (name !== undefined) updates.name = String(name).trim();
  if (username !== undefined) updates.username = String(username).toLowerCase().trim();
  if (email !== undefined) updates.email = String(email).toLowerCase().trim();
  if (phone !== undefined) updates.phone = String(phone).trim();
  if (role !== undefined) updates.role = role;
  if (college_id !== undefined) updates.college_id = college_id;
  if (is_active !== undefined) updates.is_active = is_active;
  if (permissions !== undefined && Array.isArray(permissions)) updates.permissions = permissions;

  const { data: staff, error } = await supabase
    .from('staff')
    .update(updates)
    .eq('id', id)
    .select('*')
    .single();

  if (error || !staff) {
    res.status(404).json({ success: false, error: error?.message || 'Staff member not found' });
    return;
  }

  if (is_active === false) revokeStaffSession(String(id || ''));
  else if (is_active === true) clearStaffRevocation(String(id || ''));

  res.json({ success: true, staff, message: 'Staff member updated successfully' });
}

/**
 * DELETE /api/admin/staff/:id
 */
export async function deleteStaff(req: Request, res: Response): Promise<void> {
  const { id } = req.params;

  const { data: target } = await supabase.from('staff').select('id, role').eq('id', id).maybeSingle();
  if (!target) {
    res.status(404).json({ success: false, error: 'Staff member not found' });
    return;
  }

  if (target.role === 'super_admin' && req.admin?.staff_id === id) {
    res.status(400).json({ success: false, error: 'Cannot delete your own super_admin account' });
    return;
  }

  const { error } = await supabase.from('staff').delete().eq('id', id);
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }

  revokeStaffSession(String(id || ''));
  res.json({ success: true, message: 'Staff member deleted successfully' });
}

async function findExamAndCodeRecord(rawId: string) {
  const id = String(rawId || '').trim();
  const upperId = id.toUpperCase();
  const { data: existingExam } = await supabase.from('exams').select('*').eq('id', id).maybeSingle();
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  const isNum = /^\d+$/.test(id);
  let { data: existingEc } = !existingExam
    ? await supabase
        .from('exam_codes')
        .select('*')
        .or(`${isNum ? `id.eq.${id},` : ''}exam_code.eq.${upperId}${isUuid ? `,id.eq.${id}` : ''}`)
        .maybeSingle()
    : await supabase
        .from('exam_codes')
        .select('*')
        .eq('exam_code', String(existingExam.exam_code || '').toUpperCase())
        .maybeSingle();

  if (!existingEc && !existingExam && !isNum && !isUuid && id) {
    try {
      const bySlugId = await supabase.from('exam_codes').select('*').eq('id', id).maybeSingle();
      if (!bySlugId.error && bySlugId.data) existingEc = bySlugId.data;
    } catch {}
  }
  return { existingExam, existingEc };
}

/**
 * POST /api/admin/exams/:id/archive
 * Safely archives or restores an exam without deleting questions, attempts, or results.
 */
export async function archiveExam(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const archived = req.body?.archived !== false;
  const { invalidateExamCaches } = await import('./examCodeController');

  const { existingExam, existingEc } = await findExamAndCodeRecord(id);

  if (!existingExam && !existingEc) {
    res.status(404).json({ success: false, error: 'Exam not found' });
    return;
  }

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    { examId: existingExam?.id || existingEc?.id, examCode: existingEc?.exam_code || existingExam?.exam_code },
    archived ? 'archive this live exam' : 'restore this exam'
  );
  if (!allowed) return;

  const updatePayload: Record<string, any> = archived
    ? { is_active: false, is_launched: false, is_archived: true, archived_at: new Date().toISOString() }
    : { is_active: true, is_archived: false, archived_at: null };

  const isMissingArchiveCols = (err: any) =>
    Boolean(err && (err.code === 'PGRST204' || /archived/i.test(String(err.message || ''))));

  if (existingExam) {
    const resEx = await supabase.from('exams').update(updatePayload).eq('id', existingExam.id);
    if (isMissingArchiveCols(resEx.error)) {
      await supabase.from('exams').update({ is_active: !archived, ...(archived ? { is_launched: false } : {}) }).eq('id', existingExam.id);
    }
  }
  if (existingEc) {
    const resEc = await supabase.from('exam_codes').update(updatePayload).eq('id', existingEc.id);
    if (isMissingArchiveCols(resEc.error)) {
      await supabase.from('exam_codes').update({ is_active: !archived, ...(archived ? { is_launched: false } : {}) }).eq('id', existingEc.id);
    }
    if (existingEc.exam_code) invalidateExamCaches(String(existingEc.exam_code));
  }

  res.json({
    success: true,
    archived,
    message: archived
      ? 'Exam archived safely. Questions, attempts, and student results remain preserved.'
      : 'Exam restored from archive.',
  });
}

/**
 * DELETE /api/admin/exams/:id
 * Safely deletes an exam and its paired exam_code record.
 * Refuses hard delete when student attempts/results exist unless ?force=true is confirmed,
 * and requires confirm_live_exam=true if active in-progress attempts exist.
 */
export async function deleteExam(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || '').trim();
  const forceDelete = req.query.force === 'true' || req.body?.force === true;
  const { invalidateExamCaches } = await import('./examCodeController');
  const { existingExam, existingEc } = await findExamAndCodeRecord(id);

  if (!existingExam && !existingEc) {
    res.status(404).json({ success: false, error: 'Exam not found' });
    return;
  }

  const examCode = String(existingEc?.exam_code || existingExam?.exam_code || '').trim().toUpperCase();
  const title = String(existingEc?.exam_name || existingExam?.title || examCode || id);

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    { examId: existingExam?.id || existingEc?.id, examCode },
    `permanently delete exam "${title}"`
  );
  if (!allowed) return;

  // Gather linked attempt, session, result, and question records across both tables
  const ecOrFilter = existingEc
    ? (examCode
        ? `exam_code_id.eq.${sanitizePostgrestValue(String(existingEc.id))},exam_code.eq.${sanitizePostgrestValue(examCode)}`
        : `exam_code_id.eq.${sanitizePostgrestValue(String(existingEc.id))}`)
    : '';
  const [ecAttemptsRes, ecQuestionsRes, legacySessRes, legacyPartRes, legacyQRes, legacyResTbl] = await Promise.all([
    existingEc
      ? supabase.from('exam_code_attempts').select('id, status').or(ecOrFilter)
      : Promise.resolve({ data: [] as any[] }),
    existingEc
      ? supabase.from('questions_ec').select('id', { count: 'exact', head: true }).or(ecOrFilter)
      : Promise.resolve({ count: 0 }),
    existingExam
      ? supabase.from('exam_sessions').select('id, status').eq('exam_id', existingExam.id)
      : Promise.resolve({ data: [] as any[] }),
    existingExam
      ? supabase.from('participants').select('id').eq('exam_id', existingExam.id)
      : Promise.resolve({ data: [] as any[] }),
    existingExam
      ? supabase.from('questions').select('id', { count: 'exact', head: true }).eq('exam_id', existingExam.id)
      : Promise.resolve({ count: 0 }),
    existingExam
      ? supabase.from('results').select('id').eq('exam_id', existingExam.id)
      : Promise.resolve({ data: [] as any[] }),
  ]);

  const ecAttempts = ecAttemptsRes.data || [];
  const legacySessions = legacySessRes.data || [];
  const legacyParticipants = legacyPartRes.data || [];
  const legacyResults = legacyResTbl.data || [];

  const activeCount =
    ecAttempts.filter((a: any) => ['in_progress', 'active'].includes(String(a.status || '').toLowerCase())).length +
    legacySessions.filter((s: any) => ['in_progress', 'active'].includes(String(s.status || '').toLowerCase())).length;

  if (activeCount > 0 && req.query.confirm_live_exam !== 'true' && req.body?.confirm_live_exam !== true) {
    res.status(409).json({
      success: false,
      code: 'ATTEMPT_ACTIVE',
      error: `Cannot delete "${title}" while ${activeCount} student attempt(s) are active in progress.`,
    });
    return;
  }

  const counts = {
    attempts: ecAttempts.length + legacySessions.length,
    results: legacyResults.length,
    questions: (ecQuestionsRes.count ?? 0) + (legacyQRes.count ?? 0),
  };

  if ((counts.attempts + counts.results) > 0 && !forceDelete) {
    res.status(409).json({
      success: false,
      code: 'HAS_LINKED_RECORDS',
      can_archive: true,
      counts,
      error: `Exam "${title}" has ${counts.attempts} attempt(s) and ${counts.results} result(s). Archive instead to keep analytics, or confirm permanent delete.`,
    });
    return;
  }

  const safeDel = async (table: string, applyFilter: (q: any) => any) => {
    try {
      await applyFilter(supabase.from(table).delete());
    } catch { /* non-fatal cleanup */ }
  };

  if (existingEc) {
    const attemptIds = ecAttempts.map((a: any) => a.id).filter(Boolean);
    if (attemptIds.length > 0) {
      await safeDel('violations', (q) => q.in('attempt_id', attemptIds));
      await safeDel('proctor_logs', (q) => q.in('attempt_id', attemptIds));
      await safeDel('results', (q) => q.in('attempt_id', attemptIds));
    }
    await safeDel('exam_code_attempts', (q) => q.eq('exam_code_id', existingEc.id));
    await safeDel('questions_ec', (q) => q.eq('exam_code_id', existingEc.id));
    if (examCode) {
      await safeDel('results', (q) => q.eq('exam_code', examCode));
      await safeDel('exam_code_attempts', (q) => q.eq('exam_code', examCode));
      await safeDel('questions_ec', (q) => q.eq('exam_code', examCode));
    }
    const { error: delEcErr } = await supabase.from('exam_codes').delete().eq('id', existingEc.id);
    if (delEcErr) {
      res.status(409).json({ success: false, can_archive: true, error: `Could not delete exam code: ${delEcErr.message}` });
      return;
    }
  }

  if (existingExam) {
    const sessionIds = legacySessions.map((s: any) => s.id).filter(Boolean);
    const partIds = legacyParticipants.map((p: any) => p.id).filter(Boolean);
    if (sessionIds.length > 0) {
      await safeDel('proctor_logs', (q) => q.in('session_id', sessionIds));
      await safeDel('violations', (q) => q.in('session_id', sessionIds));
      await safeDel('session_answers', (q) => q.in('session_id', sessionIds));
      await safeDel('results', (q) => q.in('session_id', sessionIds));
    }
    await safeDel('results', (q) => q.eq('exam_id', existingExam.id));
    await safeDel('exam_sessions', (q) => q.eq('exam_id', existingExam.id));
    if (partIds.length > 0) {
      await safeDel('violations', (q) => q.in('participant_id', partIds));
    }
    await safeDel('participants', (q) => q.eq('exam_id', existingExam.id));
    await safeDel('questions', (q) => q.eq('exam_id', existingExam.id));
    const { error: delExErr } = await supabase.from('exams').delete().eq('id', existingExam.id);
    if (delExErr && !existingEc) {
      res.status(409).json({ success: false, can_archive: true, error: `Could not delete exam: ${delExErr.message}` });
      return;
    }
  }

  if (examCode) invalidateExamCaches(examCode);

  res.json({
    success: true,
    deleted_id: id,
    exam_code: examCode || null,
    message: `Exam "${title}" permanently deleted.`,
  });
}

// ——————————————————————————————————————————
// QUESTIONS CRUD (PHASE 1)
// ——————————————————————————————————————————

/**
 * GET /api/admin/questions
 * Question Bank list endpoint with filtering by:
 * - college / college_id
 * - topic
 * - difficulty ('Easy', 'Medium', 'Hard')
 * - question_type ('mcq', 'coding', 'aptitude', 'diagram')
 * - search query
 */
export async function listQuestions(req: Request, res: Response): Promise<void> {
  try {
    const { exam_id, college_id, topic, difficulty, question_type, search, sector, section } = req.query;
    const callerAdmin = (req as any).admin;
    const callerRole = callerAdmin?.role;
    const callerStaffId = callerAdmin?.staff_id || callerAdmin?.id;

    // Fetch exam_codes, colleges map, and optional faculty scope in parallel (1 round-trip instead of 3)
    const [{ data: examCodesList }, { data: collegesList }, staffRes] = await Promise.all([
      supabase
        .from('exam_codes')
        .select('exam_code, exam_name, college_id, section_id, section_ids, assigned_faculty_id, created_by_staff_id'),
      supabase
        .from('colleges')
        .select('id, college_name, college_code'),
      callerRole === 'faculty' && callerStaffId
        ? supabase
            .from('staff')
            .select('college_id, section_ids')
            .eq('id', callerStaffId)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    const collegeMap = new Map<number, { name: string; code: string }>();
    if (collegesList) {
      for (const col of collegesList) {
        collegeMap.set(col.id, { name: col.college_name, code: col.college_code });
      }
    }

    const examCollegeMap = new Map<string, { college_id: number | null; college_name: string; college_code: string; exam_name: string }>();
    if (examCodesList) {
      for (const ec of examCodesList) {
        const colInfo = ec.college_id ? collegeMap.get(ec.college_id) : null;
        examCollegeMap.set(ec.exam_code.toUpperCase(), {
          college_id: ec.college_id,
          college_name: colInfo?.name || '',
          college_code: colInfo?.code || '',
          exam_name: String((ec as any).exam_name || ec.exam_code || ''),
        });
      }
    }

    let targetCodes: string[] | null = null;
    if (callerRole === 'faculty') {
      let facCollegeId = callerAdmin?.college_id;
      let facSections: string[] = Array.isArray(callerAdmin?.section_ids) ? callerAdmin.section_ids : [];
      const facStaff = staffRes?.data as any;
      if (facStaff) {
        facCollegeId = facStaff.college_id ?? facCollegeId;
        if (Array.isArray(facStaff.section_ids)) facSections = facStaff.section_ids;
      }
      const normSec = (s: unknown) => String(s || '').trim().toLowerCase().replace(/^section\s*/i, '');
      const allowedSecs = new Set(facSections.map(normSec).filter(Boolean));
      targetCodes = (examCodesList || [])
        .filter((ec: any) => {
          if (facCollegeId && String(ec.college_id) !== String(facCollegeId)) return false;
          const isOwner = Boolean(callerStaffId) && (
            String(ec.assigned_faculty_id || '') === String(callerStaffId) ||
            String(ec.created_by_staff_id || '') === String(callerStaffId)
          );
          const ecSecs = [
            ...(Array.isArray(ec.section_ids) ? ec.section_ids : []),
            ...(ec.section_id ? [ec.section_id] : []),
          ].map(normSec).filter(Boolean);
          const secMatch = allowedSecs.size > 0 && ecSecs.some((sec) => allowedSecs.has(sec));
          return isOwner || secMatch;
        })
        .map((ec: any) => ec.exam_code);
      if (targetCodes.length === 0) {
        res.json({ success: true, count: 0, questions: [] });
        return;
      }
    } else if (callerRole === 'inspector' && callerAdmin?.college_id) {
      targetCodes = (examCodesList || [])
        .filter((ec: any) => String(ec.college_id) === String(callerAdmin.college_id))
        .map((ec: any) => ec.exam_code);
      if (targetCodes.length === 0) {
        res.json({ success: true, count: 0, questions: [] });
        return;
      }
    } else if (college_id && college_id !== 'all') {
      const cIdStr = String(college_id).trim();
      targetCodes = (examCodesList || [])
        .filter((ec: any) => String(ec.college_id ?? '').trim() === cIdStr)
        .map((ec: any) => ec.exam_code);
      if (targetCodes.length === 0) {
        res.json({ success: true, count: 0, questions: [] });
        return;
      }
    }

    let query = supabase.from('questions_ec').select('*').order('created_at', { ascending: false });

    if (exam_id && exam_id !== 'all') {
      query = (query as any).eq('exam_code', String(exam_id).toUpperCase());
    }
    if (targetCodes) {
      query = (query as any).in('exam_code', targetCodes);
    }
    if (difficulty && difficulty !== 'all') {
      query = (query as any).eq('difficulty', String(difficulty));
    }

    const { data: qEcData, error } = await query;
    if (error) {
      res.status(500).json({ success: false, error: error.message });
      return;
    }

    let results = (qEcData || []).map((row: any) => {
      const tags = Array.isArray(row.tags) ? row.tags : [];
      const diagramTag = tags.find((t: string) => typeof t === 'string' && t.startsWith('diagram:'));
      const diagramUrl = row.diagram_url || (diagramTag ? diagramTag.replace('diagram:', '') : '');
      const colMeta = examCollegeMap.get(String(row.exam_code || '').toUpperCase());

      let canonicalType: 'mcq' | 'coding' | 'aptitude' | 'diagram' | 'essay' = 'mcq';
      const rawRowType = String(row.question_type || '').toLowerCase();
      if (rawRowType === 'coding' || rawRowType === 'code' || tags.includes('type:coding') || tags.includes('type:code')) {
        canonicalType = 'coding';
      } else if (rawRowType === 'essay' || tags.includes('type:essay') || tags.includes('essay')) {
        canonicalType = 'essay';
      } else if (rawRowType === 'diagram' || tags.some((t: string) => t === 'type:diagram' || t.startsWith('diagram:')) || Boolean(row.diagram_url)) {
        canonicalType = 'diagram';
      } else if (rawRowType === 'aptitude' || tags.includes('type:aptitude') || tags.includes('aptitude')) {
        canonicalType = 'aptitude';
      }

      const setTag = tags.find((t: string) => typeof t === 'string' && /^set\s*:\s*[a-z0-9]+$/i.test(t.trim()));
      const numToLetter = (n: any) => {
        const idx = Number(n);
        if (idx >= 1 && idx <= 26) return String.fromCharCode(64 + idx);
        return '';
      };
      const rawSet = String(
        row.question_set ||
        (setTag ? setTag.split(':')[1] : '') ||
        numToLetter(row.set_number) ||
        ''
      ).trim().toUpperCase().replace(/^SET\s+/i, '');
      const questionSet = /^[A-Z]$/.test(rawSet) ? rawSet : '';
      const resolvedMarks = canonicalType === 'essay'
        ? 0
        : (row.marks === 0 ? 0 : Number(row.marks ?? 1));

      return {
        id: row.id,
        exam_code: row.exam_code,
        exam_id: row.exam_code,
        exam_name: colMeta?.exam_name || row.exam_code || '',
        college_id: colMeta?.college_id || null,
        college_name: colMeta?.college_name || '',
        college_code: colMeta?.college_code || '',
        question: row.question || row.question_text || '',
        question_text: row.question || row.question_text || '',
        question_type: canonicalType,
        options: row.options || {
          a: row.option_a || '',
          b: row.option_b || '',
          c: row.option_c || '',
          d: row.option_d || '',
        },
        option_a: row.option_a || '',
        option_b: row.option_b || '',
        option_c: row.option_c || '',
        option_d: row.option_d || '',
        correct_option: (row.correct_answer || 'a').toLowerCase(),
        correct_answer: (row.correct_answer || 'A').toUpperCase(),
        marks: resolvedMarks,
        penalty: Number(row.penalty || row.negative_marks || 0),
        difficulty: row.difficulty || 'Medium',
        topic: row.topic || 'General',
        section: row.section || 'General',
        question_set: questionSet,
        set_number: questionSet ? questionSet.charCodeAt(0) - 64 : null,
        display_order: Number(row.display_order || 0),
        tags: tags,
        diagram_url: diagramUrl,
        test_cases: row.test_cases || null,
        starter_code: row.starter_code || null,
        is_archived: Boolean(row.is_archived || tags.includes('status:archived')),
        archived_at: row.archived_at || null,
        created_at: row.created_at,
      };
    });

    // In-memory filter for question_type
    if (question_type && question_type !== 'all') {
      const qType = String(question_type).toLowerCase();
      results = results.filter((q) => {
        if (qType === 'coding' || qType === 'code') return q.question_type === 'coding';
        if (qType === 'diagram') return q.question_type === 'diagram';
        if (qType === 'aptitude') return q.question_type === 'aptitude';
        if (qType === 'essay') return q.question_type === 'essay';
        if (qType === 'mcq') return q.question_type === 'mcq';
        return true;
      });
    }

    // In-memory filters for topic substring and search keyword
    if (sector && sector !== 'all') {
      const secLower = String(sector).toLowerCase();
      results = results.filter(
        (q) =>
          (q.section && q.section.toLowerCase().includes(secLower)) ||
          (q.topic && q.topic.toLowerCase().includes(secLower)) ||
          ((q as any).sector && (q as any).sector.toLowerCase().includes(secLower)) ||
          (Array.isArray(q.tags) && q.tags.some((t: string) => t.toLowerCase().includes(secLower)))
      );
    }
    if (section && section !== 'all') {
      const sLower = String(section).toLowerCase();
      results = results.filter(
        (q) =>
          (q.section && q.section.toLowerCase().includes(sLower)) ||
          (q.topic && q.topic.toLowerCase().includes(sLower))
      );
    }
    if (topic && topic !== 'all') {
      const topLower = String(topic).toLowerCase();
      results = results.filter((q) => q.topic.toLowerCase().includes(topLower));
    }
    if (search) {
      const sLower = String(search).toLowerCase();
      results = results.filter(
        (q) =>
          q.question.toLowerCase().includes(sLower) ||
          q.topic.toLowerCase().includes(sLower) ||
          q.section.toLowerCase().includes(sLower) ||
          q.exam_code?.toLowerCase().includes(sLower) ||
          q.college_name?.toLowerCase().includes(sLower)
      );
    }

    const total = results.length;
    const rawLimit = req.query.limit !== undefined ? parseInt(String(req.query.limit), 10) : 0;
    const rawPage = req.query.page !== undefined ? parseInt(String(req.query.page), 10) : 1;
    const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
    const usePagination = (req.query.page !== undefined || req.query.limit !== undefined) && Number.isFinite(rawLimit) && rawLimit > 0;
    const limit = usePagination ? Math.min(rawLimit, 500) : Math.max(total, 1);
    const pagedResults = usePagination
      ? results.slice((page - 1) * limit, page * limit)
      : results;

    res.json({
      success: true,
      count: pagedResults.length,
      total,
      pagination: {
        page,
        limit: usePagination ? limit : total,
        total,
        total_pages: usePagination ? Math.max(1, Math.ceil(total / limit)) : 1,
      },
      questions: pagedResults,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Failed to list questions' });
  }
}

/**
 * POST /api/admin/questions
 * Creates a new question in the master question bank (supports MCQ, Coding, Aptitude, Diagram).
 */
export async function createQuestion(req: Request, res: Response): Promise<void> {
  try {
    const {
      exam_id,
      exam_code,
      question_text,
      question,
      question_type,
      options,
      option_a,
      option_b,
      option_c,
      option_d,
      correct_option,
      correct_answer,
      marks,
      penalty,
      topic,
      section,
      sector,
      difficulty,
      diagram_url,
      test_cases,
      starter_code,
    } = req.body;

    const text = question_text || question;
    if (!text || String(text).trim() === '') {
      res.status(400).json({ success: false, error: 'Question text is required' });
      return;
    }

    const rawType = String(question_type || 'mcq').toLowerCase();
    const dbType = rawType === 'coding' || rawType === 'code' ? 'coding' : rawType === 'essay' ? 'essay' : 'mcq';
    const targetCode = String(exam_code || exam_id || 'CS2026').toUpperCase();

    const tags: string[] = Array.isArray(req.body.tags) ? [...req.body.tags] : [];
    if (topic && !tags.includes(topic)) tags.push(topic);
    if (sector && !tags.includes(String(sector))) tags.push(String(sector));
    if (req.body.question_set) {
      const qSet = String(req.body.question_set).trim().toUpperCase().replace(/^SET\s+/i, '');
      if (/^[A-Z]$/.test(qSet) && !tags.some((t) => /^set:/i.test(t))) {
        tags.push(`set:${qSet}`);
      }
    }
    if (diagram_url && String(diagram_url).trim() !== '' && !tags.some((t) => t.startsWith('diagram:'))) {
      tags.push(`diagram:${String(diagram_url).trim()}`);
    }
    if (rawType === 'diagram') {
      if (!tags.includes('type:diagram')) tags.push('type:diagram');
    } else if (rawType === 'aptitude') {
      if (!tags.includes('type:aptitude')) tags.push('type:aptitude');
    } else if (rawType === 'essay') {
      if (!tags.includes('type:essay')) tags.push('type:essay');
    } else if (dbType === 'coding') {
      if (!tags.includes('type:coding')) tags.push('type:coding');
    }

    const optA = option_a || options?.a || '';
    const optB = option_b || options?.b || '';
    const optC = option_c || options?.c || '';
    const optD = option_d || options?.d || '';
    const ans = String(correct_answer || correct_option || 'A').trim().toUpperCase();

    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const validId = typeof req.body.id === 'string' && UUID_RE.test(req.body.id.trim())
      ? req.body.id.trim()
      : uuidv4();

    // Ensure parent exam_codes row exists so questions_ec FK constraint never rejects the insert
    try {
      const { data: existingEc } = await supabase
        .from('exam_codes')
        .select('exam_code')
        .eq('exam_code', targetCode)
        .maybeSingle();
      if (!existingEc) {
        await supabase.from('exam_codes').insert({
          exam_code: targetCode,
          exam_name: `${targetCode} Assessment`,
          duration_minutes: 60,
          is_active: true,
          is_launched: false,
          total_questions: 0,
          created_at: new Date().toISOString(),
        });
      }
    } catch { }

    const newQuestion = {
      id: validId,
      exam_code: targetCode,
      question: text,
      question_text: text,
      question_type: dbType,
      option_a: optA,
      option_b: optB,
      option_c: optC,
      option_d: optD,
      options: { a: optA, b: optB, c: optC, d: optD },
      correct_answer: ans,
      marks: rawType === 'essay' ? 0 : (marks !== undefined ? Number(marks) : 1),
      penalty: penalty !== undefined ? Number(penalty) : 0,
      negative_marks: penalty !== undefined ? Number(penalty) : 0,
      topic: topic || sector || 'General',
      section: section || 'General',
      sector: sector || topic || null,
      difficulty: (() => {
        const d = String(difficulty || 'Medium').trim().toLowerCase();
        return d === 'easy' ? 'Easy' : d === 'hard' ? 'Hard' : 'Medium';
      })(),
      tags: tags,
      test_cases: test_cases || null,
      starter_code: starter_code || null,
      created_at: new Date().toISOString(),
    };

    let { data, error } = await supabase
      .from('questions_ec')
      .insert(newQuestion)
      .select()
      .single();

    if (error && (String(error.code || '') === '42703' || String(error.code || '') === 'PGRST204')) {
      const fallbackQ = { ...newQuestion } as any;
      delete fallbackQ.sector;
      const retry = await supabase.from('questions_ec').insert(fallbackQ).select().single();
      data = retry.data;
      error = retry.error;
    }

    if (error) {
      res.status(500).json({ success: false, error: error.message });
      return;
    }

    // Also sync to standard questions table using its real schema columns
    try {
      await supabase.from('questions').insert({
        id: newQuestion.id,
        exam_code: targetCode,
        question: text,
        question_text: text,
        options: [optA, optB, optC, optD],
        correct_answer: ans,
        question_set: 'A',
        set_number: 1,
        type: dbType === 'coding' ? 'code' : dbType,
        marks: Number(newQuestion.marks) > 0 ? Number(newQuestion.marks) : 1,
        penalty: newQuestion.penalty,
        negative_marks: newQuestion.penalty,
        topic: newQuestion.topic,
        difficulty: newQuestion.difficulty,
        section: newQuestion.section,
        created_at: newQuestion.created_at,
      });
    } catch { }

    try {
      const { count } = await supabase
        .from('questions_ec')
        .select('id', { count: 'exact', head: true })
        .eq('exam_code', targetCode);
      if (typeof count === 'number') {
        await supabase
          .from('exam_codes')
          .update({ total_questions: count })
          .eq('exam_code', targetCode);
      }
    } catch { }

    invalidateExamCaches(targetCode);

    res.status(201).json({ success: true, question: data });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Failed to create question' });
  }
}

/**
 * PATCH /api/admin/questions/:id
 * Updates an existing question in the master question bank.
 */
export async function updateQuestion(req: Request, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    const allowed = await enforceLiveExamConfirmation(
      req,
      res,
      { questionId: String(id), examCode: req.body?.exam_code },
      'edit a question assigned to a live exam'
    );
    if (!allowed) return;

    const body = { ...req.body };
    delete body.id;
    delete body.confirm_live_exam;

    const updates: Record<string, any> = {};
    if (body.question || body.question_text) {
      updates.question = body.question || body.question_text;
      updates.question_text = body.question || body.question_text;
    }
    if (body.question_type) {
      const { dbType } = normalizeQuestionType(body.question_type);
      updates.question_type = dbType;
    }
    if (body.option_a !== undefined) updates.option_a = body.option_a;
    if (body.option_b !== undefined) updates.option_b = body.option_b;
    if (body.option_c !== undefined) updates.option_c = body.option_c;
    if (body.option_d !== undefined) updates.option_d = body.option_d;
    if (body.options) updates.options = body.options;
    if (body.correct_answer || body.correct_option) {
      updates.correct_answer = String(body.correct_answer || body.correct_option).trim().toUpperCase();
    }
    if (body.marks !== undefined) {
      const m = parseOptionalNumber(body.marks);
      if (m === null) {
        updates.marks = 1;
      } else if (Number.isNaN(m) || m! < 0) {
        res.status(400).json({ success: false, error: 'Marks must be a valid non-negative number.' });
        return;
      } else {
        updates.marks = m;
      }
    }
    if (body.penalty !== undefined) {
      const p = parseOptionalNumber(body.penalty);
      if (p === null) {
        updates.penalty = 0;
        updates.negative_marks = 0;
      } else if (Number.isNaN(p) || p! < 0) {
        res.status(400).json({ success: false, error: 'Penalty must be a valid non-negative number.' });
        return;
      } else {
        updates.penalty = p;
        updates.negative_marks = p;
      }
    }
    if (body.topic !== undefined) updates.topic = body.topic;
    if (body.section !== undefined) updates.section = body.section;
    if (body.difficulty !== undefined) {
      updates.difficulty = normalizeDifficulty(body.difficulty);
    }
    if (body.test_cases !== undefined) updates.test_cases = body.test_cases;
    if (body.starter_code !== undefined) updates.starter_code = body.starter_code;
    if (Array.isArray(body.pinned_options)) updates.pinned_options = body.pinned_options;
    if (body.department !== undefined) updates.department = body.department;
    if (body.category !== undefined) updates.category = body.category;

    if (body.diagram_url !== undefined || body.tags !== undefined || body.question_set !== undefined || body.question_type !== undefined) {
      const tags: string[] = Array.isArray(body.tags) ? [...body.tags] : [];
      if (body.diagram_url && !tags.some((t) => t.startsWith('diagram:'))) {
        tags.push(`diagram:${String(body.diagram_url).trim()}`);
      }
      if (body.question_type) {
        const qt = String(body.question_type).toLowerCase();
        if (['mcq', 'coding', 'aptitude', 'diagram', 'essay'].includes(qt) && !tags.includes(`type:${qt}`)) {
          tags.push(`type:${qt}`);
        }
      }
      if (body.question_set !== undefined) {
        const qSet = String(body.question_set || '').trim().toUpperCase().replace(/^SET\s+/i, '');
        const withoutSet = tags.filter((t) => !/^set\s*:/i.test(String(t)));
        if (/^[A-Z]$/.test(qSet)) {
          withoutSet.push(`set:${qSet}`);
        }
        updates.tags = withoutSet;
      } else {
        updates.tags = tags;
      }
    }

    updates.updated_at = new Date().toISOString();

    // Check immutability: if this question is in an exam with past/submitted attempts,
    // never alter that exam's questions_ec snapshot or historical results.
    let pastExamPreserved = false;
    let ecData: any = null;
    const { data: existingEc } = await supabase
      .from('questions_ec')
      .select('id, exam_code')
      .eq('id', id)
      .maybeSingle();

    if (existingEc?.exam_code) {
      const { count: pastAttemptsCount } = await supabase
        .from('exam_code_attempts')
        .select('id', { count: 'exact', head: true })
        .eq('exam_code', existingEc.exam_code)
        .in('status', ['completed', 'submitted', 'auto_submitted_expired', 'auto_submitted_violation']);
      if ((pastAttemptsCount || 0) > 0) {
        pastExamPreserved = true;
      }
    }

    const adaptiveQuestionUpdate = async (
      table: 'questions_ec' | 'questions',
      rowId: string,
      payloadInput: Record<string, any>
    ) => {
      let payload = { ...payloadInput };
      let resQ = await supabase.from(table).update(payload).eq('id', rowId).select().maybeSingle();
      for (let pass = 0; pass < 8 && resQ.error && isDbColumnMissingError(resQ.error); pass++) {
        const missingCol = extractMissingDbColumn(resQ.error);
        if (missingCol && payload[missingCol] !== undefined) {
          delete payload[missingCol];
        } else {
          for (const optCol of ['pinned_options', 'department', 'category', 'question_text', 'negative_marks', 'starter_code', 'section']) {
            delete payload[optCol];
          }
        }
        resQ = await supabase.from(table).update(payload).eq('id', rowId).select().maybeSingle();
      }
      return resQ;
    };

    if (!pastExamPreserved && existingEc) {
      const { data, error } = await adaptiveQuestionUpdate('questions_ec', String(id), updates);
      if (error) {
        res.status(500).json({
          success: false,
          error: formatUserDbError(error, 'Could not save question changes. Check your options and try again.'),
        });
        return;
      }
      ecData = data;
    }

    // Sync/Update master question bank (`questions` table — never overwrites saved paper or past exam snapshots)
    let bankData: any = null;
    let bankErr: any = null;
    const syncPayload: Record<string, any> = {};
    if (updates.question) {
      syncPayload.question = updates.question;
      syncPayload.question_text = updates.question;
    }
    const refData = ecData || body;
    if (refData && (updates.option_a !== undefined || updates.option_b !== undefined || updates.option_c !== undefined || updates.option_d !== undefined)) {
      syncPayload.options = [refData.option_a, refData.option_b, refData.option_c, refData.option_d].filter(Boolean);
      syncPayload.option_a = refData.option_a;
      syncPayload.option_b = refData.option_b;
      syncPayload.option_c = refData.option_c;
      syncPayload.option_d = refData.option_d;
    } else if (updates.options) {
      syncPayload.options = updates.options;
    }
    if (updates.correct_answer) {
      syncPayload.correct_option = updates.correct_answer.toLowerCase();
      syncPayload.correct_answer = updates.correct_answer;
    }
    if (updates.marks !== undefined) syncPayload.marks = updates.marks;
    if (updates.penalty !== undefined) {
      syncPayload.penalty = updates.penalty;
      syncPayload.negative_marks = updates.penalty;
    }
    if (updates.topic !== undefined) syncPayload.topic = updates.topic;
    if (updates.section !== undefined) syncPayload.section = updates.section;
    if (updates.difficulty !== undefined) syncPayload.difficulty = updates.difficulty;
    if (updates.question_type !== undefined) syncPayload.type = updates.question_type;
    if (updates.pinned_options !== undefined) syncPayload.pinned_options = updates.pinned_options;
    if (updates.department !== undefined) syncPayload.department = updates.department;
    if (updates.category !== undefined) syncPayload.category = updates.category;
    if (Object.keys(syncPayload).length > 0) {
      try {
        const { data: qUpd, error: qErr } = await adaptiveQuestionUpdate('questions', String(id), syncPayload);
        bankData = qUpd;
        bankErr = qErr;
      } catch (e) {
        bankErr = e;
      }
    }

    if (!pastExamPreserved && !ecData && !bankData) {
      if (bankErr) {
        res.status(500).json({
          success: false,
          error: formatUserDbError(bankErr, 'Could not save question changes. Refresh and try again.'),
        });
        return;
      }
      res.status(404).json({
        success: false,
        error: 'Question could not be found in the question bank. Refresh the list and try again.',
      });
      return;
    }

    if (ecData?.exam_code && !pastExamPreserved) invalidateExamCaches(String(ecData.exam_code));

    res.json({
      success: true,
      question: ecData || bankData || { id, ...updates },
      past_exam_preserved: pastExamPreserved,
      message: pastExamPreserved
        ? 'Past exam snapshot preserved so submitted student results remain unchanged.'
        : 'Question and options saved successfully.',
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: formatUserDbError(err, 'Could not save question changes. Please try again.'),
    });
  }
}

/**
 * POST /api/admin/questions/:id/archive
 * Archives or restores a question without hard deleting it or altering submitted student responses.
 */
export async function archiveQuestion(req: Request, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    const archived = req.body?.archived !== false;

    const { data: existingQ, error: findErr } = await supabase
      .from('questions_ec')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (findErr || !existingQ) {
      res.status(404).json({ success: false, error: 'Question not found' });
      return;
    }

    const allowed = await enforceLiveExamConfirmation(
      req,
      res,
      { questionId: String(id), examCode: existingQ.exam_code },
      archived ? 'archive a question in a live exam' : 'restore an archived question'
    );
    if (!allowed) return;

    const existingTags: string[] = Array.isArray(existingQ.tags) ? existingQ.tags : [];
    const nextTags = archived
      ? Array.from(new Set([...existingTags, 'status:archived']))
      : existingTags.filter((t) => t !== 'status:archived');

    const updatePayload: Record<string, any> = archived
      ? { is_archived: true, archived_at: new Date().toISOString(), tags: nextTags, updated_at: new Date().toISOString() }
      : { is_archived: false, archived_at: null, tags: nextTags, updated_at: new Date().toISOString() };

    let { data, error } = await supabase
      .from('questions_ec')
      .update(updatePayload)
      .eq('id', id)
      .select()
      .maybeSingle();

    if (error && (error.code === 'PGRST204' || /archived/i.test(String(error.message || '')))) {
      const fb = await supabase
        .from('questions_ec')
        .update({ tags: nextTags, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select()
        .maybeSingle();
      data = fb.data;
      error = fb.error;
    }

    if (error) {
      res.status(500).json({ success: false, error: error.message });
      return;
    }

    try {
      await supabase
        .from('questions')
        .update(archived ? { is_archived: true, archived_at: new Date().toISOString() } : { is_archived: false, archived_at: null })
        .eq('id', id);
    } catch {}

    if (existingQ.exam_code) {
      invalidateExamCaches(String(existingQ.exam_code).toUpperCase());
    }

    res.json({
      success: true,
      archived,
      question: { ...(data || existingQ), is_archived: archived },
      message: archived
        ? 'Question archived safely. Historical student answers and results remain intact.'
        : 'Question restored to active question bank.',
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Failed to archive question' });
  }
}

/**
 * DELETE /api/admin/questions/:id
 * Hard deletes are disabled to protect exam integrity and historical attempts.
 */
export async function deleteQuestion(req: Request, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    const { data: existingQ } = await supabase
      .from('questions_ec')
      .select('id, exam_code')
      .eq('id', id)
      .maybeSingle();

    if (!existingQ) {
      res.status(404).json({ success: false, error: 'Question not found' });
      return;
    }

    res.status(409).json({
      success: false,
      code: 'HARD_DELETE_DISABLED',
      can_archive: true,
      error: 'Hard and cascading deletes are disabled. Archive this question instead to preserve question bank and exam attempt history.',
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Failed to check question' });
  }
}

// ——————————————————————————————————————————
// CURRICULUM / CATEGORIES CRUD (PHASE 1)
// ——————————————————————————————————————————

/**
 * GET /api/admin/curriculum
 */
export async function listCurriculum(req: Request, res: Response): Promise<void> {
  const { data, error } = await supabase
    .from('curriculum')
    .select('*')
    .order('sector_number', { ascending: true });

  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  res.json({ success: true, curriculum: data || [] });
}

/**
 * POST /api/admin/curriculum
 */
export async function createCurriculum(req: Request, res: Response): Promise<void> {
  const { code, name, short_name, sector_number, color, description } = req.body;
  if (!code || !name) {
    res.status(400).json({ success: false, error: 'code and name are required' });
    return;
  }

  const newCurriculum = {
    id: uuidv4(),
    code: String(code).trim().toUpperCase(),
    name: String(name).trim(),
    short_name: short_name ? String(short_name).trim() : String(name).trim(),
    sector_number: sector_number ? Number(sector_number) : 1,
    color: color || '#3B82F6',
    description: description || '',
    is_active: true,
    created_at: new Date().toISOString(),
  };

  const { data, error } = await supabase.from('curriculum').insert(newCurriculum).select().single();
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  res.status(201).json({ success: true, curriculum: data });
}

/**
 * PATCH /api/admin/curriculum/:id
 */
export async function updateCurriculum(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const updates = { ...req.body };
  delete updates.id;

  const { data, error } = await supabase
    .from('curriculum')
    .update(updates)
    .eq('id', id)
    .select()
    .single();

  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  res.json({ success: true, curriculum: data });
}

/**
 * DELETE /api/admin/curriculum/:id
 */
export async function deleteCurriculum(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { error } = await supabase.from('curriculum').delete().eq('id', id);
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  res.json({ success: true, message: 'Curriculum category deleted successfully' });
}

/**
 * GET /api/admin/students/export
 * Phase 6: Chunked streaming Excel (.xlsx) or PDF export for 5,000+ students
 * filtered by college_id, course, branch, section, batch, passout_year.
 */
export async function exportStudentsFilteredController(req: Request, res: Response): Promise<void> {
  const format = String(req.query.format || 'xlsx').toLowerCase() === 'pdf' ? 'pdf' : 'xlsx';
  const collegeId = req.query.college_id ? String(req.query.college_id).trim() : '';
  const course = req.query.course ? String(req.query.course).trim() : '';
  const branch = req.query.branch ? String(req.query.branch).trim() : '';
  const section = req.query.section ? String(req.query.section).trim() : '';
  const batch = req.query.batch ? String(req.query.batch).trim() : '';
  const passoutYear = req.query.passout_year ? String(req.query.passout_year).trim() : '';

  try {
    const CHUNK = 1000;
    const allRows: any[] = [];
    for (let offset = 0; offset < 50000; offset += CHUNK) {
      let q = supabase
        .from('students')
        .select('roll_number, hall_ticket, name, first_name, last_name, email, college_name, course, branch_code, branch, section, batch, year_of_passing, passout_year, is_verified, is_blocked, is_archived')
        .order('roll_number', { ascending: true })
        .range(offset, offset + CHUNK - 1);

      if (collegeId && collegeId !== 'ALL') q = q.eq('college_id', collegeId);
      if (branch && branch !== 'ALL') q = q.ilike('branch_code', branch);
      if (section && section !== 'ALL') q = q.ilike('section', section);
      if (batch && batch !== 'ALL') q = q.ilike('batch', batch);
      if (passoutYear && passoutYear !== 'ALL' && Number.isFinite(Number(passoutYear))) {
        q = q.eq('year_of_passing', Number(passoutYear));
      }

      const { data, error } = await q;
      if (error) throw new Error(error.message);
      const batchRows = data || [];
      for (const s of batchRows) {
        if (course && course !== 'ALL') {
          const stuCourse = String(s.course || '').toLowerCase();
          if (stuCourse && !stuCourse.includes(course.toLowerCase())) continue;
        }
        allRows.push({
          'Roll Number': s.roll_number || s.hall_ticket || '',
          Name: s.name || `${s.first_name || ''} ${s.last_name || ''}`.trim(),
          Email: s.email || '',
          College: s.college_name || '',
          Course: s.course || 'B.Tech',
          Branch: s.branch_code || s.branch || '',
          Section: s.section || '',
          Batch: s.batch || '',
          'Passing Year': s.year_of_passing || s.passout_year || '',
          Status: s.is_archived ? 'Archived' : s.is_blocked ? 'Blocked' : s.is_verified ? 'Verified' : 'Pending',
        });
      }
      if (batchRows.length < CHUNK) break;
    }

    if (format === 'pdf') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="students_export.pdf"');
      const doc = new PDFDocument({ margin: 30, size: 'A4', layout: 'landscape' });
      doc.pipe(res);
      doc.fontSize(14).text(`LogicWhile LiRE — Student Roster Export (${allRows.length} records)`, { align: 'left' });
      doc.moveDown(0.5);
      doc.fontSize(8);
      for (const r of allRows.slice(0, 5000)) {
        doc.text(`${r['Roll Number']} | ${r.Name} | ${r.Email} | ${r.College} | ${r.Course} | ${r.Branch}-${r.Section} | ${r['Passing Year']} | ${r.Status}`);
      }
      if (allRows.length > 5000) {
        doc.moveDown(0.5).text(`... ${allRows.length - 5000} additional rows truncated in PDF view. Download Excel (.xlsx) for complete ${allRows.length}-row dataset.`);
      }
      doc.end();
      return;
    }

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(allRows);
    XLSX.utils.book_append_sheet(wb, ws, 'Students');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="students_export.xlsx"');
    res.send(buf);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Student export failed' });
  }
}

/**
 * GET /api/admin/mail-logs
 * List outbound email logs with filtering and pagination
 */
export async function listMailLogsController(req: Request, res: Response): Promise<void> {
  const { page, limit, status, template, search } = req.query;
  try {
    const { emailQueue } = await import('../services/emailQueue');
    const result = await getMailLogsService({
      page: page ? parseInt(String(page), 10) : 1,
      limit: limit ? parseInt(String(limit), 10) : 20,
      status: status ? String(status) : undefined,
      template: template ? String(template) : undefined,
      search: search ? String(search) : undefined,
    });
    res.json({ success: true, queue: emailQueue.getSnapshot(), ...result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch mail logs' });
  }
}

export async function getMailQueueStatusController(_req: Request, res: Response): Promise<void> {
  try {
    const { emailQueue } = await import('../services/emailQueue');
    res.json({ success: true, ...emailQueue.getSnapshot() });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch mail queue status' });
  }
}

export async function retryMailQueueJobController(req: Request, res: Response): Promise<void> {
  const { jobId } = req.params;
  if (!jobId) {
    res.status(400).json({ success: false, error: 'jobId is required' });
    return;
  }
  try {
    const { emailQueue } = await import('../services/emailQueue');
    const ok = emailQueue.retryFailedJob(String(jobId));
    if (!ok) {
      res.status(404).json({ success: false, error: 'Failed job not found in active retry buffer' });
      return;
    }
    res.json({ success: true, message: `Job ${jobId} re-queued for delivery`, queue: emailQueue.getStats() });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to retry mail job' });
  }
}

/**
 * POST /api/admin/mail-logs/:id/resend
 * Resend an existing email from the mail_logs table
 */
export async function resendMailLogController(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  if (!id) {
    res.status(400).json({ success: false, error: 'Mail log ID is required' });
    return;
  }

  // Look up the mail log to check if it is a credential template
  let existingRecord: any = null;
  try {
    const { data } = await supabase.from('mail_logs').select('template, to_email').eq('id', id).maybeSingle();
    if (data) existingRecord = data;
  } catch { }
  // Fallback to memory buffer
  if (!existingRecord) {
    const { memoryMailLogs } = await import('../services/mailService');
    existingRecord = memoryMailLogs.find((l: any) => l.id === id) || null;
  }

  const credentialTemplates = ['admin_welcome', 'inspector_created', 'faculty_created'];
  const isCredentialEmail = existingRecord && credentialTemplates.includes(existingRecord.template);

  // Only super_admin may resend credential emails
  if (isCredentialEmail && req.admin?.role !== 'super_admin') {
    res.status(403).json({
      success: false,
      error: 'Forbidden: Only super_admin can resend credential emails.',
    });
    return;
  }

  try {
    const result = await resendMailLogById(String(id));

    // Mandatory audit entry for every credential resend
    if (isCredentialEmail) {
      const now = new Date().toISOString();
      Promise.resolve(
        supabase
          .from('audit_log')
          .insert({
            admin_id: req.admin?.sub || req.admin?.staff_id || 'unknown',
            user_id: req.admin?.staff_id || null,
            role: req.admin?.role || 'super_admin',
            action: 'CREDENTIAL_EMAIL_RESENT',
            target_table: 'mail_logs',
            target_id: id,
            payload: {
              mail_log_id: id,
              template: existingRecord?.template,
              to_email: existingRecord?.to_email,
              resend_result_id: result.resend_id || result.id,
              success: result.success,
            },
            ip_address: req.ip || req.socket?.remoteAddress || '127.0.0.1',
            created_at: now,
          })
      ).catch((e: Error) => console.warn('[Audit] Failed to log credential resend:', e?.message));
    }

    if (!result.success) {
      res.status(500).json({ success: false, error: result.error || 'Failed to resend email' });
      return;
    }
    res.json({
      success: true,
      message: 'Email successfully queued and re-dispatched via Resend',
      result,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to resend email' });
  }
}

export async function listMailTemplatesController(_req: Request, res: Response): Promise<void> {
  try {
    const templates = getMailTemplateCatalog();
    res.json({ success: true, templates });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to load mail templates catalog' });
  }
}

export async function previewMailTemplateController(req: Request, res: Response): Promise<void> {
  const { templateKey, variables } = req.body || {};
  if (!templateKey) {
    res.status(400).json({ success: false, error: 'templateKey is required' });
    return;
  }
  try {
    const rendered = renderMailTemplateByKey(String(templateKey), variables || {});
    res.json({ success: true, ...rendered });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to render mail template preview' });
  }
}

/**
 * POST /api/admin/mail-logs/dispatch
 * Executive Admin Direct Email Dispatch with live preview, template catalog rendering, CC/BCC/Forwarder & anti-spam verification
 */
export async function dispatchAdminEmailController(req: Request, res: Response): Promise<void> {
  const { to, cc, bcc, subject, html, template, templateKey, variables, metadata } = req.body || {};
  const resolvedKey = templateKey || (variables && template ? template : undefined);

  let finalSubject = subject;
  let finalHtml = html;
  let finalText: string | undefined;
  let finalTemplate = template || templateKey || 'custom_broadcast';
  let finalMetadata = metadata || {};

  if (resolvedKey && (!finalHtml || !String(finalHtml).trim())) {
    const rendered = renderMailTemplateByKey(String(resolvedKey), variables || {});
    finalSubject = String(subject || '').trim() || rendered.subject;
    finalHtml = rendered.html;
    finalText = rendered.text;
    finalTemplate = rendered.templateKey;
    finalMetadata = { ...rendered.metadata, ...finalMetadata };
  }

  if (!to || !finalSubject || !finalHtml) {
    res.status(400).json({ success: false, error: 'Recipient (to), subject, and HTML content (or templateKey) are required' });
    return;
  }
  try {
    const { sendMail } = await import('../services/mailService');
    const result = await sendMail({
      to,
      cc,
      bcc,
      subject: finalSubject,
      html: finalHtml,
      text: finalText,
      template: finalTemplate,
      metadata: finalMetadata,
      sentBy: (req as any).admin?.username || 'admin',
    });
    if (!result.success) {
      res.status(400).json({ success: false, error: result.error || 'Email validation or delivery failed', result });
      return;
    }
    res.json({
      success: true,
      message: result.status === 'skipped_duplicate'
        ? 'Duplicate email blocked within anti-spam window.'
        : 'Email dispatched successfully',
      result,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to dispatch email' });
  }
}

/**
 * POST /api/admin/mail-logs/:id/forward
 * Forward any previously dispatched email log to one or more target addresses
 */
export async function forwardMailLogController(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { forwardTo, to, note } = req.body || {};
  const target = String(forwardTo || to || '').trim();
  if (!id || !target) {
    res.status(400).json({ success: false, error: 'Mail log ID and forwarding email address are required' });
    return;
  }
  try {
    const actor = (req as any).admin?.username || 'admin';
    const result = await forwardMailLogById(String(id), target, note ? String(note) : undefined, actor);
    if (!result.success) {
      res.status(500).json({ success: false, error: result.error || 'Failed to forward email' });
      return;
    }
    res.json({ success: true, message: `Email successfully forwarded to ${target}`, result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to forward email' });
  }
}

export async function listMailForwardersController(_req: Request, res: Response): Promise<void> {
  try {
    const forwarders = await listMailForwarders();
    res.json({ success: true, forwarders });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to list mail forwarders' });
  }
}

export async function saveMailForwarderController(req: Request, res: Response): Promise<void> {
  const { id, name, template, forwardTo, mode, enabled } = req.body || {};
  try {
    const rule = await upsertMailForwarder({
      id: id || (req.params?.id ? String(req.params.id) : undefined),
      name: String(name || 'Institutional Forwarder'),
      template: String(template || 'all'),
      forwardTo: String(forwardTo || ''),
      mode: mode === 'bcc' ? 'bcc' : 'forward_copy',
      enabled: enabled !== undefined ? Boolean(enabled) : true,
    });
    res.json({ success: true, forwarder: rule });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err?.message || 'Failed to save mail forwarder rule' });
  }
}

export async function deleteMailForwarderController(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  if (!id) {
    res.status(400).json({ success: false, error: 'Forwarder ID is required' });
    return;
  }
  try {
    const removed = await deleteMailForwarder(String(id));
    if (!removed) {
      res.status(404).json({ success: false, error: 'Mail forwarder rule not found' });
      return;
    }
    res.json({ success: true, message: 'Mail forwarder rule removed' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to delete mail forwarder rule' });
  }
}

export async function listRecentMailRecipientsController(req: Request, res: Response): Promise<void> {
  const limit = Math.min(100, Math.max(5, Number(req.query.limit || 40)));
  try {
    const recipients = await listRecentMailRecipients(limit);
    res.json({ success: true, recipients });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to load recent mail recipients' });
  }
}

export async function listMailDraftsController(_req: Request, res: Response): Promise<void> {
  try {
    const drafts = await listMailDrafts();
    res.json({ success: true, drafts });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to list mail drafts' });
  }
}

export async function saveMailDraftController(req: Request, res: Response): Promise<void> {
  const { id, title, templateKey, to, cc, subject, html, variables } = req.body || {};
  try {
    const draft = await upsertMailDraft({
      id: id ? String(id) : undefined,
      title: String(title || ''),
      templateKey: String(templateKey || 'custom_broadcast'),
      to: String(to || ''),
      cc: cc ? String(cc) : undefined,
      subject: subject ? String(subject) : undefined,
      html: html ? String(html) : undefined,
      variables: variables || {},
      createdBy: (req as any).admin?.username || 'admin',
    });
    res.json({ success: true, draft });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err?.message || 'Failed to save mail draft' });
  }
}

export async function sendMailDraftController(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  if (!id) {
    res.status(400).json({ success: false, error: 'Draft ID is required' });
    return;
  }
  try {
    const actor = (req as any).admin?.username || 'admin_draft';
    const { draft, result } = await sendMailDraftById(String(id), actor);
    res.json({ success: result.success, message: result.success ? 'Draft dispatched successfully' : (result.error || 'Dispatch failed'), draft, result });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err?.message || 'Failed to dispatch mail draft' });
  }
}

export async function deleteMailDraftController(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  if (!id) {
    res.status(400).json({ success: false, error: 'Draft ID is required' });
    return;
  }
  try {
    const removed = await deleteMailDraft(String(id));
    if (!removed) {
      res.status(404).json({ success: false, error: 'Mail draft not found' });
      return;
    }
    res.json({ success: true, message: 'Mail draft deleted' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to delete mail draft' });
  }
}

export async function bulkExamMailDispatchController(req: Request, res: Response): Promise<void> {
  const { examCode, templateKey = 'exam_scheduled', collegeId, section, forceResend = false } = req.body || {};
  const code = String(examCode || '').trim().toUpperCase();
  if (!code) {
    res.status(400).json({ success: false, error: 'examCode is required' });
    return;
  }

  try {
    const { data: exam } = await supabase
      .from('exam_codes')
      .select('id, exam_code, exam_name, college_id, branch, passout_year, duration_minutes, start_time')
      .eq('exam_code', code)
      .maybeSingle();

    const examTitle = exam?.exam_name || `Exam ${code}`;
    const targetCollege = collegeId && collegeId !== 'ALL' ? collegeId : exam?.college_id || null;

    if (templateKey === 'exam_started_reminder') {
      const { dispatchExamDayReminderToTargetedStudents } = await import('../services/mailService');
      const summary = await dispatchExamDayReminderToTargetedStudents({
        examTitle,
        examCode: code,
        collegeId: targetCollege,
        section: section && section !== 'ALL' ? String(section) : null,
        forceResend: Boolean(forceResend),
      });
      res.json({ success: true, templateKey, examCode: code, ...summary });
      return;
    }

    const { dispatchExamScheduledToTargetedStudents } = await import('../services/mailService');
    const summary = await dispatchExamScheduledToTargetedStudents({
      examId: String(exam?.id || code),
      examTitle,
      examCode: code,
      durationMinutes: Number(exam?.duration_minutes || 60),
      scheduledAt: exam?.start_time || undefined,
      collegeId: targetCollege,
      branchCode: exam?.branch || null,
      yearOfPassing: exam?.passout_year || null,
      section: section && section !== 'ALL' ? String(section) : null,
    });
    res.json({ success: true, templateKey: 'exam_scheduled', examCode: code, ...summary });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Bulk exam mail dispatch failed' });
  }
}

export async function getMailTemplateOverridesController(_req: Request, res: Response): Promise<void> {
  try {
    const { getMailTemplateOverrides } = await import('../services/mailService');
    const overrides = await getMailTemplateOverrides();
    res.json({ success: true, overrides });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to load template overrides' });
  }
}

export async function saveMailTemplateOverrideController(req: Request, res: Response): Promise<void> {
  const key = String(req.params.key || '').trim();
  const { subject, html } = req.body || {};
  if (!key) {
    res.status(400).json({ success: false, error: 'Template key is required' });
    return;
  }
  try {
    const { saveMailTemplateOverride } = await import('../services/mailService');
    const actor = (req as any).admin?.username || (req as any).admin?.email || 'admin';
    const overrides = await saveMailTemplateOverride(key, {
      ...(subject !== undefined ? { subject: String(subject) } : {}),
      ...(html !== undefined ? { html: String(html) } : {}),
    }, actor);
    res.json({ success: true, key, overrides });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to save template override' });
  }
}


