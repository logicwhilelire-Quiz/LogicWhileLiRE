import { Request, Response } from 'express';
import { supabase } from '../db/supabase';
import { isUuid } from './questionNormalize';

export interface LiveExamScope {
  collegeId?: string | number | null;
  academicYearId?: string | number | null;
  cohortId?: string | number | null;
  branch?: string | null;
  passoutYear?: string | number | null;
  section?: string | null;
  sectionId?: string | number | null;
  examId?: string | null;
  examCode?: string | null;
  hallTicket?: string | null;
  questionId?: string | null;
}

export interface LiveExamImpactItem {
  exam_code: string;
  title: string;
  active_attempts: number;
  reason: string;
}

function normToken(val: unknown): string {
  return String(val || '')
    .trim()
    .toUpperCase()
    .replace(/^SECTION\s+/i, '');
}

const ACTIVE_ATTEMPT_STATUSES = new Set([
  'in_progress',
  'started',
  'writing',
  'waiting',
  'waiting_lobby',
  'lobby',
  'approved',
  'released',
]);

function isExamWindowLive(ec: any, nowMs: number): boolean {
  if (!ec || ec.is_archived === true) return false;
  if (!ec.is_active) return false;
  const startMs = ec.start_time ? new Date(ec.start_time).getTime() : NaN;
  const endMs = ec.end_time ? new Date(ec.end_time).getTime() : NaN;
  if (Number.isFinite(endMs) && nowMs > endMs) {
    return false;
  }
  if (ec.is_launched === true) return true;
  if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
    return nowMs >= startMs && nowMs <= endMs;
  }
  return Boolean(ec.is_active);
}

/**
 * Finds all currently live exams that would be impacted by editing or archiving
 * the given entity scope.
 */
export async function findAffectedLiveExams(scope: LiveExamScope): Promise<LiveExamImpactItem[]> {
  const nowMs = Date.now();
  const [ecRes, exRes, attRes] = await Promise.all([
    supabase
      .from('exam_codes')
      .select('id, exam_code, exam_name, college_id, branch, passout_year, section_id, section_ids, is_active, is_launched, is_archived, start_time, end_time'),
    supabase
      .from('exams')
      .select('id, exam_code, title, college_id, branch, passout_year, section_id, is_active, is_launched, is_archived, start_time, end_time'),
    supabase
      .from('exam_code_attempts')
      .select('id, exam_code, hall_ticket_no, status'),
  ]);

  const examCodes = (ecRes.data || []) as any[];
  const exams = (exRes.data || []) as any[];
  const attempts = (attRes.data || []) as any[];

  const activeAttemptsByCode = new Map<string, number>();
  const studentActiveCodes = new Set<string>();
  const targetHt = normToken(scope.hallTicket);

  for (const att of attempts) {
    const status = String(att.status || '').toLowerCase();
    if (!ACTIVE_ATTEMPT_STATUSES.has(status)) continue;
    const code = String(att.exam_code || '').toUpperCase();
    if (!code) continue;
    activeAttemptsByCode.set(code, (activeAttemptsByCode.get(code) || 0) + 1);
    if (targetHt && normToken(att.hall_ticket_no) === targetHt) {
      studentActiveCodes.add(code);
    }
  }

  // Merge exam_codes & exams metadata keyed by exam_code
  const byCode = new Map<string, any>();
  for (const ec of examCodes) {
    const code = String(ec.exam_code || '').toUpperCase();
    if (!code) continue;
    byCode.set(code, { ...ec, title: ec.exam_name || ec.title || code });
  }
  for (const ex of exams) {
    const code = String(ex.exam_code || ex.id || '').toUpperCase();
    if (!code) continue;
    const prev = byCode.get(code) || {};
    byCode.set(code, {
      ...prev,
      ...ex,
      exam_code: ex.exam_code || prev.exam_code || code,
      title: prev.title || ex.title || code,
      is_launched: Boolean(prev.is_launched || ex.is_launched),
      is_active: Boolean(prev.is_active ?? ex.is_active),
      is_archived: Boolean(prev.is_archived || ex.is_archived),
    });
  }

  let resolvedQuestionCode = scope.examCode ? String(scope.examCode).toUpperCase() : null;
  if (!resolvedQuestionCode && scope.questionId && isUuid(scope.questionId)) {
    const { data: qEc } = await supabase
      .from('questions_ec')
      .select('exam_code')
      .eq('id', scope.questionId)
      .maybeSingle();
    if (qEc?.exam_code) {
      resolvedQuestionCode = String(qEc.exam_code).toUpperCase();
    } else {
      const { data: qBank } = await supabase
        .from('questions')
        .select('exam_id')
        .eq('id', scope.questionId)
        .maybeSingle();
      if (qBank?.exam_id) {
        const matchEx = exams.find((ex) => String(ex.id) === String(qBank.exam_id));
        if (matchEx) {
          resolvedQuestionCode = String(matchEx.exam_code || matchEx.id).toUpperCase();
        }
      }
    }
  }

  let resolvedSectionName = scope.section || null;
  if (!resolvedSectionName && scope.sectionId) {
    const { data: secRow } = await supabase
      .from('sections')
      .select('name, section_name')
      .eq('id', String(scope.sectionId))
      .maybeSingle();
    if (secRow) {
      resolvedSectionName = secRow.name || secRow.section_name || null;
    }
  }

  let resolvedExamCode = resolvedQuestionCode;
  if (!resolvedExamCode && scope.examId) {
    const match = exams.find((ex) => String(ex.id) === String(scope.examId)) ||
      examCodes.find((ec) => String(ec.id) === String(scope.examId));
    resolvedExamCode = match?.exam_code ? String(match.exam_code).toUpperCase() : String(scope.examId).toUpperCase();
  }

  const results: LiveExamImpactItem[] = [];
  for (const [code, meta] of byCode.entries()) {
    const activeCount = activeAttemptsByCode.get(code) || 0;
    const live = !meta.is_archived && (isExamWindowLive(meta, nowMs) || activeCount > 0);
    if (!live) continue;

    let matches = false;
    let reason = 'Exam is currently live';

    if (resolvedExamCode) {
      if (code === resolvedExamCode || String(meta.id) === String(scope.examId || '')) {
        matches = true;
        reason = activeCount > 0 ? `${activeCount} active candidate attempt(s)` : 'Exam is launched/live';
      }
    } else if (scope.hallTicket && studentActiveCodes.has(code)) {
      matches = true;
      reason = 'Candidate currently has an active/lobby attempt in this live exam';
    } else if (scope.sectionId || resolvedSectionName) {
      const targetSecId = scope.sectionId ? String(scope.sectionId) : '';
      const targetSecName = normToken(resolvedSectionName);
      const ecSecs: string[] = [
        ...(Array.isArray(meta.section_ids) ? meta.section_ids : []),
        ...(meta.section_id ? [meta.section_id] : []),
      ].map(String);
      const colOk = !scope.collegeId || !meta.college_id || String(meta.college_id) === String(scope.collegeId);
      const branchOk = !scope.branch || !meta.branch || normToken(meta.branch) === normToken(scope.branch);
      const yopOk = !scope.passoutYear || !meta.passout_year || String(meta.passout_year) === String(scope.passoutYear);
      const secMatch = ecSecs.some((s) => {
        if (targetSecId && s === targetSecId) return true;
        if (!targetSecName) return false;
        const ns = normToken(s);
        if (ns === targetSecName) return true;
        const stripBranch = (tok: string) => (tok.includes('-') ? tok.split('-').pop() || tok : tok);
        return stripBranch(ns) === stripBranch(targetSecName);
      });
      if (colOk && branchOk && yopOk && (secMatch || ecSecs.length === 0)) {
        matches = true;
        reason = scope.hallTicket
          ? 'Student is eligible for this currently live exam'
          : 'Targets this section while exam is live';
      }
    } else if (scope.branch || scope.passoutYear) {
      const colOk = !scope.collegeId || !meta.college_id || String(meta.college_id) === String(scope.collegeId);
      const branchOk = !scope.branch || !meta.branch || normToken(meta.branch) === normToken(scope.branch);
      const yopOk = !scope.passoutYear || !meta.passout_year || String(meta.passout_year) === String(scope.passoutYear);
      if (colOk && branchOk && yopOk) {
        matches = true;
        reason = 'Targets this department/cohort while exam is live';
      }
    } else if (scope.hallTicket || scope.collegeId || scope.academicYearId || scope.cohortId) {
      if (!scope.collegeId || String(meta.college_id || '') === String(scope.collegeId)) {
        matches = true;
        reason = activeCount > 0 ? `${activeCount} active candidate attempt(s) in college` : 'Live exam running for this college';
      }
    }

    if (matches) {
      results.push({
        exam_code: code,
        title: meta.title || code,
        active_attempts: activeCount,
        reason,
      });
    }
  }

  return results;
}

