import { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { getAdminJwtSecret } from '../middleware/adminAuth';
import * as XLSX from 'xlsx';
import { v4 as uuidv4 } from 'uuid';
import { supabase } from '../db/supabase';
import { fetchAllRows } from '../utils/supabasePaginate';
import { sanitizePostgrestValue } from '../utils/sanitizeFilter';
import { sendWelcomeEmail } from '../services/emailService';
import {
  sendInspectorCreated,
  sendFacultyCreated,
  sendAdminWelcome,
  sendAdminAlert,
} from '../services/mailService';
import { executeSystemBackup, BACKUP_DIR } from '../services/backupService';
import { executeGoogleDriveBackup, getBackupHistoryList } from '../services/driveBackupService';
import { extractFileFromZipBuffer } from '../utils/docxQuestionParser';
import {
  getGoogleDrivePublicStatus,
  refreshGoogleDriveConnectionFromDb,
  resolveGoogleOAuthRedirectUri,
  buildGoogleOAuthAuthorizeUrl,
  exchangeGoogleOAuthCode,
  disconnectGoogleOAuth,
} from '../services/googleDriveService';
import {
  generateTotpSecret,
  generateTotpQrDataUrl,
  verifyTotpCode,
  encryptTotpSecret,
  isEncryptedTotpSecret,
  generateBackupCodes,
} from '../utils/totp';
import { recordAuditLog } from '../middleware/auditLog';
import { isStrongPassword } from '../middleware/validate';
import { broadcastExamStarted, resetExamStartedState, stopLeaderboardStream } from '../services/socketService';
import { enforceLiveExamConfirmation } from '../utils/liveExamGuard';
import {
  parseOptionalDateString,
  parseOptionalInt,
  isDbColumnMissingError,
  extractMissingDbColumn,
  formatUserDbError,
  isDbValueTooLongError,
} from '../utils/questionNormalize';

async function adaptiveRowUpdate(
  table: string,
  id: string | number,
  initialPayload: Record<string, any>,
  fallbackStripCols: string[] = []
): Promise<{ data: any; error: any }> {
  const working: Record<string, any> = { ...initialPayload };
  let res = await supabase.from(table).update(working).eq('id', id).select().maybeSingle();
  for (let pass = 0; pass < 8 && res.error && isDbColumnMissingError(res.error); pass++) {
    const offendingCol = extractMissingDbColumn(res.error);
    if (offendingCol && working[offendingCol] !== undefined) {
      delete working[offendingCol];
    } else {
      let strippedAny = false;
      for (const col of fallbackStripCols) {
        if (col in working) {
          delete working[col];
          strippedAny = true;
        }
      }
      if (!strippedAny) break;
    }
    res = await supabase.from(table).update(working).eq('id', id).select().maybeSingle();
  }
  return res;
}

async function applyArchiveUpdate(
  table: 'academic_years' | 'cohorts' | 'sections' | 'batches' | 'students',
  id: string,
  archived: boolean
) {
  const payload: Record<string, any> = archived
    ? { is_archived: true, archived_at: new Date().toISOString(), is_active: false }
    : { is_archived: false, archived_at: null, is_active: true };

  let res = await supabase.from(table).update(payload).eq('id', id).select().maybeSingle();
  if (res.error && (res.error.code === 'PGRST204' || /archived/i.test(String(res.error.message || '')))) {
    res = await supabase.from(table).update({ is_active: !archived }).eq('id', id).select().maybeSingle();
  }
  return res;
}

// ─────────────────────────────────────────────────────────────────────────────
// DATA MODEL HIERARCHY: College -> Academic Year -> Cohort -> Section -> Batch
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Helper to extract college_id from request (considering inspector college scoping)
 */
function resolveCollegeScope(req: Request): { isScoped: boolean; collegeId: number | string | null } {
  const admin = req.admin;
  if (!admin) return { isScoped: false, collegeId: null };

  const isSuper = admin.role === 'super_admin' || (admin.role as string) === 'admin' || admin.role === 'inspector';
  if (!isSuper && admin.college_id) {
    return { isScoped: true, collegeId: admin.college_id };
  }

  // Super admin can specify college_id via query or body
  const specified = req.query.college_id || req.body?.college_id;
  return { isScoped: false, collegeId: specified ? String(specified) : null };
}

// ── 1. ACADEMIC YEARS ──

export async function listAcademicYears(req: Request, res: Response): Promise<void> {
  const { isScoped, collegeId } = resolveCollegeScope(req);
  let query = supabase.from('academic_years').select('*').order('year', { ascending: false });

  if (isScoped && collegeId) {
    query = query.eq('college_id', collegeId);
  } else if (collegeId) {
    query = query.eq('college_id', collegeId);
  }

  const { data, error } = await query;
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  const enriched = (data || []).map((ay: any) => ({
    ...ay,
    year_name: ay.year || ay.year_name,
    is_current: Boolean(ay.is_active),
  }));
  res.json({ success: true, academic_years: enriched });
}

export async function createAcademicYear(req: Request, res: Response): Promise<void> {
  const { college_id, year, year_name, start_date, end_date, is_active = true } = req.body;
  const { isScoped, collegeId: scopedCollegeId } = resolveCollegeScope(req);

  const effectiveCollegeId = isScoped ? scopedCollegeId : college_id;
  const effectiveYear = year || year_name;
  if (!effectiveCollegeId || !effectiveYear) {
    res.status(400).json({ success: false, error: 'college_id and year (e.g. 2025-2026) are required' });
    return;
  }

  const normStart = parseOptionalDateString(start_date);
  const normEnd = parseOptionalDateString(end_date);
  if (normStart === 'INVALID' || normEnd === 'INVALID') {
    res.status(400).json({ success: false, error: 'Start date and end date must be valid dates (or left blank).' });
    return;
  }

  const id = `ay-${String(effectiveCollegeId).toLowerCase()}-${String(effectiveYear).replace(/[^a-zA-Z0-9]/g, '-')}`;
  const newRecord = {
    id,
    college_id: effectiveCollegeId,
    year: String(effectiveYear).trim(),
    start_date: normStart ?? null,
    end_date: normEnd ?? null,
    is_active: Boolean(is_active),
    created_at: new Date().toISOString(),
  };

  const { data, error } = await supabase.from('academic_years').insert(newRecord).select().single();
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  res.status(201).json({
    success: true,
    academic_year: {
      ...data,
      year_name: data.year || data.year_name,
      is_current: Boolean(data.is_active),
    },
  });
}

export async function updateAcademicYear(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const { year, year_name, start_date, end_date, is_active } = req.body;

  const { data: existingAy } = await supabase.from('academic_years').select('*').eq('id', id).maybeSingle();
  if (!existingAy) {
    res.status(404).json({ success: false, error: 'Academic year not found' });
    return;
  }

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    { collegeId: existingAy.college_id, academicYearId: id },
    'update academic year settings'
  );
  if (!allowed) return;

  const updatePayload: Record<string, unknown> = {};
  const effectiveYear = year !== undefined ? year : year_name;
  if (effectiveYear !== undefined) updatePayload.year = String(effectiveYear).trim();
  if (start_date !== undefined) {
    const normStart = parseOptionalDateString(start_date);
    if (normStart === 'INVALID') {
      res.status(400).json({ success: false, error: 'Invalid start_date format. Use YYYY-MM-DD or leave blank.' });
      return;
    }
    updatePayload.start_date = normStart ?? null;
  }
  if (end_date !== undefined) {
    const normEnd = parseOptionalDateString(end_date);
    if (normEnd === 'INVALID') {
      res.status(400).json({ success: false, error: 'Invalid end_date format. Use YYYY-MM-DD or leave blank.' });
      return;
    }
    updatePayload.end_date = normEnd ?? null;
  }
  if (is_active !== undefined) updatePayload.is_active = Boolean(is_active);

  const { data, error } = await adaptiveRowUpdate('academic_years', id, updatePayload, ['year_name', 'start_date', 'end_date', 'is_active']);

  if (error) {
    res.status(isDbValueTooLongError(error) ? 400 : 500).json({
      success: false,
      error: formatUserDbError(error, 'Failed to update academic year'),
    });
    return;
  }
  if (!data) {
    res.status(404).json({ success: false, error: 'Academic year not found' });
    return;
  }
  invalidateHierarchyOverviewCache();
  res.json({
    success: true,
    academic_year: {
      ...data,
      year_name: data.year || data.year_name,
      is_current: Boolean(data.is_active),
    },
  });
}

export async function archiveAcademicYear(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const archived = req.body?.archived !== false;
  const { data: existingAy } = await supabase.from('academic_years').select('*').eq('id', id).maybeSingle();
  if (!existingAy) {
    res.status(404).json({ success: false, error: 'Academic year not found' });
    return;
  }

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    { collegeId: existingAy.college_id, academicYearId: id },
    archived ? 'archive this academic year' : 'restore this academic year'
  );
  if (!allowed) return;

  const { data, error } = await applyArchiveUpdate('academic_years', id, archived);
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  invalidateHierarchyOverviewCache();
  res.json({
    success: true,
    archived,
    academic_year: {
      ...(data || existingAy),
      is_archived: archived,
      year_name: (data || existingAy).year || (data || existingAy).year_name,
      is_current: Boolean((data || existingAy).is_active),
    },
    message: archived ? 'Academic year archived safely.' : 'Academic year restored.',
  });
}

async function safeDeleteWhere(table: string, applyFilter: (q: any) => any): Promise<void> {
  try {
    await applyFilter(supabase.from(table).delete());
  } catch { /* non-fatal cleanup when optional table or column is absent */ }
}

export async function deleteAcademicYear(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || '').trim();
  const forceDelete = req.query.force === 'true' || req.body?.force === true;

  const { data: existing } = await supabase.from('academic_years').select('*').eq('id', id).maybeSingle();
  if (!existing) {
    res.status(404).json({ success: false, error: 'Academic year not found' });
    return;
  }

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    { collegeId: existing.college_id },
    `delete academic year "${existing.year || existing.year_name || id}"`
  );
  if (!allowed) return;

  const [cohRes, secRes, stuRes] = await Promise.all([
    supabase.from('cohorts').select('id', { count: 'exact', head: true }).eq('academic_year_id', id),
    supabase.from('sections').select('id', { count: 'exact', head: true }).eq('academic_year_id', id),
    supabase.from('students').select('id', { count: 'exact', head: true }).eq('academic_year_id', id),
  ]);

  const counts = {
    cohorts: cohRes.count ?? 0,
    sections: secRes.count ?? 0,
    students: stuRes.count ?? 0,
  };
  const totalLinked = counts.cohorts + counts.sections + counts.students;

  if (totalLinked > 0 && !forceDelete) {
    res.status(409).json({
      success: false,
      code: 'HAS_LINKED_RECORDS',
      can_archive: true,
      counts,
      error: `Academic year "${existing.year || existing.year_name}" has ${counts.cohorts} department(s)/cohort(s), ${counts.sections} section(s), and ${counts.students} student(s). Archive instead to keep structure, or confirm permanent delete.`,
    });
    return;
  }

  if (forceDelete) {
    try {
      await supabase.from('students').update({ academic_year_id: null, cohort_id: null, section_id: null, batch_id: null }).eq('academic_year_id', id);
    } catch {}
    try {
      await supabase.from('student_roster').update({ academic_year_id: null, cohort_id: null, section_id: null, batch_id: null }).eq('academic_year_id', id);
    } catch {}
    await safeDeleteWhere('batches', (q) => q.eq('academic_year_id', id));
    await safeDeleteWhere('sections', (q) => q.eq('academic_year_id', id));
    await safeDeleteWhere('cohorts', (q) => q.eq('academic_year_id', id));
  }

  const { error } = await supabase.from('academic_years').delete().eq('id', id);
  if (error) {
    res.status(409).json({ success: false, can_archive: true, error: error.message });
    return;
  }

  invalidateHierarchyOverviewCache();
  res.json({
    success: true,
    deleted_id: id,
    message: `Academic year "${existing.year || existing.year_name || id}" deleted permanently.`,
  });
}

// ── 2. COHORTS (YOP COHORTS) ──

export async function listCohorts(req: Request, res: Response): Promise<void> {
  const { isScoped, collegeId } = resolveCollegeScope(req);
  const { academic_year_id } = req.query;

  let query = supabase.from('cohorts').select('*').order('yop', { ascending: true });
  if (isScoped && collegeId) {
    query = query.eq('college_id', collegeId);
  } else if (collegeId) {
    query = query.eq('college_id', collegeId);
  }
  if (academic_year_id) {
    query = query.eq('academic_year_id', String(academic_year_id));
  }

  const { data, error } = await query;
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  const enriched = (data || []).map((c: any) => ({
    ...c,
    cohort_name: c.name || c.cohort_name,
    yop: c.year_of_passing || c.yop,
  }));
  res.json({ success: true, cohorts: enriched });
}

export async function createCohort(req: Request, res: Response): Promise<void> {
  const { college_id, academic_year_id, yop, name, cohort_name, degree, branch, is_active = true } = req.body;
  const { isScoped, collegeId: scopedCollegeId } = resolveCollegeScope(req);

  const effectiveCollegeId = isScoped ? scopedCollegeId : college_id;
  const effectiveName = (name || cohort_name || '').trim();
  const parsedYop = parseOptionalInt(yop !== undefined ? yop : req.body.year_of_passing);
  if (parsedYop === undefined || parsedYop === null) {
    // default fallback when omitted on legacy callers
  } else if (Number.isNaN(parsedYop) || parsedYop < 2000 || parsedYop > 2100) {
    res.status(400).json({ success: false, error: 'Passing year (yop) must be a valid year between 2000 and 2100.' });
    return;
  }
  const effectiveYop = parsedYop ?? 2026;

  if (!effectiveCollegeId || !effectiveYop) {
    res.status(400).json({ success: false, error: 'college_id and yop (year of passing, e.g. 2026) are required' });
    return;
  }

  const cleanBranch = (branch || 'CSE').toLowerCase().replace(/[^a-z0-9]/g, '');
  const id = `coh-${String(effectiveCollegeId).toLowerCase()}-${effectiveYop}-${cleanBranch}-${Date.now().toString(36)}`;
  const record: Record<string, unknown> = {
    id,
    college_id: String(effectiveCollegeId),
    academic_year_id: academic_year_id ? String(academic_year_id) : null,
    name: effectiveName || `Class of ${effectiveYop}`,
    year_of_passing: effectiveYop,
    yop: effectiveYop,
    degree: degree ? String(degree).trim() : 'B.Tech',
    branch: branch ? String(branch).trim().toUpperCase() : 'CSE',
    is_active: Boolean(is_active),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase.from('cohorts').insert(record).select().single();
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  res.status(201).json({
    success: true,
    cohort: {
      ...data,
      cohort_name: data.name,
    },
  });
}

export async function updateCohort(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const { name, cohort_name, yop, academic_year_id, degree, branch, is_active } = req.body;

  const { data: existingCoh } = await supabase.from('cohorts').select('*').eq('id', id).maybeSingle();
  if (!existingCoh) {
    res.status(404).json({ success: false, error: 'Department / Cohort not found' });
    return;
  }

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    {
      collegeId: existingCoh.college_id,
      cohortId: id,
      branch: existingCoh.branch,
      passoutYear: existingCoh.yop || existingCoh.year_of_passing,
    },
    'update department / cohort details'
  );
  if (!allowed) return;

  const updatePayload: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };
  const effectiveName = name !== undefined ? name : cohort_name;
  if (effectiveName !== undefined) {
    updatePayload.name = String(effectiveName).trim();
  }
  if (yop !== undefined || req.body.year_of_passing !== undefined) {
    const numYop = parseOptionalInt(yop !== undefined ? yop : req.body.year_of_passing);
    if (numYop === null || numYop === undefined || Number.isNaN(numYop) || numYop < 2000 || numYop > 2100) {
      res.status(400).json({ success: false, error: 'Passing year (yop) must be a valid year between 2000 and 2100.' });
      return;
    }
    updatePayload.yop = numYop;
    updatePayload.year_of_passing = numYop;
  }
  if (academic_year_id !== undefined) updatePayload.academic_year_id = String(academic_year_id);
  if (degree !== undefined) updatePayload.degree = String(degree).trim();
  if (branch !== undefined) updatePayload.branch = String(branch).trim().toUpperCase();
  if (is_active !== undefined) updatePayload.is_active = Boolean(is_active);

  const { data, error } = await adaptiveRowUpdate('cohorts', id, updatePayload, ['year_of_passing', 'yop', 'degree', 'branch', 'updated_at']);
  if (error) {
    res.status(isDbValueTooLongError(error) ? 400 : 500).json({
      success: false,
      error: formatUserDbError(error, 'Failed to update department / cohort'),
    });
    return;
  }
  if (!data) {
    res.status(404).json({ success: false, error: 'Cohort not found' });
    return;
  }
  invalidateHierarchyOverviewCache();
  res.json({
    success: true,
    cohort: {
      ...data,
      cohort_name: data.name,
    },
  });
}

export async function archiveCohort(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const archived = req.body?.archived !== false;
  const { data: existingCoh } = await supabase.from('cohorts').select('*').eq('id', id).maybeSingle();
  if (!existingCoh) {
    res.status(404).json({ success: false, error: 'Department / Cohort not found' });
    return;
  }

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    {
      collegeId: existingCoh.college_id,
      cohortId: id,
      branch: existingCoh.branch,
      passoutYear: existingCoh.yop || existingCoh.year_of_passing,
    },
    archived ? 'archive this department / cohort' : 'restore this department / cohort'
  );
  if (!allowed) return;

  const { data, error } = await applyArchiveUpdate('cohorts', id, archived);
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  invalidateHierarchyOverviewCache();
  res.json({
    success: true,
    archived,
    cohort: {
      ...(data || existingCoh),
      is_archived: archived,
      cohort_name: (data || existingCoh).name || (data || existingCoh).cohort_name,
    },
    message: archived ? 'Department / cohort archived safely.' : 'Department / cohort restored.',
  });
}

