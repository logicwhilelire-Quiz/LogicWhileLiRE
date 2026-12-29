import { Request, Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { supabase } from '../db/supabase';
import { sendPasswordResetEmail, sendStudentVerificationEmail } from '../services/emailService';
import {
  sendStudentOtp,
  sendStudentRegistered,
  sendPasswordReset,
  sendUserIdRecovery,
  sendAdminAlert,
} from '../services/mailService';
import { StudentJWTPayload } from '../middleware/auth';
import { isStrongPassword } from '../middleware/validate';
import { isStudentEligibleForExam, hydrateStudentTargeting } from '../utils/academicYear';
import { systemAlertAgent } from '../services/systemAlertService';
import { sanitizePostgrestValue } from '../utils/sanitizeFilter';
import { verifyOptionalAdmin, verifyOptionalStudent } from '../utils/requestAuth';
import { getPrimaryClientOrigin } from '../utils/url';
import { extractLoginTelemetry } from '../utils/loginTelemetry';
import { getCollegeAccessOptions } from '../services/collegeAccessService';
import { recomputeAttemptCountsFromSavedAnswers, hasResolvableOptionOrdersForReadRecompute, getQuestionsForExamCached, resolveMasterLetterForStudentAnswer } from './examCodeController';
import { normalizeCorrectAnswer } from '../utils/questionNormalize';

function inferCourseLabel(branchRaw?: string | null): string {
  const b = String(branchRaw || '').toUpperCase().trim();
  if (!b) return 'B.Tech';
  if (b.includes('MCA')) return 'MCA';
  if (b.includes('MBA')) return 'MBA';
  if (b.includes('M.TECH') || b.includes('MTECH')) return 'M.Tech';
  if (b.includes('BCA')) return 'BCA';
  if (b.includes('BBA')) return 'BBA';
  if (b.includes('BSC') || b.includes('B.SC')) return 'B.Sc';
  return 'B.Tech';
}

function extractPerSectionTimes(sectionTimersRaw: any): Record<string, { elapsed_seconds: number; allocated_seconds: number; status: string }> {
  const out: Record<string, { elapsed_seconds: number; allocated_seconds: number; status: string }> = {};
  const sectionsObj = sectionTimersRaw?.sections;
  if (!sectionsObj || typeof sectionsObj !== 'object') return out;
  for (const [secName, info] of Object.entries(sectionsObj) as Array<[string, any]>) {
    const total = Number(info?.total_seconds || info?.total || 0);
    const rem = Number(info?.remaining_seconds ?? info?.remaining ?? 0);
    const elapsed = Number(info?.elapsed_seconds ?? Math.max(0, total - rem));
    out[secName] = {
      elapsed_seconds: Math.max(0, Math.round(elapsed)),
      allocated_seconds: Math.max(0, Math.round(total)),
      status: String(info?.status || 'completed'),
    };
  }
  return out;
}

async function resolveRealAttemptCounts(ecAttempts: any[]): Promise<Map<string, { correct_count: number; wrong_count: number; unanswered: number }>> {
  const map = new Map<string, { correct_count: number; wrong_count: number; unanswered: number }>();
  if (!Array.isArray(ecAttempts) || ecAttempts.length === 0) return map;

  const needCompute = ecAttempts.filter((a) => {
    if (!hasResolvableOptionOrdersForReadRecompute(a)) return false;
    const c = Number(a.correct_count ?? a.correct_answers ?? 0);
    const w = Number(a.wrong_count ?? a.wrong_answers ?? 0);
    const ansObj = a.answers && typeof a.answers === 'object' ? a.answers : a.partial_answers;
    return c === 0 && w === 0 && ansObj && typeof ansObj === 'object' && Object.keys(ansObj).length > 0;
  });

  const questionsByCode = new Map<string, any[]>();
  if (needCompute.length > 0) {
    const codes = Array.from(new Set(needCompute.map((a) => String(a.exam_code || '').toUpperCase()).filter(Boolean)));
    if (codes.length > 0) {
      const { data: qRows } = await supabase
        .from('questions_ec')
        .select('id, exam_code, question_type, option_a, option_b, option_c, option_d, correct_answer')
        .in('exam_code', codes);
      for (const q of qRows || []) {
        const key = String(q.exam_code || '').toUpperCase();
        if (!questionsByCode.has(key)) questionsByCode.set(key, []);
        questionsByCode.get(key)!.push(q);
      }
    }
  }

  for (const a of ecAttempts) {
    let correct = Number(a.correct_count ?? a.correct_answers ?? 0);
    let wrong = Number(a.wrong_count ?? a.wrong_answers ?? 0);
    let unanswered = a.unanswered !== undefined && a.unanswered !== null ? Number(a.unanswered) : 0;

    const code = String(a.exam_code || '').toUpperCase();
    const qs = questionsByCode.get(code) || [];
    const ansObj = (a.answers && typeof a.answers === 'object' && Object.keys(a.answers).length > 0)
      ? a.answers
      : (a.partial_answers && typeof a.partial_answers === 'object' ? a.partial_answers : {});
    const optOrders = (a.option_orders && typeof a.option_orders === 'object')
      ? a.option_orders
      : (a.section_timers?.__meta?.option_orders || {});

    if (correct === 0 && wrong === 0 && hasResolvableOptionOrdersForReadRecompute(a) && qs.length > 0 && Object.keys(ansObj).length > 0) {
      let c = 0;
      let w = 0;
      let u = 0;
      for (const q of qs) {
        const qt = String(q.question_type || 'mcq').toLowerCase();
        if (qt === 'code' || qt === 'coding' || qt === 'essay') continue;
        const givenRaw = ansObj[q.id];
        if (givenRaw === undefined || givenRaw === null || String(givenRaw).trim() === '') {
          u += 1;
          continue;
        }
        let givenKey = String(givenRaw).trim();
        const optOrder = optOrders?.[q.id];
        if (Array.isArray(optOrder) && givenKey.startsWith('opt_')) {
          const matched = optOrder.find((o: any) => String(o.option_id || '') === givenKey);
          if (matched?.origKey) givenKey = String(matched.origKey);
        }
        const expected = normalizeCorrectAnswer(q.correct_answer ?? '', 'mcq');
        if (expected && givenKey.toUpperCase() === expected.toUpperCase()) {
          c += 1;
        } else if (expected) {
          w += 1;
        }
      }
      correct = c;
      wrong = w;
      unanswered = u;
    }

    map.set(String(a.id), { correct_count: correct, wrong_count: wrong, unanswered });
  }
  return map;
}

const BCRYPT_ROUNDS = 12;
const STUDENT_JWT_EXPIRY = (process.env.STUDENT_JWT_EXPIRY || '24h') as any;

/**
 * Helper to set secure auth cookie
 */
function setStudentCookie(res: Response, token: string): void {
  const isProduction = process.env.NODE_ENV === 'production';
  res.cookie('student_token', token, {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? 'none' : 'lax',
    maxAge: 24 * 60 * 60 * 1000, // 24 hours
    path: '/',
  });
}

/**
 * POST /api/auth/register
 * Student account self-registration with roster verification and OTP activation
 * - Checks admin-uploaded roster for matching college and section
 * - Enforces composite uniqueness (college_id, roll_number)
 * - Sends 6-digit OTP and activation link via email
 */
export async function studentRegister(req: Request, res: Response): Promise<void> {
  const {
    name,
    full_name,
    roll_number,
    hall_ticket,
    college_id,
    cohort_id,
    section_id,
    section,
    email,
    phone,
    mobile,
    address,
    password,$5  } = req.body;

  const rawName = (name || full_name || '').trim();
  const rawRoll = (roll_number || hall_ticket || '').trim().toUpperCase();
  const normalizedEmail = (email || '').toLowerCase().trim();
  const contactPhone = (phone || mobile || '').trim();
  const collegeId = college_id !== undefined && college_id !== null ? String(college_id) : '1';
  const requestedSection = (section || section_id || '').trim();

  if (!normalizedEmail || !rawRoll || !password) {
    res.status(400).json({
      success: false,
      error: 'Full name, roll number, college, section, email, and password are required.',
    });
    return;
  }

  // Enforce strong password policy for student accounts
  const passwordCheck = isStrongPassword(password);
  if (!passwordCheck.valid) {
    res.status(400).json({
      success: false,
      error: `Password policy violation: ${passwordCheck.error}`,
    });
    return;
  }

  // 0. College Registration Toggle Check: Verify registration is enabled for this college
  const { data: collegeRecord } = await supabase
    .from('colleges')
    .select('id, college_name, is_active, registration_enabled')
    .eq('id', collegeId)
    .maybeSingle();

  if (collegeRecord && (collegeRecord.registration_enabled === false || collegeRecord.is_active === false)) {
    res.status(403).json({
      success: false,
      error: `Student registration is currently disabled for ${collegeRecord.college_name || 'this college'}. Please contact your administrator.`,
      code: 'COLLEGE_REGISTRATION_DISABLED',
    });
    return;
  }

  // 1. Roster Validation: Must exist in admin-uploaded roster for that college
  const { data: rosterEntries } = await supabase
    .from('student_roster')
    .select('*')
    .eq('college_id', collegeId);

  let rosterMatch = (rosterEntries || []).find(
    (r: any) => String(r.roll_number || '').trim().toUpperCase() === rawRoll
  );

  // Fallback: check students table for pre-imported roster students
  if (!rosterMatch) {
    const { data: preStudents } = await supabase
      .from('students')
      .select('*')
      .eq('college_id', collegeId);

    const matchedPre = (preStudents || []).find(
      (s: any) => s.is_archived !== true && (s.roll_number || s.hall_ticket || '').trim().toUpperCase() === rawRoll
    );
    if (matchedPre) {
      rosterMatch = matchedPre;
    }
  }

  if (!rosterMatch) {
    res.status(403).json({
      success: false,
      error: `Registration rejected: Roll number "${rawRoll}" is not on the approved student roster for this college. Please contact your college administrator to be added to the roster before registering.`,
      code: 'ROSTER_ROLL_NOT_FOUND',
    });
    return;
  }

  // Section check: If section is specified on roster and requested by user, verify match
  const rosterSection = (rosterMatch.section || rosterMatch.section_id || '').trim().toUpperCase();
  if (requestedSection && rosterSection) {
    const reqSecUpper = requestedSection.toUpperCase();
    if (
      reqSecUpper !== rosterSection &&
      !rosterSection.includes(reqSecUpper) &&
      !reqSecUpper.includes(rosterSection)
    ) {
      res.status(400).json({
        success: false,
        error: `Selected section "${requestedSection}" does not match the approved roster section ("${rosterSection}") for roll number ${rawRoll}. Please choose section ${rosterSection}.`,
        code: 'ROSTER_SECTION_MISMATCH',
      });
      return;
    }
  }

  // 2. Composite unique check: (college_id, roll_number) — ignores soft-archived students
  const { data: existingRollStudents } = await supabase
    .from('students')
    .select('id, email, roll_number, hall_ticket, is_verified, is_active, is_archived')
    .eq('college_id', collegeId);

  const duplicateRollStudent = (existingRollStudents || []).find(
    (s: any) =>
      s.is_archived !== true &&
      (s.roll_number || s.hall_ticket || '').trim().toUpperCase() === rawRoll &&
      s.is_verified !== false
  );

  if (duplicateRollStudent) {
    res.status(409).json({
      success: false,
      error: `A student account with roll number "${rawRoll}" is already registered and verified at this college. Please log in or reset your password.`,
      code: 'DUPLICATE_COLLEGE_ROLL',
    });
    return;
  }

  // 3. Email uniqueness check — ignores soft-archived students
  const { data: existingEmailList } = await supabase
    .from('students')
    .select('id, email, is_verified, is_archived')
    .eq('email', normalizedEmail);

  const activeEmailMatch = (existingEmailList || []).find((s: any) => s.is_archived !== true);

  if (activeEmailMatch && activeEmailMatch.is_verified !== false) {
    res.status(409).json({
      success: false,
      error: 'An account with this email address already exists. Please log in or reset your password.',
      code: 'DUPLICATE_EMAIL',
    });
    return;
  }

  // 4. Clean up any prior unverified registration attempt for this email to allow fresh registration
  if (activeEmailMatch && activeEmailMatch.is_verified === false) {
    await supabase.from('students').delete().eq('id', activeEmailMatch.id);
  }

  // 5. Generate 6-digit OTP and 32-byte direct verification token (10-min expiry, max 3 attempts)
  const otp = Math.floor(100000 + Math.random() * 900000).toString();
  const rawToken = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  const studentName = rawName || rosterMatch.name || rawRoll;
  const firstName = studentName.split(' ')[0] || '';
  const lastName = studentName.split(' ').slice(1).join(' ') || '';

  // 6. Insert new student as unverified & inactive until OTP/email link is completed
  const studentInsertPayload: Record<string, any> = {
      name: studentName,
      first_name: firstName,
      last_name: lastName,
      email: normalizedEmail,
      roll_number: rawRoll,
      hall_ticket: rawRoll,
      college_id: collegeId,
      college_name: rosterMatch.college_name || null,
      academic_year_id: rosterMatch.academic_year_id || null,
      cohort_id: cohort_id || rosterMatch.cohort_id || null,
      section_id: section_id || rosterMatch.section_id || null,
      section: rosterSection || requestedSection || null,
      branch_code: rosterMatch.branch_code || rosterMatch.branch || null,
      year_of_passing: rosterMatch.year_of_passing || rosterMatch.passout_year || null,
      batch_id: rosterMatch.batch_id || null,
      batch: rosterMatch.batch || null,
      mobile: contactPhone || rosterMatch.mobile || null,
      contact_number: contactPhone || rosterMatch.mobile || null,
      ...(address ? { address: String(address).trim() } : {}),
      password_hash: passwordHash,
      failed_attempts: 0,
      locked_until: null,
      is_active: false,
      is_verified: false,
      verification_otp: otp,
      verification_token: rawToken,
      verification_expires_at: expiresAt,
      must_change_password: false,
    };
  let { data: newStudent, error: insertError } = await supabase.from('students').insert(studentInsertPayload).select().single();
  if (insertError && String(insertError.message || '').includes('address')) {
    const { address: _ignoredAddress, ...compatPayload } = studentInsertPayload;
    const retryRes = await supabase.from('students').insert(compatPayload).select().single();
    newStudent = retryRes.data;
    insertError = retryRes.error;
  }

  if (insertError || !newStudent) {
    console.error('[Student Register] DB Insert Error:', insertError);
    if ((insertError as any)?.code === '23505' || String((insertError as any)?.message).includes('uq_college_roll')) {
      res.status(409).json({
        success: false,
        error: `A student account with roll number "${rawRoll}" is already registered at this college.`,
        code: 'DUPLICATE_COLLEGE_ROLL',
      });
      return;
    }
    res.status(500).json({ success: false, error: 'Failed to create student registration. Please try again.' });
    return;
  }

  // 7. Dispatch verification email with OTP and direct activation link
  const clientOrigin = getPrimaryClientOrigin();
  const verifyLink = `${clientOrigin}/verify-email?token=${rawToken}&email=${encodeURIComponent(normalizedEmail)}`;

  try {
    await sendStudentOtp({
      name: studentName,
      email: normalizedEmail,
      otp,
      expiresMinutes: 10,
      maxAttempts: 3,
      verifyUrl: verifyLink,
    });
  } catch (emailErr) {
    console.warn('[Student Register] Verification email delivery warning:', emailErr);
  }

  res.status(201).json({
    success: true,
    message: 'Registration initiated successfully. A 6-digit verification code and activation link have been sent to your email address.',
    requires_verification: true,
    email: normalizedEmail,
    roll_number: rawRoll,
    ...(process.env.NODE_ENV !== 'production' || process.env.DEMO_MODE === 'true'
      ? { demo_otp: otp, demo_verify_link: verifyLink, demo_token: rawToken }
      : {}),
  });
}

/**
 * POST /api/auth/verify-registration-otp
 * Verify 6-digit OTP or token to activate student account
 */
export async function verifyRegistrationOtp(req: Request, res: Response): Promise<void> {
  const { email, otp, token } = req.body;
  const normalizedEmail = (email || '').toLowerCase().trim();

  if (!normalizedEmail || (!otp && !token)) {
    res.status(400).json({ success: false, error: 'Email and verification OTP or token are required.' });
    return;
  }

  const { data: emailMatches } = await supabase
    .from('students')
    .select('*')
    .eq('email', normalizedEmail);
  const student = (emailMatches || []).find((s: any) => s.is_archived !== true) || null;

  if (!student) {
    res.status(404).json({ success: false, error: 'No student registration found with that email address.' });
    return;
  }

  if (student.is_verified) {
    res.status(200).json({
      success: true,
      message: 'Account is already verified. You may proceed to log in.',
      already_verified: true,
    });
    return;
  }

  if (student.verification_expires_at && new Date(student.verification_expires_at) < new Date()) {
    res.status(400).json({
      success: false,
      error: 'Verification code or link has expired (10-minute limit). Please request a new code.',
      code: 'VERIFICATION_EXPIRED',
    });
    return;
  }

  // Max 3 attempts enforcement
  const currentAttempts = student.failed_attempts || 0;
  if (currentAttempts >= 3) {
    await supabase.from('students').update({
      verification_otp: null,
      verification_token: null,
      verification_expires_at: null,
    }).eq('id', student.id);

    res.status(400).json({
      success: false,
      error: 'Maximum OTP verification attempts (3) exceeded. This code has been invalidated. Please request a new code.',
      code: 'MAX_OTP_ATTEMPTS_EXCEEDED',
    });
    return;
  }

  const otpMatches = otp && String(student.verification_otp).trim() === String(otp).trim();
  const tokenMatches = token && String(student.verification_token).trim() === String(token).trim();

  if (!otpMatches && !tokenMatches) {
    const newAttempts = currentAttempts + 1;
    const remaining = 3 - newAttempts;

    if (newAttempts >= 3) {
      await supabase.from('students').update({
        failed_attempts: newAttempts,
        verification_otp: null,
        verification_token: null,
        verification_expires_at: null,
      }).eq('id', student.id);

      res.status(400).json({
        success: false,
        error: 'Maximum OTP verification attempts (3) exceeded. Please request a new verification code.',
        code: 'MAX_OTP_ATTEMPTS_EXCEEDED',
      });
      return;
    }

    await supabase.from('students').update({ failed_attempts: newAttempts }).eq('id', student.id);

    res.status(400).json({
      success: false,
      error: `Invalid verification code. You have ${remaining} attempt(s) remaining.`,
      code: 'INVALID_VERIFICATION_CODE',
      remaining_attempts: remaining,
    });
    return;
  }

  // Activate account and assign single active session ID
  const activeSessionId = crypto.randomUUID();

  await supabase
    .from('students')
    .update({
      is_verified: true,
      is_active: true,
      verification_otp: null,
      verification_token: null,
      verification_expires_at: null,
      active_session_id: activeSessionId,
      failed_attempts: 0,
      locked_until: null,
    })
    .eq('id', student.id);

  // Trigger student_registered confirmation email
  sendStudentRegistered({
    name: student.name,
    email: student.email,
    hallTicket: student.roll_number || student.hall_ticket || 'HALL_TICKET',
    collegeName: student.college_name || undefined,
  }).catch((e) => console.warn('[MailService] Failed to send student_registered email:', e));

  const payload: StudentJWTPayload = {
    studentId: student.id,
    name: student.name,
    email: student.email,
    hallTicket: student.roll_number || student.hall_ticket,
    role: 'student',
    sessionId: activeSessionId,
    must_change_password: Boolean(student.must_change_password),
  };

  const jwtToken = jwt.sign(payload, process.env.JWT_SECRET!, { expiresIn: STUDENT_JWT_EXPIRY });
  setStudentCookie(res, jwtToken);

  const hydratedVerified = await hydrateStudentTargeting(student, supabase);

  res.status(200).json({
    success: true,
    message: 'Account verified and activated successfully!',
    token: jwtToken,
    student: {
      id: hydratedVerified.id,
      name: hydratedVerified.name,
      email: hydratedVerified.email,
      roll_number: hydratedVerified.roll_number || hydratedVerified.hall_ticket,
      hall_ticket: hydratedVerified.roll_number || hydratedVerified.hall_ticket,
      college_id: hydratedVerified.college_id,
      college_name: hydratedVerified.college_name || null,
      course: hydratedVerified.course || null,
      branch: hydratedVerified.branch || hydratedVerified.branch_code || null,
      branch_code: hydratedVerified.branch_code || hydratedVerified.branch || null,
      passout_year: hydratedVerified.passout_year || hydratedVerified.year_of_passing || null,
      section: hydratedVerified.section,
      batch: hydratedVerified.batch,
    },
  });
}

/**
 * POST /api/auth/resend-registration-otp
 * Resend a fresh 6-digit verification OTP and activation link
 */
export async function resendRegistrationOtp(req: Request, res: Response): Promise<void> {
  const { email } = req.body;
  const normalizedEmail = (email || '').toLowerCase().trim();

  if (!normalizedEmail) {
    res.status(400).json({ success: false, error: 'Email address is required.' });
    return;
  }

  const { data: resendMatches } = await supabase
    .from('students')
    .select('*')
    .eq('email', normalizedEmail);
  const student = (resendMatches || []).find((s: any) => s.is_archived !== true) || null;

  if (!student) {
    res.status(404).json({ success: false, error: 'No registration found with that email address.' });
    return;
  }

  if (student.is_verified) {
    res.status(200).json({
      success: true,
      message: 'Account is already verified. Please sign in.',
      already_verified: true,
    });
    return;
  }

  const otp = Math.floor(100000 + Math.random() * 900000).toString();
  const rawToken = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString(); // 10 minutes

  await supabase
    .from('students')
    .update({
      verification_otp: otp,
      verification_token: rawToken,
      verification_expires_at: expiresAt,
      failed_attempts: 0, // Reset attempts counter for fresh code
    })
    .eq('id', student.id);

  const clientOrigin = getPrimaryClientOrigin();
  const verifyLink = `${clientOrigin}/verify-email?token=${rawToken}&email=${encodeURIComponent(normalizedEmail)}`;

  try {
    await sendStudentOtp({
      name: student.name,
      email: normalizedEmail,
      otp,
      expiresMinutes: 10,
      maxAttempts: 3,
      verifyUrl: verifyLink,
    });
  } catch (emailErr) {
    console.warn('[Resend OTP] Failed to send email:', emailErr);
  }

  res.status(200).json({
    success: true,
    message: 'A new 6-digit verification code has been dispatched to your email.',
    ...(process.env.NODE_ENV !== 'production' || process.env.DEMO_MODE === 'true'
      ? { demo_otp: otp, demo_verify_link: verifyLink, demo_token: rawToken }
      : {}),
  });
}

/**
 * POST /api/auth/login
 * Student login (email or roll number + password)
 * - Implements 5-attempt lockout (15 minutes, HTTP 423)
 * - Requires verified account before login
 * - Strictly enforces single active session per student
 */
export async function studentLogin(req: Request, res: Response): Promise<void> {
  const { login, roll_number, email, password } = req.body;
  const rawLogin = (login || roll_number || email || '').trim();

  if (!rawLogin || !password) {
    res.status(400).json({ success: false, error: 'Email or roll number and password are required' });
    return;
  }

  // Find by email or roll_number/hall_ticket (case-insensitive, excluding archived rows)
  let student: any = null;
  const { data: byEmail } = await supabase
    .from('students')
    .select('*')
    .ilike('email', rawLogin);
  student = (byEmail || []).find((s: any) => s.is_archived !== true) || null;

  if (!student) {
    const { data: byRoll } = await supabase
      .from('students')
      .select('*')
      .ilike('roll_number', rawLogin);
    student = (byRoll || []).find((s: any) => s.is_archived !== true) || null;
  }

  if (!student) {
    const { data: byHallTicket } = await supabase
      .from('students')
      .select('*')
      .ilike('hall_ticket', rawLogin);
    student = (byHallTicket || []).find((s: any) => s.is_archived !== true) || null;
  }

  // If not found in students, check student_roster: never allow roll-number-only login; require OTP/password setup
  if (!student) {
    const safeRawLogin = sanitizePostgrestValue(rawLogin);
    const { data: rosterEntries } = await supabase
      .from('student_roster')
      .select('id, email, roll_number')
      .or(`roll_number.ilike.${safeRawLogin},email.ilike.${safeRawLogin}`)
      .limit(1);

    if (rosterEntries && rosterEntries.length > 0) {
      const rosterStudent = rosterEntries[0];
      res.status(403).json({
        success: false,
        requires_password_setup: true,
        email: rosterStudent.email || undefined,
        error: 'This roster account requires password setup via Forgot ID / Password (Email OTP) before signing in.',
      });
      return;
    }
  }

  if (!student) {
    systemAlertAgent.recordAuthFailure({
      user: rawLogin,
      role: 'student',
      ip: req.ip || req.socket?.remoteAddress || '127.0.0.1',
      userAgent: req.headers['user-agent']?.toString(),
      reason: 'Student account not found',
      path: req.originalUrl || req.path,
    }).catch(() => {});
    res.status(401).json({ success: false, error: 'Invalid email/roll number or password' });
    return;
  }

  // Check verification requirement (respecting Admin per-college Direct Login / Auto-Verify toggle)
  if (student.is_verified === false) {
    const collegeAccess = await getCollegeAccessOptions(student.college_id);
    if (collegeAccess.direct_login_enabled && (collegeAccess.auto_verify_on_login || collegeAccess.skip_email_otp_gate)) {
      student.is_verified = true;
      student.is_active = true;
      try {
        await supabase
          .from('students')
          .update({ is_verified: true, is_active: true, updated_at: new Date().toISOString() })
          .eq('id', student.id);
      } catch {
        // Non-blocking auto-verification update
      }
    } else {
      res.status(403).json({
        success: false,
        requires_verification: true,
        error: 'Your account email is not yet verified. Please enter the verification code sent to your email.',
        email: student.email,
      });
      return;
    }
  }

  if (!student.is_active) {
    res.status(403).json({
      success: false,
      error: 'Your account is deactivated. Please contact your administrator.',
    });
    return;
  }

  // Check account lockout
  if (student.locked_until) {
    const lockExpiry = new Date(student.locked_until);
    const now = new Date();
    if (lockExpiry > now) {
      const remainingMinutes = Math.ceil((lockExpiry.getTime() - now.getTime()) / (60 * 1000));
      res.status(423).json({
        success: false,
        locked: true,
        error: `Account is temporarily locked due to 5 consecutive failed login attempts. Please try again in ${remainingMinutes} minute(s) or reset your password.`,
      });
      return;
    }
  }

  if (!student.password_hash) {
    res.status(403).json({
      success: false,
      requires_password_setup: true,
      email: student.email,
      error: 'Password not configured for this account. Please set a password via Forgot ID / Password (Email OTP) before logging in.',
    });
    return;
  }

  let passwordValid = false;
  try {
    passwordValid = await bcrypt.compare(password, student.password_hash);
  } catch {
    passwordValid = false;
  }

  if (!passwordValid) {
    const newFailedAttempts = (student.failed_attempts || 0) + 1;
    const clientIp = req.ip || req.socket?.remoteAddress || '127.0.0.1';
    const userAgent = req.headers['user-agent']?.toString();

    systemAlertAgent.recordAuthFailure({
      user: student.email || rawLogin,
      role: 'student',
      ip: clientIp,
      userAgent,
      reason: newFailedAttempts >= 5 ? 'Account locked after 5 failed attempts' : `Invalid password (attempt ${newFailedAttempts}/5)`,
      path: req.originalUrl || req.path,
    }).catch(() => {});

    if (newFailedAttempts >= 5) {
      const lockUntil = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      await supabase
        .from('students')
        .update({ failed_attempts: newFailedAttempts, locked_until: lockUntil })
        .eq('id', student.id);

      res.status(423).json({
        success: false,
        locked: true,
        error: 'Account locked for 15 minutes due to 5 consecutive failed login attempts. Please reset your password or wait 15 minutes.',
      });
      return;
    } else {
      await supabase
        .from('students')
        .update({ failed_attempts: newFailedAttempts })
        .eq('id', student.id);

      const attemptsLeft = 5 - newFailedAttempts;
      res.status(401).json({
        success: false,
        error: `Invalid email/roll number or password. ${attemptsLeft} attempt(s) remaining before account lockout.`,
      });
      return;
    }
  }

  // SINGLE ACTIVE SESSION: Generate unique activeSessionId
  const activeSessionId = crypto.randomUUID();

  // Reset failed attempts and record activeSessionId on successful login
  await supabase
    .from('students')
    .update({ failed_attempts: 0, locked_until: null, active_session_id: activeSessionId })
    .eq('id', student.id);

  const payload: StudentJWTPayload = {
    studentId: student.id,
    name: student.name,
    email: student.email,
    hallTicket: student.roll_number || student.hall_ticket,
    role: 'student',
    sessionId: activeSessionId,
    must_change_password: Boolean(student.must_change_password),
  };

  const token = jwt.sign(payload, process.env.JWT_SECRET!, { expiresIn: STUDENT_JWT_EXPIRY });
  setStudentCookie(res, token);

  // Persist login telemetry (device name, OS/browser, IP/location, network type) + flag second-device logins
  try {
    const telemetry = extractLoginTelemetry(req);
    const nowIso = new Date().toISOString();
    const fp = `${telemetry.device_name}|${telemetry.os}|${telemetry.browser}`;
    const { data: prevLogins } = await supabase
      .from('audit_log')
      .select('payload, ip_address')
      .eq('user_id', String(student.id))
      .eq('action', 'STUDENT_LOGIN')
      .order('created_at', { ascending: false })
      .limit(1);
    const prevTel = (prevLogins?.[0]?.payload as any)?.telemetry;
    const prevFp = prevTel ? `${prevTel.device_name}|${prevTel.os}|${prevTel.browser}` : '';
    const isSecondDevice = Boolean(prevFp && prevFp !== fp);

    await supabase.from('audit_log').insert({
      admin_id: student.roll_number || student.hall_ticket || student.email,
      user_id: student.id,
      role: 'student',
      action: isSecondDevice ? 'STUDENT_SECOND_DEVICE_LOGIN' : 'STUDENT_LOGIN',
      target: `student:${student.roll_number || student.hall_ticket || student.id}`,
      target_table: 'students',
      target_id: student.id,
      college_id: student.college_id || null,
      ip_address: telemetry.ip_address,
      user_agent: telemetry.user_agent,
      payload: {
        roll_number: student.roll_number || student.hall_ticket,
        email: student.email,
        second_device_login: isSecondDevice,
        previous_device: isSecondDevice ? prevFp : undefined,
        telemetry,
      },
      created_at: nowIso,
    });
  } catch {}

  const hydratedStudent = await hydrateStudentTargeting(student, supabase);

  res.status(200).json({
    success: true,
    message: 'Logged in successfully',
    token,
    must_change_password: Boolean(student.must_change_password),
    student: {
      id: hydratedStudent.id,
      name: hydratedStudent.name,
      email: hydratedStudent.email,
      roll_number: hydratedStudent.roll_number || hydratedStudent.hall_ticket,
      hall_ticket: hydratedStudent.roll_number || hydratedStudent.hall_ticket,
      college_id: hydratedStudent.college_id,
      college_name: hydratedStudent.college_name,
      course: hydratedStudent.course,
      branch: hydratedStudent.branch || hydratedStudent.branch_code,
      branch_code: hydratedStudent.branch_code || hydratedStudent.branch,
      passout_year: hydratedStudent.passout_year || hydratedStudent.year_of_passing,
      academic_year_id: hydratedStudent.academic_year_id,
      cohort_id: hydratedStudent.cohort_id,
      section_id: hydratedStudent.section_id,
      batch_id: hydratedStudent.batch_id,
      section: hydratedStudent.section,
      batch: hydratedStudent.batch,
      must_change_password: Boolean(student.must_change_password),
    },
  });
}

/**
 * GET /api/student/dashboard
 * Authenticated Student Dashboard:
 * Returns student profile, upcoming/available exams, past results, and calculated ranking
 */
export async function getStudentDashboard(req: Request, res: Response): Promise<void> {
  const studentPayload = req.student!;

  let student: any = null;
  const { data: sById } = await supabase
    .from('students')
    .select('*')
    .eq('id', studentPayload.studentId)
    .limit(1);
  if (sById && sById.length > 0) {
    student = sById[0];
  }

  if (!student && studentPayload.hallTicket) {
    const { data: byRoll } = await supabase
      .from('students')
      .select('*')
      .ilike('roll_number', studentPayload.hallTicket)
      .limit(1);
    if (byRoll && byRoll.length > 0) {
      student = byRoll[0];
    }
  }

  if (!student && studentPayload.hallTicket) {
    const { data: rosterEntries } = await supabase
      .from('student_roster')
      .select('*')
      .ilike('roll_number', studentPayload.hallTicket)
      .limit(1);
    if (rosterEntries && rosterEntries.length > 0) {
      const r = rosterEntries[0];
      student = {
        id: r.id,
        name: r.name,
        email: r.email,
        roll_number: r.roll_number,
        hall_ticket: r.roll_number,
        college_id: r.college_id || 80,
        section: r.section || 'A',
        batch: r.batch || 'Batch 2026',
        branch_code: r.branch || 'CSE',
      };
    }
  }

  if (student && !student.college_name && (student.college_id === 80 || String(student.college_id) === '80')) {
    student.college_name = 'RV Institute of Technology (UGC – Autonomous)';
  }

  if (!student) {
    student = {
      id: studentPayload.studentId,
      name: studentPayload.name || 'Candidate',
      email: studentPayload.email,
      roll_number: studentPayload.hallTicket,
      hall_ticket: studentPayload.hallTicket,
      college_id: 80,
      college_name: 'RV Institute of Technology (UGC – Autonomous)',
      section: 'A',
      batch: 'Batch 2026',
    };
  }

  if (student) {
    student = await hydrateStudentTargeting(student, supabase);
  }

  // Prepare candidate identifiers upfront so all 4 independent dashboard queries run concurrently
  const rollNumber = sanitizePostgrestValue((student.roll_number || student.hall_ticket || '').toUpperCase());
  const safeStudentEmail = sanitizePostgrestValue(student.email);
  const safeStudentId = sanitizePostgrestValue(student.id);
  const htOrFilter = [
    rollNumber ? `hall_ticket_no.ilike.${rollNumber}` : null,
    rollNumber ? `hall_ticket.ilike.${rollNumber}` : null,
    safeStudentId ? `student_id.eq.${safeStudentId}` : null,
  ].filter(Boolean).join(',') || `hall_ticket_no.ilike.${rollNumber}`;

  const [
    { data: allExamCodes },
    { data: allExams },
    { data: allParticipants },
    ecQueryRes,
  ] = await Promise.all([
    supabase
      .from('exam_codes')
      .select('*, college:college_id(college_name, college_code)')
      .eq('is_active', true),
    supabase
      .from('exams')
      .select('id, title, exam_code, branch, passout_year, section_id, section_ids, batch_id, duration_minutes, start_time, end_time, college_id, is_active, is_launched, is_leaderboard_public')
      .eq('is_active', true),
    supabase
      .from('participants')
      .select('id, exam_id, hall_ticket, email')
      .or(`email.eq.${safeStudentEmail},hall_ticket.eq.${rollNumber}`),
    supabase
      .from('exam_code_attempts')
      .select('id, exam_code, hall_ticket_no, hall_ticket, student_id, score, max_score, correct_count, wrong_count, unanswered_count, violation_count, answers, partial_answers, code_answers, option_orders, section_timers, topic_breakdown, status, essay_rating, essay_eval_status, start_time, created_at, submitted_at, end_time, time_taken_seconds, exam_codes:exam_code(exam_code, exam_name, subject, duration_minutes, end_time, is_active, is_launched, results_published)')
      .or(htOrFilter),
  ]);

  const { getExamStartedState } = await import('../services/socketService');
  const nowWindowMs = Date.now();
  const isInsideScheduledWindow = (item: any, liveStarted: boolean): boolean => {
    const startMs = item?.start_time ? new Date(item.start_time).getTime() : NaN;
    const endMs = item?.end_time ? new Date(item.end_time).getTime() : NaN;
    if (Number.isFinite(endMs) && nowWindowMs > endMs) return false;
    if (Number.isFinite(startMs) && nowWindowMs < startMs && !liveStarted) return false;
    return true;
  };

  const eligibleCodes = (allExamCodes || [])
    .filter((ec: any) => {
      if (!isStudentEligibleForExam(student, ec)) return false;
      const ecCode = String(ec.exam_code || '').trim().toUpperCase();
      const liveStarted = Boolean(ec.is_launched || getExamStartedState(ecCode));
      return isInsideScheduledWindow(ec, liveStarted);
    })
    .map((ec: any) => {
      const ecCode = String(ec.exam_code || '').trim().toUpperCase();
      const liveStarted = Boolean(ec.is_launched || getExamStartedState(ecCode));
      return {
        id: ec.id,
        title: ec.exam_name || ec.subject || ecCode,
        code: ecCode,
        exam_code: ecCode,
        duration_minutes: ec.duration_minutes || 60,
        start_time: ec.start_time,
        end_time: ec.end_time,
        college_id: ec.college_id,
        is_active: ec.is_active,
        is_launched: liveStarted,
        is_leaderboard_public: true,
        branch: ec.branch,
        section_ids: ec.section_ids,
      };
    });

  const studentCollegeId = String(student.college_id || '');
  const eligibleExams = (allExams || [])
    .filter((exam: any) => {
      if (!(isStudentEligibleForExam(student, exam) && (!exam.college_id || String(exam.college_id) === studentCollegeId))) {
        return false;
      }
      const derivedCode = (exam.exam_code || `LW-${String(exam.id || '').slice(0, 6)}`).trim().toUpperCase();
      const liveStarted = Boolean(exam.is_launched || getExamStartedState(derivedCode));
      return isInsideScheduledWindow(exam, liveStarted);
    })
    .map((exam: any) => {
      const derivedCode = (exam.exam_code || `LW-${String(exam.id || '').slice(0, 6)}`).trim().toUpperCase();
      const liveStarted = Boolean(exam.is_launched || getExamStartedState(derivedCode));
      return {
        ...exam,
        code: derivedCode,
        exam_code: derivedCode,
        duration_minutes: exam.duration_minutes || 60,
        is_launched: liveStarted,
      };
    });

  const rawUpcomingExams = [...eligibleCodes, ...eligibleExams];
  const seenExamKeys = new Set<string>();
  const upcomingExams = rawUpcomingExams
    .filter((ex: any) => {
      const codeKey = (ex.code || ex.exam_code || '').trim().toUpperCase();
      const titleKey = (ex.title || '').trim().toLowerCase();
      const idKey = String(ex.id || '').trim().toLowerCase();

      if (codeKey && seenExamKeys.has(`code:${codeKey}`)) return false;
      if (idKey && seenExamKeys.has(`id:${idKey}`)) return false;
      if (titleKey && seenExamKeys.has(`title:${titleKey}`)) return false;

      if (codeKey) seenExamKeys.add(`code:${codeKey}`);
      if (idKey) seenExamKeys.add(`id:${idKey}`);
      if (titleKey) seenExamKeys.add(`title:${titleKey}`);

      return true;
    })
    .sort((a: any, b: any) => {
      const liveDiff = Number(Boolean(b.is_launched)) - Number(Boolean(a.is_launched));
      if (liveDiff !== 0) return liveDiff;
      const aTime = a.start_time ? new Date(a.start_time).getTime() : Number.MAX_SAFE_INTEGER;
      const bTime = b.start_time ? new Date(b.start_time).getTime() : Number.MAX_SAFE_INTEGER;
      if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
        return aTime - bTime;
      }
      return String(a.title || '').localeCompare(String(a.title || ''));
    });

  // 2. Fetch past results (from both participants & exam_code_attempts)
  const participantIds = (allParticipants || []).map((p: any) => p.id);

  let pastResults: any[] = [];
  if (participantIds.length > 0) {
    const { data: results } = await supabase
      .from('results')
      .select('id, participant_id, total_score, max_score, normalized_score, correct_count, wrong_count, time_taken_seconds, graded_at')
      .in('participant_id', participantIds);

    pastResults = (results || []).map((r: any) => {
      const part = allParticipants?.find((p: any) => p.id === r.participant_id);
      const exam = allExams?.find((e: any) => e.id === part?.exam_id);
      return {
        ...r,
        exam_id: part?.exam_id,
        exam_title: exam?.title || 'Assessment',
        results_published: (exam as any)?.results_published !== false,
        percentage: r.max_score > 0 ? Math.round((r.total_score / r.max_score) * 100) : r.normalized_score || 0,
      };
    });
  }

  let ecAttempts: any[] | null = null;
  if (ecQueryRes.error) {
    console.warn('[getStudentDashboard] primary exam_code_attempts query warning, falling back to select(*):', ecQueryRes.error.message);
    const fallbackRes = await supabase
      .from('exam_code_attempts')
      .select('*')
      .or(htOrFilter);
    ecAttempts = fallbackRes.data || [];
  } else {
    ecAttempts = ecQueryRes.data || [];
  }

  const TERMINAL_EC_STATUSES = new Set([
    'submitted',
    'completed',
    'auto_submitted_expired',
    'auto_submitted',
    'terminated',
    'terminated - violation',
    'terminated_cheating',
    'terminated_violation',
    'auto_submitted_violation',
    'blocked',
  ]);
  const IN_PROGRESS_EC_STATUSES = new Set([
    'in_progress',
    'started',
    'writing',
    'waiting',
    'waiting_lobby',
    'lobby',
    'paused',
    'released',
    'approved',
  ]);

  const inProgressAttempts: Array<{
    id: string;
    exam_code: string;
    exam_title: string;
    status: string;
    remaining_seconds: number;
    current_section: string;
    answered_count: number;
    started_at: string | null;
    resume_path: string;
  }> = [];

  const nowMs = Date.now();
  const completedEc: any[] = [];
  const ecMetaByCode = new Map<string, any>();
  const attemptExamCodes = Array.from(
    new Set((ecAttempts || []).map((a: any) => String(a.exam_code || '').trim().toUpperCase()).filter(Boolean))
  );
  if (attemptExamCodes.length > 0) {
    try {
      const { data: ecRows } = await supabase
        .from('exam_codes')
        .select('exam_code, exam_name, subject, duration_minutes, end_time, is_active, is_launched, results_published')
        .in('exam_code', attemptExamCodes);
      for (const row of ecRows || []) {
        const k = String(row.exam_code || '').trim().toUpperCase();
        if (k) ecMetaByCode.set(k, row);
      }
    } catch { }
  }

  for (const rawAttempt of ecAttempts || []) {
    const ec = { ...rawAttempt };
    const statusStr = String(ec.status || '').toLowerCase();
    const joinedMeta: any = Array.isArray(ec.exam_codes)
      ? ec.exam_codes[0]
      : (ec.exam_codes && typeof ec.exam_codes === 'object' ? ec.exam_codes : null);
    const ecMeta: any = joinedMeta || ecMetaByCode.get(String(ec.exam_code || '').trim().toUpperCase()) || null;
    if (!ec.exam_codes && ecMeta) ec.exam_codes = ecMeta;
    const examEndMs = ecMeta?.end_time ? new Date(ecMeta.end_time).getTime() : NaN;
    const isExamClosed = Boolean(
      (Number.isFinite(examEndMs) && nowMs >= examEndMs) ||
      ecMeta?.is_active === false
    );

    if (TERMINAL_EC_STATUSES.has(statusStr) || Number(ec.score) > 0) {
      completedEc.push(ec);
      continue;
    }

    if (IN_PROGRESS_EC_STATUSES.has(statusStr)) {
      if (isExamClosed) {
        // Exam window closed -> auto-submit & score unfinished attempt so it moves into history
        const endIso = (ecMeta?.end_time && Number.isFinite(examEndMs)) ? new Date(examEndMs).toISOString() : new Date(nowMs).toISOString();
        const shouldRecalc = hasResolvableOptionOrdersForReadRecompute(ec);
        let finalScore = Number(ec.score || 0);
        let finalMax = Number(ec.max_score || 0);
        let finalCorrect = Number(ec.correct_count || 0);
        let finalWrong = Number(ec.wrong_count || 0);
        let finalUnanswered = Number(ec.unanswered_count ?? 0);
        let finalBreakdown = ec.topic_breakdown || null;
        if (shouldRecalc) {
          const rec = await recomputeAttemptCountsFromSavedAnswers({
            ...ec,
            hall_ticket_no: ec.hall_ticket_no || rollNumber,
          });
          finalScore = rec.score;
          finalMax = rec.maxScore || finalMax;
          finalCorrect = rec.correctCount;
          finalWrong = rec.wrongCount;
          finalUnanswered = rec.unansweredCount;
          finalBreakdown = {
            ...(rec.topicBreakdown || {}),
            __counts: { correct: finalCorrect, wrong: finalWrong, unanswered: finalUnanswered, max_score: finalMax },
            ...(ec.section_timers ? { __section_timers: ec.section_timers } : {}),
          };
        }
        try {
          await supabase
            .from('exam_code_attempts')
            .update({
              status: 'auto_submitted_expired',
              end_time: endIso,
              submitted_at: endIso,
              score: finalScore,
              max_score: finalMax || 100,
              correct_count: finalCorrect,
              wrong_count: finalWrong,
              unanswered_count: finalUnanswered,
              ...(finalBreakdown ? { topic_breakdown: finalBreakdown } : {}),
            })
            .eq('id', ec.id);
        } catch { }
        ec.status = 'auto_submitted_expired';
        ec.end_time = endIso;
        ec.submitted_at = endIso;
        ec.score = finalScore;
        if (finalMax > 0) ec.max_score = finalMax;
        ec.correct_count = finalCorrect;
        ec.wrong_count = finalWrong;
        ec.unanswered_count = finalUnanswered;
        if (finalBreakdown) ec.topic_breakdown = finalBreakdown;
        completedEc.push(ec);
        continue;
      }

      // Exam window is still open -> expose as "In progress, resume" card
      const stObj = (ec.section_timers && typeof ec.section_timers === 'object') ? ec.section_timers : {};
      const stSections = (stObj.sections && typeof stObj.sections === 'object') ? stObj.sections : {};
      let activeSec = String(stObj.__meta?.active_section || '').trim();
      let remainingSec = 0;
      const sectionEntries = Object.entries(stSections) as Array<[string, any]>;
      if (sectionEntries.length > 0) {
        const activeEntry = activeSec
          ? sectionEntries.find(([name]) => name.toLowerCase() === activeSec.toLowerCase())
          : sectionEntries.find(([, info]) => !info?.expired && Number(info?.remaining_seconds ?? 0) > 0);
        if (activeEntry) {
          if (!activeSec) activeSec = activeEntry[0];
          remainingSec = Math.max(0, Math.round(Number(activeEntry[1]?.remaining_seconds ?? 0)));
        }
        // Fallback sum of all non-expired remaining section seconds if current section has 0 left
        if (remainingSec <= 0) {
          remainingSec = sectionEntries.reduce((acc, [, info]) => acc + (info?.expired ? 0 : Math.max(0, Math.round(Number(info?.remaining_seconds ?? 0)))), 0);
        }
      }
      if (remainingSec <= 0) {
        const durSec = Math.max(60, Number(ecMeta?.duration_minutes || 60) * 60);
        const startMs = ec.start_time || ec.created_at ? new Date(ec.start_time || ec.created_at).getTime() : NaN;
        if (Number.isFinite(startMs)) {
          const elapsedSec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
          remainingSec = Math.max(0, durSec - elapsedSec);
        } else {
          remainingSec = durSec;
        }
      }

      const mergedAns = {
        ...(ec.partial_answers && typeof ec.partial_answers === 'object' ? ec.partial_answers : {}),
        ...(ec.answers && typeof ec.answers === 'object' ? ec.answers : {}),
        ...(ec.code_answers && typeof ec.code_answers === 'object' ? ec.code_answers : {}),
      };
      const answeredCnt = Object.values(mergedAns).filter((v) => v !== undefined && v !== null && String(v).trim() !== '').length;
      const isLobbyWait = statusStr === 'waiting' || statusStr === 'waiting_lobby' || statusStr === 'lobby';
      const codeUpper = String(ec.exam_code || '').toUpperCase();
      inProgressAttempts.push({
        id: String(ec.id),
        exam_code: codeUpper,
        exam_title: (ecMeta?.exam_name || codeUpper),
        status: statusStr,
        remaining_seconds: remainingSec,
        current_section: activeSec || (isLobbyWait ? 'Waiting Lobby' : 'Section 1'),
        answered_count: answeredCnt,
        started_at: ec.start_time || ec.created_at || null,
        resume_path: isLobbyWait ? `/lobby/${encodeURIComponent(codeUpper)}` : `/exam-code/${encodeURIComponent(codeUpper)}`,
      });
    }
  }

  const realCountsMap = await resolveRealAttemptCounts(completedEc);
  for (const ec of completedEc) {
    let scoreVal = Number(ec.score) || 0;
    let maxVal = Number(ec.max_score) || 100;
    let correctCnt = Number(ec.correct_count ?? 0);
    let wrongCnt = Number(ec.wrong_count ?? 0);
    if (correctCnt === 0 && wrongCnt === 0 && hasResolvableOptionOrdersForReadRecompute(ec)) {
      const recomputed = await recomputeAttemptCountsFromSavedAnswers({
        ...ec,
        hall_ticket_no: ec.hall_ticket_no || rollNumber,
      });
      if (recomputed.correctCount > 0 || recomputed.wrongCount > 0) {
        correctCnt = recomputed.correctCount;
        wrongCnt = recomputed.wrongCount;
        if (scoreVal === 0 && recomputed.score > 0) scoreVal = recomputed.score;
        if (recomputed.maxScore > 0) maxVal = recomputed.maxScore;
      }
    }
    const ecJoinedRaw = Array.isArray(ec.exam_codes) ? ec.exam_codes[0] : ec.exam_codes;
    const ecMetaResolved: any = (ecJoinedRaw && typeof ecJoinedRaw === 'object' ? ecJoinedRaw : null) || ecMetaByCode.get(String(ec.exam_code || '').trim().toUpperCase()) || null;
    const ecName = ecMetaResolved?.exam_name || ec.exam_code;
    const ecPublished = ecMetaResolved ? ecMetaResolved.results_published !== false : true;
    const shouldRedactDashScores = Boolean(ecMetaResolved?.results_published === false);
    const counts = realCountsMap.get(String(ec.id)) || {
      correct_count: Number(ec.correct_count ?? 0),
      wrong_count: Number(ec.wrong_count ?? 0),
      unanswered: Number((ec as any).unanswered ?? 0),
    };
    const secTimes = extractPerSectionTimes(ec.section_timers || ec.topic_breakdown?.__section_timers);
    const sectionReport = shouldRedactDashScores
      ? []
      : Object.entries((ec.topic_breakdown && typeof ec.topic_breakdown === 'object') ? ec.topic_breakdown : {})
          .filter(([secName, stats]: [string, any]) => secName && !secName.startsWith('__') && stats && typeof stats === 'object')
          .map(([secName, stats]: [string, any]) => ({
            section: secName,
            score: Number(stats?.score ?? 0),
            max_marks: Number(stats?.maxScore ?? stats?.max_score ?? 0),
            correct: Number(stats?.correct ?? 0),
            wrong: Number(stats?.wrong ?? 0),
            skipped: Number(stats?.skipped ?? stats?.unanswered ?? 0),
          }));
    pastResults.push({
      id: ec.id,
      exam_id: ec.exam_code,
      exam_code: ec.exam_code,
      exam_title: ecName,
      total_score: shouldRedactDashScores ? null : scoreVal,
      max_score: maxVal,
      percentage: shouldRedactDashScores ? null : (maxVal > 0 ? Math.round((scoreVal / maxVal) * 100) : 0),
      status: ec.status || 'completed',
      results_published: ecPublished,
      essay_rating: shouldRedactDashScores ? null : (ec.essay_rating || ec.topic_breakdown?.__essay_ai?.rating || null),
      correct_count: shouldRedactDashScores ? null : (counts.correct_count ?? correctCnt),
      wrong_count: shouldRedactDashScores ? null : (counts.wrong_count ?? wrongCnt),
      unanswered: shouldRedactDashScores ? null : ((ec as any).unanswered_count ?? ec.topic_breakdown?.__counts?.unanswered ?? counts.unanswered ?? 0),
      violation_count: Number((ec as any).violation_count || 0),
      section_times: secTimes,
      section_report: sectionReport,
      time_taken_seconds: Number(ec.time_taken_seconds) || 0,
      graded_at: ec.submitted_at || ec.end_time || ec.start_time || ec.created_at,
    });
  }

  // 3. Calculate real Institutional (College) & Global Standing across results + exam_code_attempts
  const [{ data: allResults }, { data: allEcAtts }, { data: collegeStudents }] = await Promise.all([
    supabase.from('results').select('id, participant_id, total_score, score, max_score, normalized_score'),
    supabase
      .from('exam_code_attempts')
      .select('hall_ticket_no, hall_ticket, student_id, score, max_score, status')
      .in('status', ['completed', 'submitted', 'auto_submitted_expired', 'auto_submitted', 'terminated', 'terminated_cheating', 'terminated_violation', 'auto_submitted_violation']),
    student.college_id
      ? supabase.from('students').select('id, hall_ticket, roll_number').eq('college_id', student.college_id)
      : Promise.resolve({ data: [] as any[] }),
  ]);

  const publishedPastResults = pastResults.filter((r) => r.results_published === true);
  const studentAvgPct = publishedPastResults.length > 0
    ? Math.round(publishedPastResults.reduce((acc, r) => acc + (Number(r.percentage) || 0), 0) / publishedPastResults.length)
    : 0;
  const studentTotalScore = publishedPastResults.reduce((acc, r) => acc + (r.normalized_score || r.total_score || 0), 0);
  const avgScore = publishedPastResults.length > 0 ? Math.round(studentTotalScore / publishedPastResults.length) : 0;

  // Aggregate per-student normalized percentage across all live exam_code_attempts + results
  const peerScoresByKey = new Map<string, { sumPct: number; count: number }>();
  for (const r of allResults || []) {
    const key = `res:${r.participant_id || r.id}`;
    const rawRScore = Number((r as any).total_score ?? (r as any).score ?? 0);
    const pct = Number(r.max_score) > 0 ? (rawRScore / Number(r.max_score)) * 100 : Number(r.normalized_score || rawRScore || 0);
    const cur = peerScoresByKey.get(key) || { sumPct: 0, count: 0 };
    cur.sumPct += Math.max(0, Math.min(100, pct));
    cur.count += 1;
    peerScoresByKey.set(key, cur);
  }
  for (const a of allEcAtts || []) {
    const htKey = String(a.hall_ticket_no || a.hall_ticket || a.student_id || '').toUpperCase().trim();
    if (!htKey) continue;
    const isTerm = /terminated|blocked/i.test(String(a.status || ''));
    const pct = isTerm ? 0 : (Number(a.max_score) > 0 ? (Number(a.score || 0) / Number(a.max_score)) * 100 : 0);
    const cur = peerScoresByKey.get(htKey) || { sumPct: 0, count: 0 };
    cur.sumPct += Math.max(0, Math.min(100, pct));
    cur.count += 1;
    peerScoresByKey.set(htKey, cur);
  }

  const myPeerKey = String(rollNumber || student.id || '').toUpperCase().trim();
  const collegeRollSet = new Set<string>(
    (collegeStudents || []).flatMap((cs: any) =>
      [cs.roll_number, cs.hall_ticket, cs.id]
        .filter(Boolean)
        .map((x: any) => String(x).toUpperCase().trim())
    )
  );
  if (myPeerKey) collegeRollSet.add(myPeerKey);

  let globalRank = 1;
  let collegeRank = 1;
  let collegeRankedCount = 0;
  for (const [peerKey, agg] of peerScoresByKey.entries()) {
    const peerPct = agg.count > 0 ? Math.round(agg.sumPct / agg.count) : 0;
    if (peerKey !== myPeerKey && peerPct > studentAvgPct) {
      globalRank++;
    }
    if (collegeRollSet.has(peerKey)) {
      collegeRankedCount++;
      if (peerKey !== myPeerKey && peerPct > studentAvgPct) {
        collegeRank++;
      }
    }
  }

  const totalStudents = Math.max(1, peerScoresByKey.size);
  const collegeTotalStudents = Math.max(1, collegeRankedCount, (collegeStudents || []).length);
  const percentile = totalStudents > 1
    ? Math.max(1, Math.min(99, Math.round(((totalStudents - globalRank + 1) / totalStudents) * 100)))
    : 100;

  let resolvedCollegeName = student.college_name || '';
  if (!resolvedCollegeName && student.college_id) {
    try {
      const { data: colRow } = await supabase
        .from('colleges')
        .select('college_name')
        .eq('id', student.college_id)
        .maybeSingle();
      if (colRow?.college_name) resolvedCollegeName = colRow.college_name;
    } catch { }
  }
  const resolvedBranch = student.branch_code || student.branch || student.department || '';
  const resolvedCourse = student.course || inferCourseLabel(resolvedBranch);
  const resolvedPassingYear = student.year_of_passing || student.passout_year || student.batch || '';

  res.json({
    success: true,
    student: {
      id: student.id,
      name: student.name,
      email: student.email,
      roll_number: student.roll_number || student.hall_ticket,
      hall_ticket: student.roll_number || student.hall_ticket,
      college_id: student.college_id,
      college_name: resolvedCollegeName || 'Institution',
      course: resolvedCourse,
      branch: resolvedBranch,
      section: student.section,
      batch: student.batch,
      passing_year: resolvedPassingYear,
      year_of_passing: student.year_of_passing || student.passout_year || null,
      address: student.address || null,
    },
    upcoming_exams: upcomingExams,
    in_progress_attempts: inProgressAttempts,
    past_results: pastResults,
    rank: {
      college_rank: publishedPastResults.length > 0 ? collegeRank : null,
      college_total_students: collegeTotalStudents,
      overall_rank: publishedPastResults.length > 0 ? globalRank : null,
      total_students: totalStudents,
      average_score: publishedPastResults.length > 0 ? studentAvgPct : null,
      raw_average_score: publishedPastResults.length > 0 ? avgScore : null,
      percentile: publishedPastResults.length > 0 ? percentile : null,
      exams_completed: pastResults.length,
    },
  });
}

