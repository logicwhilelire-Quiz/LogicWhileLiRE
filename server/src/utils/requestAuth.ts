import { Request } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { AdminJWTPayload, getAdminJwtSecret } from '../middleware/adminAuth';
import { StudentJWTPayload } from '../middleware/auth';

const STAFF_ROLES = new Set(['super_admin', 'admin', 'faculty', 'inspector', 'college_admin', 'paper_setter']);

function getBearerToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  return authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
}

/**
 * Constant-time string comparison for session tokens / secrets.
 */
export function timingSafeStringEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifies an optional admin JWT from cookie (`admin_token`) or Bearer header.
 * Returns null if absent or invalid.
 */
export function verifyOptionalAdmin(req: Request): AdminJWTPayload | null {
  const token = req.cookies?.admin_token || getBearerToken(req);
  if (!token) return null;
  try {
    const payload = jwt.verify(token, getAdminJwtSecret()) as AdminJWTPayload;
    if (!payload || !STAFF_ROLES.has(String(payload.role))) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * Verifies an optional student JWT from cookie (`student_token`) or Bearer header.
 * Returns null if absent, expired, or not a student token.
 */
export function verifyOptionalStudent(req: Request): StudentJWTPayload | null {
  const token = req.cookies?.student_token || getBearerToken(req);
  if (!token) return null;
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) return null;
  try {
    const payload = jwt.verify(token, jwtSecret) as StudentJWTPayload;
    if (!payload || payload.role !== 'student' || !payload.studentId) return null;
    return payload;
  } catch {
    return null;
  }
}

const MOBILE_UA_REGEX = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Tablet|Silk|Kindle/i;

/**
 * Returns true if the incoming HTTP request originates from a mobile phone or tablet
 * (via User-Agent, Client Hint Sec-CH-UA-Mobile, or explicit client mobile flag).
 */
export function isMobileExamRequest(req: Request): boolean {
  const ua = String(req.headers['user-agent'] || '');
  if (MOBILE_UA_REGEX.test(ua)) return true;
  if (String(req.headers['sec-ch-ua-mobile'] || '').trim() === '?1') return true;
  if (String(req.headers['x-device-mobile'] || '').trim() === '1') return true;
  if ((req.body as any)?.is_mobile === true || (req.query as any)?.is_mobile === '1') return true;
  return false;
}