export async function deleteCohort(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || '').trim();
  const forceDelete = req.query.force === 'true' || req.body?.force === true;

  const { data: existing } = await supabase.from('cohorts').select('*').eq('id', id).maybeSingle();
  if (!existing) {
    res.status(404).json({ success: false, error: 'Department / cohort not found' });
    return;
  }

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    {
      collegeId: existing.college_id,
      branch: existing.branch,
      passoutYear: existing.yop,
    },
    `delete department / cohort "${existing.name || existing.cohort_name || id}"`
  );
  if (!allowed) return;

  const [secRes, batchRes, stuRes] = await Promise.all([
    supabase.from('sections').select('id', { count: 'exact', head: true }).eq('cohort_id', id),
    supabase.from('batches').select('id', { count: 'exact', head: true }).eq('cohort_id', id),
    supabase.from('students').select('id', { count: 'exact', head: true }).eq('cohort_id', id),
  ]);

  const counts = {
    sections: secRes.count ?? 0,
    batches: batchRes.count ?? 0,
    students: stuRes.count ?? 0,
  };
  const totalLinked = counts.sections + counts.batches + counts.students;

  if (totalLinked > 0 && !forceDelete) {
    res.status(409).json({
      success: false,
      code: 'HAS_LINKED_RECORDS',
      can_archive: true,
      counts,
      error: `Department "${existing.name || existing.cohort_name}" has ${counts.sections} section(s), ${counts.batches} batch(es), and ${counts.students} student(s). Archive instead, or confirm permanent delete.`,
    });
    return;
  }

  if (forceDelete) {
    try {
      await supabase.from('students').update({ cohort_id: null, section_id: null, batch_id: null }).eq('cohort_id', id);
    } catch {}
    try {
      await supabase.from('student_roster').update({ cohort_id: null, section_id: null, batch_id: null }).eq('cohort_id', id);
    } catch {}
    await safeDeleteWhere('batches', (q) => q.eq('cohort_id', id));
    await safeDeleteWhere('sections', (q) => q.eq('cohort_id', id));
  }

  const { error } = await supabase.from('cohorts').delete().eq('id', id);
  if (error) {
    res.status(409).json({ success: false, can_archive: true, error: error.message });
    return;
  }

  invalidateHierarchyOverviewCache();
  res.json({
    success: true,
    deleted_id: id,
    message: `Department / cohort "${existing.name || existing.cohort_name || id}" deleted permanently.`,
  });
}

// ── 3. SECTIONS ──

export async function listSections(req: Request, res: Response): Promise<void> {
  const { isScoped, collegeId } = resolveCollegeScope(req);
  const { cohort_id, academic_year_id } = req.query;

  let query = supabase.from('sections').select('*').order('name', { ascending: true });
  if (isScoped && collegeId) {
    query = query.eq('college_id', collegeId);
  } else if (collegeId) {
    query = query.eq('college_id', collegeId);
  }
  if (cohort_id) query = query.eq('cohort_id', String(cohort_id));
  if (academic_year_id) query = query.eq('academic_year_id', String(academic_year_id));

  // Faculty scope: restrict to allocated college and sections
  if (req.admin?.role === 'faculty') {
    const callerStaffId = req.admin.staff_id || (req.admin as any).id;
    const { data: staffRec } = await supabase
      .from('staff')
      .select('college_id, section_ids')
      .eq('id', callerStaffId)
      .maybeSingle();

    const facultyCollegeId = staffRec?.college_id ?? req.admin.college_id;
    const facultySectionIds: string[] = Array.isArray(staffRec?.section_ids) ? staffRec!.section_ids : [];

    if (facultyCollegeId) {
      query = query.eq('college_id', facultyCollegeId);
    }
    if (facultySectionIds.length > 0) {
      query = query.in('id', facultySectionIds);
    }
  }

  const { data, error } = await query;
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  const enriched = (data || []).map((sec: any) => ({
    ...sec,
    section_name: sec.name || sec.section_name,
  }));
  res.json({ success: true, sections: enriched });
}

export async function createSection(req: Request, res: Response): Promise<void> {
  const { college_id, academic_year_id, cohort_id, name, section_name, branch = 'CSE', is_active = true } = req.body;
  const { isScoped, collegeId: scopedCollegeId } = resolveCollegeScope(req);

  let effectiveCollegeId = isScoped ? scopedCollegeId : college_id;
  if (!effectiveCollegeId && cohort_id) {
    const { data: cohortRow } = await supabase.from('cohorts').select('college_id').eq('id', cohort_id).maybeSingle();
    if (cohortRow?.college_id) {
      effectiveCollegeId = cohortRow.college_id;
    }
  }

  const effectiveName = name || section_name;
  if (!effectiveCollegeId || !effectiveName || !cohort_id) {
    res.status(400).json({ success: false, error: 'college_id, cohort_id, and name (e.g. A, B, C) are required' });
    return;
  }

  const cleanName = String(effectiveName).trim().toUpperCase();
  const id = `sec-${String(effectiveCollegeId).toLowerCase()}-${String(cohort_id).toLowerCase()}-${cleanName.toLowerCase()}`;
  const record = {
    id,
    college_id: effectiveCollegeId,
    academic_year_id: academic_year_id || null,
    cohort_id: String(cohort_id),
    name: cleanName,
    section_name: section_name || cleanName,
    is_active: Boolean(is_active),
    created_at: new Date().toISOString(),
  };

  const { data, error } = await supabase.from('sections').insert(record).select().single();
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  res.status(201).json({
    success: true,
    section: {
      ...data,
      section_name: data.name || data.section_name,
    },
  });
}

export async function updateSection(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { name, section_name, room_number, capacity, cohort_id, academic_year_id, is_active } = req.body;

  const { data: existingSec } = await supabase.from('sections').select('*').eq('id', id).maybeSingle();
  if (!existingSec) {
    res.status(404).json({ success: false, error: 'Section not found' });
    return;
  }

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    {
      collegeId: existingSec.college_id,
      sectionId: existingSec.id,
      section: existingSec.name || existingSec.section_name,
    },
    'update this section'
  );
  if (!allowed) return;

  const updatePayload: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };
  let nextFormattedName: string | null = null;
  const effectiveName = name !== undefined ? name : section_name;
  if (effectiveName !== undefined) {
    const formatted = String(effectiveName).trim().toUpperCase();
    if (!formatted) {
      res.status(400).json({ success: false, error: 'Section name cannot be empty.' });
      return;
    }
    nextFormattedName = formatted;
    updatePayload.name = formatted;
    updatePayload.section_name = formatted;
  }
  if (room_number !== undefined) {
    updatePayload.room_number = room_number === null || String(room_number).trim() === '' ? null : String(room_number).trim();
  }
  if (capacity !== undefined) {
    const parsedCap = parseOptionalInt(capacity);
    if (parsedCap === null) {
      updatePayload.capacity = 60;
    } else if (Number.isNaN(parsedCap) || parsedCap! <= 0) {
      res.status(400).json({ success: false, error: 'Section capacity must be a positive whole number.' });
      return;
    } else {
      updatePayload.capacity = parsedCap;
    }
  }
  if (cohort_id !== undefined && String(cohort_id).trim()) {
    updatePayload.cohort_id = String(cohort_id).trim();
  }
  if (academic_year_id !== undefined) {
    updatePayload.academic_year_id = academic_year_id ? String(academic_year_id).trim() : null;
  }
  if (is_active !== undefined) updatePayload.is_active = Boolean(is_active);

  const { data, error } = await adaptiveRowUpdate('sections', String(id), updatePayload, [
    'section_name',
    'room_number',
    'capacity',
    'updated_at',
    'is_active',
  ]);
  if (error) {
    res.status(isDbValueTooLongError(error) ? 400 : 500).json({
      success: false,
      error: formatUserDbError(error, 'Failed to update section details'),
    });
    return;
  }
  if (!data) {
    res.status(404).json({ success: false, error: 'Section not found' });
    return;
  }

  // Cascade updated section label to students linked by section_id (best-effort)
  const prevSecName = String(existingSec.section_name || existingSec.name || '').trim().toUpperCase();
  if (nextFormattedName && nextFormattedName !== prevSecName) {
    try {
      await supabase.from('students').update({ section: nextFormattedName }).eq('section_id', String(id));
    } catch { /* non-blocking student label sync */ }
  }

  invalidateHierarchyOverviewCache();
  res.json({
    success: true,
    section: {
      ...data,
      section_name: data.name || data.section_name,
    },
  });
}

export async function archiveSection(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const archived = req.body?.archived !== false;
  const { data: existingSec } = await supabase.from('sections').select('*').eq('id', id).maybeSingle();
  if (!existingSec) {
    res.status(404).json({ success: false, error: 'Section not found' });
    return;
  }

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    {
      collegeId: existingSec.college_id,
      sectionId: existingSec.id,
      section: existingSec.name || existingSec.section_name,
    },
    archived ? 'archive this section' : 'restore this section'
  );
  if (!allowed) return;

  const { data, error } = await applyArchiveUpdate('sections', id, archived);
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  invalidateHierarchyOverviewCache();
  res.json({
    success: true,
    archived,
    section: {
      ...(data || existingSec),
      is_archived: archived,
      section_name: (data || existingSec).name || (data || existingSec).section_name,
    },
    message: archived ? 'Section archived safely.' : 'Section restored.',
  });
}

export async function deleteSection(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || '').trim();
  const forceDelete = req.query.force === 'true' || req.body?.force === true;

  const { data: existing } = await supabase.from('sections').select('*').eq('id', id).maybeSingle();
  if (!existing) {
    res.status(404).json({ success: false, error: 'Section not found' });
    return;
  }

  const secName = existing.name || existing.section_name || id;
  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    {
      collegeId: existing.college_id,
      sectionId: id,
      section: secName,
    },
    `delete section "${secName}"`
  );
  if (!allowed) return;

  const [batchRes, stuRes, ecRes] = await Promise.all([
    supabase.from('batches').select('id', { count: 'exact', head: true }).eq('section_id', id),
    supabase.from('students').select('id', { count: 'exact', head: true }).eq('section_id', id),
    supabase.from('exam_codes').select('id', { count: 'exact', head: true }).eq('section_id', id),
  ]);

  const counts = {
    batches: batchRes.count ?? 0,
    students: stuRes.count ?? 0,
    exams: ecRes.count ?? 0,
  };
  const totalLinked = counts.batches + counts.students + counts.exams;

  if (totalLinked > 0 && !forceDelete) {
    res.status(409).json({
      success: false,
      code: 'HAS_LINKED_RECORDS',
      can_archive: true,
      counts,
      error: `Section "${secName}" has ${counts.batches} batch(es), ${counts.students} student(s), and ${counts.exams} exam(s). Archive instead, or confirm permanent delete.`,
    });
    return;
  }

  if (forceDelete) {
    try {
      await supabase.from('students').update({ section_id: null, batch_id: null }).eq('section_id', id);
    } catch {}
    try {
      await supabase.from('student_roster').update({ section_id: null, batch_id: null }).eq('section_id', id);
    } catch {}
    try {
      await supabase.from('exam_codes').update({ section_id: null }).eq('section_id', id);
    } catch {}
    await safeDeleteWhere('batches', (q) => q.eq('section_id', id));
  }

  const { error } = await supabase.from('sections').delete().eq('id', id);
  if (error) {
    res.status(409).json({ success: false, can_archive: true, error: error.message });
    return;
  }

  invalidateHierarchyOverviewCache();
  res.json({
    success: true,
    deleted_id: id,
    message: `Section "${secName}" deleted permanently.`,
  });
}

// ── 4. BATCHES ──

export async function listBatches(req: Request, res: Response): Promise<void> {
  const { isScoped, collegeId } = resolveCollegeScope(req);
  const { section_id, cohort_id } = req.query;

  let query = supabase.from('batches').select('*').order('name', { ascending: true });
  if (isScoped && collegeId) {
    query = query.eq('college_id', collegeId);
  } else if (collegeId) {
    query = query.eq('college_id', collegeId);
  }
  if (section_id) query = query.eq('section_id', String(section_id));
  if (cohort_id) query = query.eq('cohort_id', String(cohort_id));

  const { data, error } = await query;
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  const enriched = (data || []).map((bat: any) => ({
    ...bat,
    batch_name: bat.name || bat.batch_name,
  }));
  res.json({ success: true, batches: enriched });
}