/**
 * GET /api/auth/me
 * Get current authenticated student profile
 */
export async function getStudentMe(req: Request, res: Response): Promise<void> {
  const studentPayload = req.student!;

  const { data: student, error } = await supabase
    .from('students')
    .select('id, name, email, hall_ticket, mobile, college_id, college_name, academic_year_id, cohort_id, section_id, batch_id, section, batch, must_change_password, is_active, created_at')
    .eq('id', studentPayload.studentId)
    .single();

  if (error || !student) {
    res.status(404).json({ success: false, error: 'Student not found' });
    return;
  }

  res.json({
    success: true,
    student,
  });
}

/**
 * POST /api/auth/change-password
 * Change password for authenticated student (first login or user update)
 */
export async function changeStudentPassword(req: Request, res: Response): Promise<void> {
  const student = req.student;
  const { new_password, current_password } = req.body;

  if (!student || !student.studentId) {
    res.status(401).json({ success: false, error: 'Student authentication required' });
    return;
  }

  if (!new_password || String(new_password).length < 8) {
    res.status(400).json({ success: false, error: 'New password must be at least 8 characters long' });
    return;
  }

  const changeCheck = isStrongPassword(new_password);
  if (!changeCheck.valid) {
    res.status(400).json({
      success: false,
      error: `Password policy violation: ${changeCheck.error}`,
    });
    return;
  }

  const { data: stRec } = await supabase.from('students').select('*').eq('id', student.studentId).maybeSingle();
  if (!stRec) {
    res.status(404).json({ success: false, error: 'Student account not found' });
    return;
  }

  if (current_password && stRec.password_hash) {
    const valid = await bcrypt.compare(current_password, stRec.password_hash);
    if (!valid) {
      res.status(401).json({ success: false, error: 'Current password does not match' });
      return;
    }
  }

  const newHash = await bcrypt.hash(new_password, BCRYPT_ROUNDS);
  await supabase
    .from('students')
    .update({
      password_hash: newHash,
      must_change_password: false,
      failed_attempts: 0,
      locked_until: null,
    })
    .eq('id', student.studentId);

  const payload = {
    studentId: stRec.id,
    name: stRec.name,
    email: stRec.email,
    hallTicket: stRec.hall_ticket,
    role: 'student' as const,
    must_change_password: false,
  };
  const token = jwt.sign(payload, process.env.JWT_SECRET!, { expiresIn: STUDENT_JWT_EXPIRY });
  setStudentCookie(res, token);

  res.json({
    success: true,
    message: 'Password updated successfully.',
    token,
  });
}