/**
 * Enforces explicit admin confirmation (`confirm_live_exam === true`) when modifying
 * any entity that impacts at least one live exam.
 * Returns true if safe to proceed, or writes a 409 response and returns false.
 */
export async function enforceLiveExamConfirmation(
  req: Request,
  res: Response,
  scope: LiveExamScope,
  actionLabel = 'modify this record'
): Promise<boolean> {
  if (req.body?.confirm_live_exam === true || req.query?.confirm_live_exam === 'true') {
    return true;
  }
  try {
    const affected = await findAffectedLiveExams(scope);
    if (affected.length === 0) return true;
    const summary = affected.map((e) => `${e.exam_code} (${e.title})`).join(', ');
    res.status(409).json({
      success: false,
      code: 'LIVE_EXAM_CONFIRMATION_REQUIRED',
      requires_confirmation: true,
      affected_live_exams: affected,
      error: `Confirmation required: Attempting to ${actionLabel} affects live exam(s): ${summary}. Confirm to proceed.`,
    });
    return false;
  } catch (err) {
    console.warn('[LiveExamGuard] Non-fatal lookup warning:', err);
    return true;
  }
}

/**
 * GET /api/admin/live-exam-impact
 * Allows the Admin UI to preview whether an entity currently impacts any live exam.
 */
export async function getLiveExamImpactHandler(req: Request, res: Response): Promise<void> {
  try {
    const q = req.query as Record<string, string | undefined>;
    const affected = await findAffectedLiveExams({
      collegeId: q.college_id,
      academicYearId: q.academic_year_id,
      cohortId: q.cohort_id,
      branch: q.branch,
      passoutYear: q.passout_year,
      section: q.section,
      sectionId: q.section_id,
      examId: q.exam_id,
      examCode: q.exam_code,
      hallTicket: q.hall_ticket,
      questionId: q.question_id,
    });
    res.json({
      success: true,
      affects_live_exam: affected.length > 0,
      affected_live_exams: affected,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to check live exam impact' });
  }
}