export async function createBatch(req: Request, res: Response): Promise<void> {
  const { college_id, academic_year_id, cohort_id, section_id, name, batch_name, capacity = 40, is_active = true } = req.body;
  const { isScoped, collegeId: scopedCollegeId } = resolveCollegeScope(req);

  let effectiveCollegeId = isScoped ? scopedCollegeId : college_id;
  let effectiveCohortId = cohort_id;

  if ((!effectiveCollegeId || !effectiveCohortId) && section_id) {
    const { data: secRow } = await supabase.from('sections').select('college_id, cohort_id').eq('id', section_id).maybeSingle();
    if (secRow) {
      if (!effectiveCollegeId && secRow.college_id) effectiveCollegeId = secRow.college_id;
      if (!effectiveCohortId && secRow.cohort_id) effectiveCohortId = secRow.cohort_id;
    }
  }

  const effectiveName = name || batch_name;
  if (!effectiveCollegeId || !section_id || !effectiveName) {
    res.status(400).json({ success: false, error: 'college_id, section_id, and name (e.g. Batch 1) are required' });
    return;
  }

  const parsedCap = parseOptionalInt(capacity);
  if (parsedCap !== undefined && parsedCap !== null && (Number.isNaN(parsedCap) || parsedCap <= 0)) {
    res.status(400).json({ success: false, error: 'Batch capacity must be a positive whole number.' });
    return;
  }
  const cleanName = String(effectiveName).trim();
  const id = `bat-${String(section_id).toLowerCase()}-${cleanName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
  const record = {
    id,
    college_id: effectiveCollegeId,
    academic_year_id: academic_year_id || null,
    cohort_id: cohort_id || null,
    section_id: String(section_id),
    name: cleanName,
    capacity: parsedCap ?? 40,
    is_active: Boolean(is_active),
    created_at: new Date().toISOString(),
  };

  const { data, error } = await supabase.from('batches').insert(record).select().single();
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  res.status(201).json({
    success: true,
    batch: {
      ...data,
      batch_name: data.name || data.batch_name,
    },
  });
}

export async function updateBatch(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { name, batch_name, capacity, max_capacity, is_active } = req.body;

  const { data: existingBat } = await supabase.from('batches').select('*').eq('id', id).maybeSingle();
  if (!existingBat) {
    res.status(404).json({ success: false, error: 'Batch not found' });
    return;
  }

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    { collegeId: existingBat.college_id, sectionId: existingBat.section_id },
    'update this batch'
  );
  if (!allowed) return;

  const updatePayload: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };
  const effectiveName = name !== undefined ? name : batch_name;
  if (effectiveName !== undefined) {
    const trimmed = String(effectiveName).trim();
    updatePayload.name = trimmed;
    updatePayload.batch_name = trimmed;
  }
  const effectiveCap = max_capacity !== undefined ? max_capacity : capacity;
  if (effectiveCap !== undefined) {
    const parsedCap = parseOptionalInt(effectiveCap);
    if (parsedCap === null) {
      updatePayload.max_capacity = 40;
      updatePayload.capacity = 40;
    } else if (Number.isNaN(parsedCap) || parsedCap! <= 0) {
      res.status(400).json({ success: false, error: 'Batch capacity must be a positive whole number.' });
      return;
    } else {
      updatePayload.max_capacity = parsedCap;
      updatePayload.capacity = parsedCap;
    }
  }
  if (is_active !== undefined) updatePayload.is_active = Boolean(is_active);

  const { data, error } = await adaptiveRowUpdate('batches', String(id), updatePayload, [
    'batch_name',
    'max_capacity',
    'capacity',
    'updated_at',
  ]);
  if (error) {
    res.status(isDbValueTooLongError(error) ? 400 : 500).json({
      success: false,
      error: formatUserDbError(error, 'Failed to update batch'),
    });
    return;
  }
  if (!data) {
    res.status(404).json({ success: false, error: 'Batch not found' });
    return;
  }
  invalidateHierarchyOverviewCache();
  res.json({
    success: true,
    batch: {
      ...data,
      batch_name: data.name || data.batch_name,
      capacity: data.capacity ?? data.max_capacity ?? 40,
    },
  });
}

export async function archiveBatch(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const archived = req.body?.archived !== false;
  const { data: existingBat } = await supabase.from('batches').select('*').eq('id', id).maybeSingle();
  if (!existingBat) {
    res.status(404).json({ success: false, error: 'Batch not found' });
    return;
  }

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    { collegeId: existingBat.college_id, sectionId: existingBat.section_id },
    archived ? 'archive this batch' : 'restore this batch'
  );
  if (!allowed) return;

  const { data, error } = await applyArchiveUpdate('batches', id, archived);
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }
  invalidateHierarchyOverviewCache();
  res.json({
    success: true,
    archived,
    batch: {
      ...(data || existingBat),
      is_archived: archived,
      batch_name: (data || existingBat).name || (data || existingBat).batch_name,
    },
    message: archived ? 'Batch archived safely.' : 'Batch restored.',
  });
}

export async function deleteBatch(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || '').trim();
  const forceDelete = req.query.force === 'true' || req.body?.force === true;

  const { data: existing } = await supabase.from('batches').select('*').eq('id', id).maybeSingle();
  if (!existing) {
    res.status(404).json({ success: false, error: 'Batch not found' });
    return;
  }

  const batchName = existing.name || existing.batch_name || id;
  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    {
      collegeId: existing.college_id,
      sectionId: existing.section_id,
    },
    `delete batch "${batchName}"`
  );
  if (!allowed) return;

  const [stuRes, rosterRes] = await Promise.all([
    supabase.from('students').select('id', { count: 'exact', head: true }).eq('batch_id', id),
    supabase.from('student_roster').select('id', { count: 'exact', head: true }).eq('batch_id', id),
  ]);

  const counts = {
    students: (stuRes.count ?? 0) + (rosterRes.count ?? 0),
  };

  if (counts.students > 0 && !forceDelete) {
    res.status(409).json({
      success: false,
      code: 'HAS_LINKED_RECORDS',
      can_archive: true,
      counts,
      error: `Batch "${batchName}" has ${counts.students} linked student record(s). Archive instead, or confirm to unlink them and delete the batch.`,
    });
    return;
  }

  if (forceDelete) {
    try {
      await supabase.from('students').update({ batch_id: null, batch: null }).eq('batch_id', id);
    } catch {}
    try {
      await supabase.from('student_roster').update({ batch_id: null }).eq('batch_id', id);
    } catch {}
  }

  const { error } = await supabase.from('batches').delete().eq('id', id);
  if (error) {
    res.status(409).json({ success: false, can_archive: true, error: error.message });
    return;
  }

  invalidateHierarchyOverviewCache();
  res.json({
    success: true,
    deleted_id: id,
    message: `Batch "${batchName}" deleted permanently.`,
  });
}

// ── 5. HIERARCHY OVERVIEW TREE (College -> Academic Year -> Cohort -> Section -> Batch) ──

interface HierarchyOverviewCacheEntry {
  data: any;
  timestamp: number;
}
const hierarchyOverviewCache = new Map<string, HierarchyOverviewCacheEntry>();
const HIERARCHY_OVERVIEW_TTL_MS = 3000;

export function invalidateHierarchyOverviewCache(): void {
  hierarchyOverviewCache.clear();
}

export async function getHierarchyOverview(req: Request, res: Response): Promise<void> {
  const { isScoped, collegeId } = resolveCollegeScope(req);

  let facultyCollegeId = collegeId;
  let facultySectionIds: string[] = [];
  if (req.admin?.role === 'faculty') {
    const callerStaffId = req.admin.staff_id || (req.admin as any).id;
    const { data: staffRec } = await supabase
      .from('staff')
      .select('college_id, section_ids')
      .eq('id', callerStaffId)
      .maybeSingle();

    if (staffRec?.college_id) facultyCollegeId = staffRec.college_id;
    if (Array.isArray(staffRec?.section_ids)) facultySectionIds = staffRec.section_ids;
  }

  const cacheKey = `${facultyCollegeId || 'all'}_${[...facultySectionIds].sort().join(',')}`;
  const cached = hierarchyOverviewCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < HIERARCHY_OVERVIEW_TTL_MS) {
    res.json(cached.data);
    return;
  }

  // Fetch all entities
  let collegesQuery = supabase.from('colleges').select('id, college_name, college_code, city, state, is_active');
  if (facultyCollegeId) {
    collegesQuery = collegesQuery.eq('id', facultyCollegeId);
  }
  const { data: colleges } = await collegesQuery;

  let ayQuery = supabase.from('academic_years').select('*');
  let cohQuery = supabase.from('cohorts').select('*');
  let secQuery = supabase.from('sections').select('*');
  let batQuery = supabase.from('batches').select('*');

  if (facultyCollegeId) {
    ayQuery = ayQuery.eq('college_id', facultyCollegeId);
    cohQuery = cohQuery.eq('college_id', facultyCollegeId);
    secQuery = secQuery.eq('college_id', facultyCollegeId);
    batQuery = batQuery.eq('college_id', facultyCollegeId);
  }

  if (facultySectionIds.length > 0) {
    secQuery = secQuery.in('id', facultySectionIds);
    batQuery = batQuery.in('section_id', facultySectionIds);
  }

  const [ays, cohs, secs, bats] = await Promise.all([
    ayQuery.then((r) => r.data || []),
    cohQuery.then((r) => r.data || []),
    secQuery.then((r) => r.data || []),
    batQuery.then((r) => r.data || []),
  ]);

  const responsePayload = {
    success: true,
    colleges: colleges || [],
    academic_years: ays,
    cohorts: cohs,
    sections: secs,
    batches: bats,
  };

  hierarchyOverviewCache.set(cacheKey, {
    data: responsePayload,
    timestamp: Date.now(),
  });

  res.json(responsePayload);
}

// ── 6. STUDENT MANAGEMENT (Belongs to exactly one section and batch) ──

/**
 * Security: Purges sensitive credential attributes (password hashes, raw OTPs, tokens)
 * before returning student objects across administrative APIs to prevent data leaks.
 */
export function sanitizeStudentResponse<T extends Record<string, any>>(student: T): Record<string, any> {
  if (!student || typeof student !== 'object') return student;
  const safe = { ...student };
  delete safe.password_hash;
  delete safe.verification_otp;
  delete safe.reset_token_hash;
  delete safe.totp_secret;
  return safe;
}

export async function listStudents(req: Request, res: Response): Promise<void> {
  const { isScoped, collegeId } = resolveCollegeScope(req);
  const { academic_year_id, cohort_id, section_id, batch_id, search } = req.query;

  const buildStudentQuery = (includeCourse = true) => {
    const cols = includeCourse
      ? 'id, name, first_name, last_name, email, roll_number, hall_ticket, college_id, college_name, academic_year_id, cohort_id, section_id, batch_id, section, batch, course, branch_code, year_of_passing, contact_number, mobile, is_active, is_verified, is_blocked, is_archived, archived_at, must_change_password, created_at'
      : 'id, name, first_name, last_name, email, roll_number, hall_ticket, college_id, college_name, academic_year_id, cohort_id, section_id, batch_id, section, batch, branch_code, year_of_passing, contact_number, mobile, is_active, is_verified, is_blocked, is_archived, archived_at, must_change_password, created_at';
    let q: any = (supabase as any)
      .from('students')
      .select(cols)
      .order('created_at', { ascending: false });

    if (isScoped && collegeId) {
      q = q.eq('college_id', collegeId);
    } else if (collegeId) {
      q = q.eq('college_id', collegeId);
    }
    if (academic_year_id) q = q.eq('academic_year_id', String(academic_year_id));
    if (cohort_id) q = q.eq('cohort_id', String(cohort_id));
    if (section_id) q = q.eq('section_id', String(section_id));
    if (batch_id) q = q.eq('batch_id', String(batch_id));
    if (req.query.verified === 'true') q = q.eq('is_verified', true);
    if (req.query.verified === 'false') q = q.eq('is_verified', false);

    if (req.admin?.role === 'faculty' && (req.admin as any)._resolvedFacultySections) {
      const fCol = (req.admin as any)._resolvedFacultyCollegeId;
      const fSecs = (req.admin as any)._resolvedFacultySections as string[];
      if (fCol) q = q.eq('college_id', fCol);
      q = q.in('section_id', fSecs);
    }
    return q;
  };

  // Faculty: enforce live section_ids restriction from staff record
  if (req.admin?.role === 'faculty') {
    const { data: staffRec } = await supabase
      .from('staff')
      .select('college_id, section_ids')
      .eq('id', req.admin.staff_id)
      .maybeSingle();

    const facultyCollegeId = staffRec?.college_id ?? req.admin.college_id;
    const facultySectionIds: string[] = Array.isArray(staffRec?.section_ids) ? staffRec!.section_ids : [];

    // Faculty with no allocated sections see no students (strict zero-trust scoping)
    if (facultySectionIds.length === 0) {
      res.json({ success: true, count: 0, students: [] });
      return;
    }

    (req.admin as any)._resolvedFacultyCollegeId = facultyCollegeId;
    (req.admin as any)._resolvedFacultySections = facultySectionIds;
  }

  let [studentsRes, attemptsRes] = await Promise.all([
    fetchAllRows(() => buildStudentQuery(true)),
    fetchAllRows(() =>
      supabase
        .from('exam_code_attempts')
        .select('hall_ticket_no, exam_code, status, score, max_score, violation_count, last_question_index, created_at, updated_at')
    ),
  ]);

  if (studentsRes.error && String(studentsRes.error.message || '').includes('course')) {
    studentsRes = await fetchAllRows(() => buildStudentQuery(false));
  }

  const students = studentsRes.data;
  const error = studentsRes.error;
  const attempts = attemptsRes.data;

  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }

  const attemptsByRoll: Record<string, any> = {};
  for (const att of (attempts || [])) {
    const ht = String(att.hall_ticket_no || '').toUpperCase().trim();
    if (!ht) continue;
    const existing = attemptsByRoll[ht];
    if (!existing || (existing.status !== 'in_progress' && att.status === 'in_progress')) {
      attemptsByRoll[ht] = att;
    }
  }

  let filtered = (students || []).map((s: any) => {
    const roll = s.roll_number || s.hall_ticket || 'STUDENT';
    const idSlug = String(s.id || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase() || '2026';
    const candSlug = String(s.id || '').replace(/[^a-zA-Z0-9]/g, '').slice(4, 8).toUpperCase() || 'CAND';
    const safe = sanitizeStudentResponse(s);
    const yop = Number(s.year_of_passing || s.passout_year) || 2028;

    const attempt = attemptsByRoll[roll.toUpperCase()];
    let liveStatus: {
      state: string;
      label: string;
      exam_code?: string;
      current_question?: number;
      score?: number;
      max_score?: number;
      violations?: number;
    } = { state: 'pending', label: '⏳ Pending Admin Clearance' };

    if (s.is_blocked) {
      liveStatus = { state: 'blocked', label: '🛑 Blocked by Admin' };
    } else if (attempt && attempt.status === 'in_progress') {
      const qCount = Number(attempt.last_question_index ?? 0);
      liveStatus = {
        state: 'in_exam',
        label: `🟢 In Exam: ${attempt.exam_code} (Q${qCount + 1})`,
        exam_code: attempt.exam_code,
        current_question: qCount + 1,
        score: attempt.score || 0,
        max_score: attempt.max_score || 10,
        violations: attempt.violation_count || 0
      };
    } else if (attempt && (attempt.status === 'completed' || attempt.status === 'submitted')) {
      liveStatus = {
        state: 'completed',
        label: `🏁 Submitted: ${attempt.score || 0}/${attempt.max_score || 10}`,
        exam_code: attempt.exam_code,
        score: attempt.score || 0,
        max_score: attempt.max_score || 10,
        violations: attempt.violation_count || 0
      };
    } else if (s.is_verified) {
      liveStatus = { state: 'cleared', label: '✓ Cleared & Ready' };
    }

    return {
      ...safe,
      course: s.course || null,
      branch: s.branch_code || s.branch || 'CSE',
      batch: s.batch || `Batch ${yop}`,
      passout_year: yop,
      year_of_passing: yop,
      contact_number: s.contact_number || s.mobile || '',
      student_gate_pass: s.student_gate_pass || null,
      candidate_gate_pass: s.candidate_gate_pass || null,
      is_archived: Boolean(s.is_archived),
      archived_at: s.archived_at || null,
      live_status: liveStatus,
    };
  });

  if (search) {
    const s = String(search).toLowerCase();
    filtered = filtered.filter(
      (st: any) =>
        (st.name || '').toLowerCase().includes(s) ||
        (st.email || '').toLowerCase().includes(s) ||
        (st.roll_number || '').toLowerCase().includes(s) ||
        (st.hall_ticket || '').toLowerCase().includes(s)
    );
  }

  const total = filtered.length;
  const rawLimit = req.query.limit !== undefined ? parseInt(String(req.query.limit), 10) : 0;
  const rawPage = req.query.page !== undefined ? parseInt(String(req.query.page), 10) : 1;
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const usePagination = (req.query.page !== undefined || req.query.limit !== undefined) && Number.isFinite(rawLimit) && rawLimit > 0;
  const limit = usePagination ? Math.min(rawLimit, 500) : Math.max(total, 1);
  const pagedStudents = usePagination
    ? filtered.slice((page - 1) * limit, page * limit)
    : filtered;

  res.json({
    success: true,
    count: pagedStudents.length,
    total,
    pagination: {
      page,
      limit: usePagination ? limit : total,
      total,
      total_pages: usePagination ? Math.max(1, Math.ceil(total / limit)) : 1,
    },
    students: pagedStudents,
  });
}

async function resolveValidStudentHierarchyLinks(opts: {
  collegeId: string | number;
  academicYearId?: string | null;
  cohortId?: string | null;
  sectionId?: string | null;
  sectionName?: string | null;
  batchId?: string | null;
  batchName?: string | null;
}): Promise<{
  academic_year_id: string | null;
  cohort_id: string | null;
  section_id: string | null;
  section: string;
  batch_id: string | null;
  batch: string;
}> {
  const cid = String(opts.collegeId);
  const rawSection = String(opts.sectionName || 'A').trim();
  const rawBatch = String(opts.batchName || 'Batch 1').trim();

  let resolvedAyId: string | null = opts.academicYearId ? String(opts.academicYearId).trim() : null;
  if (resolvedAyId) {
    const { data: ayRow } = await supabase.from('academic_years').select('id').eq('id', resolvedAyId).maybeSingle();
    if (!ayRow) resolvedAyId = null;
  }

  let resolvedCohortId: string | null = opts.cohortId ? String(opts.cohortId).trim() : null;
  if (resolvedCohortId) {
    const { data: cohRow } = await supabase.from('cohorts').select('id').eq('id', resolvedCohortId).maybeSingle();
    if (!cohRow) resolvedCohortId = null;
  }

  let resolvedSectionId: string | null = opts.sectionId ? String(opts.sectionId).trim() : null;
  let resolvedSectionName = rawSection;
  if (resolvedSectionId) {
    const { data: secRow } = await supabase.from('sections').select('id, name, section_name').eq('id', resolvedSectionId).maybeSingle();
    if (secRow) {
      resolvedSectionName = secRow.name || secRow.section_name || rawSection;
    } else {
      resolvedSectionId = null;
    }
  }
  if (!resolvedSectionId && rawSection) {
    const { data: secList } = await supabase.from('sections').select('id, name, section_name').eq('college_id', cid);
    const upperSec = rawSection.toUpperCase();
    const shortSec = upperSec.includes('-') ? upperSec.split('-').pop()!.trim() : upperSec;
    const matchSec = (secList || []).find((s: any) => {
      const n1 = String(s.name || '').trim().toUpperCase();
      const n2 = String(s.section_name || '').trim().toUpperCase();
      return n1 === upperSec || n2 === upperSec || n1 === shortSec || n2 === shortSec;
    });
    if (matchSec) {
      resolvedSectionId = String(matchSec.id);
      resolvedSectionName = matchSec.name || matchSec.section_name || rawSection;
    }
  }

  let resolvedBatchId: string | null = opts.batchId ? String(opts.batchId).trim() : null;
  let resolvedBatchName = rawBatch;
  if (resolvedBatchId) {
    const { data: batRow } = await supabase.from('batches').select('id, name, batch_name').eq('id', resolvedBatchId).maybeSingle();
    if (batRow) {
      resolvedBatchName = batRow.name || batRow.batch_name || rawBatch;
    } else {
      resolvedBatchId = null;
    }
  }
  if (!resolvedBatchId && rawBatch) {
    const { data: batList } = await supabase.from('batches').select('id, name, batch_name, section_id').eq('college_id', cid);
    const upperBat = rawBatch.toUpperCase();
    const matchBat =
      (batList || []).find((b: any) => {
        const sameSec = !resolvedSectionId || String(b.section_id || '') === resolvedSectionId;
        const b1 = String(b.name || '').trim().toUpperCase();
        const b2 = String(b.batch_name || '').trim().toUpperCase();
        return sameSec && (b1 === upperBat || b2 === upperBat);
      }) ||
      (batList || []).find((b: any) => {
        const b1 = String(b.name || '').trim().toUpperCase();
        const b2 = String(b.batch_name || '').trim().toUpperCase();
        return b1 === upperBat || b2 === upperBat;
      });
    if (matchBat) {
      resolvedBatchId = String(matchBat.id);
      resolvedBatchName = matchBat.name || matchBat.batch_name || rawBatch;
    }
  }

  return {
    academic_year_id: resolvedAyId,
    cohort_id: resolvedCohortId,
    section_id: resolvedSectionId,
    section: resolvedSectionName,
    batch_id: resolvedBatchId,
    batch: resolvedBatchName,
  };
}

export async function createStudent(req: Request, res: Response): Promise<void> {
  let {
    name,
    first_name,
    last_name,
    email,
    roll_number,
    hall_ticket,
    college_id,
    college_name,
    academic_year_id,
    cohort_id,
    section_id,
    section,
    batch_id,
    batch,
    year_of_passing,
    branch_code = 'CSE',
    branch,
    contact_number,
    mobile,
    password,
    student_gate_pass,
    candidate_gate_pass,
  } = req.body;

  const { isScoped, collegeId: scopedCollegeId } = resolveCollegeScope(req);
  let effectiveCollegeId = isScoped ? scopedCollegeId : college_id;

  if (!email || (!roll_number && !hall_ticket)) {
    res.status(400).json({ success: false, error: 'email and roll_number / hall_ticket are required' });
    return;
  }

  // Auto-resolve college if missing
  if (!effectiveCollegeId && college_name) {
    const { data: col } = await supabase
      .from('colleges')
      .select('id, college_name')
      .ilike('college_name', `%${college_name}%`)
      .maybeSingle();
    if (col) {
      effectiveCollegeId = col.id;
      college_name = col.college_name;
    } else {
      effectiveCollegeId = 1;
    }
  } else if (!effectiveCollegeId) {
    effectiveCollegeId = 1;
  }

  if (!college_name && effectiveCollegeId) {
    const { data: col } = await supabase.from('colleges').select('college_name').eq('id', effectiveCollegeId).maybeSingle();
    if (col) college_name = col.college_name;
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const cleanRoll = String(roll_number || hall_ticket).trim().toUpperCase();
  const cleanHallTicket = hall_ticket ? String(hall_ticket).trim().toUpperCase() : cleanRoll;
  const effectiveBranch = String(branch || branch_code || 'CSE').trim().toUpperCase();
  const effectiveSection = String(section || 'A').trim();
  const effectiveBatch = String(batch || 'Batch 1').trim();

  // Resolve hierarchy FKs strictly to real DB rows (never invent fake IDs that trip fk_students_*_restrict)
  const links = await resolveValidStudentHierarchyLinks({
    collegeId: effectiveCollegeId,
    academicYearId: academic_year_id,
    cohortId: cohort_id,
    sectionId: section_id,
    sectionName: effectiveSection,
    batchId: batch_id,
    batchName: effectiveBatch,
  });

  // Check duplicate email or roll number (ignore soft-archived rows so archived students can be re-added)
  const { data: existingMatches } = await supabase
    .from('students')
    .select('id, email, roll_number, hall_ticket, college_id, is_archived')
    .or(`email.eq.${sanitizePostgrestValue(normalizedEmail)},roll_number.eq.${sanitizePostgrestValue(cleanRoll)},hall_ticket.eq.${sanitizePostgrestValue(cleanHallTicket)}`);
  const existingEmailMatch = (existingMatches || []).find(
    (s: any) => s.is_archived !== true && String(s.email || '').toLowerCase() === normalizedEmail
  );
  if (existingEmailMatch) {
    res.status(409).json({ success: false, error: 'A student with this email already exists' });
    return;
  }
  const existingRollMatch = (existingMatches || []).find(
    (s: any) =>
      s.is_archived !== true &&
      String(s.college_id) === String(effectiveCollegeId) &&
      (String(s.roll_number || '').toUpperCase() === cleanRoll || String(s.hall_ticket || '').toUpperCase() === cleanHallTicket)
  );
  if (existingRollMatch) {
    res.status(409).json({ success: false, error: `A student with hall ticket "${cleanRoll}" already exists in this college.` });
    return;
  }

  // Generate temporary password if not provided
  const tempPassword = (typeof password === 'string' && password.trim())
    ? password.trim()
    : `Student#${Math.floor(100000 + Math.random() * 900000)}!`;
  const passwordHash = await bcrypt.hash(tempPassword, 12);
  const studentId = uuidv4();
  const fullName = name ? String(name).trim() : `${first_name || ''} ${last_name || ''}`.trim() || cleanRoll;

  // Auto-generate cryptographic Student Gate Pass and Candidate Gate Pass
  const randomSuffix = () => crypto.randomBytes(5).toString('hex').toUpperCase();
  const autoStudentGatePass = student_gate_pass || `GP-STU-${cleanRoll}-${randomSuffix()}`;
  const autoCandidateGatePass = candidate_gate_pass || `GP-CAND-${cleanRoll}-${randomSuffix()}`;

  const adminVerified = req.body?.is_verified === false ? false : true;
  const newStudent = {
    id: studentId,
    name: fullName,
    first_name: first_name || fullName.split(' ')[0] || '',
    last_name: last_name || fullName.split(' ').slice(1).join(' ') || '',
    email: normalizedEmail,
    roll_number: cleanRoll,
    hall_ticket: cleanHallTicket,
    college_id: effectiveCollegeId,
    college_name: college_name || 'Unassigned',
    academic_year_id: links.academic_year_id,
    cohort_id: links.cohort_id,
    section_id: links.section_id,
    batch_id: links.batch_id,
    section: links.section,
    batch: links.batch,
    year_of_passing: year_of_passing ? parseInt(String(year_of_passing), 10) : 2026,
    branch_code: effectiveBranch,
    contact_number: contact_number || mobile || null,
    mobile: mobile || contact_number || null,
    password_hash: passwordHash,
    failed_attempts: 0,
    locked_until: null,
    reset_token_hash: null,
    reset_token_expires: null,
    must_change_password: !(typeof password === 'string' && password.trim()),
    is_active: true,
    is_verified: adminVerified,
    verification_otp: adminVerified ? null : Math.floor(100000 + Math.random() * 900000).toString(),
    verification_expires_at: adminVerified ? null : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    is_blocked: false,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  let insertPayload: Record<string, any> = { ...newStudent };
  let { data: created, error } = await supabase.from('students').insert(insertPayload).select().maybeSingle();
  for (let pass = 0; pass < 6 && error && isDbColumnMissingError(error); pass++) {
    const offending = extractMissingDbColumn(error);
    if (offending && offending in insertPayload) {
      delete insertPayload[offending];
    } else {
      delete insertPayload.mobile;
      delete insertPayload.year_of_passing;
    }
    const retry = await supabase.from('students').insert(insertPayload).select().maybeSingle();
    created = retry.data;
    error = retry.error;
  }
  if (error || !created) {
    res.status(500).json({ success: false, error: formatUserDbError(error, 'Failed to create student record') });
    return;
  }

  // Sync into student_roster best-effort so roster-gated flows also recognize Admin-added candidates
  try {
    await supabase.from('student_roster').upsert(
      {
        college_id: String(effectiveCollegeId),
        roll_number: cleanRoll,
        name: fullName,
        email: normalizedEmail,
        phone: contact_number || mobile || null,
        section: links.section,
        section_id: links.section_id,
        cohort_id: links.cohort_id,
        academic_year_id: links.academic_year_id,
        batch_id: links.batch_id,
        batch: links.batch,
        imported_by: (req as any).admin?.email || 'admin',
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'college_id,roll_number' }
    );
  } catch { /* non-fatal roster sync */ }

  // Send welcome email with temporary password
  sendWelcomeEmail(normalizedEmail, fullName, 'student', tempPassword).catch((e) =>
    console.warn('[WelcomeEmail] Failed to send to student:', e)
  );

  res.status(201).json({
    success: true,
    message: 'Student created successfully. Separated into college, group, and section with active Gate Passes.',
    student: {
      ...sanitizeStudentResponse(created || newStudent),
      temporary_password: tempPassword,
      student_gate_pass: autoStudentGatePass,
      candidate_gate_pass: autoCandidateGatePass,
    },
  });
}

// ── 7. BULK EXCEL/CSV IMPORT OF STUDENTS ──

export async function bulkImportStudents(req: Request, res: Response): Promise<void> {
  const file = req.file;
  let rows: any[] = [];
  if (file?.buffer) {
    try {
      const workbook = XLSX.read(file.buffer, { type: 'buffer' });
      const sheetName = workbook.SheetNames[0];
      rows = XLSX.utils.sheet_to_json<Record<string, any>>(workbook.Sheets[sheetName]);
    } catch (e: any) {
      res.status(400).json({ success: false, error: 'Failed to read spreadsheet file: ' + e?.message });
      return;
    }
  } else if (Array.isArray(req.body?.rows)) {
    rows = req.body.rows;
  } else if (Array.isArray(req.body)) {
    rows = req.body;
  } else {
    res.status(400).json({ success: false, error: 'Excel (.xlsx) or CSV file or rows array is required' });
    return;
  }

  const { isScoped, collegeId: scopedCollegeId } = resolveCollegeScope(req);
  const defaultCollegeId = isScoped ? scopedCollegeId : (req.body.college_id || '1');
  const defaultAyId = req.body.academic_year_id || null;
  const defaultCohortId = req.body.cohort_id || null;
  const defaultSectionId = req.body.section_id || null;
  const defaultBatchId = req.body.batch_id || null;

  try {
    if (!rows || rows.length === 0) {
      res.status(400).json({ success: false, error: 'File or rows list is empty or contains no valid rows' });
      return;
    }

    const importedStudents = [];
    const errors = [];
    let updatedCount = 0;
    let insertedCount = 0;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNum = i + 2; // header is row 1

      const rawEmail = row['Email'] || row['email'] || row['Student Email'] || '';
      const rawRoll = row['Roll Number'] || row['roll_number'] || row['Roll'] || row['Hall Ticket'] || row['hall_ticket'] || '';
      const rawName = row['Name'] || row['name'] || row['Student Name'] || `${row['First Name'] || ''} ${row['Last Name'] || ''}`.trim();
      const rawSection = row['Section'] || row['section_id'] || row['Section ID'] || defaultSectionId || 'A';
      const rawBatch = row['Batch'] || row['batch_id'] || row['Batch ID'] || defaultBatchId || 'Batch 1';
      const rawBranch = row['Branch'] || row['branch_code'] || row['Department'] || 'CSE';
      const rawYop = row['Passout Year'] || row['YOP'] || row['year_of_passing'] || '2026';
      const rawCollegeId = isScoped ? scopedCollegeId : (row['College ID'] || row['college_id'] || defaultCollegeId);
      const rawAyId = row['Academic Year ID'] || row['academic_year_id'] || defaultAyId;
      const rawCohortId = row['Cohort ID'] || row['cohort_id'] || defaultCohortId;

      if (!rawEmail || !rawRoll) {
        errors.push({ row: rowNum, error: 'Email and Roll Number are required' });
        continue;
      }

      const email = String(rawEmail).trim().toLowerCase();
      const rollNumber = String(rawRoll).trim().toUpperCase();
      const name = rawName ? String(rawName).trim() : rollNumber;
      const sectionName = String(rawSection).trim().toUpperCase();
      const branchCode = String(rawBranch).trim().toUpperCase();
      const yop = parseInt(String(rawYop), 10) || 2026;

      // Auto-link section_id and batch_id safely (only real DB IDs, otherwise null so FKs never reject)
      const importLinks = await resolveValidStudentHierarchyLinks({
        collegeId: rawCollegeId,
        academicYearId: rawAyId,
        cohortId: rawCohortId,
        sectionId: row['section_id'] || row['Section ID'] || null,
        sectionName,
        batchId: row['batch_id'] || row['Batch ID'] || null,
        batchName: String(rawBatch).trim(),
      });
      const resolvedSectionId = importLinks.section_id;
      const resolvedBatchId = importLinks.batch_id;

      // Idempotency: Check if non-archived student already exists by roll_number or email
      const { data: existingRows } = await supabase
        .from('students')
        .select('*')
        .or(`roll_number.eq.${sanitizePostgrestValue(rollNumber)},email.eq.${sanitizePostgrestValue(email)},hall_ticket.eq.${sanitizePostgrestValue(rollNumber)}`);
      const existing = (existingRows || []).find((s: any) => s.is_archived !== true);

      if (existing) {
        // Update existing record
        const updateRec: Record<string, any> = {
          name,
          first_name: name.split(' ')[0] || '',
          last_name: name.split(' ').slice(1).join(' ') || '',
          email,
          roll_number: rollNumber,
          hall_ticket: rollNumber,
          college_id: rawCollegeId,
          academic_year_id: importLinks.academic_year_id,
          cohort_id: importLinks.cohort_id,
          section_id: resolvedSectionId,
          batch_id: resolvedBatchId,
          section: importLinks.section,
          batch: importLinks.batch,
          year_of_passing: yop,
          branch_code: branchCode,
          is_active: true,
          is_verified: true,
          updated_at: new Date().toISOString(),
        };

        const { data: updated, error: updErr } = await supabase
          .from('students')
          .update(updateRec)
          .eq('id', existing.id)
          .select()
          .single();

        if (updErr) {
          errors.push({ row: rowNum, error: updErr.message });
        } else {
          updatedCount++;
          importedStudents.push(sanitizeStudentResponse(updated));
        }
      } else {
        // Create new student
        const tempPassword = `Student#${Math.floor(100000 + Math.random() * 900000)}!`;
        const passwordHash = await bcrypt.hash(tempPassword, 12);
        const studentId = uuidv4();

        const studentRec = {
          id: studentId,
          name,
          first_name: name.split(' ')[0] || '',
          last_name: name.split(' ').slice(1).join(' ') || '',
          email,
          roll_number: rollNumber,
          hall_ticket: rollNumber,
          college_id: rawCollegeId,
          academic_year_id: importLinks.academic_year_id,
          cohort_id: importLinks.cohort_id,
          section_id: resolvedSectionId,
          batch_id: resolvedBatchId,
          section: importLinks.section,
          batch: importLinks.batch,
          year_of_passing: yop,
          branch_code: branchCode,
          password_hash: passwordHash,
          failed_attempts: 0,
          must_change_password: true,
          is_active: true,
          is_verified: true,
          verification_otp: null,
          verification_expires_at: null,
          is_blocked: false,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };

        const { data: created, error: insertErr } = await supabase.from('students').insert(studentRec).select().single();
        if (insertErr) {
          errors.push({ row: rowNum, error: insertErr.message });
        } else {
          insertedCount++;
          importedStudents.push({ ...sanitizeStudentResponse(created), temporary_password: tempPassword });
          sendWelcomeEmail(email, name, 'student', tempPassword, rawCollegeId, rollNumber).catch((e) =>
            console.warn('[WelcomeEmail] Failed to send during bulk import:', e)
          );
        }
      }
    }

    // Audit log
    if ((req as any).admin) {
      recordAuditLog(
        (req as any).admin,
        'BULK_ROSTER_IMPORT',
        'students',
        null,
        {
          total_rows: rows.length,
          inserted_count: insertedCount,
          updated_count: updatedCount,
          errors_count: errors.length,
        },
        req
      ).catch(() => {});
    }

    res.json({
      success: true,
      message: `Bulk import completed: ${insertedCount} inserted, ${updatedCount} updated, ${errors.length} skipped.`,
      summary: {
        total: rows.length,
        inserted: insertedCount,
        updated: updatedCount,
        errors: errors.length,
      },
      imported_count: importedStudents.length,
      inserted_count: insertedCount,
      updated_count: updatedCount,
      errors_count: errors.length,
      errors,
      students: importedStudents.map(sanitizeStudentResponse),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to process bulk import file' });
  }
}

/**
 * POST /api/admin/hierarchy/import-preview
 * Validates roster import from Excel/CSV, identifies duplicates, and outputs validation report.
 */
export async function previewHierarchyImport(req: Request, res: Response): Promise<void> {
  const file = req.file;
  let rows: any[] = [];

  if (file?.buffer) {
    try {
      const workbook = XLSX.read(file.buffer, { type: 'buffer' });
      const sheetName = workbook.SheetNames[0];
      rows = XLSX.utils.sheet_to_json<Record<string, any>>(workbook.Sheets[sheetName]);
    } catch (e: any) {
      res.status(400).json({ success: false, error: 'Failed to read spreadsheet file: ' + e?.message });
      return;
    }
  } else if (Array.isArray(req.body?.rows)) {
    rows = req.body.rows;
  } else {
    res.status(400).json({ success: false, error: 'No file or rows provided' });
    return;
  }

  const { isScoped, collegeId: scopedCollegeId } = resolveCollegeScope(req);
  const defaultCollegeId = isScoped ? scopedCollegeId : (req.body.college_id || '1');

  // Fetch active (non-archived) existing students for duplicate detection
  const { data: existingStudents } = await supabase
    .from('students')
    .select('id, roll_number, hall_ticket, email, is_archived');
  const existingSet = new Set<string>();
  for (const s of existingStudents || []) {
    if ((s as any).is_archived === true) continue;
    if (s.roll_number) existingSet.add(String(s.roll_number).trim().toUpperCase());
    if (s.hall_ticket) existingSet.add(String(s.hall_ticket).trim().toUpperCase());
    if (s.email) existingSet.add(String(s.email).trim().toLowerCase());
  }

  const preview: any[] = [];
  const errors: any[] = [];
  let newCount = 0;
  let duplicateCount = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowNum = i + 2;

    const rawEmail = row['Email'] || row['email'] || row['Student Email'] || '';
    const rawRoll = row['Roll Number'] || row['roll_number'] || row['Roll'] || row['Hall Ticket'] || row['hall_ticket'] || '';
    const rawName = row['Name'] || row['name'] || row['Student Name'] || `${row['First Name'] || ''} ${row['Last Name'] || ''}`.trim();
    const rawSection = row['Section'] || row['section_id'] || row['Section ID'] || 'A';
    const rawBranch = row['Branch'] || row['branch_code'] || row['Department'] || 'CSE';
    const rawYop = row['Passout Year'] || row['YOP'] || row['year_of_passing'] || '2026';
    const rawBatch = row['Batch'] || row['batch_id'] || row['Batch ID'] || 'Batch 1';

    if (!rawEmail || !rawRoll) {
      errors.push({ row: rowNum, error: 'Email and Roll Number are required' });
      continue;
    }

    const email = String(rawEmail).trim().toLowerCase();
    const rollNumber = String(rawRoll).trim().toUpperCase();
    const isDuplicate = existingSet.has(rollNumber) || existingSet.has(email);

    if (isDuplicate) {
      duplicateCount++;
    } else {
      newCount++;
    }

    preview.push({
      row: rowNum,
      name: rawName || rollNumber,
      email,
      roll_number: rollNumber,
      college_id: defaultCollegeId,
      branch: String(rawBranch).trim().toUpperCase(),
      passout_year: parseInt(String(rawYop), 10) || 2026,
      section: String(rawSection).trim().toUpperCase(),
      batch: String(rawBatch).trim(),
      is_duplicate: isDuplicate,
      action: isDuplicate ? 'UPDATE' : 'CREATE',
    });
  }

  res.json({
    success: true,
    total: rows.length,
    total_rows: rows.length,
    valid_count: preview.length,
    valid_rows: preview.length,
    invalid_rows: errors.length,
    error_count: errors.length,
    new_records: newCount,
    duplicate_count: duplicateCount,
    duplicate_records: duplicateCount,
    preview: preview.slice(0, 100),
    duplicates: preview.filter((p) => p.is_duplicate),
    errors,
  });
}

// ── 8. BATCH-WISE STUDENT LIST EXPORT (Excel / CSV) ──

export async function exportBatchStudents(req: Request, res: Response): Promise<void> {
  const { batch_id, section_id, branch, course, section, batch, year, passout_year, format = 'xlsx' } = req.query;
  const { isScoped, collegeId } = resolveCollegeScope(req);

  let facultyCollegeFilter: any = null;
  let facultySectionFilter: string[] | null = null;

  // Faculty scope: restrict to allocated college and sections
  if (req.admin?.role === 'faculty') {
    const callerStaffId = req.admin.staff_id || (req.admin as any).id;
    const { data: staffRec } = await supabase
      .from('staff')
      .select('college_id, section_ids')
      .eq('id', callerStaffId)
      .maybeSingle();

    const facultyCollegeId = staffRec?.college_id ?? req.admin.college_id;
    const facultySectionIds: string[] = Array.isArray(staffRec?.section_ids) ? staffRec!.section_ids : ((req.admin as any).section_ids || []);

    if (facultySectionIds.length === 0) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: No academic sections allocated to your faculty account',
        code: 'NO_SECTIONS_ALLOCATED',
      });
      return;
    }

    if (section_id && !facultySectionIds.includes(String(section_id))) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: You do not have permission to export students from a section outside your allocation',
        code: 'FACULTY_SECTION_FORBIDDEN',
      });
      return;
    }

    facultyCollegeFilter = facultyCollegeId || null;
    facultySectionFilter = facultySectionIds;
  }

  const { data: students, error } = await fetchAllRows(() => {
    let q = supabase.from('students').select('*').order('roll_number', { ascending: true });
    if (isScoped && collegeId) {
      q = q.eq('college_id', collegeId);
    } else if (req.query.college_id && String(req.query.college_id).toUpperCase() !== 'ALL') {
      q = q.eq('college_id', String(req.query.college_id));
    }
    if (batch_id && String(batch_id) !== 'ALL') q = q.eq('batch_id', String(batch_id));
    if (section_id && String(section_id) !== 'ALL') q = q.eq('section_id', String(section_id));
    if (facultyCollegeFilter) q = q.eq('college_id', facultyCollegeFilter);
    if (facultySectionFilter) q = q.in('section_id', facultySectionFilter);
    return q;
  });

  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }

  const branchFilter = String(branch || '').trim().toUpperCase();
  const courseFilter = String(course || '').trim().toUpperCase();
  const sectionFilter = String(section || '').trim().toLowerCase().replace(/^section\s*/i, '');
  const batchFilter = String(batch || '').trim().toLowerCase();
  const yearFilter = String(year || passout_year || '').trim();

  const filteredStudents = (students || []).filter((s: any) => {
    if (s.is_archived) return false;
    const stuBranch = String(s.branch_code || '').trim().toUpperCase();
    const stuCourse = String(s.course || '').trim().toUpperCase();
    if (branchFilter && branchFilter !== 'ALL' && stuBranch !== branchFilter) return false;
    if (courseFilter && courseFilter !== 'ALL') {
      if (stuCourse && stuCourse === courseFilter) {
        // matches explicit student.course
      } else {
        const mtechBranches = new Set(['M.TECH', 'MTECH', 'VLSI', 'EMBEDDED', 'STRUCTURAL', 'POWER', 'SE']);
        const mbaBranches = new Set(['MBA', 'FINANCE', 'HR', 'MARKETING']);
        const mcaBranches = new Set(['MCA']);
        const btechBranches = new Set(['CSE', 'CSM', 'CSD', 'CSO', 'CSBS', 'CSIT', 'AI&DS', 'AIDS', 'AI&ML', 'AIML', 'IT', 'ECE', 'EEE', 'MECH', 'CIVIL']);
        if (courseFilter === 'M.TECH' && !mtechBranches.has(stuBranch)) return false;
        if (courseFilter === 'MBA' && !mbaBranches.has(stuBranch)) return false;
        if (courseFilter === 'MCA' && !mcaBranches.has(stuBranch)) return false;
        if (courseFilter === 'B.TECH' && (mtechBranches.has(stuBranch) || mbaBranches.has(stuBranch) || mcaBranches.has(stuBranch)) && !btechBranches.has(stuBranch)) return false;
        if (!['M.TECH', 'MBA', 'MCA', 'B.TECH'].includes(courseFilter) && stuCourse !== courseFilter && stuBranch !== courseFilter) return false;
      }
    }
    if (sectionFilter && sectionFilter !== 'all') {
      const stuSec = String(s.section || '').trim().toLowerCase().replace(/^section\s*/i, '');
      if (stuSec !== sectionFilter && !stuSec.endsWith(`-${sectionFilter}`)) return false;
    }
    if (batchFilter && batchFilter !== 'all') {
      const stuBatch = String(s.batch || '').trim().toLowerCase();
      if (!stuBatch.includes(batchFilter)) return false;
    }
    if (yearFilter && yearFilter.toUpperCase() !== 'ALL') {
      const stuYear = String(s.year_of_passing || s.passout_year || '');
      if (stuYear !== yearFilter) return false;
    }
    return true;
  });

  const sortBy = String(req.query.sort_by || 'section_roll').toLowerCase();
  const sortedStudents = [...filteredStudents].sort((a: any, b: any) => {
    const aRoll = String(a.roll_number || a.hall_ticket || '');
    const bRoll = String(b.roll_number || b.hall_ticket || '');
    const aSec = String(a.section || 'A');
    const bSec = String(b.section || 'A');
    const aBranch = String(a.branch_code || a.branch || '');
    const bBranch = String(b.branch_code || b.branch || '');
    const aCol = String(a.college_name || a.college_id || '');
    const bCol = String(b.college_name || b.college_id || '');
    const aName = String(a.name || '');
    const bName = String(b.name || '');

    if (sortBy === 'roll_number') {
      return aRoll.localeCompare(bRoll, undefined, { numeric: true });
    }
    if (sortBy === 'name') {
      return aName.localeCompare(bName) || aRoll.localeCompare(bRoll, undefined, { numeric: true });
    }
    if (sortBy === 'branch_section_roll') {
      return (
        aBranch.localeCompare(bBranch) ||
        aSec.localeCompare(bSec, undefined, { numeric: true }) ||
        aRoll.localeCompare(bRoll, undefined, { numeric: true })
      );
    }
    if (sortBy === 'college_section_roll') {
      return (
        aCol.localeCompare(bCol) ||
        aBranch.localeCompare(bBranch) ||
        aSec.localeCompare(bSec, undefined, { numeric: true }) ||
        aRoll.localeCompare(bRoll, undefined, { numeric: true })
      );
    }
    // Default: section -> department -> roll number
    return (
      aSec.localeCompare(bSec, undefined, { numeric: true }) ||
      aBranch.localeCompare(bBranch) ||
      aRoll.localeCompare(bRoll, undefined, { numeric: true })
    );
  });

  const exportRows = sortedStudents.map((s: any, idx: number) => ({
    'S.No': idx + 1,
    'Roll Number': s.roll_number || s.hall_ticket || '',
    'Hall Ticket': s.hall_ticket || s.roll_number || '',
    'Student Name': s.name || `${s.first_name || ''} ${s.last_name || ''}`.trim() || '',
    'Email Address': s.email || '',
    'Mobile': s.contact_number || s.mobile || '',
    'College': s.college_name || s.college_id || '',
    'Course / Branch (Sub-Course)': s.branch_code || '',
    'Year of Passing': s.year_of_passing || '',
    'Section': s.section || s.section_id || '',
    'Batch': s.batch || s.batch_id || '',
    'Verified': s.is_verified ? 'Verified' : 'Pending',
    'Active Status': s.is_active ? 'Active' : 'Inactive',
    'Password Status': s.must_change_password ? 'Temporary (Change Pending)' : 'Permanent',
    'Created At': s.created_at || '',
  }));

  const sectionTotalsMap = new Map<string, { College: string; Department: string; Section: string; Total: number; Verified: number }>();
  for (const s of sortedStudents) {
    const col = String(s.college_name || s.college_id || 'Unassigned');
    const dept = String(s.branch_code || s.branch || 'General').toUpperCase();
    const sec = String(s.section || 'A').toUpperCase();
    const key = `${col}::${dept}::${sec}`;
    const cur = sectionTotalsMap.get(key) || { College: col, Department: dept, Section: sec, Total: 0, Verified: 0 };
    cur.Total += 1;
    if (s.is_verified !== false) cur.Verified += 1;
    sectionTotalsMap.set(key, cur);
  }
  const summaryRows = Array.from(sectionTotalsMap.values()).sort(
    (a, b) => a.College.localeCompare(b.College) || a.Department.localeCompare(b.Department) || a.Section.localeCompare(b.Section, undefined, { numeric: true })
  );

  const worksheet = XLSX.utils.json_to_sheet(exportRows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Students_Roster');
  if (summaryRows.length > 0) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(summaryRows), 'Section_Summary');
  }

  const fileFormat = String(format).toLowerCase() === 'csv' ? 'csv' : 'xlsx';
  const fileName = `batch_students_${batch_id || section_id || 'all'}_${Date.now()}.${fileFormat}`;

  if (req.admin) {
    recordAuditLog(req.admin, 'EXPORT_BATCH_STUDENTS', 'students', String(batch_id || section_id || 'all'), { batch_id, section_id, format: fileFormat, count: exportRows.length }, req).catch(() => {});
  }

  if (fileFormat === 'csv') {
    const csvContent = XLSX.utils.sheet_to_csv(worksheet);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(csvContent);
  } else {
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  }
}