/**
 * GET /api/student/report/:hallTicket
 * Returns official student performance report by hall ticket number
 */
export async function getStudentInstitutionalReport(req: Request, res: Response): Promise<void> {
  const hallTicket = sanitizePostgrestValue(req.params.hallTicket);
  const requestedExamCode = String(req.query?.examCode || '').trim().toUpperCase();
  if (!hallTicket) {
    res.status(400).json({ success: false, error: 'Hall ticket parameter is required' });
    return;
  }

  const adminUser = verifyOptionalAdmin(req);
  const studentUser = verifyOptionalStudent(req);
  if (!adminUser && !studentUser) {
    res.status(401).json({ success: false, error: 'Authentication required to view student report' });
    return;
  }
  if (!adminUser && studentUser) {
    const authHt = String(studentUser.hallTicket || '').toUpperCase().trim();
    if (authHt && authHt !== hallTicket.toUpperCase()) {
      res.status(403).json({ success: false, error: 'Access denied: you may only view your own institutional report' });
      return;
    }
  }

  try {
    const { data: student, error: sErr } = await supabase
      .from('students')
      .select('id, name, first_name, last_name, roll_number, hall_ticket, college_id, college_name, branch_code, section, batch, email, created_at, year_of_passing')
      .or(`hall_ticket.ilike.${hallTicket},roll_number.ilike.${hallTicket}`)
      .maybeSingle();

    if (sErr) {
      res.status(500).json({ success: false, error: sErr.message });
      return;
    }

    if (!student) {
      res.status(404).json({ success: false, error: `No student found for hall ticket ${hallTicket}` });
      return;
    }

    const safeReportStudentId = sanitizePostgrestValue(student.id);
    const safeReportEmail = sanitizePostgrestValue(student.email);

    // 1 & 2. Fetch exam_code_attempts and participants+results concurrently
    const reportFilter = `hall_ticket_no.ilike.${hallTicket},hall_ticket.ilike.${hallTicket},student_id.eq.${safeReportStudentId}`;
    const [ecRepRes, participantsRes] = await Promise.all([
      supabase
        .from('exam_code_attempts')
        .select('id, exam_code, hall_ticket_no, score, max_score, correct_count, wrong_count, unanswered_count, answers, partial_answers, code_answers, option_orders, section_timers, topic_breakdown, status, start_time, created_at, end_time, submitted_at, time_taken_seconds, exam_codes:exam_code(exam_code, exam_name, subject, duration_minutes, results_published)')
        .or(reportFilter),
      supabase
        .from('participants')
        .select('id, exam_id, enrolled_at, exams(id, title, duration_minutes, results_published), results(id, total_score, max_score, correct_count, wrong_count, time_taken_seconds, topic_breakdown, graded_at)')
        .or(`hall_ticket.ilike.${hallTicket},email.ilike.${safeReportEmail}`),
    ]);
    let ecAttempts: any[] | null = null;
    if (ecRepRes.error) {
      console.warn('[getStudentInstitutionalReport] primary attempts query warning, falling back:', ecRepRes.error.message);
      const fbRep = await supabase.from('exam_code_attempts').select('*').or(reportFilter);
      ecAttempts = fbRep.data || [];
    } else {
      ecAttempts = ecRepRes.data || [];
    }
    const participants = participantsRes.data || [];

    const allCompletedEcAttemptsRaw = (ecAttempts || [])
      .filter((a: any) =>
        [
          'submitted',
          'completed',
          'auto_submitted_expired',
          'auto_submitted',
          'terminated',
          'terminated - violation',
          'terminated_cheating',
          'terminated_violation',
          'auto_submitted_violation',
        ].includes(String(a.status || '').toLowerCase()) || Number(a.score) > 0
      )
      .sort((a: any, b: any) => {
        const ta = new Date(a.submitted_at || a.end_time || a.start_time || a.created_at || 0).getTime();
        const tb = new Date(b.submitted_at || b.end_time || b.start_time || b.created_at || 0).getTime();
        return ta - tb;
      });

    const repPublishedByCode = new Map<string, boolean>();
    const repAttemptCodes = Array.from(new Set((ecAttempts || []).map((a: any) => String(a.exam_code || '').trim().toUpperCase()).filter(Boolean)));
    const rawCompletedIds = allCompletedEcAttemptsRaw.map((a: any) => a.id);

    const [repExamRowsRes, rDataRes, reportCountsMap] = await Promise.all([
      repAttemptCodes.length > 0
        ? supabase.from('exam_codes').select('exam_code, results_published').in('exam_code', repAttemptCodes)
        : Promise.resolve({ data: [] as any[] }),
      rawCompletedIds.length > 0
        ? supabase
            .from('results')
            .select('id, attempt_id, total_score, score, max_score, percentage, correct_count, wrong_count, time_taken_seconds, topic_breakdown, graded_at')
            .in('attempt_id', rawCompletedIds)
        : Promise.resolve({ data: [] as any[] }),
      allCompletedEcAttemptsRaw.length > 0
        ? resolveRealAttemptCounts(allCompletedEcAttemptsRaw)
        : Promise.resolve(new Map<string, { correct_count: number; wrong_count: number; unanswered: number }>()),
    ]);

    for (const rEx of repExamRowsRes.data || []) {
      const k = String(rEx.exam_code || '').trim().toUpperCase();
      if (k) repPublishedByCode.set(k, rEx.results_published !== false);
    }
    const isReportAttemptPublished = (ecRow: any): boolean => {
      if (adminUser) return true;
      const joined = Array.isArray(ecRow?.exam_codes) ? ecRow.exam_codes[0] : ecRow?.exam_codes;
      if (joined && joined.results_published !== undefined && joined.results_published !== null) {
        return joined.results_published !== false;
      }
      const codeKey = String(ecRow?.exam_code || '').trim().toUpperCase();
      return repPublishedByCode.get(codeKey) !== false;
    };

    const completedEcAttempts = adminUser
      ? allCompletedEcAttemptsRaw
      : allCompletedEcAttemptsRaw.filter((a: any) => isReportAttemptPublished(a));
    const participantResults = adminUser
      ? (participants || []).flatMap((p: any) => p.results || [])
      : (participants || [])
          .filter((p: any) => (Array.isArray(p.exams) ? p.exams[0] : p.exams)?.results_published !== false)
          .flatMap((p: any) => p.results || []);

    let allCompletedResults: any[] = [];
    const rByAttemptId = new Map<string, any>();
    for (const rRow of rDataRes.data || []) {
      if (rRow?.attempt_id) rByAttemptId.set(String(rRow.attempt_id), rRow);
    }

    for (const ec of completedEcAttempts) {
      const existingR = rByAttemptId.get(String(ec.id));
      const countsEntry = reportCountsMap.get(String(ec.id));
      let s = existingR ? Number((existingR as any).total_score ?? (existingR as any).score ?? ec.score ?? 0) || 0 : Number(ec.score) || 0;
      let m = existingR ? Number(existingR.max_score) || 0 : Number(ec.max_score) || 100;
      let cc = existingR ? Number(existingR.correct_count ?? 0) : Number(countsEntry?.correct_count ?? ec.correct_count ?? 0);
      let wc = existingR ? Number(existingR.wrong_count ?? 0) : Number(countsEntry?.wrong_count ?? ec.wrong_count ?? 0);
      let tb = (existingR?.topic_breakdown && typeof existingR.topic_breakdown === 'object')
        ? existingR.topic_breakdown
        : (ec.topic_breakdown || null);

      if (cc === 0 && wc === 0 && hasResolvableOptionOrdersForReadRecompute(ec)) {
        const rec = await recomputeAttemptCountsFromSavedAnswers({
          ...ec,
          hall_ticket_no: ec.hall_ticket_no || hallTicket,
        });
        if (rec.correctCount > 0 || rec.wrongCount > 0) {
          cc = rec.correctCount;
          wc = rec.wrongCount;
          if (s === 0 && rec.score > 0) s = rec.score;
          if (rec.maxScore > 0) m = rec.maxScore;
          if (!tb && Object.keys(rec.topicBreakdown).length > 0) tb = rec.topicBreakdown;
        }
      }

      const ecName = (ec.exam_codes as any)?.exam_name || ec.exam_code;
      allCompletedResults.push({
        id: existingR?.id || ec.id,
        attempt_id: ec.id,
        exam_code: ec.exam_code,
        exam_title: ecName,
        status: ec.status,
        total_score: s,
        max_score: m,
        percentage: existingR?.percentage !== undefined && existingR?.percentage !== null
          ? Number(existingR.percentage)
          : (m > 0 ? Math.round((s / m) * 100) : 0),
        correct_count: cc,
        wrong_count: wc,
        time_taken_seconds: Number(existingR?.time_taken_seconds ?? ec.time_taken_seconds) || 0,
        topic_breakdown: tb,
        graded_at: existingR?.graded_at || ec.submitted_at || ec.end_time || ec.start_time || ec.created_at,
      });
    }
    if (participantResults.length > 0) {
      allCompletedResults.push(...participantResults);
    }

    const hasAttempts = allCompletedResults.length > 0;

    // Aggregate real section/topic breakdown across completed results (excluding internal __* metadata keys)
    const aggregatedTopics: Record<string, { correct: number; wrong: number; skipped: number; score: number; maxScore: number }> = {};
    for (const r of allCompletedResults) {
      if (r.topic_breakdown && typeof r.topic_breakdown === 'object') {
        for (const [topic, stats] of Object.entries(r.topic_breakdown as Record<string, any>)) {
          if (!topic || topic.startsWith('__') || !stats || typeof stats !== 'object') continue;
          if (!aggregatedTopics[topic]) {
            aggregatedTopics[topic] = { correct: 0, wrong: 0, skipped: 0, score: 0, maxScore: 0 };
          }
          aggregatedTopics[topic].correct += Number(stats?.correct) || 0;
          aggregatedTopics[topic].wrong += Number(stats?.wrong) || 0;
          aggregatedTopics[topic].skipped += Number(stats?.skipped ?? stats?.unanswered ?? 0) || 0;
          aggregatedTopics[topic].score += Number(stats?.score) || 0;
          aggregatedTopics[topic].maxScore += Number(stats?.maxScore ?? stats?.max_score ?? 0) || 0;
        }
      }
    }

    const focusAttempt = (requestedExamCode
      ? completedEcAttempts.find((a: any) => String(a.exam_code || '').toUpperCase() === requestedExamCode)
      : null) || completedEcAttempts[completedEcAttempts.length - 1] || null;
    const focusResult = (focusAttempt
      ? allCompletedResults.find((r: any) => String(r.attempt_id || r.id) === String(focusAttempt.id))
      : null) || allCompletedResults[allCompletedResults.length - 1] || null;
    const pExamTitle = (participants?.[0]?.exams as any)?.title;
    const ecExamName = (focusAttempt?.exam_codes as any)?.exam_name;
    const examCode = focusAttempt?.exam_code || pExamTitle || 'ASSESSMENT';
    const examTitle = ecExamName || focusAttempt?.exam_code || pExamTitle || 'Assessment';

    // Build canonical Question-Bank ordered Section Breakdown (01 -> 07 / 01 -> N) for the selected assessment
    const sectionBreakdown: Array<{
      section: string;
      order: number;
      totalQuestions: number;
      maxMarks: number;
      correct: number;
      wrong: number;
      skipped: number;
      score: number;
      accuracyPct: number;
      elapsedSeconds: number;
      allocatedSeconds: number;
    }> = [];

    if (focusAttempt?.exam_code) {
      try {
        const focusCode = String(focusAttempt.exam_code).toUpperCase();
        const qList = await getQuestionsForExamCached(focusCode).catch(() => []);
        const timerSecs = (focusAttempt.section_timers as any)?.sections || (focusAttempt.topic_breakdown as any)?.__section_timers?.sections || {};
        const ansMap: Record<string, any> = (focusAttempt.answers && typeof focusAttempt.answers === 'object' && Object.keys(focusAttempt.answers).length > 0)
          ? focusAttempt.answers
          : ((focusAttempt.partial_answers && typeof focusAttempt.partial_answers === 'object') ? focusAttempt.partial_answers : {});
        const codeAnsMap: Record<string, any> = (focusAttempt.code_answers && typeof focusAttempt.code_answers === 'object') ? focusAttempt.code_answers : {};
        const optOrders = (focusAttempt.option_orders && typeof focusAttempt.option_orders === 'object' && Object.keys(focusAttempt.option_orders).length > 0)
          ? focusAttempt.option_orders
          : ((focusAttempt.section_timers as any)?.__meta?.option_orders || {});

        const secMap = new Map<string, {
          section: string;
          order: number;
          totalQuestions: number;
          maxMarks: number;
          correct: number;
          wrong: number;
          skipped: number;
          score: number;
          elapsedSeconds: number;
          allocatedSeconds: number;
        }>();

        (qList || []).forEach((q: any, qIdx: number) => {
          const secName = String(q.section || q.module_name || q.topic || 'General').trim() || 'General';
          const qt = String(q.question_type || q.type || 'mcq').toLowerCase();
          const isEssayQ = qt === 'essay' || qt === 'writing' || qt === 'subjective' || qt === 'descriptive';
          const isCodingQ = !isEssayQ && (qt === 'code' || qt === 'coding' || (!q.option_a && !q.option_b && (String(q.topic || '').toLowerCase().includes('algorithm') || String(q.topic || '').toLowerCase().includes('code'))));
          const qMarks = isEssayQ ? 0 : Number(q.marks || 1);

          if (!secMap.has(secName)) {
            const tEntry = timerSecs?.[secName];
            const alloc = Number(tEntry?.duration_seconds ?? tEntry?.total_seconds ?? tEntry?.total ?? 0);
            const rem = Number(tEntry?.remaining_seconds ?? tEntry?.remaining ?? 0);
            const elapsed = Number(tEntry?.elapsed_seconds ?? (alloc > 0 ? Math.max(0, alloc - rem) : 0));
            const ord = Number.isFinite(Number(tEntry?.order)) ? Number(tEntry.order) : qIdx;
            secMap.set(secName, {
              section: secName,
              order: ord,
              totalQuestions: 0,
              maxMarks: 0,
              correct: 0,
              wrong: 0,
              skipped: 0,
              score: 0,
              elapsedSeconds: elapsed,
              allocatedSeconds: alloc,
            });
          }
          const agg = secMap.get(secName)!;
          agg.totalQuestions += 1;
          agg.maxMarks += qMarks;

          if (isEssayQ || isCodingQ) {
            const txt = String(codeAnsMap[q.id] ?? ansMap[q.id] ?? '').trim();
            if (!txt) agg.skipped += 1;
            return;
          }

          const optsObj: Record<string, string> = {};
          if (Array.isArray(q.options) && q.options.length > 0) {
            ['A', 'B', 'C', 'D'].forEach((L, i) => { if (q.options[i] !== undefined && q.options[i] !== null) optsObj[L] = String(q.options[i]); });
          } else {
            if (q.option_a) optsObj.A = String(q.option_a);
            if (q.option_b) optsObj.B = String(q.option_b);
            if (q.option_c) optsObj.C = String(q.option_c);
            if (q.option_d) optsObj.D = String(q.option_d);
          }

          let given = ansMap[q.id] !== undefined && ansMap[q.id] !== null ? String(ansMap[q.id]).trim() : '';
          if (given && given.toLowerCase().startsWith('opt_')) {
            const rkLower = given.toLowerCase();
            const oo = optOrders?.[q.id];
            if (Array.isArray(oo)) {
              const matched = oo.find((o: any) => String(o.option_id || '').toLowerCase() === rkLower);
              if (matched?.origKey) given = String(matched.origKey).toUpperCase();
            } else if (oo && typeof oo === 'object') {
              const direct = Object.entries(oo).find(([k, v]) => k.toLowerCase() === rkLower || String(v).toLowerCase() === rkLower);
              if (direct) given = (direct[0].toLowerCase() === rkLower ? String(direct[1]) : String(direct[0])).toUpperCase();
            }
            if (given.toLowerCase().startsWith('opt_')) {
              const mk = resolveMasterLetterForStudentAnswer(q, given, focusCode, focusAttempt.hall_ticket_no || hallTicket);
              if (mk) given = mk.toUpperCase();
            }
          } else if (/^[1-4]$/.test(given)) {
            given = ['A', 'B', 'C', 'D'][Number(given) - 1] || given;
          } else if (/^[a-d]$/i.test(given)) {
            given = given.toUpperCase();
          } else if (given) {
            const byText = Object.entries(optsObj).find(([, t]) => t.trim().toLowerCase() === given.toLowerCase());
            if (byText) given = byText[0];
          }

          let expected = String(q.correct_answer ?? q.correct_option ?? '').trim();
          if (/^[1-4]$/.test(expected)) expected = ['A', 'B', 'C', 'D'][Number(expected) - 1] || expected;
          else if (/^[a-d]$/i.test(expected)) expected = expected.toUpperCase();
          else if (expected) {
            const m = expected.match(/(?:option\s*)?([A-D])\b/i);
            if (m) expected = m[1].toUpperCase();
            else {
              const byTxt = Object.entries(optsObj).find(([, t]) => t.trim().toLowerCase() === expected.toLowerCase());
              if (byTxt) expected = byTxt[0];
            }
          }

          const hasGiven = Boolean(given && optsObj[given] !== undefined);
          if (!hasGiven) {
            agg.skipped += 1;
          } else if (expected && given === expected) {
            agg.correct += 1;
            agg.score += qMarks;
          } else {
            agg.wrong += 1;
            const pen = Number(q.penalty ?? q.negative_marks ?? 0);
            if (pen > 0) agg.score = Math.max(0, agg.score - pen);
          }
        });

        for (const item of Array.from(secMap.values()).sort((a, b) => {
          if (a.order !== b.order) return a.order - b.order;
          return a.section.localeCompare(b.section, undefined, { numeric: true, sensitivity: 'base' });
        })) {
          const attempted = item.correct + item.wrong;
          sectionBreakdown.push({
            ...item,
            accuracyPct: attempted > 0 ? Math.round((item.correct / attempted) * 100) : 0,
          });
        }
      } catch {
        // Fallback cleanly to aggregatedTopics on UI
      }
    }

    // Compute real cohort/batch comparison metrics if student has completed attempts
    let cohortStats: {
      batchAverageScore: number | null;
      topPerformerScore: number | null;
      sectionRank: number | null;
      totalInCohort: number | null;
      examCode: string | null;
    } = {
      batchAverageScore: null,
      topPerformerScore: null,
      sectionRank: null,
      totalInCohort: null,
      examCode: null,
    };

    if (hasAttempts && focusAttempt?.exam_code) {
      try {
        const { data: cohortAttempts } = await supabase
          .from('exam_code_attempts')
          .select('hall_ticket_no, student_id, score, status')
          .eq('exam_code', focusAttempt.exam_code)
          .in('status', ['submitted', 'completed', 'auto_submitted_expired', 'auto_submitted', 'terminated', 'terminated_cheating', 'terminated_violation']);

        if (cohortAttempts && cohortAttempts.length > 0) {
          const scores = cohortAttempts
            .map((a: any) => Number(a.score))
            .filter((n: number) => Number.isFinite(n))
            .sort((a: number, b: number) => b - a);

          if (scores.length > 0) {
            const sum = scores.reduce((acc: number, s: number) => acc + s, 0);
            const myScore = Number(focusResult?.total_score ?? focusAttempt.score ?? 0);
            const higherCount = scores.filter((s: number) => s > myScore).length;
            cohortStats = {
              batchAverageScore: Math.round((sum / scores.length) * 10) / 10,
              topPerformerScore: Math.round(scores[0] * 10) / 10,
              sectionRank: higherCount + 1,
              totalInCohort: scores.length,
              examCode: focusAttempt.exam_code,
            };
          }
        }
      } catch {
        // Non-fatal: keep cohortStats nulls if batch query fails
      }
    }

    const assessmentHistory = allCompletedResults.map((r: any, idx: number) => ({
      index: idx + 1,
      examCode: r.exam_code || examCode || `ASSESSMENT-${idx + 1}`,
      examTitle: r.exam_title || r.exam_code || examTitle,
      status: r.status || 'completed',
      totalScore: Number(r.total_score) || 0,
      maxScore: Number(r.max_score) || 0,
      percentage: Number(r.percentage) || 0,
      gradedAt: r.graded_at || null,
      topicBreakdown: r.topic_breakdown || null,
    }));

    const diagnostic = hasAttempts
      ? {
          status: 'assessed',
          message: `Candidate ${student.name} completed assessment "${examTitle}" with score ${focusResult?.total_score ?? focusAttempt?.score ?? 0} / ${focusResult?.max_score ?? focusAttempt?.max_score ?? 0}. Detailed sector telemetry recorded below.`,
        }
      : {
          status: 'baseline',
          message: `Candidate ${student.name} (${student.hall_ticket || student.roll_number || hallTicket}) is enrolled in ${student.college_name || 'their institution'}${student.branch_code ? ` (${student.branch_code}${student.section ? ` - Sec ${student.section}` : ''})` : ''}. Baseline enrollment is active with 0 completed assessments. Scores and cohort comparisons will populate after the first submitted exam.`,
        };

    res.json({
      success: true,
      hasAttempts,
      selectedExamCode: focusAttempt?.exam_code || null,
      student: {
        id: student.id,
        name: student.name || `${student.first_name || ''} ${student.last_name || ''}`.trim() || 'Candidate',
        rollNumber: student.hall_ticket || student.roll_number || hallTicket,
        email: student.email,
        collegeName: student.college_name || 'Institutional Enrollment',
        branch: student.branch_code || 'General',
        section: student.section || '—',
        batch: student.batch || student.year_of_passing || '—',
        registeredAt: student.created_at,
      },
      summary: hasAttempts ? {
        totalScore: focusResult?.total_score ?? Number(focusAttempt?.score) ?? 0,
        maxScore: focusResult?.max_score ?? Number(focusAttempt?.max_score) ?? 0,
        percentage: focusResult?.percentage ?? (focusAttempt?.max_score ? Math.round((Number(focusAttempt.score) / Number(focusAttempt.max_score)) * 100) : 0),
        correctCount: focusResult?.correct_count ?? 0,
        wrongCount: focusResult?.wrong_count ?? 0,
        timeTakenSeconds: focusResult?.time_taken_seconds ?? Number(focusAttempt?.time_taken_seconds) ?? 0,
        examCode,
        examTitle,
        examsCompleted: allCompletedResults.length,
        gradedAt: focusResult?.graded_at || focusAttempt?.submitted_at || null,
      } : null,
      cohortStats,
      assessmentHistory,
      sectionBreakdown,
      topicBreakdown: hasAttempts && Object.keys(aggregatedTopics).length > 0 ? aggregatedTopics : null,
      diagnostic,
      pending_publish_count: Math.max(0, allCompletedEcAttemptsRaw.length - completedEcAttempts.length),
      attempts: adminUser
        ? (ecAttempts || [])
        : (ecAttempts || []).map((a: any) =>
            isReportAttemptPublished(a)
              ? a
              : { id: a.id, exam_code: a.exam_code, status: a.status, results_published: false, submitted_at: a.submitted_at, start_time: a.start_time, time_taken_seconds: a.time_taken_seconds }
          ),
      participants: adminUser ? (participants || []) : [],
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch student report' });
  }
}

function resolvePortalMeta(userType: 'student' | 'staff', role?: string, clientOrigin?: string) {
  const origin = clientOrigin || getPrimaryClientOrigin();
  if (userType === 'student') {
    return { portalRole: 'Student', loginUrl: `${origin}/login` };
  }
  const r = String(role || '').toLowerCase();
  if (r === 'faculty') return { portalRole: 'Faculty', loginUrl: `${origin}/faculty` };
  if (r === 'inspector' || r === 'college_admin') return { portalRole: 'Inspector', loginUrl: `${origin}/inspector` };
  return { portalRole: 'Super Admin', loginUrl: `${origin}/admin` };
}

/**
 * POST /api/auth/forgot-password
 * Request a password reset email link (Students & Staff across all portals)
 */
export async function forgotPassword(req: Request, res: Response): Promise<void> {
  const { email, identifier, username, portal } = req.body;
  const lookup = String(identifier || username || email || '').trim();
  const normalizedEmail = lookup.toLowerCase();
  const upperLookup = lookup.toUpperCase();
  const preferStaff = portal && ['admin', 'faculty', 'inspector'].includes(String(portal).toLowerCase());

  // 1. Look up student (by email, roll_number, or hall_ticket) or staff (by username, email, phone, permissions)
  let user: any = null;
  let userType: 'student' | 'staff' = 'student';

  if (!preferStaff) {
    const { data: studentByEmail } = await supabase
      .from('students')
      .select('id, name, email, roll_number, hall_ticket')
      .eq('email', normalizedEmail)
      .maybeSingle();

    if (studentByEmail) {
      user = studentByEmail;
      userType = 'student';
    } else if (upperLookup && !upperLookup.includes('@')) {
      const safeUpperLookup = sanitizePostgrestValue(upperLookup);
      const { data: studentByRoll } = await supabase
        .from('students')
        .select('id, name, email, roll_number, hall_ticket')
        .or(`roll_number.ilike.${safeUpperLookup},hall_ticket.ilike.${safeUpperLookup}`)
        .limit(1)
        .maybeSingle();
      if (studentByRoll) {
        user = studentByRoll;
        userType = 'student';
      }
    }
  }

  if (!user) {
    // 0. Check staff account cache
    try {
      const { staffAccountCache } = require('./adminController');
      const cached = staffAccountCache.get(lookup.toLowerCase());
      if (cached) {
        const { data: cachedStaff } = await supabase
          .from('staff')
          .select('id, name, email, username, role')
          .eq('id', cached.id)
          .maybeSingle();
        if (cachedStaff) {
          user = cachedStaff;
          userType = 'staff';
        }
      }
    } catch {}

    // Check staff by username (case-insensitive)
    if (!user) {
      try {
        const { data: staffByUsername } = await supabase
          .from('staff')
          .select('id, name, email, username, role')
          .ilike('username', lookup)
          .maybeSingle();
        if (staffByUsername) {
          user = staffByUsername;
          userType = 'staff';
        }
      } catch {}
    }

    // Check staff permissions for encoded username
    if (!user) {
      try {
        const { data: allStaff } = await supabase.from('staff').select('id, name, email, username, role, permissions');
        if (allStaff) {
          const match = allStaff.find((s: any) =>
            Array.isArray(s.permissions) && (
              s.permissions.includes(`user:${lookup.toLowerCase()}`) ||
              s.permissions.includes(`phone:${lookup}`)
            )
          );
          if (match) {
            user = match;
            userType = 'staff';
          }
        }
      } catch {}
    }

    // Check staff by email (from lookup or from explicit email in body)
    if (!user) {
      const emailTarget = (email || '').trim().toLowerCase() || normalizedEmail;
      const { data: staff } = await supabase
        .from('staff')
        .select('id, name, email, username, role')
        .eq('email', emailTarget)
        .maybeSingle();

      if (staff) {
        user = staff;
        userType = 'staff';
      }
    }

    // Check staff by phone
    if (!user) {
      try {
        const { data: staffByPhone } = await supabase
          .from('staff')
          .select('id, name, email, username, role')
          .eq('phone', lookup)
          .maybeSingle();
        if (staffByPhone) {
          user = staffByPhone;
          userType = 'staff';
        }
      } catch {}
    }

    // Fallback to student if preferStaff found no matching staff record
    if (!user && preferStaff) {
      const safeNormEmail = sanitizePostgrestValue(normalizedEmail);
      const safeUpperLookup2 = sanitizePostgrestValue(upperLookup);
      const { data: studentFallback } = await supabase
        .from('students')
        .select('id, name, email, roll_number, hall_ticket')
        .or(`email.eq.${safeNormEmail},roll_number.ilike.${safeUpperLookup2}`)
        .limit(1)
        .maybeSingle();
      if (studentFallback) {
        user = studentFallback;
        userType = 'student';
      }
    }

    // Check bootstrap super admin account
    if (
      !user &&
      (normalizedEmail === (process.env.ADMIN_USERNAME || 'admin').toLowerCase() ||
        (!!process.env.INITIAL_ADMIN_EMAIL && normalizedEmail === process.env.INITIAL_ADMIN_EMAIL.toLowerCase()))
    ) {
      user = {
        id: 'st000000-0000-0000-0000-000000000001',
        name: 'System Super Admin',
        username: process.env.ADMIN_USERNAME || 'admin',
        role: 'super_admin',
        email: process.env.INITIAL_ADMIN_EMAIL || 'admin@logicwhilelire.com',
      };
      userType = 'staff';
    }
  }

  // Security best practice: don't reveal if account exists
  if (!user || !user.email) {
    res.status(200).json({
      success: true,
      message: 'If an account exists with that identifier, a password reset link has been dispatched.',
    });
    return;
  }

  // 2. Generate cryptographically strong random token
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString(); // 1 hour validity

  // 3. Save hashed token in DB
  const table = userType === 'student' ? 'students' : 'staff';
  const { error: updateError } = await supabase
    .from(table)
    .update({
      reset_token_hash: tokenHash,
      reset_token_expires: expiresAt,
    })
    .eq('id', user.id);

  if (updateError) {
    console.error('[Forgot Password] DB update error:', updateError);
  }

  // 4. Construct reset link & portal metadata
  const clientOrigin = getPrimaryClientOrigin();
  const resetLink = `${clientOrigin}/reset-password?token=${rawToken}&email=${encodeURIComponent(user.email)}`;
  const { portalRole, loginUrl } = resolvePortalMeta(userType, user.role, clientOrigin);
  const recoveredUserId = userType === 'student'
    ? (user.roll_number || user.hall_ticket || user.email)
    : (user.username || user.email);

  // 5. Send branded email via mailService
  try {
    await sendPasswordReset({
      name: user.name || 'LogicWhile User',
      email: user.email,
      userId: recoveredUserId,
      portalRole,
      loginUrl,
      resetUrl: resetLink,
      expiresMinutes: 60,
    });
  } catch (emailErr) {
    console.error('[Forgot Password] Email send failure:', emailErr);
  }

  // Dev/demo only: print the reset link to stdout for local testing
  // NEVER log tokens in production — the link is delivered exclusively by email
  if (process.env.NODE_ENV !== 'production' && process.env.DEMO_MODE !== 'false') {
    console.log(`\n==========================================\n🔑 [PASSWORD RESET LINK — DEV ONLY] User: ${user.email}\nLink: ${resetLink}\n==========================================\n`);
  }

  res.status(200).json({
    success: true,
    message: 'If an account exists with that identifier, a password reset link and User ID details have been dispatched.',
    ...(process.env.NODE_ENV !== 'production' || process.env.DEMO_MODE === 'true'
      ? { demo_reset_link: resetLink, demo_token: rawToken, demo_user_id: recoveredUserId }
      : {}),
  });
}

/**
 * POST /api/auth/forgot-user-id
 * Recover registered Hall Ticket (Student) or Login Username (Staff/Faculty/Inspector/Admin) via email
 */
export async function forgotUserId(req: Request, res: Response): Promise<void> {
  const rawEmail = String(req.body?.email || '').trim().toLowerCase();
  const portalHint = String(req.body?.portal || 'auto').toLowerCase();
  const clientOrigin = getPrimaryClientOrigin();

  const recoveredAccounts: Array<{
    userId: string;
    portalRole: string;
    loginUrl: string;
    extraInfo?: string;
  }> = [];
  let recipientName = 'LogicWhile User';

  // 1. Check Student records
  if (portalHint === 'auto' || portalHint === 'student') {
    const [{ data: stuRows }, { data: rosterRows }] = await Promise.all([
      supabase.from('students').select('id, name, email, roll_number, hall_ticket, section, branch_code').ilike('email', rawEmail),
      supabase.from('student_roster').select('id, name, email, roll_number, section, branch').ilike('email', rawEmail),
    ]);

    const seenStudentIds = new Set<string>();
    for (const s of [...(stuRows || []), ...(rosterRows || [])]) {
      const uid = String((s as any).roll_number || (s as any).hall_ticket || '').toUpperCase().trim();
      if (!uid || seenStudentIds.has(uid)) continue;
      seenStudentIds.add(uid);
      if ((s as any).name) recipientName = (s as any).name;
      const branch = (s as any).branch_code || (s as any).branch || '';
      const sec = (s as any).section || '';
      recoveredAccounts.push({
        userId: uid,
        portalRole: 'Student Candidate',
        loginUrl: `${clientOrigin}/login`,
        extraInfo: [branch, sec ? `Section ${sec}` : ''].filter(Boolean).join(' • ') || undefined,
      });
    }
  }

  // 2. Check Staff / Faculty / Inspector / Admin records
  if (portalHint === 'auto' || ['faculty', 'inspector', 'admin'].includes(portalHint)) {
    const { data: staffRows } = await supabase
      .from('staff')
      .select('id, name, email, username, role, permissions')
      .ilike('email', rawEmail);

    for (const st of staffRows || []) {
      const { portalRole, loginUrl } = resolvePortalMeta('staff', (st as any).role, clientOrigin);
      let uname = (st as any).username;
      if (!uname && Array.isArray((st as any).permissions)) {
        const permTag = (st as any).permissions.find((p: string) => String(p).startsWith('user:'));
        if (permTag) uname = String(permTag).replace(/^user:/, '');
      }
      if ((st as any).name) recipientName = (st as any).name;
      recoveredAccounts.push({
        userId: uname || (st as any).email,
        portalRole,
        loginUrl,
        extraInfo: `Email login also supported: ${(st as any).email}`,
      });
    }

    if (
      recoveredAccounts.length === 0 &&
      process.env.INITIAL_ADMIN_EMAIL &&
      rawEmail === process.env.INITIAL_ADMIN_EMAIL.toLowerCase()
    ) {
      recoveredAccounts.push({
        userId: process.env.ADMIN_USERNAME || 'admin',
        portalRole: 'Super Admin',
        loginUrl: `${clientOrigin}/admin`,
      });
    }
  }

  if (recoveredAccounts.length > 0) {
    try {
      await sendUserIdRecovery({
        name: recipientName,
        email: rawEmail,
        recoveredAccounts,
      });
    } catch (mailErr) {
      console.error('[Forgot User ID] Email send failure:', mailErr);
    }
  }

  res.status(200).json({
    success: true,
    message: 'If an account is registered with that email address, your User ID / Hall Ticket details have been dispatched.',
    ...(process.env.NODE_ENV !== 'production' || process.env.DEMO_MODE === 'true'
      ? { demo_recovered_accounts: recoveredAccounts }
      : {}),
  });
}

/**
 * POST /api/auth/reset-password
 * Complete password reset using token from email link
 */
export async function resetPassword(req: Request, res: Response): Promise<void> {
  const { token, email, identifier, username, new_password } = req.body;
  const lookup = String(identifier || username || email || '').trim();
  const normalizedEmail = lookup.toLowerCase();

  let user: any = null;
  let userType: 'student' | 'staff' = 'student';

  const { data: student } = await supabase
    .from('students')
    .select('*')
    .eq('email', normalizedEmail)
    .maybeSingle();

  if (student) {
    user = student;
    userType = 'student';
  } else {
    // 0. Check staff account cache
    try {
      const { staffAccountCache } = require('./adminController');
      const cached = staffAccountCache.get(lookup.toLowerCase());
      if (cached) {
        const { data: cachedStaff } = await supabase
          .from('staff')
          .select('*')
          .eq('id', cached.id)
          .maybeSingle();
        if (cachedStaff) {
          user = cachedStaff;
          userType = 'staff';
        }
      }
    } catch {}

    // Check staff by username (case-insensitive)
    if (!user) {
      try {
        const { data: staffByUsername } = await supabase
          .from('staff')
          .select('*')
          .ilike('username', lookup)
          .maybeSingle();
        if (staffByUsername) {
          user = staffByUsername;
          userType = 'staff';
        }
      } catch {}
    }

    // Check staff permissions for encoded username
    if (!user) {
      try {
        const { data: allStaff } = await supabase.from('staff').select('*');
        if (allStaff) {
          const match = allStaff.find((s: any) =>
            Array.isArray(s.permissions) && (
              s.permissions.includes(`user:${lookup.toLowerCase()}`) ||
              s.permissions.includes(`phone:${lookup}`)
            )
          );
          if (match) {
            user = match;
            userType = 'staff';
          }
        }
      } catch {}
    }

    // Check staff by email (from lookup or from explicit email in body)
    if (!user) {
      const emailTarget = (email || '').trim().toLowerCase() || normalizedEmail;
      const { data: staffByEmail } = await supabase
        .from('staff')
        .select('*')
        .eq('email', emailTarget)
        .maybeSingle();

      if (staffByEmail) {
        user = staffByEmail;
        userType = 'staff';
      }
    }
  }

  if (!user || !user.reset_token_hash || !user.reset_token_expires) {
    res.status(400).json({
      success: false,
      error: 'Invalid or expired password reset link. Please request a new one.',
    });
    return;
  }

  // Verify expiry
  if (new Date(user.reset_token_expires) < new Date()) {
    res.status(400).json({
      success: false,
      error: 'Password reset link has expired. Please request a new one.',
    });
    return;
  }

  // Verify token hash
  const computedHash = crypto.createHash('sha256').update(token.trim()).digest('hex');
  if (computedHash !== user.reset_token_hash) {
    res.status(400).json({
      success: false,
      error: 'Invalid password reset token. Please request a new one.',
    });
    return;
  }

  // Enforce strong password policy on password reset
  const resetCheck = isStrongPassword(new_password);
  if (!resetCheck.valid) {
    res.status(400).json({
      success: false,
      error: `Password policy violation: ${resetCheck.error}`,
    });
    return;
  }

  // Hash new password
  const newPasswordHash = await bcrypt.hash(new_password, BCRYPT_ROUNDS);
  const table = userType === 'student' ? 'students' : 'staff';

  const resetPayload: any = {
    password_hash: newPasswordHash,
    reset_token_hash: null,
    reset_token_expires: null,
    failed_attempts: 0,
    locked_until: null,
    must_change_password: false,
  };

  let { error: updateError } = await supabase
    .from(table)
    .update(resetPayload)
    .eq('id', user.id);

  if (updateError && updateError.message?.includes('must_change_password')) {
    delete resetPayload.must_change_password;
    const retry = await supabase.from(table).update(resetPayload).eq('id', user.id);
    updateError = retry.error;
  }

  if (userType === 'staff') {
    try {
      const { staffAccountCache } = require('./adminController');
      for (const [, cached] of staffAccountCache) {
        if (cached.id === user.id || cached.email === user.email) {
          cached.must_change_password = false;
        }
      }
    } catch {}
  }

  if (updateError) {
    console.error('[Reset Password] DB Update failed:', updateError);
    res.status(500).json({ success: false, error: 'Failed to reset password. Please try again.' });
    return;
  }

  // Dispatch security alert to linked email
  if (user.email) {
    sendAdminAlert({
      alertType: 'system_alert',
      title: `Security Alert: Password Changed for ${user.name || user.email}`,
      message: `The password for your LogicWhile LiRE account (${userType}) was successfully reset using a secure verification link on ${new Date().toISOString()}. If this was not you, please immediately contact your administrator.`,
      details: {
        userType,
        email: user.email,
        timestamp: new Date().toISOString(),
      },
      targetAdminEmail: user.email,
    }).catch((alertErr) => {
      console.warn('[Reset Password] Security alert delivery notice:', alertErr?.message);
    });
  }

  res.status(200).json({
    success: true,
    message: 'Your password has been reset successfully. You can now log in with your new password.',
  });
}

/**
 * POST /api/auth/logout
 * Log out and clear all cookies
 */
export async function logout(_req: Request, res: Response): Promise<void> {
  res.clearCookie('student_token', { path: '/' });
  res.clearCookie('admin_token', { path: '/' });
  res.clearCookie('session_token', { path: '/' });
  res.status(200).json({ success: true, message: 'Logged out successfully' });
}