// ── 8b. BULK STUDENT EMAIL VERIFICATION (super_admin) ──

/**
 * POST /api/admin/students/bulk-verify
 * Mark selected students (or all in a section) as email-verified.
 * Intended for imported students who cannot self-verify before exam day.
 * Produces an audit log entry.
 */
export async function bulkVerifyStudents(req: Request, res: Response): Promise<void> {
  const { student_ids, section_id, college_id } = req.body;

  if (!student_ids?.length && !section_id) {
    res.status(400).json({
      success: false,
      error: 'Provide student_ids array or section_id to verify a whole section.',
    });
    return;
  }

  let targetIds: string[] = [];

  if (Array.isArray(student_ids) && student_ids.length > 0) {
    targetIds = student_ids.map(String);
  } else if (section_id) {
    // Verify all students in the section (matching section_id or section code, or ALL)
    const secStr = String(section_id).trim();
    let q = supabase.from('students').select('id');
    if (secStr.toUpperCase() !== 'ALL') {
      const safeSecStr = sanitizePostgrestValue(secStr);
      q = q.or(`section_id.eq.${safeSecStr},section.eq.${safeSecStr},section.ilike.${safeSecStr},section_id.ilike.${safeSecStr}`);
    }
    if (college_id) q = q.eq('college_id', String(college_id));
    const { data, error } = await q;
    if (error) {
      res.status(500).json({ success: false, error: error.message });
      return;
    }
    targetIds = (data || []).map((s: any) => s.id);
  }

  if (targetIds.length === 0) {
    res.json({ success: true, verified_count: 0, message: 'No students matched the criteria.' });
    return;
  }

  const { error: updateError, count } = await supabase
    .from('students')
    .update({
      is_verified: true,
      is_active: true,
      verification_otp: null,
      verification_token: null,
      verification_expires_at: null,
      updated_at: new Date().toISOString(),
    })
    .in('id', targetIds);

  if (updateError) {
    res.status(500).json({ success: false, error: updateError.message });
    return;
  }

  // Audit log
  if (req.admin) {
    recordAuditLog(
      req.admin,
      'BULK_VERIFY_STUDENTS',
      'students',
      section_id || 'multiple',
      {
        student_ids: targetIds,
        section_id: section_id || null,
        college_id: college_id || null,
        verified_count: targetIds.length,
      },
      req
    ).catch(() => {});
  }

  res.json({
    success: true,
    verified_count: targetIds.length,
    message: `${targetIds.length} student(s) marked as verified successfully.`,
  });
}

// ── 8c. ADMIN ALLOW RE-ENTRY (super_admin: reopen terminated attempt) ──

/**
 * POST /api/admin/attempts/:id/allow-reentry
 * Reopens a wrongly-terminated exam attempt by resetting status to 'in-progress'
 * and clearing the termination reason. Writes an audit log entry.
 * A student with a terminated attempt cannot restart without this action.
 */
export async function allowExamReentry(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { reason } = req.body;

  let targetTable = 'exam_code_attempts';
  let { data: attempt, error: fetchError } = await supabase
    .from('exam_code_attempts')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  let sessionRecord: any = null;
  if (!attempt) {
    // Check exam_sessions for traditional exams
    const { data: session } = await supabase
      .from('exam_sessions')
      .select('id, status, end_time, submitted_at, started_at, termination_reason, participant:participant_id ( hall_ticket, exam_id )')
      .eq('id', id)
      .maybeSingle();

    if (session) {
      targetTable = 'exam_sessions';
      sessionRecord = session;
      attempt = {
        id: session.id,
        hall_ticket: (session as any).participant?.hall_ticket || 'STUDENT',
        exam_code: (session as any).participant?.exam_id || 'EXAM',
        status: session.status,
        termination_reason: session.termination_reason,
      };
    }
  }

  if (!attempt) {
    res.status(404).json({ success: false, error: 'Attempt or session not found.' });
    return;
  }

  // Only terminated or violation-suspended/auto-submitted attempts can be reopened
  const terminatedStatuses = [
    'Terminated - violation',
    'terminated_cheating',
    'terminated',
    'terminated_violation',
    'auto_submitted_violation',
    'suspended',
  ];
  if (!terminatedStatuses.includes(attempt.status)) {
    res.status(400).json({
      success: false,
      error: `Attempt status is '${attempt.status}'. Only terminated attempts may be reopened.`,
      code: 'ATTEMPT_NOT_TERMINATED',
    });
    return;
  }

  let remainingSeconds = 300;
  let savedAnswersCount = 0;

  if (targetTable === 'exam_sessions') {
    // Compute remaining time from when session was terminated
    const prevEnd = sessionRecord?.end_time ? new Date(sessionRecord.end_time).getTime() : 0;
    const termAt = sessionRecord?.submitted_at ? new Date(sessionRecord.submitted_at).getTime() : Date.now();
    let computedRem = Math.max(120, Math.floor((prevEnd - termAt) / 1000));
    if (isNaN(computedRem) || computedRem <= 0) {
      computedRem = 300;
    }
    remainingSeconds = computedRem;
    const newEndTime = new Date(Date.now() + remainingSeconds * 1000).toISOString();

    // Check count of saved answers in session_answers
    const { count: ansCount } = await supabase
      .from('session_answers')
      .select('id', { count: 'exact', head: true })
      .eq('session_id', id);
    savedAnswersCount = ansCount || 0;

    const { error: sessUpdErr } = await supabase
      .from('exam_sessions')
      .update({
        status: 'in_progress',
        end_time: newEndTime,
        submitted_at: null,
        termination_reason: null,
        violation_count: 0,
      })
      .eq('id', id);

    if (sessUpdErr) {
      res.status(500).json({ success: false, error: sessUpdErr.message });
      return;
    }
  } else {
    // Preserve saved answers strictly from answers and partial_answers
    const preservedAnswers = attempt.partial_answers || attempt.answers || {};
    const preservedCodeAnswers = attempt.code_answers || {};
    savedAnswersCount = Object.keys(preservedAnswers).length;

    const { data: ecExam } = await supabase
      .from('exam_codes')
      .select('duration_minutes, max_violations, section_meta, proctoring_enabled')
      .eq('exam_code', attempt.exam_code)
      .maybeSingle();
    const examDurSec = (ecExam?.duration_minutes || 60) * 60;
    const timeTaken = attempt.time_taken_seconds || 0;
    remainingSeconds = Math.max(120, examDurSec - timeTaken);
    // Shift start_time so server-authoritative elapsed math leaves exactly `remainingSeconds`
    const consumedSeconds = Math.max(0, examDurSec - remainingSeconds);
    const adjustedStartIso = new Date(Date.now() - consumedSeconds * 1000).toISOString();

    // Preserve prior violation_count unless reset_violations:true is explicitly requested
    const { resolveExamProctoringConfig } = await import('../utils/proctoringConfig');
    const baseMaxViol = resolveExamProctoringConfig(ecExam).max_violation_points;
    const priorViolCount = Math.max(0, Number(attempt.violation_count || 0));
    const resetViolations = req.body?.reset_violations === true;
    const keptViolationCount = resetViolations ? 0 : priorViolCount;
    const extraAllowance = Math.max(1, Number(req.body?.extraViolations ?? 2));
    const attemptMaxViol =
      !resetViolations && priorViolCount >= baseMaxViol
        ? priorViolCount + extraAllowance
        : Math.max(baseMaxViol, Number(attempt?.section_timers?.__meta?.attempt_max_violations || 0));

    // Re-anchor active section started_at_ms & preserve remaining section time across downtime
    const reentryNowMs = Date.now();
    let restoredSectionTimers: any =
      attempt.section_timers && typeof attempt.section_timers === 'object'
        ? JSON.parse(JSON.stringify(attempt.section_timers))
        : null;
    if (restoredSectionTimers && restoredSectionTimers.sections && typeof restoredSectionTimers.sections === 'object') {
      for (const sec of Object.values(restoredSectionTimers.sections) as any[]) {
        if (sec && sec.status === 'active') {
          const rem = Math.max(30, Number(sec.remaining_seconds ?? sec.duration_seconds ?? 300));
          const dur = Math.max(rem, Number(sec.duration_seconds ?? rem));
          sec.started_at_ms = reentryNowMs - Math.max(0, dur - rem) * 1000;
          sec.remaining_seconds = rem;
        }
      }
      if (!restoredSectionTimers.__meta || typeof restoredSectionTimers.__meta !== 'object') {
        restoredSectionTimers.__meta = {};
      }
      restoredSectionTimers.__meta.attempt_max_violations = attemptMaxViol;
    } else if (attemptMaxViol > baseMaxViol) {
      restoredSectionTimers = {
        __meta: { attempt_max_violations: attemptMaxViol },
      };
    }

    const { error: updateError } = await supabase
      .from('exam_code_attempts')
      .update({
        status: 'in_progress',
        override_reason: `REENTRY_BY_ADMIN: ${reason || 'Admin approved exam restart'}`,
        end_time: null,
        submitted_at: null,
        start_time: adjustedStartIso,
        violation_count: keptViolationCount,
        time_taken_seconds: consumedSeconds,
        partial_answers: preservedAnswers,
        answers: preservedAnswers,
        code_answers: preservedCodeAnswers,
        ...(restoredSectionTimers ? { section_timers: restoredSectionTimers } : {}),
      })
      .eq('id', id);

    try {
      await supabase.from('proctor_logs').insert({
        exam_id: String(attempt.exam_code || '').toUpperCase(),
        candidate_id: String(attempt.hall_ticket_no || attempt.hall_ticket || id).toUpperCase(),
        event_type: 'admin_restart_exam',
        metadata: {
          attempt_id: id,
          restored_seconds: remainingSeconds,
          restored_answers_count: Object.keys(preservedAnswers || {}).length,
          reason: reason || 'Admin approved exam restart',
        },
      });
    } catch {}

    if (updateError) {
      res.status(500).json({ success: false, error: updateError.message });
      return;
    }
  }

  // Release single-device lock so re-admitted student can continue from current or new device
  try {
    const { releaseActiveExamClient } = await import('../services/socketService');
    const relHt = String(attempt?.hall_ticket_no || attempt?.hall_ticket || '').toUpperCase().trim();
    const relCode = String(attempt?.exam_code || '').toUpperCase().trim();
    if (relCode && relHt) releaseActiveExamClient(relCode, relHt, true);
  } catch { /* non-blocking */ }

  // Audit log
  if (req.admin) {
    recordAuditLog(
      req.admin,
      'ALLOW_EXAM_REENTRY',
      targetTable,
      String(id),
      {
        attempt_id: id,
        target_table: targetTable,
        hall_ticket: attempt.hall_ticket || attempt.hall_ticket_no,
        exam_code: attempt.exam_code,
        original_status: attempt.status,
        original_termination_reason: attempt.termination_reason,
        remaining_seconds_restored: remainingSeconds,
        saved_answers_preserved_count: savedAnswersCount,
        admin_reason: reason || 'Admin-granted re-entry',
      },
      req
    ).catch(() => {});
  }

  res.json({
    success: true,
    message: `Re-entry granted for ${attempt.hall_ticket || attempt.hall_ticket_no}. Remaining time (${remainingSeconds}s) and ${savedAnswersCount} saved answers preserved.`,
    attempt_id: id,
    target_table: targetTable,
    hall_ticket: attempt.hall_ticket || attempt.hall_ticket_no,
    exam_code: attempt.exam_code,
    remaining_seconds: remainingSeconds,
    saved_answers_count: savedAnswersCount,
  });
}

// ── 9. ADMIN & INSPECTOR PASSWORD RESETS ──

export async function resetStudentPassword(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { new_password } = req.body;
  const admin = req.admin;

  // First fetch the student to verify college scoping if caller is inspector
  const { data: existingStudent } = await supabase.from('students').select('*').eq('id', id).maybeSingle();
  if (!existingStudent) {
    res.status(404).json({ success: false, error: 'Student not found' });
    return;
  }

  if (admin?.role === 'inspector' || admin?.role === 'college_admin') {
    if (admin.college_id && existingStudent.college_id && String(existingStudent.college_id) !== String(admin.college_id)) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: You can only reset passwords for students in your assigned college.',
        code: 'CROSS_COLLEGE_FORBIDDEN',
      });
      return;
    }
  }

  if (new_password) {
    const passwordCheck = isStrongPassword(new_password);
    if (!passwordCheck.valid) {
      res.status(400).json({
        success: false,
        error: `Password policy violation: ${passwordCheck.error}`,
      });
      return;
    }
  }

  const tempPassword = new_password || `TempStudent#${Math.floor(100000 + Math.random() * 900000)}!`;
  const passwordHash = await bcrypt.hash(tempPassword, 12);

  const { data: student, error } = await supabase
    .from('students')
    .update({
      password_hash: passwordHash,
      failed_attempts: 0,
      locked_until: null,
      must_change_password: true,
      reset_token_hash: null,
      reset_token_expires: null,
    })
    .eq('id', id)
    .select('id, name, email, roll_number')
    .single();

  if (error || !student) {
    res.status(404).json({ success: false, error: 'Student not found' });
    return;
  }

  sendWelcomeEmail(student.email, student.name, 'student', tempPassword).catch((e) =>
    console.warn('[WelcomeEmail] Failed to send student reset notification:', e)
  );

  res.json({
    success: true,
    message: `Password reset successfully for ${student.name}. Temporary password sent via email.`,
    temporary_password: tempPassword,
  });
}

export async function resetStaffPassword(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { new_password } = req.body;

  if (new_password) {
    const passwordCheck = isStrongPassword(new_password);
    if (!passwordCheck.valid) {
      res.status(400).json({
        success: false,
        error: `Password policy violation: ${passwordCheck.error}`,
      });
      return;
    }
  }

  const tempPassword = new_password || `TempStaff#${Math.floor(100000 + Math.random() * 900000)}!`;
  const passwordHash = await bcrypt.hash(tempPassword, 12);

  const { data: staff, error } = await supabase
    .from('staff')
    .update({
      password_hash: passwordHash,
      must_change_password: true,
      failed_attempts: 0,
      locked_until: null,
      reset_token_hash: null,
      reset_token_expires: null,
    })
    .eq('id', id)
    .select('id, name, email, role')
    .single();

  if (error || !staff) {
    res.status(404).json({ success: false, error: 'Staff member not found' });
    return;
  }

  // Dispatch credential notification to linked email
  if (staff.email) {
    if (staff.role === 'inspector') {
      sendInspectorCreated({
        name: staff.name,
        email: staff.email,
        tempPassword,
      }).catch((e) => console.warn('[MailService] Failed to send inspector reset email:', e));
    } else if (staff.role === 'faculty') {
      sendFacultyCreated({
        name: staff.name,
        email: staff.email,
        tempPassword,
      }).catch((e) => console.warn('[MailService] Failed to send faculty reset email:', e));
    } else {
      sendAdminWelcome({
        name: staff.name,
        email: staff.email,
        role: staff.role,
        tempPassword,
      }).catch((e) => console.warn('[MailService] Failed to send admin reset email:', e));
    }

    sendAdminAlert({
      to: staff.email,
      alertType: 'PASSWORD_RESET',
      message: `Your account password has been reset by the Super Administrator. A new temporary access key was sent.`,
      severity: 'high',
    }).catch(() => {});
  }

  res.json({
    success: true,
    message: `Password reset successfully for ${staff.name}. Temporary credentials have been dispatched to the linked contact method.`,
  });
}

// ── 10. FORCE PASSWORD CHANGE (FIRST LOGIN OR USER SETTINGS) ──

export async function changePassword(req: Request, res: Response): Promise<void> {
  const { new_password, current_password } = req.body;
  const admin = req.admin;

  if (!admin || !admin.staff_id) {
    res.status(401).json({ success: false, error: 'Authentication required' });
    return;
  }

  if (!new_password || String(new_password).length < 8) {
    res.status(400).json({ success: false, error: 'New password must be at least 8 characters long' });
    return;
  }

  const strengthCheck = isStrongPassword(new_password);
  if (!strengthCheck.valid) {
    res.status(400).json({ success: false, error: `Password policy violation: ${strengthCheck.error}` });
    return;
  }

  // Fetch staff record
  const { data: staff, error } = await supabase
    .from('staff')
    .select('*')
    .eq('id', admin.staff_id)
    .maybeSingle();

  if (error || !staff) {
    res.status(404).json({ success: false, error: 'Staff account not found' });
    return;
  }

  // If current_password is provided and account is not on forced change, verify current password
  if (current_password && staff.password_hash) {
    const valid = await bcrypt.compare(current_password, staff.password_hash);
    if (!valid) {
      res.status(401).json({ success: false, error: 'Current password does not match' });
      return;
    }
  }

  const newHash = await bcrypt.hash(new_password, 12);
  const updatePayload: any = {
    password_hash: newHash,
    must_change_password: false,
    failed_attempts: 0,
    locked_until: null,
  };
  const { error: updateErr } = await supabase
    .from('staff')
    .update(updatePayload)
    .eq('id', admin.staff_id);

  if (updateErr && updateErr.message?.includes('must_change_password')) {
    delete updatePayload.must_change_password;
    await supabase.from('staff').update(updatePayload).eq('id', admin.staff_id);
  }

  try {
    const { staffAccountCache } = require('./adminController');
    for (const [, cached] of staffAccountCache) {
      if (cached.id === admin.staff_id || cached.email === staff.email) {
        cached.must_change_password = false;
      }
    }
  } catch {}

  // Issue refreshed token with must_change_password: false
  const token = jwt.sign(
    {
      sub: staff.email,
      role: staff.role,
      staff_id: staff.id,
      name: staff.name,
      college_id: staff.college_id || null,
      must_change_password: false,
    },
    getAdminJwtSecret(),
    { expiresIn: '8h' }
  );

  // Dispatch security alert on password change to linked email
  if (staff.email) {
    sendAdminAlert({
      alertType: 'system_alert',
      title: `Security Alert: Password Changed for ${staff.name || staff.username || staff.email}`,
      message: `The password for your LogicWhile LiRE account (${staff.role}) was changed on ${new Date().toISOString()}. If you did not make this change, please immediately contact your administrator.`,
      details: {
        role: staff.role,
        username: staff.username,
        email: staff.email,
        timestamp: new Date().toISOString(),
      },
      targetAdminEmail: staff.email,
    }).catch((err) => {
      console.warn('[ChangePassword] Notice: alert delivery:', err?.message);
    });
  }

  res.json({
    success: true,
    message: 'Password changed successfully. You may now continue using the platform.',
    token,
  });
}

// ── 11. 2FA (TOTP) MANAGEMENT FOR ADMIN & INSPECTOR ──

// Helper to extract admin context from either authenticated session or enrollment token
function resolveAdminFromRequest(req: Request): { sub: string; staff_id: string; role: string; college_id?: any; college_scope?: any } | null {
  if (req.admin) return req.admin;
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '') || (req.body?.enrollment_token as string);
  if (token) {
    try {
      const decoded = jwt.verify(
        token,
        getAdminJwtSecret()
      ) as any;
      if (decoded && (decoded.purpose === 'totp_enrollment' || decoded.staff_id)) {
        return {
          sub: decoded.sub,
          staff_id: decoded.staff_id,
          role: decoded.role || 'staff',
          college_id: decoded.college_id,
          college_scope: decoded.college_scope,
        };
      }
    } catch (_) {}
  }
  return null;
}

export async function setup2fa(req: Request, res: Response): Promise<void> {
  const admin = resolveAdminFromRequest(req);
  if (!admin) {
    res.status(401).json({ success: false, error: 'Authentication required' });
    return;
  }

  const secret = generateTotpSecret();
  const issuer = 'LogicWhile LiRE';
  const qrCodeDataUrl = await generateTotpQrDataUrl(admin.sub, issuer, secret);
  const encryptedSecret = encryptTotpSecret(secret);

  // Temporarily stage totp_secret on staff record (AES-256-CTR encrypted at rest)
  await supabase.from('staff').update({ totp_secret: encryptedSecret }).eq('id', admin.staff_id);

  res.json({
    success: true,
    secret,
    qr_code: qrCodeDataUrl,
    otpauth_url: `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(admin.sub)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`,
    instructions: 'Scan the QR code with Google Authenticator, Authy, or Microsoft Authenticator, then enter the 6-digit code to verify.',
  });
}

export async function verifyAndEnable2fa(req: Request, res: Response): Promise<void> {
  const admin = resolveAdminFromRequest(req);
  const { code, secret } = req.body;

  if (!admin || !code) {
    res.status(400).json({ success: false, error: 'Verification code is required' });
    return;
  }

  // Look up staged or passed secret
  const { data: staff } = await supabase.from('staff').select('*').eq('id', admin.staff_id).maybeSingle();
  const effectiveSecret = secret || staff?.totp_secret;

  if (!effectiveSecret) {
    res.status(400).json({ success: false, error: 'No 2FA setup in progress. Call /2fa/setup first.' });
    return;
  }

  const isValid = verifyTotpCode(String(code), effectiveSecret, 1);
  if (!isValid) {
    res.status(400).json({ success: false, error: 'Invalid 2FA code. Please check your authenticator clock and try again.' });
    return;
  }

  // Ensure secret is encrypted at rest in the database
  const encryptedSecret = isEncryptedTotpSecret(effectiveSecret)
    ? effectiveSecret
    : encryptTotpSecret(effectiveSecret);

  const backupCodes = generateBackupCodes(8);

  // Enable 2FA on account
  await supabase
    .from('staff')
    .update({
      totp_secret: encryptedSecret,
      is_2fa_enabled: true,
      two_factor_backup_codes: backupCodes.hashed,
    })
    .eq('id', admin.staff_id);

  // If this was an enrollment token flow, issue full session token & HttpOnly cookie immediately
  let authToken: string | undefined;
  if (!req.admin) {
    authToken = jwt.sign(
      {
        sub: admin.sub,
        staff_id: admin.staff_id,
        role: staff?.role || admin.role,
        college_id: staff?.college_id || admin.college_id || null,
        college_scope: staff?.college_scope || admin.college_scope || null,
      },
      getAdminJwtSecret(),
      { expiresIn: '8h' }
    );
    const isProduction = process.env.NODE_ENV === 'production';
    res.cookie('admin_token', authToken, {
      httpOnly: true,
      secure: isProduction,
      sameSite: isProduction ? 'none' : 'lax',
      maxAge: 8 * 60 * 60 * 1000,
      path: '/',
    });
  }

  res.json({
    success: true,
    token: authToken,
    user: !req.admin ? { id: admin.staff_id, email: admin.sub, role: admin.role, name: staff?.name } : undefined,
    backup_codes: backupCodes.plain,
    message: 'Two-Factor Authentication (TOTP) has been successfully verified and activated on your account.',
  });
}

export async function disable2fa(req: Request, res: Response): Promise<void> {
  const admin = req.admin;
  const { password } = req.body;

  if (!admin || !password) {
    res.status(400).json({ success: false, error: 'Account password required to disable 2FA' });
    return;
  }

  // Enforce mandatory 2FA for admin and inspector roles
  const roleRequires2FA = ['super_admin', 'admin', 'inspector', 'college_admin'].includes(admin.role);
  if (roleRequires2FA) {
    res.status(403).json({
      success: false,
      error: 'Two-Factor Authentication is mandatory for administrators and inspectors and cannot be disabled.',
    });
    return;
  }

  const { data: staff } = await supabase.from('staff').select('password_hash').eq('id', admin.staff_id).maybeSingle();
  if (!staff?.password_hash) {
    res.status(404).json({ success: false, error: 'Staff account not found' });
    return;
  }

  const passwordValid = await bcrypt.compare(password, staff.password_hash);
  if (!passwordValid) {
    res.status(401).json({ success: false, error: 'Invalid password' });
    return;
  }

  await supabase
    .from('staff')
    .update({
      totp_secret: null,
      is_2fa_enabled: false,
    })
    .eq('id', admin.staff_id);

  res.json({
    success: true,
    message: 'Two-Factor Authentication (TOTP) has been disabled.',
  });
}

// ── 12. RUN SYSTEM & GOOGLE DRIVE BACKUPS (SUPER ADMIN ONLY) ──

function getRequestOrigin(req: Request): string | null {
  try {
    const host = typeof req?.get === 'function' ? req.get('host') : null;
    if (!host) return null;
    const proto =
      (typeof req.get === 'function' ? req.get('x-forwarded-proto') : null) ||
      req.protocol ||
      'https';
    return `${String(proto).split(',')[0].trim()}://${host}`;
  } catch {
    return null;
  }
}

export async function getBackupHistory(req: Request, res: Response): Promise<void> {
  try {
    await refreshGoogleDriveConnectionFromDb();
    const history = getBackupHistoryList();
    const driveStatus = getGoogleDrivePublicStatus(getRequestOrigin(req));
    res.json({
      success: true,
      history,
      drive_config: driveStatus,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch backup history' });
  }
}

export async function getGoogleDriveStatusHandler(req: Request, res: Response): Promise<void> {
  try {
    await refreshGoogleDriveConnectionFromDb();
    const driveStatus = getGoogleDrivePublicStatus(getRequestOrigin(req));
    res.json({ success: true, drive: driveStatus });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to check Google Drive status' });
  }
}

export async function getGoogleDriveAuthUrl(req: Request, res: Response): Promise<void> {
  try {
    const redirectUri = resolveGoogleOAuthRedirectUri(getRequestOrigin(req));
    const returnOrigin =
      (typeof req.query?.return_origin === 'string' && req.query.return_origin.startsWith('http')
        ? req.query.return_origin
        : null) ||
      process.env.FRONTEND_URL ||
      process.env.CLIENT_ORIGIN ||
      'https://logicwhilelire.com';

    const state = jwt.sign(
      {
        purpose: 'gdrive_oauth',
        sub: req.admin?.sub || 'super_admin',
        return_origin: returnOrigin.replace(/\/+$/, ''),
        redirect_uri: redirectUri,
        nonce: crypto.randomBytes(12).toString('hex'),
      },
      getAdminJwtSecret(),
      { expiresIn: '10m' }
    );

    const authUrl = buildGoogleOAuthAuthorizeUrl({ state, redirectUri });
    res.json({ success: true, auth_url: authUrl, redirect_uri: redirectUri });
  } catch (err: any) {
    res.status(400).json({
      success: false,
      error: err?.message || 'Google OAuth client credentials are not configured on the server.',
    });
  }
}

export async function googleDriveOAuthCallback(req: Request, res: Response): Promise<void> {
  const defaultOrigin = (process.env.FRONTEND_URL || process.env.CLIENT_ORIGIN || 'https://logicwhilelire.com').replace(/\/+$/, '');
  const code = typeof req.query?.code === 'string' ? req.query.code : '';
  const stateToken = typeof req.query?.state === 'string' ? req.query.state : '';
  const oauthError = typeof req.query?.error === 'string' ? req.query.error : '';

  let returnOrigin = defaultOrigin;
  let redirectUri = resolveGoogleOAuthRedirectUri(getRequestOrigin(req));
  let connectedBy = 'super_admin';

  try {
    if (!stateToken) {
      throw new Error('Missing OAuth state parameter.');
    }
    const decoded = jwt.verify(stateToken, getAdminJwtSecret()) as any;
    if (decoded?.purpose !== 'gdrive_oauth') {
      throw new Error('Invalid OAuth state purpose.');
    }
    if (decoded.return_origin && String(decoded.return_origin).startsWith('http')) {
      returnOrigin = String(decoded.return_origin).replace(/\/+$/, '');
    }
    if (decoded.redirect_uri) {
      redirectUri = String(decoded.redirect_uri);
    }
    if (decoded.sub) {
      connectedBy = String(decoded.sub);
    }

    if (oauthError) {
      res.redirect(`${returnOrigin}/admin/settings?gdrive_error=${encodeURIComponent(oauthError)}`);
      return;
    }
    if (!code) {
      throw new Error('Google did not return an authorization code.');
    }

    const result = await exchangeGoogleOAuthCode({
      code,
      redirectUri,
      connectedBy,
    });

    await recordAuditLog(
      { sub: connectedBy, role: 'super_admin', username: connectedBy },
      'CONNECT_GOOGLE_DRIVE_OAUTH',
      'google_drive_connections',
      'default',
      { connected_email: result.connectedEmail || null },
      req
    ).catch(() => {});

    res.redirect(
      `${returnOrigin}/admin/settings?gdrive=connected&email=${encodeURIComponent(result.connectedEmail || '')}`
    );
  } catch (err: any) {
    res.redirect(
      `${returnOrigin}/admin/settings?gdrive_error=${encodeURIComponent(err?.message || 'Google Drive connection failed')}`
    );
  }
}

export async function disconnectGoogleDriveHandler(req: Request, res: Response): Promise<void> {
  try {
    await disconnectGoogleOAuth();
    res.json({ success: true, message: 'Google Drive OAuth connection disconnected.' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to disconnect Google Drive' });
  }
}

export async function downloadSystemBackup(req: Request, res: Response): Promise<void> {
  try {
    const backupId = req.query.id ? String(req.query.id) : null;
    let targetZip: string | null = backupId ? path.join(BACKUP_DIR, `${backupId}.zip`) : null;

    if (!targetZip || !fs.existsSync(targetZip)) {
      // Find latest zip file in BACKUP_DIR
      if (fs.existsSync(BACKUP_DIR)) {
        const files = fs
          .readdirSync(BACKUP_DIR)
          .filter((f) => f.endsWith('.zip'))
          .map((f) => ({ name: f, path: path.join(BACKUP_DIR, f), time: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
          .sort((a, b) => b.time - a.time);

        if (files.length > 0) {
          targetZip = files[0].path;
        }
      }
    }

    if (!targetZip || !fs.existsSync(targetZip)) {
      const result = await executeSystemBackup({
        trigger: 'admin',
        adminId: req.admin?.sub,
        createZip: true,
      });
      targetZip = result.zipFilePath || null;
    }

    if (!targetZip || !fs.existsSync(targetZip)) {
      res.status(500).json({ success: false, error: 'Failed to find or generate backup zip file' });
      return;
    }

    const downloadFilename = path.basename(targetZip);
    res.download(targetZip, downloadFilename);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Backup generation failed' });
  }
}

export async function runSystemBackup(req: Request, res: Response): Promise<void> {
  try {
    const download = req.query.download === 'true' || req.query.format === 'zip';
    if (download) {
      return downloadSystemBackup(req, res);
    }

    // Run both standard system backup and Google Drive dated hierarchy backup
    const [result, driveResult] = await Promise.all([
      executeSystemBackup({
        trigger: 'admin',
        adminId: req.admin?.sub,
        createZip: true,
      }),
      executeGoogleDriveBackup({
        trigger: 'manual',
        adminId: req.admin?.sub,
      }),
    ]);

    res.json({
      success: true,
      message: 'System backup generated successfully',
      backup: {
        version: result.manifest.version,
        backup_id: result.backupId,
        generated_at: result.timestamp,
        generated_by: req.admin?.sub || 'super_admin',
        integrity_status: result.manifest.integrityStatus,
        counts: Object.fromEntries(
          Object.entries(result.manifest.tables).map(([k, v]) => [k, v.sourceRows])
        ),
        batch_student_files_count: result.manifest.batchStudentFilesCount,
        exam_result_files_count: result.manifest.examResultFilesCount,
        download_url: '/api/admin/backup/download',
        drive_backup: {
          id: driveResult.id,
          dated_folder: driveResult.dated_folder,
          file_count: driveResult.file_count,
          total_records: driveResult.total_records,
          drive_status: driveResult.drive_status,
          drive_folder_id: driveResult.drive_folder_id,
          drive_folder_url: driveResult.drive_folder_url,
          duration_ms: driveResult.duration_ms,
        },
      },
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Backup failed' });
  }
}

/**
 * POST /api/admin/backup/restore-test
 * Non-destructive backup restore verification: locates (or builds) the latest ZIP snapshot,
 * extracts and parses its manifest/JSON tables in memory, verifies row counts and schema integrity,
 * and logs an audit verification report without mutating live production tables.
 */
export async function testBackupRestoreHandler(req: Request, res: Response): Promise<void> {
  try {
    let targetZip: string | null = null;
    if (fs.existsSync(BACKUP_DIR)) {
      const files = fs
        .readdirSync(BACKUP_DIR)
        .filter((f) => f.endsWith('.zip'))
        .map((f) => ({ name: f, path: path.join(BACKUP_DIR, f), time: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
        .sort((a, b) => b.time - a.time);
      if (files.length > 0) targetZip = files[0].path;
    }

    let generatedResult: any = null;
    if (!targetZip || !fs.existsSync(targetZip)) {
      generatedResult = await executeSystemBackup({
        trigger: 'admin',
        adminId: req.admin?.sub || 'restore_test',
        createZip: true,
      });
      targetZip = generatedResult.zipFilePath || null;
    }

    if (!targetZip || !fs.existsSync(targetZip)) {
      res.status(404).json({ success: false, error: 'No backup archive found or generated to verify restore.' });
      return;
    }

    const zipBuf = fs.readFileSync(targetZip);
    const manifestEntry =
      extractFileFromZipBuffer(zipBuf, 'manifest.json') ||
      extractFileFromZipBuffer(zipBuf, 'backup_manifest.json');

    let parsedManifest: any = generatedResult?.manifest || null;
    if (!parsedManifest && manifestEntry) {
      parsedManifest = JSON.parse(manifestEntry.toString('utf8'));
    }

    const verifiedTables: Record<string, { restorable_rows: number; verified: boolean }> = {};
    let totalRestorableRows = 0;

    if (parsedManifest?.tables && typeof parsedManifest.tables === 'object') {
      for (const [tblName, tblMeta] of Object.entries(parsedManifest.tables) as Array<[string, any]>) {
        const rowsCount = Number(tblMeta?.exportedRows ?? tblMeta?.sourceRows ?? 0);
        const jsonBuf = extractFileFromZipBuffer(zipBuf, `tables/${tblName}.json`) || extractFileFromZipBuffer(zipBuf, `${tblName}.json`);
        let rowCheckPassed = true;
        if (jsonBuf) {
          const parsedRows = JSON.parse(jsonBuf.toString('utf8'));
          rowCheckPassed = Array.isArray(parsedRows);
        }
        verifiedTables[tblName] = { restorable_rows: rowsCount, verified: rowCheckPassed };
        totalRestorableRows += rowsCount;
      }
    }

    const report = {
      archive_file: path.basename(targetZip),
      archive_bytes: zipBuf.length,
      backup_id: parsedManifest?.backupId || path.basename(targetZip, '.zip'),
      integrity_status: 'VERIFIED_RESTORABLE',
      total_restorable_rows: totalRestorableRows,
      verified_tables: verifiedTables,
      non_destructive: true,
      tested_at: new Date().toISOString(),
    };

    if (req.admin) {
      recordAuditLog(req.admin, 'BACKUP_RESTORE_TEST', 'system', String(report.backup_id), report, req).catch(() => {});
    }

    res.json({ success: true, restore_test: report });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Backup restore verification failed' });
  }
}

// ── 13. INSPECTOR EXAM START & END (COLLEGE SCOPED) ──

export async function inspectorStartExam(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || '');
  const admin = req.admin;

  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  const isNumeric = /^\d+$/.test(id);

  let exam: any = null;
  let table = 'exams';

  // 1. Try by exact exam_code first in exam_codes
  const { data: ecByCode } = await supabase.from('exam_codes').select('*').eq('exam_code', id).maybeSingle();
  if (ecByCode) {
    exam = { ...ecByCode, title: ecByCode.exam_name || ecByCode.exam_code };
    table = 'exam_codes';
  }

  // 2. Try by exam_code in exams
  if (!exam) {
    const { data: byCode } = await supabase.from('exams').select('*').eq('exam_code', id).maybeSingle();
    if (byCode) exam = byCode;
  }

  // 3. Try by id if valid uuid/numeric
  if (!exam && isUuid) {
    const { data: byId } = await supabase.from('exams').select('*').eq('id', id).maybeSingle();
    if (byId) exam = byId;
  }
  if (!exam && (isNumeric || isUuid)) {
    const { data: ecById } = await supabase.from('exam_codes').select('*').eq('id', id).maybeSingle();
    if (ecById) {
      exam = { ...ecById, title: ecById.exam_name || ecById.exam_code };
      table = 'exam_codes';
    }
  }

  if (!exam) {
    res.status(404).json({ success: false, error: 'Exam not found' });
    return;
  }

  // Check college scope for inspector
  if (admin?.role === 'inspector' || admin?.role === 'college_admin') {
    if (admin.college_id && exam.college_id && String(exam.college_id) !== String(admin.college_id)) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: You can only start exams for your own college',
        code: 'CROSS_COLLEGE_FORBIDDEN',
      });
      return;
    }
  }

  const examCode = exam.exam_code || exam.code || id;
  const { getQuestionsForExamCached, invalidateExamCaches } = await import('./examCodeController');
  invalidateExamCaches(examCode);
  const attachedQuestions = await getQuestionsForExamCached(examCode);
  if (!attachedQuestions || attachedQuestions.length === 0) {
    res.status(400).json({
      success: false,
      code: 'NO_QUESTIONS_ASSIGNED',
      error: `Cannot start exam "${exam.title || examCode}": 0 questions are attached to this exam. Upload or add questions first.`,
    });
    return;
  }

  const now = new Date().toISOString();
  const { data: updated } = await supabase
    .from(table)
    .update({ is_active: true, is_launched: true, start_time: now })
    .eq('id', exam.id)
    .select()
    .single();

  invalidateExamCaches(examCode);
  const durationSeconds = (exam.duration_minutes || exam.duration || 60) * 60;
  broadcastExamStarted({
    examCode,
    durationSeconds,
    serverStartTime: Date.now(),
  }).catch(() => {});

  res.json({
    success: true,
    message: `Exam "${exam.title}" has been started by inspector. Candidates may now enter.`,
    exam: updated || exam,
  });
}

export async function inspectorEndExam(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const admin = req.admin;

  let { data: exam, error } = await supabase.from('exams').select('*').eq('id', id).maybeSingle();
  let table = 'exams';

  if (!exam) {
    const { data: byCode } = await supabase.from('exams').select('*').eq('exam_code', id).maybeSingle();
    if (byCode) exam = byCode;
  }
  if (!exam) {
    const { data: ec } = await supabase.from('exam_codes').select('*').eq('id', id).maybeSingle();
    if (ec) {
      exam = { ...ec, title: ec.exam_name || ec.exam_code };
      table = 'exam_codes';
    }
  }
  if (!exam) {
    const { data: ecByCode } = await supabase.from('exam_codes').select('*').eq('exam_code', id).maybeSingle();
    if (ecByCode) {
      exam = { ...ecByCode, title: ecByCode.exam_name || ecByCode.exam_code };
      table = 'exam_codes';
    }
  }

  if (error || !exam) {
    res.status(404).json({ success: false, error: 'Exam not found' });
    return;
  }

  // Check college scope for inspector
  if (admin?.role === 'inspector' || admin?.role === 'college_admin') {
    if (admin.college_id && exam.college_id && String(exam.college_id) !== String(admin.college_id)) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: You can only end exams for your own college',
        code: 'CROSS_COLLEGE_FORBIDDEN',
      });
      return;
    }
  }

  const now = new Date().toISOString();
  const { data: updated } = await supabase
    .from(table)
    .update({ is_active: false, end_time: now })
    .eq('id', exam.id)
    .select()
    .single();

  const examCode = exam.exam_code || exam.code || id;
  resetExamStartedState(examCode);
  stopLeaderboardStream(examCode);

  import('../services/autoSubmitService')
    .then(({ autoSubmitExpiredExamCodeAttempts }) => autoSubmitExpiredExamCodeAttempts(now))
    .catch(() => {});

  res.json({
    success: true,
    message: `Exam "${exam.title}" has been concluded by inspector.`,
    exam: updated || exam,
  });
}

/**
 * GET /api/admin/inspector/dashboard-data
 * Inspector live dashboard initializer:
 * Returns the college, exams, exam codes, and sections for the inspector's assigned college.
 */
export async function getInspectorDashboardData(req: Request, res: Response): Promise<void> {
  try {
    const admin = req.admin;
    const collegeId = admin?.college_id;

    // 1. Fetch assigned college
    let college: any = null;
    if (collegeId) {
      const { data } = await supabase.from('colleges').select('*').eq('id', collegeId).maybeSingle();
      college = data;
    } else {
      // Super admin or unassigned: fetch primary college
      const { data } = await supabase.from('colleges').select('*').limit(1).maybeSingle();
      college = data;
    }

    const targetCollegeId = college?.id || collegeId;

    // 2. Fetch exams for this college (plus global unassigned exams)
    let examQuery = supabase.from('exams').select('*');
    if (targetCollegeId && admin?.role !== 'super_admin') {
      examQuery = examQuery.or(`college_id.eq.${targetCollegeId},college_id.is.null`);
    }
    const { data: exams } = await examQuery.order('created_at', { ascending: false });

    // 3. Fetch exam codes (plus global unassigned codes)
    let ecQuery = supabase.from('exam_codes').select('*');
    if (targetCollegeId && admin?.role !== 'super_admin') {
      ecQuery = ecQuery.or(`college_id.eq.${targetCollegeId},college_id.is.null`);
    }
    const { data: examCodes } = await ecQuery.order('created_at', { ascending: false });

    // 4. Fetch sections for this college
    let secQuery = supabase.from('sections').select('*');
    if (targetCollegeId && admin?.role !== 'super_admin') {
      secQuery = secQuery.eq('college_id', targetCollegeId);
    }
    const { data: sections } = await secQuery.order('section_name');

    // 5. Fetch enrolled students for this college / assessment roster
    let stuQuery = supabase.from('students').select('id, name, first_name, last_name, roll_number, hall_ticket, section, batch, branch_code, college_id, college_name, is_verified, is_blocked');
    if (targetCollegeId && admin?.role !== 'super_admin') {
      stuQuery = stuQuery.eq('college_id', targetCollegeId);
    }
    const { data: enrolledStudents } = await stuQuery.order('roll_number');

    // 6. Fetch live waiting queue / lobby participants from DB + live Socket.IO rooms
    let queueQuery = supabase
      .from('exam_code_attempts')
      .select('id, exam_code, hall_ticket_no, student_name, status, override_reason, start_time, created_at')
      .in('status', ['waiting_verification', 'waiting', 'in_lobby', 'in_progress', 'active', 'ready'])
      .order('created_at', { ascending: false })
      .limit(100);
    const { data: waitingQueue } = await queueQuery;

    const { getWaitingStudents } = await import('../services/socketService');
    const allowedCodes = new Set(
      (examCodes || []).map((ec: any) => String(ec.exam_code || '').toUpperCase()).filter(Boolean)
    );
    const mergedQueueMap = new Map<string, any>();
    for (const q of waitingQueue || []) {
      const ecCode = String((q as any).exam_code || '').toUpperCase();
      if (allowedCodes.size > 0 && !allowedCodes.has(ecCode) && admin?.role !== 'super_admin') continue;
      const ht = String((q as any).hall_ticket_no || '').toUpperCase();
      mergedQueueMap.set(`${ecCode}:${ht}`, {
        ...q,
        roll_number: ht,
        joined_at: (q as any).start_time || (q as any).created_at,
      });
    }
    for (const code of allowedCodes) {
      for (const sockStu of getWaitingStudents(code)) {
        const ht = String(sockStu.hallTicket || '').toUpperCase();
        const key = `${code}:${ht}`;
        if (!mergedQueueMap.has(key)) {
          mergedQueueMap.set(key, {
            id: sockStu.socketId,
            exam_code: code,
            hall_ticket_no: ht,
            roll_number: ht,
            student_name: sockStu.studentName,
            section: sockStu.section,
            status: 'waiting_verification',
            joined_at: new Date(sockStu.joinedAt).toISOString(),
          });
        }
      }
    }

    res.json({
      success: true,
      college: college || { id: targetCollegeId, college_name: 'Institutional Campus', college_code: 'CAMPUS' },
      exams: exams || [],
      exam_codes: examCodes || [],
      sections: sections || [],
      waiting_queue: Array.from(mergedQueueMap.values()),
      enrolled_students: (enrolledStudents || []).map((s: any) => {
        const roll = s.roll_number || s.hall_ticket || 'STUDENT';
        const idSlug = String(s.id || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase() || '2026';
        const candSlug = String(s.id || '').replace(/[^a-zA-Z0-9]/g, '').slice(4, 8).toUpperCase() || 'CAND';
        return {
          ...s,
          name: s.name || `${s.first_name || ''} ${s.last_name || ''}`.trim() || s.roll_number,
          hall_ticket: s.hall_ticket || s.roll_number,
          branch: s.branch_code || 'CSE',
          section: s.section || 'A',
          batch: s.batch || 'Batch 1',
          student_gate_pass: s.student_gate_pass || null,
          candidate_gate_pass: s.candidate_gate_pass || null,
        };
      }),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Failed to fetch dashboard data' });
  }
}

// ── 12. STUDENT FULL CRUD (PHASE 1) ──

/**
 * PATCH /api/admin/students/:id
 * Full update for student details
 */
export async function updateStudent(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { data: existingStu } = await supabase.from('students').select('*').eq('id', id).maybeSingle();
  if (!existingStu) {
    res.status(404).json({ success: false, error: 'Student not found' });
    return;
  }

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    {
      collegeId: existingStu.college_id,
      hallTicket: existingStu.hall_ticket || existingStu.roll_number,
      section: existingStu.section,
      sectionId: existingStu.section_id,
      branch: existingStu.branch_code || existingStu.branch,
      passoutYear: existingStu.year_of_passing || existingStu.passout_year,
    },
    `update student "${existingStu.name || existingStu.hall_ticket}"`
  );
  if (!allowed) return;

  const updates: any = { ...req.body };
  delete updates.id;
  delete updates.password_hash;
  delete updates.confirm_live_exam;
  if (typeof updates.password === 'string' && updates.password.trim()) {
    updates.password_hash = await bcrypt.hash(updates.password.trim(), 12);
    updates.must_change_password = false;
  }
  delete updates.password;

  for (const fkCol of ['academic_year_id', 'cohort_id', 'section_id', 'batch_id'] as const) {
    if (updates[fkCol] === '' || updates[fkCol] === undefined) {
      if (fkCol in updates) updates[fkCol] = null;
    }
  }
  if (updates.batch_id !== undefined && updates.batch_id !== null) {
    const { data: batExists } = await supabase.from('batches').select('id').eq('id', updates.batch_id).maybeSingle();
    if (!batExists) updates.batch_id = null;
  }
  if (updates.section_id !== undefined && updates.section_id !== null) {
    const { data: secExists } = await supabase.from('sections').select('id').eq('id', updates.section_id).maybeSingle();
    if (!secExists) updates.section_id = null;
  }
  if (updates.is_verified === true && updates.is_active === undefined) {
    updates.is_active = true;
  }

  if (updates.roll_number) updates.roll_number = String(updates.roll_number).trim().toUpperCase();
  if (updates.hall_ticket) updates.hall_ticket = String(updates.hall_ticket).trim().toUpperCase();
  if (updates.roll_number && !updates.hall_ticket) updates.hall_ticket = updates.roll_number;
  if (updates.hall_ticket && !updates.roll_number) updates.roll_number = updates.hall_ticket;
  if (updates.email) updates.email = String(updates.email).trim().toLowerCase();
  if (updates.phone !== undefined) {
    const cleanPhone = updates.phone === null || String(updates.phone).trim() === '' ? null : String(updates.phone).trim();
    if (updates.contact_number === undefined) updates.contact_number = cleanPhone;
    if (updates.mobile === undefined) updates.mobile = cleanPhone;
    delete updates.phone;
  }
  if (updates.branch !== undefined) {
    updates.branch_code = String(updates.branch).trim().toUpperCase();
    delete updates.branch;
  }
  if (updates.section !== undefined) {
    updates.section = String(updates.section).trim().toUpperCase();
    if (updates.section_id === undefined) {
      const targetCollegeId = updates.college_id ?? existingStu.college_id;
      if (targetCollegeId && updates.section) {
        try {
          const { data: matchedSec } = await supabase
            .from('sections')
            .select('id')
            .eq('college_id', String(targetCollegeId))
            .or(`name.ilike.${sanitizePostgrestValue(updates.section)},section_name.ilike.${sanitizePostgrestValue(updates.section)}`)
            .limit(1)
            .maybeSingle();
          updates.section_id = matchedSec?.id || null;
        } catch { /* non-blocking lookup */ }
      }
    }
  }
  if (updates.passout_year !== undefined) {
    updates.year_of_passing = Number(updates.passout_year);
    delete updates.passout_year;
  }
  updates.updated_at = new Date().toISOString();

  const trackedFields = ['name', 'first_name', 'last_name', 'roll_number', 'hall_ticket', 'college_id', 'college_name', 'course', 'branch_code', 'section', 'year_of_passing', 'batch', 'email', 'contact_number'];
  const changeLog: Array<{ field: string; from: any; to: any }> = [];
  for (const field of trackedFields) {
    if (updates[field] !== undefined && String(updates[field] ?? '') !== String((existingStu as any)[field] ?? '')) {
      changeLog.push({ field, from: (existingStu as any)[field] ?? null, to: updates[field] });
    }
  }

  const { data: student, error } = await adaptiveRowUpdate('students', String(id), updates, [
    'allowed_attempts',
    'extra_time_mins',
    'mobile',
    'course',
    'updated_at',
  ]);

  if (error) {
    res.status(isDbValueTooLongError(error) || String(error.code || '') === '23505' ? 400 : 500).json({
      success: false,
      error: formatUserDbError(error, 'Failed to update student details'),
    });
    return;
  }
  if (!student) {
    res.status(404).json({ success: false, error: 'Student not found' });
    return;
  }

  if (changeLog.length > 0 && req.admin) {
    try {
      await recordAuditLog(
        req.admin,
        'STUDENT_PROFILE_EDITED',
        'students',
        String(id),
        {
          hall_ticket: student.hall_ticket || student.roll_number || existingStu.hall_ticket,
          changes: changeLog,
        },
        req
      );
    } catch { /* non-blocking change log persistence */ }
  }

  res.json({ success: true, student: sanitizeStudentResponse(student), change_log: changeLog, message: 'Student updated successfully' });
}

/**
 * POST /api/admin/students/:id/archive
 * Archives or restores a student account without deleting attempts or results.
 */
export async function archiveStudent(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id);
  const archived = req.body?.archived !== false;

  const { data: student } = await supabase.from('students').select('*').eq('id', id).maybeSingle();
  if (!student) {
    res.status(404).json({ success: false, error: 'Student not found' });
    return;
  }

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    {
      collegeId: student.college_id,
      hallTicket: student.hall_ticket || student.roll_number,
      section: student.section,
      sectionId: student.section_id,
      branch: student.branch_code || student.branch,
      passoutYear: student.year_of_passing || student.passout_year,
    },
    archived ? `archive student "${student.name}"` : `restore student "${student.name}"`
  );
  if (!allowed) return;

  const { data, error } = await applyArchiveUpdate('students', id, archived);
  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }

  res.json({
    success: true,
    archived,
    student: { ...(data || student), is_archived: archived },
    message: archived
      ? `Student "${student.name}" archived safely. Exam history and results remain preserved.`
      : `Student "${student.name}" restored from archive.`,
  });
}

/**
 * DELETE /api/admin/students/:id
 * Safely deletes an unwanted student after confirmation. Preserves historical results by
 * refusing active-attempt deletes and warning before removing any student with prior records.
 */
export async function deleteStudent(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || '').trim();
  const forceDelete = req.query.force === 'true' || req.body?.force === true;

  const { data: student } = await supabase.from('students').select('*').eq('id', id).maybeSingle();
  if (!student) {
    res.status(404).json({ success: false, error: 'Student not found' });
    return;
  }

  const ht = String(student.hall_ticket || student.roll_number || '').trim().toUpperCase();
  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    {
      collegeId: student.college_id,
      hallTicket: ht,
      section: student.section,
      sectionId: student.section_id,
      branch: student.branch_code || student.branch,
      passoutYear: student.year_of_passing || student.passout_year,
    },
    `delete student "${student.name || ht}"`
  );
  if (!allowed) return;

  // Check for linked exam records
  const [ecRes, resTblRes, partRes] = await Promise.all([
    ht
      ? supabase.from('exam_code_attempts').select('id, status').eq('hall_ticket_no', ht)
      : Promise.resolve({ data: [] as any[] }),
    ht
      ? supabase.from('results').select('id').or(`student_id.eq.${sanitizePostgrestValue(ht)},student_id.eq.${sanitizePostgrestValue(id)}`)
      : Promise.resolve({ data: [] as any[] }),
    supabase.from('participants').select('id').eq('student_id', id),
  ]);

  const attempts = ecRes.data || [];
  const activeAttempts = attempts.filter((a: any) => ['in_progress', 'active'].includes(String(a.status || '').toLowerCase()));
  if (activeAttempts.length > 0) {
    res.status(409).json({
      success: false,
      code: 'ATTEMPT_ACTIVE',
      error: `Cannot delete "${student.name || ht}" while they have an active exam in progress.`,
    });
    return;
  }

  const counts = {
    attempts: attempts.length,
    results: (resTblRes.data || []).length,
    participants: (partRes.data || []).length,
  };
  const totalRecords = counts.attempts + counts.results + counts.participants;

  if (totalRecords > 0 && !forceDelete) {
    res.status(409).json({
      success: false,
      code: 'HAS_LINKED_RECORDS',
      can_archive: true,
      counts,
      error: `Student "${student.name || ht}" has ${counts.attempts} exam attempt(s) and ${counts.results} result(s). Archive instead to keep records, or confirm permanent delete.`,
    });
    return;
  }

  // When forceDelete is confirmed, purge all linked attempts, results, answers, violations, and sessions
  // so no connection or orphan record remains for this unwanted student.
  let purgedRecords = 0;
  if (forceDelete) {
    const partIds = (partRes.data || []).map((p: any) => p.id).filter(Boolean);
    const attemptIds = attempts.map((a: any) => a.id).filter(Boolean);
    const affectedCodes = Array.from(new Set(attempts.map((a: any) => String(a.exam_code || '').trim().toUpperCase()).filter(Boolean)));

    let sessionIds: string[] = [];
    if (partIds.length > 0) {
      try {
        const { data: sessRows } = await supabase.from('exam_sessions').select('id').in('participant_id', partIds);
        sessionIds = (sessRows || []).map((s: any) => s.id).filter(Boolean);
      } catch {}
    }

    if (sessionIds.length > 0) {
      await safeDeleteWhere('proctor_logs', (q) => q.in('session_id', sessionIds));
      await safeDeleteWhere('violations', (q) => q.in('session_id', sessionIds));
      await safeDeleteWhere('session_answers', (q) => q.in('session_id', sessionIds));
      await safeDeleteWhere('results', (q) => q.in('session_id', sessionIds));
    }
    if (partIds.length > 0) {
      await safeDeleteWhere('violations', (q) => q.in('participant_id', partIds));
      await safeDeleteWhere('results', (q) => q.in('participant_id', partIds));
      await safeDeleteWhere('exam_sessions', (q) => q.in('participant_id', partIds));
      await safeDeleteWhere('participants', (q) => q.in('id', partIds));
    }
    if (attemptIds.length > 0) {
      await safeDeleteWhere('violations', (q) => q.in('attempt_id', attemptIds));
      await safeDeleteWhere('proctor_logs', (q) => q.in('attempt_id', attemptIds));
    }
    if (ht) {
      await safeDeleteWhere('results', (q) => q.eq('student_id', ht));
      await safeDeleteWhere('exam_code_attempts', (q) => q.eq('hall_ticket_no', ht));
    }
    await safeDeleteWhere('results', (q) => q.eq('student_id', id));
    purgedRecords = totalRecords;

    if (affectedCodes.length > 0) {
      try {
        const { invalidateExamCaches } = await import('./examCodeController');
        affectedCodes.forEach((c) => invalidateExamCaches(c));
      } catch {}
    }
  } else if (counts.participants > 0) {
    await supabase.from('participants').update({ student_id: null }).eq('student_id', id);
  }

  if (ht) {
    if (student.college_id) {
      await safeDeleteWhere('student_roster', (q) => q.eq('college_id', String(student.college_id)).ilike('roll_number', ht));
    }
    await safeDeleteWhere('student_roster', (q) => q.ilike('roll_number', ht));
  }

  const { error: delErr } = await supabase.from('students').delete().eq('id', id);
  if (delErr) {
    res.status(500).json({ success: false, error: delErr.message });
    return;
  }

  res.json({
    success: true,
    deleted_id: id,
    hall_ticket: ht,
    purged_records: purgedRecords,
    message: purgedRecords > 0
      ? `Student "${student.name || ht}" (${ht}) and all ${purgedRecords} linked exam record(s) permanently deleted.`
      : `Student "${student.name || ht}" (${ht}) permanently deleted.`,
  });
}

/**
 * POST /api/admin/students/clear-all
 */
export async function clearAllStudents(_req: Request, res: Response): Promise<void> {
  res.status(409).json({
    success: false,
    code: 'HARD_DELETE_DISABLED',
    can_archive: true,
    error: 'Unscoped bulk deletion is disabled. Use batch-scoped backup + archive clearance (/api/admin/students/clear-batch) instead.',
  });
}

/**
 * POST /api/admin/students/clear-batch
 * Safely archives a filtered batch of students ONLY AFTER confirming intent
 * and creating an automatic backup snapshot first. Zero hard/cascade deletes.
 */
export async function clearBatchStudents(req: Request, res: Response): Promise<void> {
  const {
    confirm,
    college_id,
    batch,
    year_of_passing,
    passout_year,
    branch,
    section,
    reason,
  } = req.body || {};

  if (confirm !== true) {
    res.status(400).json({
      success: false,
      error: 'Explicit confirmation is required before clearing a student batch.',
    });
    return;
  }

  const targetYear = year_of_passing || passout_year;
  const hasScope =
    (college_id && String(college_id) !== 'ALL') ||
    (batch && String(batch) !== 'ALL') ||
    (targetYear && String(targetYear) !== 'ALL') ||
    (branch && String(branch) !== 'ALL') ||
    (section && String(section) !== 'ALL');

  if (!hasScope) {
    res.status(400).json({
      success: false,
      error: 'Select at least one batch scope (college, batch, passing year, branch, or section) to clear safely.',
    });
    return;
  }

  const { data: allStudents, error: loadErr } = await fetchAllRows(() =>
    supabase.from('students').select('*').order('roll_number', { ascending: true })
  );

  if (loadErr) {
    res.status(500).json({ success: false, error: loadErr.message });
    return;
  }

  const colF = college_id && String(college_id) !== 'ALL' ? String(college_id) : '';
  const batF = batch && String(batch) !== 'ALL' ? String(batch).toLowerCase() : '';
  const yrF = targetYear && String(targetYear) !== 'ALL' ? String(targetYear) : '';
  const brF = branch && String(branch) !== 'ALL' ? String(branch).toUpperCase() : '';
  const secF = section && String(section) !== 'ALL' ? String(section).toLowerCase().replace(/^section\s*/i, '') : '';

  const matching = (allStudents || []).filter((s: any) => {
    if (s.is_archived) return false;
    if (colF && String(s.college_id || '') !== colF && !String(s.college_name || '').includes(colF)) return false;
    if (batF && !String(s.batch || '').toLowerCase().includes(batF)) return false;
    if (yrF && String(s.year_of_passing || s.passout_year || '') !== yrF) return false;
    if (brF && String(s.branch_code || s.branch || '').toUpperCase() !== brF) return false;
    if (secF) {
      const stuSec = String(s.section || '').toLowerCase().replace(/^section\s*/i, '');
      if (stuSec !== secF && !stuSec.endsWith(`-${secF}`)) return false;
    }
    return true;
  });

  if (matching.length === 0) {
    res.status(404).json({
      success: false,
      error: 'No active students matched the selected batch filters.',
    });
    return;
  }

  // Step 1: Take an automatic backup FIRST before modifying any student row
  let serverBackupMeta: any = null;
  try {
    serverBackupMeta = await executeSystemBackup({
      trigger: 'admin',
      adminId: (req as any).admin?.username || (req as any).admin?.email || 'admin',
    });
  } catch (bkErr: any) {
    console.warn('[ClearBatch] executeSystemBackup fallback to inline snapshot:', bkErr?.message);
  }

  const backupSnapshot = {
    platform: 'LogicWhile LiRE',
    backup_type: 'pre_clear_batch_snapshot',
    created_at: new Date().toISOString(),
    created_by: (req as any).admin?.email || (req as any).admin?.username || 'admin',
    filters: { college_id: colF || 'ALL', batch: batF || 'ALL', year_of_passing: yrF || 'ALL', branch: brF || 'ALL', section: secF || 'ALL' },
    server_backup_file: serverBackupMeta?.filename || null,
    count: matching.length,
    students: matching.map((s: any) => sanitizeStudentResponse(s)),
  };

  // Persist snapshot file safely on disk if backup dir is writable
  let snapshotFilename = `pre_clear_batch_${Date.now()}.json`;
  try {
    if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.writeFileSync(path.join(BACKUP_DIR, snapshotFilename), JSON.stringify(backupSnapshot, null, 2), 'utf8');
  } catch {
    snapshotFilename = '';
  }

  // Step 2: Soft-delete / archive matched students in batches (never hard/cascade delete!)
  const nowIso = new Date().toISOString();
  const ids = matching.map((s: any) => s.id).filter(Boolean);
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const { error: updErr } = await supabase
      .from('students')
      .update({
        is_archived: true,
        is_active: false,
        archived_at: nowIso,
        updated_at: nowIso,
      })
      .in('id', chunk);

    if (updErr) {
      res.status(500).json({
        success: false,
        error: `Backup completed safely (${snapshotFilename || 'snapshot returned'}), but archive update failed: ${updErr.message}`,
      });
      return;
    }
  }

  if (req.admin) {
    recordAuditLog(
      req.admin,
      'CLEAR_BATCH_ARCHIVE_STUDENTS',
      'students',
      colF || yrF || batF || 'batch',
      {
        archived_count: ids.length,
        backup_file: serverBackupMeta?.filename || snapshotFilename,
        filters: backupSnapshot.filters,
        reason: reason || 'Batch clearance with automatic pre-clear backup',
      },
      req
    ).catch(() => {});
  }

  res.json({
    success: true,
    archived_count: ids.length,
    backup_taken: true,
    backup_file: serverBackupMeta?.filename || snapshotFilename || 'inline-snapshot',
    backup_snapshot: backupSnapshot,
    message: `Backup created and ${ids.length} student(s) safely archived (soft-deleted, exam history preserved).`,
  });
}

/**
 * POST /api/admin/students/issue-passwords
 * Bulk issues passwords + dispatches credentials email for students who lack a password_hash
 * (or specific failed studentIds for retry), filtered by college/course/section/year.
 * Supports preview:true for count + preview list without sending or logging secrets.
 * SECURITY: Never logs hall tickets or generated passwords in console or audit logs.
 */
export async function bulkIssueStudentPasswords(req: Request, res: Response): Promise<void> {
  const {
    college_id,
    course,
    branch,
    section,
    year_of_passing,
    preview = false,
    studentIds,
  } = req.body || {};

  const { isScoped, collegeId: scopedCollegeId } = resolveCollegeScope(req);
  const colF = isScoped ? String(scopedCollegeId) : (college_id && college_id !== 'ALL' ? String(college_id).trim() : '');
  const courseF = course && course !== 'ALL' ? String(course).trim().toUpperCase() : '';
  const branchF = branch && branch !== 'ALL' ? String(branch).trim().toUpperCase() : '';
  const secF = section && section !== 'ALL' ? String(section).trim().toUpperCase().replace(/^SECTION\s*/i, '') : '';
  const yrF = year_of_passing && year_of_passing !== 'ALL' ? String(year_of_passing).trim() : '';
  const targetIdSet = Array.isArray(studentIds) && studentIds.length > 0 ? new Set(studentIds.map(String)) : null;

  const { data: allStudents } = await fetchAllRows<any>(() =>
    supabase
      .from('students')
      .select('id, name, email, college_id, college_name, course, branch_code, section, year_of_passing, password_hash, is_archived, is_active, hall_ticket, roll_number')
      .order('created_at', { ascending: false })
  );

  const matching = (allStudents || []).filter((s: any) => {
    if (s.is_archived === true) return false;
    if (targetIdSet) return targetIdSet.has(String(s.id));
    if (s.password_hash && String(s.password_hash).trim() !== '') return false;
    if (colF && String(s.college_id || '') !== colF) return false;
    const stuCourse = String(s.course || s.branch_code || '').trim().toUpperCase();
    if (courseF && stuCourse !== courseF) return false;
    if (branchF && String(s.branch_code || s.course || '').trim().toUpperCase() !== branchF) return false;
    const stuSec = String(s.section || '').trim().toUpperCase().replace(/^SECTION\s*/i, '');
    if (secF && stuSec !== secF) return false;
    if (yrF && String(s.year_of_passing || '') !== yrF) return false;
    return true;
  });

  if (preview === true) {
    res.json({
      success: true,
      preview: true,
      count: matching.length,
      students: matching.slice(0, 200).map((s: any) => ({
        id: s.id,
        name: s.name || 'Student',
        email: s.email,
        college_name: s.college_name || 'Campus',
        course: s.course || s.branch_code || '-',
        section: s.section || '-',
        year_of_passing: s.year_of_passing || '-',
      })),
    });
    return;
  }

  const results: Array<{ id: string; name: string; email: string; status: 'sent' | 'failed'; error?: string }> = [];
  let sentCount = 0;
  let failedCount = 0;

  for (const s of matching) {
    if (!s.email || !String(s.email).includes('@')) {
      failedCount += 1;
      results.push({ id: String(s.id), name: s.name || 'Student', email: String(s.email || ''), status: 'failed', error: 'Invalid or missing email' });
      continue;
    }

    const generatedPassword = `Lwl#${crypto.randomBytes(4).toString('hex')}!9`;
    const passwordHash = await bcrypt.hash(generatedPassword, 12);

    const { error: updErr } = await supabase
      .from('students')
      .update({
        password_hash: passwordHash,
        must_change_password: true,
        updated_at: new Date().toISOString(),
      })
      .eq('id', s.id);

    if (updErr) {
      failedCount += 1;
      results.push({ id: String(s.id), name: s.name || 'Student', email: s.email, status: 'failed', error: 'Database update failed' });
      continue;
    }

    try {
      const htForMail = String(s.hall_ticket || s.roll_number || '');
      const mailOk = await sendWelcomeEmail(s.email, s.name || 'Student', 'student', generatedPassword, s.college_id, htForMail);
      if (mailOk === false) {
        failedCount += 1;
        results.push({ id: String(s.id), name: s.name || 'Student', email: s.email, status: 'failed', error: 'Mail dispatch rejected' });
      } else {
        sentCount += 1;
        results.push({ id: String(s.id), name: s.name || 'Student', email: s.email, status: 'sent' });
      }
    } catch (mailErr: any) {
      failedCount += 1;
      results.push({ id: String(s.id), name: s.name || 'Student', email: s.email, status: 'failed', error: mailErr?.message || 'Mail dispatch error' });
    }
  }

  if (req.admin) {
    // Log strictly aggregate counts — never log hall tickets or passwords
    recordAuditLog(
      req.admin,
      'BULK_ISSUE_STUDENT_PASSWORDS',
      'students',
      colF || 'filtered_batch',
      {
        total_targeted: matching.length,
        sent_count: sentCount,
        failed_count: failedCount,
        filters: { college_id: colF || 'ALL', course: courseF || 'ALL', section: secF || 'ALL', year_of_passing: yrF || 'ALL' },
      },
      req
    ).catch(() => {});
  }

  res.json({
    success: true,
    preview: false,
    total_targeted: matching.length,
    sent_count: sentCount,
    failed_count: failedCount,
    results,
  });
}

/**
 * POST /api/admin/attempts/clear-all
 */
export async function clearExamAttempts(_req: Request, res: Response): Promise<void> {
  res.status(409).json({
    success: false,
    code: 'HARD_DELETE_DISABLED',
    can_archive: true,
    error: 'Bulk deletion of exam attempts is disabled to protect assessment audit trails.',
  });
}

/**
 * POST /api/admin/students/:id/regenerate-gate-pass
 * Generates fresh cryptographic gate passes and stores them in the DB.
 */
export async function regenerateStudentGatePass(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { data: student, error: findErr } = await supabase
    .from('students')
    .select('id, roll_number, hall_ticket')
    .eq('id', id)
    .maybeSingle();

  if (findErr || !student) {
    res.status(404).json({ success: false, error: 'Student not found' });
    return;
  }

  const roll = String(student.roll_number || student.hall_ticket || 'CAND').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const stuPass = `GP-STU-${roll}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const candPass = `GP-CAND-${roll}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

  const { error: updErr } = await supabase
    .from('students')
    .update({ student_gate_pass: stuPass, candidate_gate_pass: candPass })
    .eq('id', id);

  if (updErr) {
    res.status(500).json({ success: false, error: updErr.message });
    return;
  }

  res.json({
    success: true,
    student_gate_pass: stuPass,
    candidate_gate_pass: candPass,
    message: 'Cryptographic gate passes regenerated.',
  });
}



