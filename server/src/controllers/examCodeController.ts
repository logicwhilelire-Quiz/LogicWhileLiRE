import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import QRCode from 'qrcode';
import * as XLSX from 'xlsx';
import crypto from 'crypto';
import { supabase } from '../db/supabase';
import { sanitizePostgrestValue } from '../utils/sanitizeFilter';
import { isStudentEligibleForExam, explainStudentIneligibility, deriveStudyYear, hydrateStudentTargeting } from '../utils/academicYear';
import { getPrimaryClientOrigin } from '../utils/url';
import { verifyOptionalAdmin, isMobileExamRequest } from '../utils/requestAuth';
import { recordAuditLog } from '../middleware/auditLog';
import { getCache, setCache, invalidateCache } from '../services/cacheService';
import {
  normalizeDifficulty,
  normalizeQuestionType,
  extractQuestionOptions,
  normalizeCorrectAnswer,
  resolveQuestionExpectedMasterKey,
  normalizeSpreadsheetHeader,
  readSpreadsheetRowsWithRowNumbers,
  detectZeroBasedAnswerSheet,
  detectAnswerKeyMode,
  detectAmbiguousNumericAnswer,
  resolveMcqAnswerKey,
  repairShiftedOptionEColumns,
  normalizeTestCases,
  resolveImportExamCode,
  findQuestionsMissingDiagrams,
  formatDbError,
  preserveFormattedText,
  isDbColumnMissingError,
  extractMissingDbColumn,
  isDbValueTooLongError,
  isUuid,
  parseOptionalNumber,
  parseOptionalDateString,
} from '../utils/questionNormalize';
import { buildExamSectionSummary } from '../utils/examSections';
import { extractXlsxImagesByRow } from '../utils/xlsxImageExtractor';
import {
  shuffleQuestionsWithinSections,
  shuffleOptionsWithPinning,
  syncServerSectionTimers,
  resolveQuestionSectionName,
  stripSectionTimersForClient,
  sanitizeAttemptForStudentClient,
  filterQuestionsForActiveSection,
} from '../utils/sectionShuffleAndTimers';
import { enforceLiveExamConfirmation } from '../utils/liveExamGuard';
import {
  resolveExamProctoringConfig,
  mergeProctoringConfigIntoSectionMeta,
} from '../utils/proctoringConfig';
import { finalizeAndScoreExamCodeAttempt } from '../services/autoSubmitService';
import { parseDocxQuestions } from '../utils/docxQuestionParser';
import { parsePdfQuestions } from '../utils/pdfQuestionParser';
import {
  registerAiEssayEvaluator,
  runAiEvaluationHook,
  enqueueEssayEvaluationJob,
  getEssayEvaluationQueueStats,
  normalizeEssayRating,
  ESSAY_RATING_LEVELS,
  type AiEssayEvaluationInput,
  type AiEssayEvaluationOutput,
} from '../services/essayEvaluationHook';
import {
  broadcastViolationToMonitor,
  broadcastStudentReleased,
  broadcastStudentRejected,
  broadcastStudentBlocked,
  broadcastAttemptReset,
  getExamStartedState,
  checkConcurrentDeviceConflict,
  evictPriorAttemptSockets,
  touchActiveExamClient,
  releaseActiveExamClient,
  setAttemptCameraBlocked,
  isAttemptCameraBlocked,
  clearAttemptCameraState,
} from '../services/socketService';

function getRequestDeviceMeta(req: Request): { deviceId?: string; tabId?: string; providedToken?: string } {
  const rawDev = req.body?.device_id || req.body?.deviceId || req.body?.deviceFingerprint || req.query?.device_id || req.query?.deviceId || req.headers['x-device-id'];
  const rawTab = req.body?.tab_id || req.body?.tabId || req.query?.tab_id || req.query?.tabId || req.headers['x-tab-id'];
  const rawTok = req.body?.session_token || req.body?.sessionToken || req.query?.session_token || req.query?.sessionToken;
  return {
    deviceId: rawDev ? String(rawDev).trim().slice(0, 128) : undefined,
    tabId: rawTab ? String(rawTab).trim().slice(0, 128) : undefined,
    providedToken: rawTok ? String(rawTok).trim().slice(0, 256) : undefined,
  };
}

// ─────────────────────────────────────────────
// SESSION TOKEN UTILITIES  (1a: concurrent-session block)
// ─────────────────────────────────────────────

/**
 * Generate a cryptographically random session token (16 bytes → 32 hex chars).
 * Stored per-attempt; a second verifyExamEntry with same hall_ticket+exam_code
 * overwrites this token, evicting any already-open browser session.
 */
export function generateSessionToken(): string {
  return crypto.randomBytes(16).toString('hex');
}

/**
 * Verify that the provided session_token matches the stored token for this attempt.
 * Returns { valid, evicted, terminated } to let the caller decide the response.
 */
export async function verifyAttemptToken(
  attemptId: string,
  examCode: string,
  providedToken: string | undefined,
  hallTicket?: string
): Promise<{ valid: boolean; evicted: boolean; terminated: boolean; attempt: any | null }> {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(attemptId);
  let query = supabase.from('exam_code_attempts').select('*').eq('exam_code', examCode.toUpperCase());
  if (isUuid) {
    query = query.eq('id', attemptId);
  } else if (hallTicket) {
    query = query.eq('hall_ticket_no', hallTicket.toUpperCase().trim());
  } else {
    query = query.eq('id', attemptId);
  }

  const { data: attempt } = await query.order('created_at', { ascending: false }).limit(1).maybeSingle();

  if (!attempt) {
    if (hallTicket) {
      try {
        const { data: newAtt } = await supabase
          .from('exam_code_attempts')
          .insert({
            hall_ticket_no: hallTicket.toUpperCase().trim(),
            exam_code: examCode.toUpperCase(),
            student_name: hallTicket.toUpperCase().trim(),
            status: 'in_progress',
            override_reason: 'status:released',
            start_time: new Date().toISOString(),
            session_token: providedToken || generateSessionToken(),
          })
          .select('*')
          .maybeSingle();
        if (newAtt) return { valid: true, evicted: false, terminated: false, attempt: newAtt };
      } catch (attCreateErr: any) {
        console.error('[VerifyAttemptToken] Failed to initialize attempt row:', attCreateErr?.message || attCreateErr);
      }
    }
    return { valid: false, evicted: false, terminated: false, attempt: null };
  }

  if (['terminated', 'Terminated - violation', 'terminated_cheating', 'terminated_violation', 'suspended', 'auto_submitted_violation', 'completed', 'submitted'].includes(attempt.status)) {
    return { valid: false, evicted: false, terminated: true, attempt };
  }
  // If no stored token yet (legacy row) or no provided token, accept and migrate
  if (!attempt.session_token || !providedToken) return { valid: true, evicted: false, terminated: false, attempt };

  let match = false;
  if (providedToken && typeof providedToken === 'string') {
    const bufA = Buffer.from(String(attempt.session_token));
    const bufB = Buffer.from(String(providedToken));
    if (bufA.length === bufB.length) {
      match = crypto.timingSafeEqual(bufA, bufB);
    }
  }

  if (!match) return { valid: false, evicted: true, terminated: false, attempt };
  return { valid: true, evicted: false, terminated: false, attempt };
}

// ─────────────────────────────────────────────
// HIGH-VELOCITY IN-MEMORY CACHES (Sub-millisecond 300+ Student Scaling)
// ─────────────────────────────────────────────
const examMetadataCache = new Map<string, { timestamp: number; exam: any }>();
const EXAM_METADATA_CACHE_TTL_MS = 20000; // 20s TTL
const examMetadataInFlight = new Map<string, Promise<any>>();

const rawQuestionsCache = new Map<string, { timestamp: number; questions: any[] }>();
const RAW_QUESTIONS_CACHE_TTL_MS = 30000; // 30s TTL
const rawQuestionsInFlight = new Map<string, Promise<any[]>>();

const inFlightSubmissions = new Map<string, Promise<any>>();
const inFlightEntryLocks = new Map<string, Promise<void>>();
const studentEligibilityCache = new Map<string, { timestamp: number; eligible: boolean }>();
const ELIGIBILITY_CACHE_TTL_MS = 30000; // 30s TTL per candidate/exam pair

/**
 * Single-flight cached lookup for exam_codes by code (supports 5/S & 0/O tolerance).
 * Prevents 300 simultaneous exam launches from firing 300 duplicate DB reads.
 */
export async function getExamByCodeCached(rawCode: string): Promise<any | null> {
  const ec = String(rawCode || '').toUpperCase().trim();
  if (!ec) return null;

  const cached = examMetadataCache.get(ec);
  if (cached && Date.now() - cached.timestamp < EXAM_METADATA_CACHE_TTL_MS) {
    return cached.exam;
  }

  const existingPromise = examMetadataInFlight.get(ec);
  if (existingPromise) return existingPromise;

  const loader = (async () => {
    try {
      let { data: exam } = await supabase
        .from('exam_codes')
        .select('*')
        .eq('exam_code', ec)
        .maybeSingle();

      if (!exam) {
        const altCodes = [
          ec.replace(/5/g, 'S'),
          ec.replace(/S/g, '5'),
          ec.replace(/0/g, 'O'),
          ec.replace(/O/g, '0'),
        ].filter((c) => c !== ec);

        for (const alt of altCodes) {
          const { data: altExam } = await supabase
            .from('exam_codes')
            .select('*')
            .eq('exam_code', alt)
            .maybeSingle();
          if (altExam) {
            exam = altExam;
            break;
          }
        }
      }

      if (exam) {
        examMetadataCache.set(ec, { timestamp: Date.now(), exam });
        if (exam.exam_code && String(exam.exam_code).toUpperCase() !== ec) {
          examMetadataCache.set(String(exam.exam_code).toUpperCase(), { timestamp: Date.now(), exam });
        }
      }
      return exam || null;
    } finally {
      examMetadataInFlight.delete(ec);
    }
  })();

  examMetadataInFlight.set(ec, loader);
  return loader;
}

/**
 * Single-flight cached lookup for full questions_ec manifest of an exam_code.
 * Callers strip sensitive fields (correct_answer, hidden test_cases) before sending to candidates.
 */
export async function getQuestionsForExamCached(examCode: string): Promise<any[]> {
  const effectiveCode = String(examCode || '').toUpperCase().trim();
  if (!effectiveCode) return [];

  const cached = rawQuestionsCache.get(effectiveCode);
  if (cached && Date.now() - cached.timestamp < RAW_QUESTIONS_CACHE_TTL_MS) {
    return cached.questions;
  }

  const existingPromise = rawQuestionsInFlight.get(effectiveCode);
  if (existingPromise) return existingPromise;

  const loader = (async () => {
    try {
      const { data, error } = await supabase
        .from('questions_ec')
        .select('*')
        .ilike('exam_code', effectiveCode)
        .order('display_order', { ascending: true, nullsFirst: false })
        .order('created_at');

      if (error) {
        throw new Error(error.message);
      }
      let list = [...(data || [])];

      // Only fall back to shared `questions` table when `questions_ec` has 0 rows,
      // so replaced or deleted questions in `questions` can never resurrect alongside `questions_ec`.
      if (list.length === 0) {
        const { data: bankByCode } = await supabase
          .from('questions')
          .select('*')
          .ilike('exam_code', effectiveCode)
          .order('display_order', { ascending: true, nullsFirst: false });

        if (Array.isArray(bankByCode) && bankByCode.length > 0) {
          list = bankByCode;
        } else {
          const { data: matchedExam } = await supabase
            .from('exams')
            .select('id')
            .ilike('exam_code', effectiveCode)
            .maybeSingle();
          if (matchedExam?.id) {
            const { data: bankByExamId } = await supabase
              .from('questions')
              .select('*')
              .eq('exam_id', matchedExam.id);
            if (Array.isArray(bankByExamId) && bankByExamId.length > 0) {
              list = bankByExamId;
            }
          }
        }
      }

      // Deduplicate by id and normalized question text, and hydrate option_a..d from JSONB `options`
      const deduped: any[] = [];
      const seenIds = new Set<string>();
      const seenTexts = new Set<string>();
      for (const q of list) {
        const qTags: string[] = Array.isArray(q.tags) ? q.tags : [];
        if (q.is_archived === true || qTags.includes('status:archived')) continue;
        const qid = String(q.id || '').trim();
        const { dbType } = normalizeQuestionType(q.question_type || q.type || 'mcq');
        const extracted = extractQuestionOptions(q, dbType);
        const optA = q.option_a ?? (extracted.option_a || null);
        const optB = q.option_b ?? (extracted.option_b || null);
        const optC = q.option_c ?? (extracted.option_c || null);
        const optD = q.option_d ?? (extracted.option_d || null);
        const qNorm = String(q.question || q.question_text || '').toLowerCase().replace(/\s+/g, ' ').trim();
        const optSig = [optA, optB, optC, optD].map((o) => String(o || '').toLowerCase().trim()).join('|');
        const dedupKey = qNorm ? `${qNorm}||${optSig}` : '';
        if ((qid && seenIds.has(qid)) || (dedupKey && seenTexts.has(dedupKey))) continue;
        if (qid) seenIds.add(qid);
        if (dedupKey) seenTexts.add(dedupKey);

        deduped.push({
          ...q,
          option_a: optA,
          option_b: optB,
          option_c: optC,
          option_d: optD,
        });
      }
      list = deduped;

      if (list.length > 0) {
        rawQuestionsCache.set(effectiveCode, { timestamp: Date.now(), questions: list });
      }
      return list;
    } finally {
      rawQuestionsInFlight.delete(effectiveCode);
    }
  })();

  rawQuestionsInFlight.set(effectiveCode, loader);
  return loader;
}

export function invalidateExamCaches(examCode: string) {
  const ec = String(examCode).trim().toUpperCase();
  examMetadataCache.delete(ec);
  rawQuestionsCache.delete(ec);
  leaderboardCache.delete(ec);
  for (const key of studentEligibilityCache.keys()) {
    if (key.startsWith(`${ec}::`)) {
      studentEligibilityCache.delete(key);
    }
  }
}

// ─────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────

/**
 * Generates a unique exam code: GR-{COLLEGE_CODE}-{6CHAR} (LOGICWHILELIRE)
 * e.g. GR-VRSEC-8X9P2Q
 * Note: The platform continuously accepts both new GR- and legacy LW- codes.
 */
export function generateExamCode(collegeCode?: string): string {
  const code = (collegeCode || 'VRSEC').trim().toUpperCase();
  const random = Math.random().toString(36).substring(2, 8).toUpperCase();
  return `GR-${code}-${random}`;
}

/**
 * Validates exam code format. Explicitly supports both new GR- and legacy LW- codes.
 */
export function isValidExamCodeFormat(code: string): boolean {
  if (!code || typeof code !== 'string') return false;
  return /^(LWL|LIRE|GR|LW)-[A-Z0-9]+-[A-Z0-9]+$/i.test(code.trim()) || /^[A-Z0-9_-]{3,32}$/i.test(code.trim());
}

/**
 * Deterministically shuffles an array using a string seed.
 * Consistent across reloads for the same student session, but unique per candidate.
 */
export function deterministicShuffle<T>(arr: T[], seedStr: string): T[] {
  const copy = [...arr];
  let seed = 0;
  for (let i = 0; i < seedStr.length; i++) {
    seed = ((seed << 5) - seed + seedStr.charCodeAt(i)) | 0;
  }
  for (let i = copy.length - 1; i > 0; i--) {
    seed = (seed * 9301 + 49297) % 233280;
    const j = Math.floor((Math.abs(seed) / 233280) * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Generates an opaque deterministic Option ID for a specific student + exam + question + master option key ('A'|'B'|'C'|'D').
 * Deterministic across refresh/reconnect for the same student, never leaks master key or array position.
 */
export function makeOptionId(
  examCode: string,
  candidateKey: string,
  questionId: string,
  masterKey: string
): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('[FATAL] JWT_SECRET is required to derive deterministic Option IDs');
    }
    // Non-production mock/test-only fallback derived dynamically in-memory per process
    return `opt_${crypto
      .createHmac('sha256', `test-only-${process.pid}`)
      .update(`${String(examCode || '').toUpperCase()}:${String(candidateKey || '').toUpperCase()}:${questionId}:${String(masterKey || 'A').toUpperCase()}`)
      .digest('hex')
      .slice(0, 12)}`;
  }
  const normExam = String(examCode || '').trim().toUpperCase();
  const normCand = String(candidateKey || 'GUEST').trim().toUpperCase();
  const normKey = String(masterKey || 'A').trim().toUpperCase();
  const digest = crypto
    .createHmac('sha256', secret)
    .update(`${normExam}:${normCand}:${questionId}:${normKey}`)
    .digest('hex')
    .slice(0, 12);
  return `opt_${digest}`;
}

/**
 * Resolves a student's submitted MCQ answer to its master key ('A'|'B'|'C'|'D')
 * strictly by Option ID (never by shuffled or unshuffled numeric position).
 */
export function resolveMasterLetterForStudentAnswer(
  q: any,
  rawAnswer: unknown,
  examCode: string,
  candidateKey: string,
  persistedOptionOrder?: Record<string, string>
): string {
  if (rawAnswer === undefined || rawAnswer === null) return '';

  const extracted =
    typeof rawAnswer === 'object' && rawAnswer !== null
      ? (rawAnswer as any).option_id ?? (rawAnswer as any).optionId ?? (rawAnswer as any).id ?? ''
      : rawAnswer;

  if (typeof extracted === 'number') {
    return '';
  }

  const trimmed = String(extracted).trim();
  if (!trimmed || /^[0-3]$/.test(trimmed)) {
    return '';
  }

  if (persistedOptionOrder && persistedOptionOrder[trimmed]) {
    return String(persistedOptionOrder[trimmed]).trim().toUpperCase();
  }

  const origOpts = [
    { key: 'A', text: q.option_a },
    { key: 'B', text: q.option_b },
    { key: 'C', text: q.option_c },
    { key: 'D', text: q.option_d },
  ].filter((o) => o.text !== undefined && o.text !== null && String(o.text).trim().length > 0);

  const trimmedLower = trimmed.toLowerCase();
  for (const o of origOpts) {
    if (makeOptionId(examCode, candidateKey, String(q.id), o.key).toLowerCase() === trimmedLower) {
      return o.key;
    }
  }

  if (trimmedLower.startsWith('opt_')) {
    return '';
  }

  const matchedByText = origOpts.find(
    (o) => String(o.text).trim().toLowerCase() === trimmed.toLowerCase()
  );
  if (matchedByText) {
    return matchedByText.key;
  }

  if (/^[A-D]$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }

  return '';
}

export interface RecomputedAttemptEvaluation {
  score: number;
  maxScore: number;
  correctCount: number;
  wrongCount: number;
  unansweredCount: number;
  mcqMaxScore: number;
  codingQuestions: Array<{ id: string; title: string; marks: number; submitted: boolean }>;
  topicBreakdown: Record<string, { correct: number; wrong: number; score: number; maxScore: number; penalty: number }>;
  savedAnswerCount: number;
}

/**
 * Legacy attempts stored opaque `opt_*` answer tokens without `option_orders`
 * or `section_timers.__meta.option_orders`. Because their original option shuffle
 * cannot be reconstructed reliably, read paths MUST preserve stored score and
 * correct/wrong counts instead of recomputing.
 */
export function hasResolvableOptionOrdersForReadRecompute(attempt: any): boolean {
  if (!attempt || typeof attempt !== 'object') return false;
  const topOrders =
    attempt.option_orders && typeof attempt.option_orders === 'object'
      ? Object.keys(attempt.option_orders).length
      : 0;
  const metaOrders =
    attempt.section_timers?.__meta?.option_orders &&
    typeof attempt.section_timers.__meta.option_orders === 'object'
      ? Object.keys(attempt.section_timers.__meta.option_orders).length
      : 0;
  if (topOrders > 0 || metaOrders > 0) return true;

  const combined: Record<string, any> = {
    ...(attempt.partial_answers && typeof attempt.partial_answers === 'object' ? attempt.partial_answers : {}),
    ...(attempt.answers && typeof attempt.answers === 'object' ? attempt.answers : {}),
  };
  const values = Object.values(combined);
  if (values.length === 0) return false;

  const hasOpaqueOptToken = values.some((v) => {
    const raw =
      typeof v === 'object' && v !== null
        ? (v as any).option_id ?? (v as any).optionId ?? (v as any).id ?? ''
        : v;
    return String(raw || '').trim().toLowerCase().startsWith('opt_');
  });
  return !hasOpaqueOptToken;
}

/**
 * Computes authoritative score, correct/wrong/unanswered counts and topic breakdown
 * from saved MCQ/coding/essay answers and persisted Option ID mappings.
 */
export async function recomputeAttemptCountsFromSavedAnswers(
  attempt: any,
  questionsInput?: any[],
  overrideAnswers?: Record<string, any>,
  overrideCodeAnswers?: Record<string, any>
): Promise<RecomputedAttemptEvaluation> {
  const effectiveCode = String(attempt?.exam_code || '').toUpperCase().trim();
  const questions =
    Array.isArray(questionsInput) && questionsInput.length > 0
      ? questionsInput
      : effectiveCode
        ? await getQuestionsForExamCached(effectiveCode).catch(() => [])
        : [];

  const finalAnswers: Record<string, any> = {
    ...((attempt?.partial_answers && typeof attempt.partial_answers === 'object' ? attempt.partial_answers : {}) as Record<string, any>),
    ...((attempt?.answers && typeof attempt.answers === 'object' ? attempt.answers : {}) as Record<string, any>),
    ...(overrideAnswers && typeof overrideAnswers === 'object' ? overrideAnswers : {}),
  };

  const finalCodeAnswers: Record<string, any> = {
    ...((attempt?.code_answers && typeof attempt.code_answers === 'object' ? attempt.code_answers : {}) as Record<string, any>),
    ...(overrideCodeAnswers && typeof overrideCodeAnswers === 'object' ? overrideCodeAnswers : {}),
  };

  const canonicalCandidate = String(
    attempt?.hall_ticket_no || attempt?.hall_ticket || attempt?.id || 'student'
  ).toUpperCase().trim();

  const persistedOptionOrders: Record<string, Record<string, string>> =
    (attempt?.option_orders && typeof attempt.option_orders === 'object' && Object.keys(attempt.option_orders).length > 0
      ? attempt.option_orders
      : null) ||
    (attempt?.section_timers?.__meta?.option_orders && typeof attempt.section_timers.__meta.option_orders === 'object'
      ? attempt.section_timers.__meta.option_orders
      : {});

  let totalScore = 0;
  let maxScore = 0;
  let correctCount = 0;
  let wrongCount = 0;
  let unansweredCount = 0;
  let mcqMaxScore = 0;
  const codingQuestions: Array<{ id: string; title: string; marks: number; submitted: boolean }> = [];
  const topicBreakdown: Record<string, any> = {};
  const sectionBreakdown: Record<string, { correct: number; wrong: number; unanswered: number; score: number; maxScore: number; penalty: number; total: number }> = {};

  for (const q of questions || []) {
    const qTypeNorm = String(q.question_type || q.type || '').toLowerCase();
    const isEssayQ = qTypeNorm === 'essay' || qTypeNorm === 'writing' || qTypeNorm === 'subjective' || qTypeNorm === 'descriptive';
    const isCodingQ =
      !isEssayQ &&
      (qTypeNorm === 'code' ||
        qTypeNorm === 'coding' ||
        (!q.option_a &&
          !q.option_b &&
          (String(q.topic || '').toLowerCase().includes('algorithm') || String(q.topic || '').toLowerCase().includes('code'))));

    const qMarks = isEssayQ ? 0 : Number(q.marks || 1);
    maxScore += qMarks;
    const topic = q.topic || 'General';
    const secName = String((q as any).section || (q as any).module_name || topic || 'General').trim() || 'General';
    if (!topicBreakdown[topic]) {
      topicBreakdown[topic] = { correct: 0, wrong: 0, score: 0, maxScore: 0, penalty: 0 };
    }
    if (!sectionBreakdown[secName]) {
      sectionBreakdown[secName] = { correct: 0, wrong: 0, unanswered: 0, score: 0, maxScore: 0, penalty: 0, total: 0 };
    }
    topicBreakdown[topic].maxScore += qMarks;
    sectionBreakdown[secName].maxScore += qMarks;
    sectionBreakdown[secName].total += 1;

    if (isCodingQ || isEssayQ) {
      const codeAns = finalCodeAnswers[q.id] !== undefined ? finalCodeAnswers[q.id] : finalAnswers[q.id];
      const isSubmitted = typeof codeAns === 'string' && codeAns.trim().length > 0;
      if (!isSubmitted) sectionBreakdown[secName].unanswered++;
      codingQuestions.push({
        id: q.id,
        title: q.question || q.question_text || (isEssayQ ? 'Essay Writing' : 'Coding Challenge'),
        marks: qMarks,
        submitted: isSubmitted,
      });
      continue;
    }

    mcqMaxScore += qMarks;
    const studentAnswer = finalAnswers[q.id] ?? finalAnswers[String(q.id)];
    if (studentAnswer !== undefined && studentAnswer !== null && String(studentAnswer).trim() !== '') {
      const studentMasterLetter = resolveMasterLetterForStudentAnswer(
        q,
        studentAnswer,
        effectiveCode,
        canonicalCandidate,
        persistedOptionOrders[String(q.id)]
      );

      const expectedLetter = resolveQuestionExpectedMasterKey(q);
      const penalty = Number(q.penalty ?? q.negative_marks ?? 0);

      if (studentMasterLetter && studentMasterLetter === expectedLetter) {
        totalScore += qMarks;
        correctCount++;
        topicBreakdown[topic].correct++;
        topicBreakdown[topic].score += qMarks;
        sectionBreakdown[secName].correct++;
        sectionBreakdown[secName].score += qMarks;
      } else {
        wrongCount++;
        const pen = penalty > 0 ? penalty : 0;
        totalScore -= pen;
        topicBreakdown[topic].wrong++;
        topicBreakdown[topic].score -= pen;
        topicBreakdown[topic].penalty += pen;
        sectionBreakdown[secName].wrong++;
        sectionBreakdown[secName].score -= pen;
        sectionBreakdown[secName].penalty += pen;
      }
    } else {
      unansweredCount++;
      sectionBreakdown[secName].unanswered++;
    }
  }

  totalScore = Math.max(0, Math.round(totalScore * 100) / 100);
  for (const topic of Object.keys(topicBreakdown)) {
    topicBreakdown[topic].score = Math.max(0, Math.round(topicBreakdown[topic].score * 100) / 100);
    topicBreakdown[topic].penalty = Math.round((topicBreakdown[topic].penalty || 0) * 100) / 100;
  }
  for (const sec of Object.keys(sectionBreakdown)) {
    sectionBreakdown[sec].score = Math.max(0, Math.round(sectionBreakdown[sec].score * 100) / 100);
    sectionBreakdown[sec].penalty = Math.round((sectionBreakdown[sec].penalty || 0) * 100) / 100;
  }
  topicBreakdown.__section_breakdown = sectionBreakdown;

  return {
    score: totalScore,
    maxScore,
    correctCount,
    wrongCount,
    unansweredCount,
    mcqMaxScore,
    codingQuestions,
    topicBreakdown,
    savedAnswerCount: Object.keys(finalAnswers).length,
  };
}

// ─────────────────────────────────────────────
// COLLEGES
// ─────────────────────────────────────────────

/**
 * GET /api/colleges
 * Public – returns active colleges for dropdown.
 * When ?registration=true is supplied, filters only colleges enabled for student registration.
 */
export async function listColleges(req: Request, res: Response): Promise<void> {
  if (req.query?.breakdown === 'true') {
    return getCollegesBreakdown(req, res);
  }

  const regOnly = req.query?.registration === 'true';
  const scopeRole = req.admin?.role || 'public';
  const scopeCollege = req.admin?.college_id || req.admin?.staff_id || 'all';
  const cacheKey = `colleges_list:${scopeRole}:${scopeCollege}:${regOnly ? 'reg' : 'all'}`;
  const cached = getCache<any>(cacheKey);
  if (cached) {
    if (!req.admin) {
      res.set('Cache-Control', 'public, max-age=15, stale-while-revalidate=30');
    }
    res.set('X-Cache', 'HIT');
    res.json(cached);
    return;
  }

  let query = supabase
    .from('colleges')
    .select('id, college_name, college_code, city, state, is_active, registration_enabled')
    .order('college_name');

  if (req.admin?.role === 'faculty') {
    const callerStaffId = req.admin.staff_id || (req.admin as any).id;
    let facultyCollegeId = req.admin.college_id;
    if (!facultyCollegeId && callerStaffId) {
      const { data: staffRec } = await supabase
        .from('staff')
        .select('college_id')
        .eq('id', callerStaffId)
        .maybeSingle();
      if (staffRec?.college_id) facultyCollegeId = staffRec.college_id;
    }
    if (facultyCollegeId) {
      query = (query as any).eq('id', facultyCollegeId);
    }
  } else if (req.admin && (req.admin.role === 'inspector' || req.admin.role === 'college_admin') && req.admin.college_id) {
    query = (query as any).eq('id', req.admin.college_id);
  }

  if (req.query?.registration === 'true') {
    query = (query as any).eq('is_active', true).eq('registration_enabled', true);
  }

  const { data, error } = await query;

  if (error) { res.status(500).json({ success: false, error: error.message }); return; }

  // Ensure default registration_enabled is true if null/undefined; hide archived colleges from public/dropdown lists
  const colleges = (data || [])
    .filter((c: any) => !c.is_archived)
    .map((c: any) => ({
      ...c,
      registration_enabled: c.registration_enabled !== false,
    }));

  // Extra guard if query was registration=true
  const result = regOnly
    ? colleges.filter((c: any) => c.registration_enabled && c.is_active)
    : colleges;

  const payload = { success: true, colleges: result };
  setCache(cacheKey, payload, 20);
  if (!req.admin) {
    res.set('Cache-Control', 'public, max-age=15, stale-while-revalidate=30');
  }
  res.set('X-Cache', 'MISS');
  res.json(payload);
}

/**
 * GET /api/admin/colleges/breakdown
 * Authoritative admin breakdown:
 * For each college:
 * - Branches: name, code, batch_count, batches[], section_count, sections[], passout_years[], student_count, live_active_count
 * - Total branches, batches, sections, passout years
 * - Total registered students & live status summary
 * - Full candidate roster with registration details & real-time activity status
 */
export async function getCollegesBreakdown(req: Request, res: Response): Promise<void> {
  try {
    const cacheKey = `colleges_breakdown:${req.admin?.role || 'public'}:${req.admin?.college_id || 'all'}`;
    const cached = getCache<any>(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    // 1. Fetch colleges
    let collegeQuery = supabase
      .from('colleges')
      .select('*')
      .order('college_name');

    if (req.admin?.role === 'faculty') {
      const callerStaffId = req.admin.staff_id || (req.admin as any).id;
      let facultyCollegeId = req.admin.college_id;
      if (!facultyCollegeId && callerStaffId) {
        const { data: staffRec } = await supabase.from('staff').select('college_id').eq('id', callerStaffId).maybeSingle();
        if (staffRec?.college_id) facultyCollegeId = staffRec.college_id;
      }
      if (facultyCollegeId) {
        collegeQuery = (collegeQuery as any).eq('id', facultyCollegeId);
      }
    } else if (req.admin && (req.admin.role === 'inspector' || req.admin.role === 'college_admin') && req.admin.college_id) {
      collegeQuery = (collegeQuery as any).eq('id', req.admin.college_id);
    }

    const { data: colleges, error: colErr } = await collegeQuery;
    if (colErr) {
      res.status(500).json({ success: false, error: colErr.message });
      return;
    }

    if (!colleges || colleges.length === 0) {
      const emptyPayload = {
        success: true,
        colleges: [],
        total_colleges: 0,
        overall_summary: {
          total_students: 0,
          live_in_exam: 0,
          pending_clearance: 0,
          cleared_ready: 0,
          total_branches: 0,
        },
      };
      setCache(cacheKey, emptyPayload, 10);
      res.json(emptyPayload);
      return;
    }

    // 2. Fetch cohorts, sections, batches, students (safe columns only), attempts (without heavy answers JSON), sessions, and exam counts
    const [cohortsRes, sectionsRes, batchesRes, studentsRes, attemptsRes, sessionsRes, examCodesRes, legacyExamsRes] = await Promise.all([
      supabase.from('cohorts').select('*'),
      supabase.from('sections').select('*'),
      supabase.from('batches').select('*'),
      supabase.from('students').select('id, name, email, roll_number, hall_ticket, college_id, branch, branch_code, section, section_id, batch, passout_year, year_of_passing, is_verified, is_blocked, created_at').order('created_at', { ascending: false }),
      supabase.from('exam_code_attempts').select('id, hall_ticket_no, exam_code, status, score, max_score, violation_count, created_at, updated_at'),
      supabase.from('exam_sessions').select('id, participant_id, status, violation_count, started_at, submitted_at, participants(hall_ticket, name)'),
      supabase.from('exam_codes').select('id, college_id'),
      supabase.from('exams').select('id, college_id'),
    ]);

    const allCohorts = cohortsRes.data || [];
    const allSections = sectionsRes.data || [];
    const allBatches = batchesRes.data || [];
    const allStudents = studentsRes.data || [];
    const allAttempts = attemptsRes.data || [];
    const allSessions = sessionsRes.data || [];
    const allExamCodes = examCodesRes.data || [];
    const allLegacyExams = legacyExamsRes.data || [];

    // Map attempts by hall ticket (normalized uppercase)
    const attemptsByRoll: Record<string, any> = {};
    for (const att of allAttempts) {
      const ht = String(att.hall_ticket_no || '').toUpperCase().trim();
      if (!ht) continue;
      const existing = attemptsByRoll[ht];
      if (!existing || (existing.status !== 'in_progress' && att.status === 'in_progress')) {
        attemptsByRoll[ht] = att;
      }
    }

    for (const sess of allSessions) {
      const p = (sess as any).participants;
      const ht = String(p?.hall_ticket || '').toUpperCase().trim();
      if (!ht) continue;
      if (!attemptsByRoll[ht] || (attemptsByRoll[ht].status !== 'in_progress' && sess.status === 'in_progress')) {
        attemptsByRoll[ht] = {
          id: sess.id,
          hall_ticket_no: ht,
          exam_code: 'EXAM-PORTAL',
          status: sess.status,
          score: 0,
          max_score: 10,
          violation_count: sess.violation_count || 0,
          answers: {},
          created_at: sess.started_at,
          updated_at: sess.submitted_at
        };
      }
    }

    // Build per-college breakdown
    const enrichedColleges = (colleges || []).map((col: any) => {
      const colIdStr = String(col.id);
      const colName = String(col.college_name || '');
      const colCode = String(col.college_code || '');

      // Filter students for this college (by id, code or name match)
      const collegeStudents = allStudents.filter((s: any) => {
        const sid = String(s.college_id || '');
        const sname = String(s.college_name || '');
        return sid === colIdStr ||
          (sname && colName && sname.toLowerCase() === colName.toLowerCase()) ||
          (sname && colCode && sname.toUpperCase().includes(colCode.toUpperCase()));
      });

      // Filter cohorts/sections/batches
      const collegeCohorts = allCohorts.filter((c: any) => !c.college_id || String(c.college_id) === colIdStr);
      const collegeSections = allSections.filter((s: any) => !s.college_id || String(s.college_id) === colIdStr);
      const collegeBatches = allBatches.filter((b: any) => !b.college_id || String(b.college_id) === colIdStr);

      // Aggregate branches
      const branchMap: Record<string, {
        branch_code: string;
        branch_name: string;
        batches: Set<string>;
        sections: Set<string>;
        passout_years: Set<number>;
        students: any[];
        live_active_count: number;
      }> = {};

      // Seed standard branches if college has none yet
      const standardBranches = ['CSE', 'CSM', 'IT', 'ECE', 'AIML'];
      for (const sb of standardBranches) {
        branchMap[sb] = {
          branch_code: sb,
          branch_name: sb === 'CSE' ? 'Computer Science & Engineering' : sb === 'CSM' ? 'CSE (AI & ML)' : sb === 'IT' ? 'Information Technology' : sb === 'ECE' ? 'Electronics & Communication' : 'AI & Data Science',
          batches: new Set(['Batch 1', 'Batch 2']),
          sections: new Set(['A', 'B']),
          passout_years: new Set([2026, 2027, 2028]),
          students: [],
          live_active_count: 0
        };
      }

      // Seed from cohorts
      for (const ch of collegeCohorts) {
        const code = (ch.branch || ch.name || 'CSE').toUpperCase().trim();
        if (!branchMap[code]) {
          branchMap[code] = {
            branch_code: code,
            branch_name: ch.name || code,
            batches: new Set(),
            sections: new Set(),
            passout_years: new Set(),
            students: [],
            live_active_count: 0
          };
        }
        if (ch.year_of_passing || ch.yop) branchMap[code].passout_years.add(Number(ch.year_of_passing || ch.yop));
      }

      // Seed from sections
      for (const sec of collegeSections) {
        const secName = (sec.name || sec.section_name || 'A').toUpperCase().trim();
        let bCode = 'CSE';
        if (secName.includes('-')) {
          bCode = secName.split('-')[0].trim();
        }
        if (!branchMap[bCode]) {
          branchMap[bCode] = {
            branch_code: bCode,
            branch_name: bCode,
            batches: new Set(),
            sections: new Set(),
            passout_years: new Set(),
            students: [],
            live_active_count: 0
          };
        }
        branchMap[bCode].sections.add(secName);
      }

      // Seed from batches
      for (const bat of collegeBatches) {
        const bName = (bat.name || bat.batch_name || 'Batch 1').trim();
        for (const bKey of Object.keys(branchMap)) {
          branchMap[bKey].batches.add(bName);
        }
      }

      // Aggregate students into branches & enrich with live status
      let inExamCount = 0;
      let inLobbyCount = 0;
      let clearedCount = 0;
      let pendingCount = 0;
      let completedCount = 0;
      let blockedCount = 0;

      const studentRoster = collegeStudents.map((s: any) => {
        const ht = String(s.roll_number || s.hall_ticket || '').toUpperCase().trim();
        const bCode = (s.branch_code || s.branch || 'CSE').toUpperCase().trim();
        const sec = (s.section || 'A').toUpperCase().trim();
        const yop = Number(s.year_of_passing || s.passout_year) || 2028;
        const batchName = s.batch || `Batch ${yop}`;

        if (!branchMap[bCode]) {
          branchMap[bCode] = {
            branch_code: bCode,
            branch_name: bCode,
            batches: new Set(),
            sections: new Set(),
            passout_years: new Set(),
            students: [],
            live_active_count: 0
          };
        }
        branchMap[bCode].batches.add(batchName);
        branchMap[bCode].sections.add(sec);
        branchMap[bCode].passout_years.add(yop);

        // Derive Live Status
        const attempt = attemptsByRoll[ht];
        let liveStatus: {
          state: 'in_exam' | 'in_lobby' | 'cleared' | 'pending' | 'completed' | 'blocked';
          label: string;
          exam_code?: string;
          current_question?: number;
          score?: number;
          max_score?: number;
          violations?: number;
          started_at?: string;
          submitted_at?: string;
        };

        if (s.is_blocked) {
          liveStatus = { state: 'blocked', label: '🛑 Blocked by Admin' };
          blockedCount++;
        } else if (attempt && attempt.status === 'in_progress') {
          const qCount = attempt.answers ? Object.keys(attempt.answers).length : 0;
          liveStatus = {
            state: 'in_exam',
            label: `🟢 In Exam: ${attempt.exam_code} (Q${qCount + 1})`,
            exam_code: attempt.exam_code,
            current_question: qCount + 1,
            score: attempt.score || 0,
            max_score: attempt.max_score || 10,
            violations: attempt.violation_count || 0,
            started_at: attempt.created_at || attempt.start_time
          };
          inExamCount++;
          branchMap[bCode].live_active_count++;
        } else if (attempt && (attempt.status === 'completed' || attempt.status === 'submitted')) {
          liveStatus = {
            state: 'completed',
            label: `🏁 Submitted: ${attempt.score || 0}/${attempt.max_score || 10}`,
            exam_code: attempt.exam_code,
            score: attempt.score || 0,
            max_score: attempt.max_score || 10,
            violations: attempt.violation_count || 0,
            submitted_at: attempt.updated_at || attempt.end_time
          };
          completedCount++;
        } else if (s.is_verified) {
          liveStatus = { state: 'cleared', label: '✓ Cleared & Ready' };
          clearedCount++;
        } else {
          liveStatus = { state: 'pending', label: '⏳ Pending Admin Clearance' };
          pendingCount++;
        }

        const enrichedStudent = {
          id: String(s.id),
          name: s.name || `${s.first_name || ''} ${s.last_name || ''}`.trim() || 'Candidate',
          first_name: s.first_name || '',
          last_name: s.last_name || '',
          roll_number: ht,
          hall_ticket: ht,
          email: s.email || '',
          contact_number: s.contact_number || s.mobile || '',
          college_id: col.id,
          college_name: col.college_name,
          branch: bCode,
          branch_code: bCode,
          section: sec,
          batch: batchName,
          passout_year: yop,
          year_of_passing: yop,
          student_gate_pass: s.student_gate_pass || null,
          candidate_gate_pass: s.candidate_gate_pass || null,
          is_verified: Boolean(s.is_verified),
          is_blocked: Boolean(s.is_blocked),
          block_reason: s.block_reason || null,
          created_at: s.created_at,
          live_status: liveStatus
        };

        branchMap[bCode].students.push(enrichedStudent);
        return enrichedStudent;
      });

      // Format branches list
      const branchList = Object.values(branchMap).map((b) => ({
        branch_code: b.branch_code,
        branch_name: b.branch_name,
        batch_count: b.batches.size || 1,
        batches: Array.from(b.batches).sort(),
        section_count: b.sections.size || 1,
        sections: Array.from(b.sections).sort(),
        passout_years: Array.from(b.passout_years).sort((x, y) => x - y),
        student_count: b.students.length,
        live_active_count: b.live_active_count
      }));

      const allCollegeBatches = Array.from(
        new Set(branchList.flatMap((b) => b.batches))
      ).sort();

      const allCollegeSections = Array.from(
        new Set(branchList.flatMap((b) => b.sections))
      ).sort();

      const allPassoutYears = Array.from(
        new Set(branchList.flatMap((b) => b.passout_years))
      ).sort((x, y) => x - y);

      const linkedExamCodesCount = allExamCodes.filter((ec: any) => String(ec.college_id) === String(col.id)).length;
      const linkedLegacyExamsCount = allLegacyExams.filter((ex: any) => String(ex.college_id) === String(col.id)).length;

      return {
        ...col,
        is_archived: Boolean(col.is_archived),
        archived_at: col.archived_at || null,
        registration_enabled: col.registration_enabled !== false,
        linked_exams: linkedExamCodesCount + linkedLegacyExamsCount,
        total_branches: branchList.length,
        branches: branchList,
        total_batches: allCollegeBatches.length || 1,
        batches: allCollegeBatches,
        total_sections: allCollegeSections.length || 1,
        sections: allCollegeSections,
        passout_years: allPassoutYears.length > 0 ? allPassoutYears : [2026, 2027, 2028, 2029, 2030],
        total_students: studentRoster.length,
        live_status_summary: {
          in_exam: inExamCount,
          in_lobby: inLobbyCount,
          cleared_ready: clearedCount,
          pending_clearance: pendingCount,
          completed: completedCount,
          blocked: blockedCount
        },
        students: studentRoster
      };
    });

    const responsePayload = {
      success: true,
      colleges: enrichedColleges,
      total_colleges: enrichedColleges.length,
      overall_summary: {
        total_students: enrichedColleges.reduce((acc, c) => acc + c.total_students, 0),
        live_in_exam: enrichedColleges.reduce((acc, c) => acc + c.live_status_summary.in_exam, 0),
        pending_clearance: enrichedColleges.reduce((acc, c) => acc + c.live_status_summary.pending_clearance, 0),
        cleared_ready: enrichedColleges.reduce((acc, c) => acc + c.live_status_summary.cleared_ready, 0),
        total_branches: new Set(enrichedColleges.flatMap((c) => c.branches.map((b: any) => b.branch_code))).size
      }
    };
    setCache(cacheKey, responsePayload, 10);
    res.json(responsePayload);
  } catch (err: any) {
    console.error('[CollegesBreakdown] Error:', err);
    res.status(500).json({ success: false, error: err?.message || 'Failed to generate college breakdown' });
  }
}

async function syncCollegeAcademicScope(collegeId: any, body: any): Promise<void> {
  if (!collegeId || !body || typeof body !== 'object') return;
  const selectedCourses: string[] = Array.isArray(body.selected_courses) ? body.selected_courses : [];
  const selectedBranches: string[] = Array.isArray(body.selected_branches) ? body.selected_branches : [];
  const selectedSections: string[] = Array.isArray(body.selected_sections) ? body.selected_sections : [];
  const selectedYears: number[] = Array.isArray(body.selected_years)
    ? body.selected_years.map((y: any) => Number(y)).filter((y: number) => Number.isInteger(y) && y >= 1990)
    : [];

  if (selectedCourses.length === 0 && selectedBranches.length === 0 && selectedSections.length === 0 && selectedYears.length === 0) {
    return;
  }

  try {
    if (selectedYears.length > 0) {
      const { data: existingYears } = await supabase
        .from('academic_years')
        .select('id, year')
        .eq('college_id', collegeId);
      const existingYearSet = new Set((existingYears || []).map((y: any) => String(y.year)));
      for (const yr of selectedYears) {
        if (!existingYearSet.has(String(yr))) {
          await supabase.from('academic_years').insert({
            id: `ay-${collegeId}-${yr}`,
            college_id: collegeId,
            year: String(yr),
            is_active: true,
          });
        }
      }
    }

    if (selectedBranches.length > 0) {
      const { data: existingCohorts } = await supabase
        .from('cohorts')
        .select('id, branch, degree, yop, year_of_passing')
        .eq('college_id', collegeId);
      const defaultYear = selectedYears[0] || 2028;
      const defaultCourse = selectedCourses[0] || 'B.Tech';

      for (const brRaw of selectedBranches) {
        const br = String(brRaw || '').trim().toUpperCase();
        if (!br) continue;
        const yearsToEnsure = selectedYears.length > 0 ? selectedYears : [defaultYear];
        for (const yr of yearsToEnsure) {
          const exists = (existingCohorts || []).some(
            (c: any) => String(c.branch || '').toUpperCase() === br && Number(c.year_of_passing || c.yop || defaultYear) === yr
          );
          if (!exists) {
            await supabase.from('cohorts').insert({
              id: `coh-${collegeId}-${br.toLowerCase()}-${yr}`,
              college_id: collegeId,
              name: `${defaultCourse} ${br} (${yr})`,
              degree: defaultCourse,
              branch: br,
              year_of_passing: yr,
              yop: yr,
              is_active: true,
            });
          }
        }
      }
    }

    if (selectedSections.length > 0) {
      const { data: existingSecs } = await supabase
        .from('sections')
        .select('id, name, section_name')
        .eq('college_id', collegeId);
      const existingSecSet = new Set(
        (existingSecs || []).map((s: any) => String(s.section_name || s.name || '').trim().toUpperCase())
      );
      for (const secRaw of selectedSections) {
        const sec = String(secRaw || '').trim();
        if (!sec || existingSecSet.has(sec.toUpperCase())) continue;
        await supabase.from('sections').insert({
          id: `sec-${collegeId}-${sec.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
          college_id: collegeId,
          name: sec,
          section_name: sec,
          is_active: true,
        });
      }
    }
  } catch (err: any) {
    console.warn('[CollegeAcademicSync] Non-fatal notice:', err?.message);
  }
}

/**
 * POST /api/admin/colleges
 */
export async function createCollege(req: Request, res: Response): Promise<void> {
  const { college_name, college_code, city, state, contact_email, contact_phone, registration_enabled } = req.body;
  const cleanName = String(college_name || '').trim();
  const normalized = String(college_code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const cleanCity = city !== undefined && city !== null ? String(city).trim() : null;
  const cleanState = state !== undefined && state !== null ? String(state).trim() : null;
  if (!cleanName || !normalized) {
    res.status(400).json({ success: false, error: 'college_name and college_code are required' });
    return;
  }
  if (cleanName.length > 150) {
    res.status(400).json({ success: false, error: 'college_name must be 150 characters or fewer' });
    return;
  }
  if (normalized.length > 20) {
    res.status(400).json({ success: false, error: 'college_code must be 20 alphanumeric characters or fewer' });
    return;
  }
  if ((cleanCity && cleanCity.length > 100) || (cleanState && cleanState.length > 100)) {
    res.status(400).json({ success: false, error: 'city and state must be 100 characters or fewer' });
    return;
  }
  const { data, error } = await supabase
    .from('colleges')
    .insert({
      college_name: cleanName,
      college_code: normalized,
      city: cleanCity,
      state: cleanState,
      contact_email,
      contact_phone,
      registration_enabled: registration_enabled !== false,
      is_active: true,
    })
    .select()
    .single();

  if (error) {
    if (error.code === '23505') {
      res.status(409).json({ success: false, error: 'College code already exists. Use a different code.' });
    } else if (isDbValueTooLongError(error)) {
      res.status(400).json({ success: false, error: formatDbError(error) });
    } else {
      res.status(500).json({ success: false, error: error.message });
    }
    return;
  }
  await syncCollegeAcademicScope(data?.id, req.body);
  invalidateCache('colleges_breakdown');
  invalidateCache('colleges_list');

  // Queue Principal / HOD Welcome & Thank-You email when contact_email is provided (non-blocking)
  const principalEmail = String(contact_email || '').trim();
  if (principalEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(principalEmail)) {
    try {
      const { emailQueue } = await import('../services/emailQueue');
      const { sendWithRetry } = await import('../services/emailService');
      const safeCollegeName = cleanName.replace(/[<>]/g, '');
      const safePhone = String(contact_phone || 'Not provided').replace(/[<>]/g, '');
      const subject = `Welcome to LogicWhile LiRE — Thank You for Registering ${cleanName}`;
      const html = `
        <div style="font-family:Inter,Segoe UI,Arial,sans-serif;background:#071024;color:#e2e8f0;padding:28px;border-radius:12px;max-width:600px;margin:0 auto;">
          <h2 style="color:#FFB400;margin:0 0 12px;">Welcome to LogicWhile LiRE</h2>
          <p style="margin:0 0 12px;line-height:1.6;">Dear Principal / HOD,</p>
          <p style="margin:0 0 12px;line-height:1.6;">Thank you for registering <strong>${safeCollegeName}</strong> (${normalized}) and being a part of our journey with <strong>LogicWhile LiRE</strong>. Your institution is now onboarded for secure, server-controlled assessments and placement readiness drives.</p>
          <div style="background:rgba(255,255,255,0.05);border:1px solid rgba(255,180,0,0.28);border-radius:8px;padding:12px 14px;margin:16px 0;font-size:14px;">
            <div><strong>Institution Code:</strong> ${normalized}</div>
            <div><strong>Registered Contact Email:</strong> ${principalEmail}</div>
            <div><strong>Registered Contact Phone:</strong> ${safePhone}</div>
          </div>
          <p style="margin:0 0 12px;line-height:1.6;">Our team will coordinate with you for scheduling, exam codes, and live reporting.</p>
          <p style="margin:18px 0 0;color:#94a3b8;font-size:13px;">Warm regards,<br/><strong style="color:#FFB400;">LogicWhile LiRE Team</strong><br/><a href="https://logicwhile.com" style="color:#38BDF8;">https://logicwhile.com</a></p>
        </div>
      `;
      const text = `Welcome to LogicWhileLiRE. Dear Principal / HOD, thank you for registering ${cleanName} (${normalized}) and being a part of our journey with LogicWhileLiRE. Contact: ${principalEmail} | ${safePhone}.`;
      emailQueue.enqueue(
        'principal_welcome',
        () => sendWithRetry({ to: principalEmail, subject, html, text, emailType: 'welcome' }),
        { to: principalEmail, college_code: normalized },
        3,
        undefined,
        `principal_welcome:${normalized}:${principalEmail.toLowerCase()}`
      );
    } catch { /* non-blocking welcome email */ }
  }

  res.status(201).json({ success: true, college: data });
}

/**
 * PATCH /api/admin/colleges/:id
 */
export async function updateCollege(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { college_name, city, state, contact_email, contact_phone, is_active, registration_enabled } = req.body;

  if (college_name !== undefined && String(college_name).trim().length > 150) {
    res.status(400).json({ success: false, error: 'college_name must be 150 characters or fewer' });
    return;
  }
  if ((city !== undefined && city !== null && String(city).trim().length > 100) || (state !== undefined && state !== null && String(state).trim().length > 100)) {
    res.status(400).json({ success: false, error: 'city and state must be 100 characters or fewer' });
    return;
  }

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    { collegeId: String(id) },
    'update college settings'
  );
  if (!allowed) return;

  const updates: any = { updated_at: new Date().toISOString() };
  if (college_name !== undefined) updates.college_name = String(college_name).trim();
  if (city !== undefined) updates.city = city ? String(city).trim() : city;
  if (state !== undefined) updates.state = state ? String(state).trim() : state;
  if (contact_email !== undefined) updates.contact_email = contact_email;
  if (contact_phone !== undefined) updates.contact_phone = contact_phone;
  if (is_active !== undefined) updates.is_active = is_active;
  if (registration_enabled !== undefined) updates.registration_enabled = registration_enabled;

  const { data, error } = await supabase
    .from('colleges')
    .update(updates)
    .eq('id', id)
    .select()
    .single();

  if (error) {
    res.status(isDbValueTooLongError(error) ? 400 : 500).json({ success: false, error: formatDbError(error) });
    return;
  }
  invalidateCache('colleges_breakdown');
  invalidateCache('colleges_list');
  res.json({ success: true, college: data });
}

/**
 * POST /api/admin/colleges/:id/archive
 * Safely archives or restores a college without deleting exams, questions, students, attempts, or results.
 */
export async function archiveCollege(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const archived = req.body?.archived !== false;

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    { collegeId: String(id) },
    archived ? 'archive this college' : 'restore this college'
  );
  if (!allowed) return;

  const { data: existing, error: findErr } = await supabase
    .from('colleges')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (findErr || !existing) {
    res.status(404).json({ success: false, error: 'College not found' });
    return;
  }

  const updatePayload: Record<string, any> = archived
    ? {
        is_archived: true,
        archived_at: new Date().toISOString(),
        is_active: false,
        registration_enabled: false,
      }
    : {
        is_archived: false,
        archived_at: null,
        is_active: true,
      };

  let { data, error } = await supabase
    .from('colleges')
    .update(updatePayload)
    .eq('id', id)
    .select()
    .maybeSingle();

  // Fallback if archive columns (is_archived / archived_at) haven't been migrated yet on DB
  if (error && (error.code === 'PGRST204' || /archived/i.test(String(error.message || '')))) {
    const fallbackRes = await supabase
      .from('colleges')
      .update({
        is_active: !archived,
        ...(archived ? { registration_enabled: false } : {}),
      })
      .eq('id', id)
      .select()
      .maybeSingle();
    data = fallbackRes.data;
    error = fallbackRes.error;
  }

  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }

  invalidateCache('colleges_breakdown');
  invalidateCache('colleges_list');
  res.json({
    success: true,
    archived,
    college: data || { ...existing, ...updatePayload },
    message: archived
      ? `${existing.college_name} archived safely. All exams, questions, students, attempts, and results remain preserved.`
      : `${existing.college_name} restored from archive.`,
  });
}

/**
 * DELETE /api/admin/colleges/:id
 * Safely deletes an unwanted/unused college only when zero students or exams are linked.
 * Refuses cascade deletion of live data and recommends archiving if linked records exist.
 */
export async function deleteCollege(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { data: college } = await supabase.from('colleges').select('*').eq('id', id).maybeSingle();
  if (!college) {
    res.status(404).json({ success: false, error: 'College not found' });
    return;
  }

  const colIdStr = String(college.id);
  const colNum = Number(college.id);
  const idMatchOr = Number.isFinite(colNum)
    ? `college_id.eq.${colNum},college_id.eq.${sanitizePostgrestValue(colIdStr)}`
    : `college_id.eq.${sanitizePostgrestValue(colIdStr)}`;

  const [stuRes, rosterRes, ecRes, exRes] = await Promise.all([
    supabase.from('students').select('id', { count: 'exact', head: true }).or(idMatchOr),
    supabase.from('student_roster').select('id', { count: 'exact', head: true }).eq('college_id', colIdStr),
    supabase.from('exam_codes').select('id', { count: 'exact', head: true }).eq('college_id', college.id),
    supabase.from('exams').select('id', { count: 'exact', head: true }).eq('college_id', college.id),
  ]);

  const counts = {
    students: stuRes.count ?? 0,
    roster: rosterRes.count ?? 0,
    exam_codes: ecRes.count ?? 0,
    exams: exRes.count ?? 0,
  };
  const blockingTotal = counts.students + counts.roster + counts.exam_codes + counts.exams;

  if (blockingTotal > 0) {
    res.status(409).json({
      success: false,
      code: 'COLLEGE_HAS_LINKED_DATA',
      can_archive: true,
      counts,
      error: `Cannot delete "${college.college_name}" while it has ${counts.students} student(s), ${counts.roster} roster entry(s), and ${counts.exam_codes + counts.exams} exam(s). Archive the college instead or remove those records first.`,
    });
    return;
  }

  // Clean up empty structural metadata scoped solely to this unused college so FK/trigger allows removal
  for (const tbl of ['batches', 'sections', 'cohorts', 'academic_years']) {
    try {
      await supabase.from(tbl).delete().eq('college_id', colIdStr);
    } catch { /* ignore if table/row absent */ }
  }

  const { error: delErr } = await supabase.from('colleges').delete().eq('id', college.id);
  if (delErr) {
    res.status(409).json({
      success: false,
      can_archive: true,
      error: `Cannot delete "${college.college_name}": ${delErr.message}. Archive it instead.`,
    });
    return;
  }

  invalidateCache('colleges_breakdown');
  invalidateCache('colleges_list');
  res.json({
    success: true,
    deleted_id: college.id,
    message: `College "${college.college_name}" deleted permanently.`,
  });
}

/**
 * POST /api/admin/colleges/import
 * Bulk import colleges via Excel / CSV spreadsheet
 */
export async function bulkImportCollegesHandler(req: Request, res: Response): Promise<void> {
  if (!req.file) {
    res.status(400).json({ success: false, error: 'No Excel or CSV file uploaded' });
    return;
  }
  try {
    const { parseAndValidateCollegeFile, bulkInsertColleges } = await import('../services/collegeImportService');
    const parsed = parseAndValidateCollegeFile(req.file.buffer);
    if (parsed.errors.length > 0) {
      res.status(400).json({
        success: false,
        error: 'Spreadsheet validation failed',
        errors: parsed.errors,
      });
      return;
    }
    const result = await bulkInsertColleges(parsed.validRows);
    invalidateCache('colleges_breakdown');
    invalidateCache('colleges_list');
    res.json({
      success: result.valid,
      total: result.total_rows,
      inserted: result.inserted_count,
      skipped: result.skipped_count,
      colleges: result.colleges,
      message: `${result.inserted_count} college(s) successfully imported.`,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'College import failed' });
  }
}

// ─────────────────────────────────────────────
// EXAM CODES
// ─────────────────────────────────────────────

/**
 * GET /api/admin/exam-codes
 * Scoped by role:
 * - super_admin / admin: sees all
 * - faculty: sees ONLY allocated sections and papers (assigned_faculty_id or created_by_staff_id)
 * - inspector: sees ONLY assigned exam or exams in assigned college
 * - college_admin: sees only exams for caller's college
 */
export async function listExamCodes(req: Request, res: Response): Promise<void> {
  const admin = (req as any).admin;
  const role = admin?.role;
  const isSuperAdmin = role === 'super_admin' || role === 'admin';
  const callerCollegeId = admin?.college_id;
  const staffId = admin?.staff_id || admin?.id || admin?.sub;

  let query = supabase
    .from('exam_codes')
    .select('*, college:college_id ( college_name, college_code )')
    .order('created_at', { ascending: false });

  if (role === 'faculty') {
    // Faculty see ONLY their allotted sections and allocated/created papers
    let facCollegeId = callerCollegeId;
    let facSections: string[] = Array.isArray(admin?.section_ids) ? admin.section_ids : [];
    if (staffId) {
      const { data: facStaff } = await supabase
        .from('staff')
        .select('college_id, section_ids')
        .eq('id', staffId)
        .maybeSingle();
      if (facStaff) {
        facCollegeId = facStaff.college_id ?? facCollegeId;
        if (Array.isArray(facStaff.section_ids)) facSections = facStaff.section_ids;
      }
    }
    if (facCollegeId) {
      query = (query as any).eq('college_id', facCollegeId);
    }
    const { data, error } = await query;
    if (error) { res.status(500).json({ success: false, error: error.message }); return; }

    const normSec = (s: unknown) => String(s || '').trim().toLowerCase().replace(/^section\s*/i, '');
    const allowedSecSet = new Set(facSections.map(normSec).filter(Boolean));
    const scoped = (data || []).filter((ec: any) => {
      const isOwner = Boolean(staffId) && (
        String(ec.assigned_faculty_id || '') === String(staffId) ||
        String(ec.created_by_staff_id || '') === String(staffId)
      );
      const ecSecs = [
        ...(Array.isArray(ec.section_ids) ? ec.section_ids : []),
        ...(ec.section_id ? [ec.section_id] : []),
      ].map(normSec).filter(Boolean);
      const secMatch = allowedSecSet.size > 0 && ecSecs.some((sec) => allowedSecSet.has(sec));
      return isOwner || secMatch;
    });
    res.json({ success: true, exam_codes: scoped });
    return;
  } else if (role === 'inspector') {
    // Inspector has full monitoring oversight unless scoped to a specific college
    const isUuidStaff = Boolean(staffId) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(staffId));
    if (isUuidStaff && callerCollegeId) {
      query = (query as any).or(`assigned_inspector_id.eq.${staffId},college_id.eq.${callerCollegeId}`);
    } else if (callerCollegeId) {
      query = (query as any).eq('college_id', callerCollegeId);
    }
  } else if (!isSuperAdmin && callerCollegeId) {
    query = (query as any).eq('college_id', callerCollegeId);
  }

  const { data, error } = await query;
  if (error) { res.status(500).json({ success: false, error: error.message }); return; }
  res.json({ success: true, exam_codes: data });
}

/**
 * POST /api/admin/exam-codes
 * Creates a new exam code for a college with section targeting and paper allocation.
 */
export async function createExamCode(req: Request, res: Response): Promise<void> {
  const {
    college_id,
    exam_name,
    subject,
    branch,
    passout_year,
    section_id,
    section_ids,
    batch_id,
    assigned_faculty_id,
    assigned_inspector_id,
    total_questions,
    duration_minutes,
    start_time,
    end_time,
  } = req.body;

  const effectiveCollegeId = college_id || (req as any).admin?.college_id;
  const cleanExamName = String(exam_name || '').trim();
  const cleanSubject = subject ? String(subject).trim() : null;
  const cleanBranch = branch ? String(branch).trim().toUpperCase() : null;

  if (!effectiveCollegeId || !cleanExamName || !start_time || !end_time) {
    res.status(400).json({ success: false, error: 'college_id, exam_name, start_time, end_time are required' });
    return;
  }
  if (cleanExamName.length > 150) {
    res.status(400).json({ success: false, error: 'exam_name must be 150 characters or fewer' });
    return;
  }
  if ((cleanSubject && cleanSubject.length > 100) || (cleanBranch && cleanBranch.length > 100)) {
    res.status(400).json({ success: false, error: 'subject and branch must be 100 characters or fewer' });
    return;
  }

  // Fetch college code for prefix
  const { data: college } = await supabase
    .from('colleges')
    .select('*')
    .eq('id', effectiveCollegeId)
    .single();

  if (!college) { res.status(404).json({ success: false, error: 'College not found' }); return; }

  const collegeCode = (college as any).college_code || (college as any).code || 'VRSEC';

  // Generate unique code – retry up to 5 times if collision
  let examCode = '';
  let attempts = 0;
  while (attempts < 5) {
    examCode = generateExamCode(collegeCode);
    const { data: existing } = await supabase
      .from('exam_codes')
      .select('exam_code')
      .eq('exam_code', examCode)
      .maybeSingle();
    if (!existing) break;
    attempts++;
  }

  if (!examCode) {
    res.status(500).json({ success: false, error: 'Could not generate unique exam code. Try again.' });
    return;
  }

  const targetedSections = Array.isArray(section_ids) && section_ids.length > 0
    ? section_ids
    : section_id
      ? [String(section_id).trim()]
      : [];

  const insertPayload: Record<string, any> = {
    exam_code: examCode.slice(0, 30),
    college_id: parseInt(String(effectiveCollegeId), 10),
    exam_name: cleanExamName,
    subject: cleanSubject,
    branch: cleanBranch,
    passout_year: passout_year ? Number(passout_year) : null,
    section_id: section_id ? String(section_id).trim() : (targetedSections[0] || null),
    section_ids: targetedSections,
    batch_id: batch_id ? String(batch_id).trim() : null,
    assigned_faculty_id: assigned_faculty_id || null,
    assigned_inspector_id: assigned_inspector_id || null,
    is_locked: false,
    paper_status: assigned_faculty_id ? 'allocated' : 'draft',
    total_questions: parseInt(total_questions, 10) || 30,
    duration_minutes: parseInt(duration_minutes, 10) || 60,
    start_time,
    end_time,
    is_active: true,
    is_randomized: req.body?.is_randomized !== undefined ? Boolean(req.body.is_randomized) : true,
    shuffle_questions: req.body?.shuffle_questions !== undefined ? Boolean(req.body.shuffle_questions) : true,
    shuffle_options: req.body?.shuffle_options !== undefined ? Boolean(req.body.shuffle_options) : true,
    results_published: req.body?.results_published !== undefined ? Boolean(req.body.results_published) : true,
    created_by_staff_id: (req as any).admin?.staff_id || (req as any).admin?.sub || null,
  };

  let { data, error } = await supabase
    .from('exam_codes')
    .insert(insertPayload)
    .select(`*, college:college_id ( college_name, college_code )`)
    .single();

  if (error && isDbColumnMissingError(error)) {
    const fallbackPayload = { ...insertPayload };
    delete fallbackPayload.is_randomized;
    delete fallbackPayload.shuffle_questions;
    delete fallbackPayload.shuffle_options;
    const retry = await supabase
      .from('exam_codes')
      .insert(fallbackPayload)
      .select(`*, college:college_id ( college_name, college_code )`)
      .single();
    data = retry.data;
    error = retry.error;
  }

  if (error) {
    res.status(isDbValueTooLongError(error) ? 400 : 500).json({ success: false, error: formatDbError(error) });
    return;
  }

  // Log in audit log
  if ((req as any).admin) {
    recordAuditLog(
      (req as any).admin,
      'CREATE_EXAM_CODE',
      'exam_codes',
      String(data.id),
      { exam_code: examCode, exam_name, college_id, branch, passout_year, section_ids: targetedSections },
      req
    ).catch(() => { });
  }

  // Generate QR data URL for the exam entry link
  const clientOrigin = getPrimaryClientOrigin();
  const entryUrl = `${clientOrigin}/enter-exam?code=${examCode}`;
  const qrDataUrl = await QRCode.toDataURL(entryUrl, { width: 300, margin: 2 });

  res.status(201).json({ success: true, exam_code: data, qr: qrDataUrl, entry_url: entryUrl });
}

/**
 * POST /api/admin/exam-codes/:id/allocate
 * Allocates a question paper to a faculty member per section, and optional inspector.
 */
export async function allocateQuestionPaper(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { faculty_id, section_id, section_ids, inspector_id } = req.body;

  // Resolve exam by numeric id or exam_code string
  const isNumeric = /^\d+$/.test(String(id));
  let examQuery = supabase.from('exam_codes').select('*');
  if (isNumeric) {
    examQuery = examQuery.eq('id', Number(id));
  } else {
    examQuery = examQuery.eq('exam_code', id);
  }
  const { data: existingExam } = await examQuery.maybeSingle();

  if (!existingExam) {
    res.status(404).json({ success: false, error: 'Exam not found' });
    return;
  }

  const updates: Record<string, any> = {
    updated_at: new Date().toISOString(),
  };

  if (faculty_id !== undefined) updates.assigned_faculty_id = faculty_id;
  if (inspector_id !== undefined) updates.assigned_inspector_id = inspector_id;
  if (section_id !== undefined) updates.section_id = section_id;
  if (section_ids !== undefined) updates.section_ids = Array.isArray(section_ids) ? section_ids : [section_ids];
  updates.paper_status = 'allocated';

  const { data, error } = await supabase
    .from('exam_codes')
    .update(updates)
    .eq('id', existingExam.id)
    .select('*, college:college_id ( college_name, college_code )')
    .single();

  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }

  // Record audit log
  if ((req as any).admin) {
    recordAuditLog(
      (req as any).admin,
      'ALLOCATE_QUESTION_PAPER',
      'exam_codes',
      String(existingExam.id),
      { faculty_id, section_id, section_ids, inspector_id },
      req
    ).catch(() => { });
  }

  res.json({
    success: true,
    message: 'Question paper allocated successfully',
    exam_code: data,
  });
}

/**
 * POST /api/admin/exam-codes/:id/lock-paper
 * Admin locks the paper so no further edits can occur.
 */
export async function lockQuestionPaper(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { is_locked = true } = req.body;

  const isNumeric = /^\d+$/.test(String(id));
  let examQuery = supabase.from('exam_codes').select('*');
  if (isNumeric) {
    examQuery = examQuery.eq('id', Number(id));
  } else {
    examQuery = examQuery.eq('exam_code', id);
  }
  const { data: existingExam } = await examQuery.maybeSingle();

  if (!existingExam) {
    res.status(404).json({ success: false, error: 'Exam not found' });
    return;
  }

  if (Boolean(is_locked) && existingExam.exam_code) {
    invalidateExamCaches(String(existingExam.exam_code));
    const qs = await getQuestionsForExamCached(String(existingExam.exam_code));
    const missingDiagrams = findQuestionsMissingDiagrams(qs);
    if (missingDiagrams.length > 0) {
      res.status(400).json({
        success: false,
        code: 'MISSING_QUESTION_DIAGRAM',
        error: `Cannot lock/publish paper: ${missingDiagrams[0].reason}`,
        missing_diagrams: missingDiagrams,
      });
      return;
    }
  }

  const { data, error } = await supabase
    .from('exam_codes')
    .update({
      is_locked: Boolean(is_locked),
      paper_status: is_locked ? 'locked' : 'active',
      updated_at: new Date().toISOString(),
    })
    .eq('id', existingExam.id)
    .select()
    .single();

  if (error) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }

  if ((req as any).admin) {
    recordAuditLog(
      (req as any).admin,
      is_locked ? 'LOCK_QUESTION_PAPER' : 'UNLOCK_QUESTION_PAPER',
      'exam_codes',
      String(existingExam.id),
      { is_locked },
      req
    ).catch(() => { });
  }

  res.json({
    success: true,
    message: is_locked ? 'Question paper locked' : 'Question paper unlocked',
    is_locked: Boolean(is_locked),
    exam_code: data,
  });
}

/**
 * POST /api/admin/exam-codes/:id/replace-paper
 * Admin replaces questions or sets new paper with audit log.
 */
export async function replaceQuestionPaper(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { questions, reason } = req.body;

  const isNumeric = /^\d+$/.test(String(id));
  let examQuery = supabase.from('exam_codes').select('*');
  if (isNumeric) {
    examQuery = examQuery.eq('id', Number(id));
  } else {
    examQuery = examQuery.eq('exam_code', id);
  }
  const { data: ec } = await examQuery.maybeSingle();

  if (!ec) {
    res.status(404).json({ success: false, error: 'Exam code not found' });
    return;
  }

  if (Array.isArray(questions) && questions.length > 0) {
    const formatted = questions.map((q: any, idx: number) => {
      const { dbType, semanticType } = normalizeQuestionType(q.question_type || q.type || 'mcq');
      const { option_a, option_b, option_c, option_d, optionsArray } = extractQuestionOptions(q, dbType);
      const tags: string[] = Array.isArray(q.tags) ? q.tags.map(String) : [];
      if (semanticType !== 'mcq' && !tags.includes(`type:${semanticType}`)) {
        tags.push(`type:${semanticType}`);
      }
      return {
        id: crypto.randomUUID(),
        exam_code: ec.exam_code,
        question: String(q.question || q.question_text || '').trim(),
        question_text: String(q.question_text || q.question || '').trim(),
        options: optionsArray,
        option_a,
        option_b,
        option_c,
        option_d,
        correct_answer: normalizeCorrectAnswer(q.correct_answer || q.correct_option, dbType),
        marks: Number(q.marks || 1) > 0 ? Number(q.marks || 1) : 1,
        penalty: Number(q.penalty ?? q.negative_marks ?? 0),
        negative_marks: Number(q.penalty ?? q.negative_marks ?? 0),
        difficulty: normalizeDifficulty(q.difficulty),
        topic: String(q.topic || 'General').trim() || 'General',
        section: String(q.section || 'General').trim() || 'General',
        question_type: dbType,
        tags,
        display_order: q.display_order || idx + 1,
      };
    });

    await supabase.from('questions_ec').delete().eq('exam_code', ec.exam_code);
    const { error: repError } = await supabase.from('questions_ec').insert(formatted);
    if (repError) {
      console.error('[replaceQuestionPaper] questions_ec insert failed:', formatDbError(repError));
      res.status(500).json({ success: false, error: `Failed to replace question paper: ${repError.message}` });
      return;
    }

    // Keep shared questions table synchronized so old questions never remain
    try {
      await supabase.from('questions').delete().eq('exam_code', ec.exam_code);
      await supabase.from('questions').insert(
        formatted.map((r: any) => ({
          id: r.id,
          exam_code: ec.exam_code,
          question: r.question,
          question_text: r.question_text,
          options: r.options,
          correct_option: r.correct_answer.toLowerCase(),
          correct_answer: r.correct_answer,
          marks: Number(r.marks) > 0 ? Number(r.marks) : 1,
          penalty: r.penalty,
          negative_marks: r.negative_marks,
          topic: r.topic,
          section: r.section,
          difficulty: r.difficulty,
          question_set: 'A',
          set_number: 1,
          type: r.question_type,
          display_order: r.display_order,
        }))
      );
    } catch { }

    await supabase.from('exam_codes').update({
      total_questions: formatted.length,
      paper_status: 'replaced',
      updated_at: new Date().toISOString(),
    }).eq('id', ec.id);
  }

  invalidateExamCaches(ec.exam_code);

  if ((req as any).admin) {
    recordAuditLog(
      (req as any).admin,
      'REPLACE_QUESTION_PAPER',
      'exam_codes',
      String(id),
      { question_count: Array.isArray(questions) ? questions.length : 0, reason },
      req
    ).catch(() => { });
  }

  res.json({
    success: true,
    message: 'Question paper replaced successfully',
  });
}

/**
 * PATCH /api/admin/exam-codes/:id/toggle
 */
export async function toggleExamCode(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { is_active } = req.body;
  const { data: existingEc } = await supabase
    .from('exam_codes')
    .select('id, exam_code')
    .eq('id', id)
    .maybeSingle();

  if (existingEc) {
    if (is_active === true && existingEc.exam_code) {
      invalidateExamCaches(String(existingEc.exam_code));
      const qs = await getQuestionsForExamCached(String(existingEc.exam_code));
      const missingDiagrams = findQuestionsMissingDiagrams(qs);
      if (missingDiagrams.length > 0) {
        res.status(400).json({
          success: false,
          code: 'MISSING_QUESTION_DIAGRAM',
          error: `Cannot activate exam ${existingEc.exam_code}: ${missingDiagrams[0].reason}`,
          missing_diagrams: missingDiagrams,
        });
        return;
      }
    }
    const allowed = await enforceLiveExamConfirmation(
      req,
      res,
      { examId: existingEc.id, examCode: existingEc.exam_code },
      is_active ? 'activate this live exam code' : 'disable this live exam code'
    );
    if (!allowed) return;
  }

  const { data, error } = await supabase
    .from('exam_codes')
    .update({ is_active })
    .eq('id', id)
    .select()
    .single();
  if (error) { res.status(500).json({ success: false, error: error.message }); return; }
  if (data?.exam_code) invalidateExamCaches(String(data.exam_code));
  res.json({ success: true, exam_code: data });
}

/**
 * GET /api/admin/exam-codes/:id/qr
 * Returns the QR as PNG buffer
 */
export async function getExamCodeQR(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { data: ec } = await supabase.from('exam_codes').select('exam_code').eq('id', id).single();
  if (!ec) { res.status(404).json({ success: false, error: 'Exam code not found' }); return; }

  const clientOrigin = getPrimaryClientOrigin();
  const entryUrl = `${clientOrigin}/enter-exam?code=${ec.exam_code}`;
  const qrBuffer = await QRCode.toBuffer(entryUrl, { type: 'png', width: 300 });
  res.set('Content-Type', 'image/png');
  res.send(qrBuffer);
}

export function extractCandidateRoll(identifier: string): string {
  const clean = String(identifier || '').trim().toUpperCase();
  if (clean.startsWith('GP-STU-') || clean.startsWith('GP-CAND-')) {
    const parts = clean.split('-');
    if (parts.length >= 4) {
      return parts.slice(2, -1).join('-');
    } else if (parts.length === 3) {
      return parts[2];
    }
  } else if (clean.startsWith('GP-')) {
    const parts = clean.split('-');
    if (parts.length >= 3) {
      return parts.slice(1, -1).join('-');
    }
  }
  return clean;
}

/**
 * Helper to enforce student eligibility against exam targeting.
 * Returns true if student is eligible (or if exam is untargeted).
 * Returns false if student is missing or does not match exam targeting.
 */
export async function validateStudentEligibility(
  exam: any,
  hallTicketOrRoll?: string | null
): Promise<boolean> {
  if (!exam) return false;

  const hasSectionTargeting = Boolean(
    (exam.section_id && String(exam.section_id).trim() && exam.section_id !== 'ALL') ||
    (Array.isArray(exam.section_ids) && exam.section_ids.filter((s: any) => s && s !== 'ALL').length > 0) ||
    (typeof exam.section_ids === 'string' && exam.section_ids.trim() && exam.section_ids !== 'ALL' && exam.section_ids !== '[]') ||
    (exam.branch && exam.branch !== 'ALL' && exam.branch !== 'ANY') ||
    (exam.passout_year && Number(exam.passout_year) > 0) ||
    (exam.batch_id && exam.batch_id !== 'ALL' && exam.batch_id !== 'ANY')
  );

  const cleanHt = hallTicketOrRoll && typeof hallTicketOrRoll === 'string' ? hallTicketOrRoll.trim().toUpperCase() : null;
  const examKey = String(exam.exam_code || exam.id || 'EXAM').trim().toUpperCase();
  const eligCacheKey = `${examKey}::${cleanHt || 'ANON'}`;
  const cachedElig = studentEligibilityCache.get(eligCacheKey);
  if (cachedElig && Date.now() - cachedElig.timestamp < ELIGIBILITY_CACHE_TTL_MS) {
    return cachedElig.eligible;
  }

  const rememberEligibility = (eligible: boolean): boolean => {
    studentEligibilityCache.set(eligCacheKey, { timestamp: Date.now(), eligible });
    return eligible;
  };

  const roll = cleanHt ? extractCandidateRoll(cleanHt) : null;

  if (hasSectionTargeting) {
    if (!cleanHt) return rememberEligibility(false);
    let { data: students } = await supabase
      .from('students')
      .select('*')
      .or(`hall_ticket.eq.${sanitizePostgrestValue(cleanHt)},roll_number.eq.${sanitizePostgrestValue(cleanHt)}${roll && roll !== cleanHt ? `,hall_ticket.eq.${sanitizePostgrestValue(roll)},roll_number.eq.${sanitizePostgrestValue(roll)}` : ''}`)
      .limit(10);

    if (!students || students.length === 0) {
      const { data: rosterStudents } = await supabase
        .from('student_roster')
        .select('*')
        .or(`roll_number.ilike.${sanitizePostgrestValue(cleanHt)}${roll && roll !== cleanHt ? `,roll_number.ilike.${sanitizePostgrestValue(roll)}` : ''}`)
        .limit(10);
      students = rosterStudents || [];
    }

    if (!students || students.length === 0) return rememberEligibility(false);
    const hydratedStudents = await Promise.all(
      students.map((s: any) => hydrateStudentTargeting(s, supabase))
    );
    return rememberEligibility(hydratedStudents.some((s: any) => isStudentEligibleForExam(s, exam)));
  }

  // Untargeted exam with optional college scope
  if (cleanHt && exam.college_id && exam.college_id !== 'ALL' && exam.college_id !== 0) {
    let { data: students } = await supabase
      .from('students')
      .select('college_id')
      .or(`hall_ticket.eq.${sanitizePostgrestValue(cleanHt)},roll_number.eq.${sanitizePostgrestValue(cleanHt)}${roll && roll !== cleanHt ? `,hall_ticket.eq.${sanitizePostgrestValue(roll)},roll_number.eq.${sanitizePostgrestValue(roll)}` : ''}`)
      .limit(10);

    if (!students || students.length === 0) {
      const { data: rosterStudents } = await supabase
        .from('student_roster')
        .select('college_id')
        .or(`roll_number.ilike.${sanitizePostgrestValue(cleanHt)}${roll && roll !== cleanHt ? `,roll_number.ilike.${sanitizePostgrestValue(roll)}` : ''}`)
        .limit(10);
      students = rosterStudents || [];
    }

    if (students && students.length > 0) {
      const anyCollegeMatch = students.some((s: any) => !s.college_id || String(s.college_id) === String(exam.college_id));
      if (!anyCollegeMatch) return rememberEligibility(false);
    }
  }

  return rememberEligibility(true);
}

// ─────────────────────────────────────────────
// STUDENT EXAM ENTRY (NO OTP)
// ─────────────────────────────────────────────

/**
 * POST /api/verify-exam-entry
 * PUBLIC – verifies hall ticket + exam code and allows entry
 */
export async function verifyExamEntry(req: Request, res: Response): Promise<void> {
  if (isMobileExamRequest(req)) {
    res.status(403).json({
      success: false,
      code: 'MOBILE_DEVICE_BLOCKED',
      error: 'This examination cannot be opened on a mobile phone or tablet. Open on a desktop or laptop computer.',
    });
    return;
  }
  const hallTicket = (req.body?.hallTicket || req.body?.hall_ticket || req.query?.hallTicket || req.query?.hall_ticket) as string | undefined;
  const examCode = (req.body?.examCode || req.body?.exam_code || req.params?.code || req.query?.code || req.query?.examCode) as string | undefined;
  const studentName = (req.body?.studentName || req.body?.candidateName || req.body?.name || req.query?.studentName || req.query?.name) as string | undefined;

  if (!hallTicket || !examCode) {
    res.status(400).json({ success: false, error: 'Hall ticket and exam code are required' });
    return;
  }

  const ht = hallTicket.trim().toUpperCase();
  const ec = examCode.trim().toUpperCase();

  // 0. Server-enforced password login check (Phase 3 #15 / Security #3):
  // Require a valid authenticated student JWT (from password/OTP login) or staff JWT.
  {
    const authHeader = String(req.headers.authorization || '');
    const bearerTok = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const cookieStu = (req as any).cookies?.student_token || '';
    const cookieAdm = (req as any).cookies?.admin_token || '';
    const candidateTok = bearerTok || cookieStu || cookieAdm;
    let verifiedUser: any = null;
    if (candidateTok) {
      for (const secretCandidate of [process.env.JWT_SECRET, process.env.ADMIN_JWT_SECRET].filter(Boolean) as string[]) {
        try {
          verifiedUser = jwt.verify(candidateTok, secretCandidate);
          break;
        } catch { /* try next */ }
      }
    }
    if (!verifiedUser && !(req as any).admin) {
      res.status(401).json({
        success: false,
        code: 'AUTH_REQUIRED',
        error: 'Password login is required before entering an exam. Please sign in with your student account.',
      });
      return;
    }
  }

  // 1. High-speed in-memory cache lookup
  const cached = examMetadataCache.get(ec);
  let exam: any = cached && Date.now() - cached.timestamp < EXAM_METADATA_CACHE_TTL_MS ? cached.exam : null;
  let examError: any = null;

  if (!exam) {
    // Check exam code exists and is active
    const res = await supabase
      .from('exam_codes')
      .select(`
        *,
        college:college_id ( college_name, college_code )
      `)
      .eq('exam_code', ec)
      .eq('is_active', true)
      .maybeSingle();

    exam = res.data;
    examError = res.error;

    if (!exam) {
      // Try swapping 5 <-> S, 0 <-> O in exam code to handle character confusion
      const altCodes = [
        ec.replace(/5/g, 'S'),
        ec.replace(/S/g, '5'),
        ec.replace(/0/g, 'O'),
        ec.replace(/O/g, '0'),
      ].filter((c) => c !== ec);

      for (const alt of altCodes) {
        const { data: altExam } = await supabase
          .from('exam_codes')
          .select(`
            *,
            college:college_id ( college_name, college_code )
          `)
          .eq('exam_code', alt)
          .eq('is_active', true)
          .maybeSingle();
        if (altExam) {
          exam = altExam;
          break;
        }
      }
    }

    if (!exam) {
      // Auto-bridge: Check if questions were uploaded for this code, or if an exam exists in legacy exams table
      const { data: qCheck } = await supabase
        .from('questions_ec')
        .select('id, question, topic')
        .eq('exam_code', ec)
        .limit(1);

      const legacyExamQuery = supabase.from('exams').select('*');
      const { data: legacyExam } = await (isUuid(ec)
        ? legacyExamQuery.or(`id.eq.${sanitizePostgrestValue(ec)},title.eq.${sanitizePostgrestValue(ec)}`)
        : legacyExamQuery.eq('title', sanitizePostgrestValue(ec))
      ).maybeSingle();

      if ((qCheck && qCheck.length > 0) || legacyExam) {
        const now = new Date();
        const newEc = {
          exam_code: ec,
          exam_name: legacyExam?.title || ec,
          subject: legacyExam?.title || (qCheck?.[0]?.topic) || 'General',
          duration_minutes: legacyExam?.duration_minutes || 60,
          start_time: legacyExam?.start_time || now.toISOString(),
          end_time: legacyExam?.end_time || new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          is_active: true,
          is_launched: true,
          college_id: legacyExam?.college_id || 1,
          total_questions: legacyExam?.total_questions || (qCheck?.length || 0),
        };
        await supabase.from('exam_codes').upsert(newEc, { onConflict: 'exam_code' });
        const { data: freshlyCreated } = await supabase
          .from('exam_codes')
          .select(`
            *,
            college:college_id ( college_name, college_code )
          `)
          .eq('exam_code', ec)
          .maybeSingle();
        if (freshlyCreated) {
          exam = freshlyCreated;
        }
      }
    }

    if (exam) {
      examMetadataCache.set(ec, { timestamp: Date.now(), exam });
    }
  }

  if (examError || !exam) {
    res.status(404).json({ success: false, error: 'Invalid exam code. Please check and try again.' });
    return;
  }

  // 1.1 ENFORCE SECTION-TARGETED ELIGIBILITY (Must return 404, not 403)
  const isEligible = await validateStudentEligibility(exam, ht);
  if (!isEligible) {
    // Look up student profile so we can explain the exact mismatch (college / year / branch / section / batch)
    const cRoll = extractCandidateRoll(ht);
    let stuProfile: any = null;
    try {
      const { data: sRows } = await supabase
        .from('students')
        .select('*')
        .or(`hall_ticket.eq.${sanitizePostgrestValue(ht)},roll_number.eq.${sanitizePostgrestValue(ht)}${cRoll && cRoll !== ht ? `,hall_ticket.eq.${sanitizePostgrestValue(cRoll)},roll_number.eq.${sanitizePostgrestValue(cRoll)}` : ''}`)
        .limit(1);
      if (sRows && sRows.length > 0) {
        stuProfile = await hydrateStudentTargeting(sRows[0], supabase);
      } else {
        const { data: rRows } = await supabase
          .from('student_roster')
          .select('*')
          .or(`roll_number.ilike.${sanitizePostgrestValue(ht)}${cRoll && cRoll !== ht ? `,roll_number.ilike.${sanitizePostgrestValue(cRoll)}` : ''}`)
          .limit(1);
        if (rRows && rRows.length > 0) stuProfile = await hydrateStudentTargeting(rRows[0], supabase);
      }
    } catch { /* non-fatal diagnostic lookup */ }
    const detailedReason = explainStudentIneligibility(stuProfile, exam)
      || 'This exam is not assigned to your batch, branch, or section. Contact your administrator.';
    res.status(403).json({
      success: false,
      error: detailedReason,
      code: 'WRONG_BATCH_OR_SECTION',
      mismatch_details: {
        exam_college_id: exam.college_id ?? null,
        exam_branch: exam.branch ?? null,
        exam_passout_year: exam.passout_year ?? null,
        exam_sections: exam.section_ids || (exam.section_id ? [exam.section_id] : []),
        student_college_id: stuProfile?.college_id ?? null,
        student_branch: stuProfile?.branch_code || stuProfile?.branch || null,
        student_passout_year: stuProfile?.year_of_passing || stuProfile?.passout_year || null,
        student_section: stuProfile?.section || stuProfile?.section_id || null,
      },
    });
    return;
  }

  // 1.2 ENFORCE STUDENT EMAIL VERIFICATION (Item 9) & RESOLVE STUDENT RECORD
  const candidateRoll = extractCandidateRoll(ht);
  let { data: studentRecords } = await supabase
    .from('students')
    .select('id, name, email, is_verified, roll_number, hall_ticket, college_id')
    .or(`hall_ticket.eq.${sanitizePostgrestValue(ht)},roll_number.eq.${sanitizePostgrestValue(ht)}${candidateRoll && candidateRoll !== ht ? `,hall_ticket.eq.${sanitizePostgrestValue(candidateRoll)},roll_number.eq.${sanitizePostgrestValue(candidateRoll)}` : ''}`)
    .limit(10);

  let studentRecord = studentRecords?.find((s: any) => isStudentEligibleForExam(s, exam)) || studentRecords?.[0];

  if (!studentRecord) {
    const { data: rosterRecords } = await supabase
      .from('student_roster')
      .select('*')
      .or(`roll_number.ilike.${sanitizePostgrestValue(ht)}${candidateRoll && candidateRoll !== ht ? `,roll_number.ilike.${sanitizePostgrestValue(candidateRoll)}` : ''}`)
      .limit(10);
    if (rosterRecords && rosterRecords.length > 0) {
      const matchedRoster = rosterRecords.find((r: any) => isStudentEligibleForExam(r, exam)) || rosterRecords[0];
      studentRecord = {
        id: matchedRoster.id,
        name: matchedRoster.name,
        email: matchedRoster.email,
        roll_number: matchedRoster.roll_number,
        hall_ticket: matchedRoster.roll_number,
        college_id: matchedRoster.college_id,
        is_verified: true,
      };
    }
  }

  if (studentRecord && studentRecord.is_verified === false) {
    res.status(403).json({
      success: false,
      error: 'Your student email is not verified. Please verify your email before starting this examination.',
      code: 'EMAIL_NOT_VERIFIED',
      email: studentRecord.email,
    });
    return;
  }

  const isGatePassInput = ht.startsWith('GP-STU-') || ht.startsWith('GP-CAND-') || ht.startsWith('GP-');
  if (isGatePassInput && studentRecord) {
    const storedStu = (studentRecord as any).student_gate_pass;
    const storedCand = (studentRecord as any).candidate_gate_pass;
    if ((!storedStu || storedStu.toUpperCase() !== ht) && (!storedCand || storedCand.toUpperCase() !== ht)) {
      res.status(404).json({
        success: false,
        error: 'Invalid or unissued gate pass.',
        code: 'INVALID_GATE_PASS',
      });
      return;
    }
  }

  const canonicalRoll = studentRecord?.roll_number || studentRecord?.hall_ticket || candidateRoll;
  const candidateDisplayName = studentRecord?.name || studentName?.trim() || canonicalRoll;
  const studentGatePass: string | null = (studentRecord as any)?.student_gate_pass || null;
  const candidateGatePass: string | null = (studentRecord as any)?.candidate_gate_pass || null;

  // 1.3 INSPECTOR START & WAITING LOBBY DISPATCH
  const isDemoExam = ec.includes('DEMO') || ec === 'CS2026';
  const effectiveEc = exam.exam_code || ec;
  const { getExamStartedState, isStudentReleasedInMemory, getAuthoritativeExamClock, syncExamClockFromDb } = await import('../services/socketService');
  syncExamClockFromDb(effectiveEc, exam);
  const startedState = getExamStartedState(ec) || getExamStartedState(effectiveEc);
  const memoryReleased = isStudentReleasedInMemory(ec, ht) || isStudentReleasedInMemory(effectiveEc, ht);
  const examStatusLower = String(exam.status || '').toLowerCase();
  const verifyClock = getAuthoritativeExamClock(
    effectiveEc,
    Math.max(60, Number(exam.duration_minutes || exam.duration || 60) * 60),
    exam.started_at ? new Date(exam.started_at).getTime() : null
  );
  const isExamPausedNow = Boolean(
    verifyClock.paused ||
    examStatusLower === 'paused' ||
    (exam.section_meta && typeof exam.section_meta === 'object' && (exam.section_meta as any).__control_state?.state === 'paused')
  );
  const isExamStoppedNow = Boolean(verifyClock.stopped || exam.is_active === false || examStatusLower === 'ended');
  const isExamStarted = Boolean(
    !isExamPausedNow &&
    !isExamStoppedNow &&
    (
      startedState ||
      exam.started_at ||
      exam.is_launched ||
      examStatusLower === 'live' ||
      examStatusLower === 'started' ||
      examStatusLower === 'in_progress'
    )
  );

  // 2. Time window check (schedule start_time is a formality when Admin/Inspector starts exam manually)
  const now = new Date();
  const startTime = new Date(exam.start_time);
  const endTime = new Date(exam.end_time);

  if (now < startTime && !isExamStarted && !memoryReleased && !isDemoExam) {
    const startIst = startTime.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    res.status(403).json({
      success: false,
      error: `This exam is scheduled to open at ${startIst} IST. Please return at the scheduled time.`,
      code: 'EXAM_NOT_YET_OPEN',
      scheduled_start_ist: `${startIst} IST`,
    });
    return;
  }

  if (now > endTime) {
    const endIst = endTime.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    res.status(403).json({
      success: false,
      error: `This exam window closed on ${endIst} IST. If the exam should still be open, ask the administrator to extend its closing time.`,
      code: 'EXAM_EXPIRED',
    });
    return;
  }

  // 3 & 5. Per-(examCode, candidate) mutex prevents concurrent double-clicks from creating duplicate lobby attempts
  const entryLockKey = `${ec}:${String(canonicalRoll || ht).toUpperCase().trim()}`;
  const prevEntryLock = inFlightEntryLocks.get(entryLockKey) || Promise.resolve();
  let releaseEntryLock!: () => void;
  const nextEntryLock = new Promise<void>((resolve) => {
    releaseEntryLock = resolve;
  });
  inFlightEntryLocks.set(entryLockKey, prevEntryLock.then(() => nextEntryLock));

  await prevEntryLock;
  try {
  // 3. Check for existing attempt (use limit(1) ordered desc so PGRST116 never hides an existing row)
  const { data: existingRows } = await supabase
    .from('exam_code_attempts')
    .select('id, status, score, max_score, start_time, override_reason')
    .or(`hall_ticket_no.eq.${sanitizePostgrestValue(ht)},hall_ticket_no.eq.${sanitizePostgrestValue(canonicalRoll)}`)
    .eq('exam_code', ec)
    .order('created_at', { ascending: false })
    .limit(1);
  const existing = Array.isArray(existingRows) && existingRows.length > 0 ? existingRows[0] : null;

  const { deviceId, tabId, providedToken } = getRequestDeviceMeta(req);

  if (existing) {
    if (existing.status === 'in_progress' || existing.status === 'active') {
      if (isExamStoppedNow) {
        res.status(403).json({
          success: false,
          valid: false,
          error: 'This examination has been closed by the administrator.',
          code: 'EXAM_ENDED',
        });
        return;
      }
      if (isExamPausedNow) {
        res.status(403).json({
          success: false,
          valid: false,
          paused: true,
          waiting_list: true,
          error: 'This examination is currently paused by the administrator/inspector. Please wait in the lobby until resumed.',
          code: 'EXAM_PAUSED',
          examDetails: {
            exam_code: exam.exam_code,
            exam_name: exam.exam_name,
            subject: exam.subject,
            duration_minutes: exam.duration_minutes,
            total_questions: exam.total_questions,
            end_time: exam.end_time,
            college: exam.college,
          },
        });
        return;
      }
      if (!isDemoExam && !isExamStarted && !memoryReleased) {
        res.status(403).json({
          success: false,
          valid: false,
          waiting_list: true,
          error: 'Your resume requires administrator or inspector permission because the examination is not currently started. Please wait in the lobby.',
          code: 'EXAM_NOT_STARTED_BY_INSPECTOR',
          attempt_id: existing.id,
          hallTicket: canonicalRoll,
          studentName: candidateDisplayName,
          examDetails: {
            exam_code: exam.exam_code,
            exam_name: exam.exam_name,
            subject: exam.subject,
            duration_minutes: exam.duration_minutes,
            total_questions: exam.total_questions,
            end_time: exam.end_time,
            college: exam.college,
          },
        });
        return;
      }
      const deviceConflict = checkConcurrentDeviceConflict({
        examCode: ec,
        hallTicket: canonicalRoll,
        deviceId,
        tabId,
        sessionToken: providedToken,
      });
      if (deviceConflict.conflict) {
        res.status(409).json({
          success: false,
          code: deviceConflict.code || 'CONCURRENT_DEVICE_ACTIVE',
          error: deviceConflict.message,
        });
        return;
      }

      // ── 1a: Concurrent-session block ──────────────────────────────────────
      // Issue a FRESH session_token so any previously-open browser is evicted.
      // The new token is returned to THIS caller; the old tab's token no longer
      // matches and will receive SESSION_EVICTED on its next save/submit call.
      const freshToken = generateSessionToken();
      await supabase
        .from('exam_code_attempts')
        .update({ session_token: freshToken, last_resumed_at: new Date().toISOString() })
        .eq('id', existing.id);

      evictPriorAttemptSockets({
        examCode: ec,
        hallTicket: canonicalRoll,
        attemptId: String(existing.id),
        sessionToken: freshToken,
        deviceId,
        tabId,
      });

      res.json({
        success: true,
        resumed: true,
        status: existing.status,
        is_released: true,
        attempt_id: existing.id,
        session_token: freshToken,
        server_time: Date.now(),
        server_start_time: existing.start_time ? new Date(existing.start_time).getTime() : Date.now(),
        hallTicket: canonicalRoll,
        studentName: candidateDisplayName,
        student_gate_pass: studentGatePass,
        candidate_gate_pass: candidateGatePass,
        examDetails: {
          exam_code: exam.exam_code,
          exam_name: exam.exam_name,
          subject: exam.subject,
          duration_minutes: exam.duration_minutes,
          total_questions: exam.total_questions,
          end_time: exam.end_time,
          college: exam.college,
        },
        message: 'Resuming your active session. Any other open tabs have been logged out.',
      });
      return;
    }

    if (existing.status === 'waiting_verification' || existing.status === 'in_lobby' || existing.status === 'released') {
      const deviceConflict = checkConcurrentDeviceConflict({
        examCode: ec,
        hallTicket: canonicalRoll,
        deviceId,
        tabId,
        sessionToken: providedToken,
      });
      if (deviceConflict.conflict) {
        res.status(409).json({
          success: false,
          code: deviceConflict.code || 'CONCURRENT_DEVICE_ACTIVE',
          error: deviceConflict.message,
        });
        return;
      }

      const freshToken = generateSessionToken();
      await supabase
        .from('exam_code_attempts')
        .update({ session_token: freshToken, last_resumed_at: new Date().toISOString() })
        .eq('id', existing.id);

      evictPriorAttemptSockets({
        examCode: ec,
        hallTicket: canonicalRoll,
        attemptId: String(existing.id),
        sessionToken: freshToken,
        deviceId,
        tabId,
      });

      const isRel = Boolean(isExamStarted || memoryReleased || existing.status === 'released' || existing.override_reason === 'status:released');
      if (!isDemoExam && !isRel) {
        res.status(403).json({
          success: false,
          valid: false,
          error: 'The inspector has not started this examination yet. Please wait in the waiting lobby.',
          code: 'EXAM_NOT_STARTED_BY_INSPECTOR',
          waiting_list: true,
          attempt_id: existing.id,
          session_token: freshToken,
          server_time: Date.now(),
          hallTicket: canonicalRoll,
          studentName: candidateDisplayName,
          student_gate_pass: studentGatePass,
          candidate_gate_pass: candidateGatePass,
          examDetails: {
            exam_code: exam.exam_code,
            exam_name: exam.exam_name,
            subject: exam.subject,
            duration_minutes: exam.duration_minutes,
            total_questions: exam.total_questions,
            end_time: exam.end_time,
            college: exam.college,
          },
        });
        return;
      }

      res.json({
        success: true,
        resumed: true,
        status: existing.status,
        is_released: isRel,
        attempt_id: existing.id,
        session_token: freshToken,
        server_time: Date.now(),
        server_start_time: existing.start_time ? new Date(existing.start_time).getTime() : null,
        hallTicket: canonicalRoll,
        studentName: candidateDisplayName,
        student_gate_pass: studentGatePass,
        candidate_gate_pass: candidateGatePass,
        examDetails: {
          exam_code: exam.exam_code,
          exam_name: exam.exam_name,
          subject: exam.subject,
          duration_minutes: exam.duration_minutes,
          total_questions: exam.total_questions,
          end_time: exam.end_time,
          college: exam.college,
        },
        message: 'You have been released by your exam supervisor. You may proceed to instructions.',
      });
      return;
    }

    if (existing.status === 'blocked' || existing.status === 'rejected' || existing.status === 'suspended') {
      res.status(403).json({
        success: false,
        error: existing.status === 'suspended'
          ? 'Your examination attempt was suspended due to camera obstruction or disconnection. Only an administrator or inspector can restart your attempt.'
          : existing.status === 'blocked'
          ? 'Your examination access has been suspended/blocked by an administrator.'
          : 'Your examination entry was rejected by the invigilator.',
        code: existing.status === 'suspended' ? 'ATTEMPT_SUSPENDED' : existing.status === 'blocked' ? 'ATTEMPT_BLOCKED' : 'ATTEMPT_REJECTED',
        status: existing.status,
      });
      return;
    }

    if (['terminated', 'Terminated - violation', 'terminated_cheating', 'terminated_violation'].includes(existing.status)) {
      res.status(403).json({
        success: false,
        error: 'Your examination attempt was terminated due to a security violation and cannot be restarted. Only an administrator can grant re-entry clearance.',
        code: 'ATTEMPT_TERMINATED',
        status: existing.status,
      });
      return;
    }

    res.status(409).json({
      success: false,
      error: 'You have already completed this exam. Each student can attempt only once.',
      code: 'ALREADY_ATTEMPTED',
    });
    return;
  }

  // 4. Check questions exist for this exam code
  const { count: qCount } = await supabase
    .from('questions_ec')
    .select('id', { count: 'exact', head: true })
    .eq('exam_code', effectiveEc);

  if (!qCount || qCount === 0) {
    res.status(400).json({
      success: false,
      error: 'This exam has no questions yet. Contact the administrator.',
      code: 'NO_QUESTIONS_ASSIGNED',
    });
    return;
  }

  // 5. Create attempt record in waiting_verification status — clock does NOT start yet
  const newToken = generateSessionToken();
  const attemptEndTime = exam.end_time || new Date(Date.now() + (exam.duration_minutes || 60) * 60000).toISOString();
  const startIso = new Date().toISOString();
  let { data: attempt, error: insertError } = await supabase
    .from('exam_code_attempts')
    .insert({
      hall_ticket_no: canonicalRoll,
      exam_code: ec,
      student_name: candidateDisplayName,
      status: 'waiting_verification',
      override_reason: 'status:waiting_verification',
      session_token: newToken,
      start_time: startIso,
      end_time: attemptEndTime,
    })
    .select()
    .maybeSingle();

  if (insertError && (insertError.code === '23514' || insertError.code === '23502')) {
    const fallback = await supabase
      .from('exam_code_attempts')
      .insert({
        hall_ticket_no: canonicalRoll,
        exam_code: ec,
        student_name: candidateDisplayName,
        status: 'in_progress',
        override_reason: 'status:waiting_verification',
        session_token: newToken,
        start_time: startIso,
        end_time: attemptEndTime,
      })
      .select()
      .maybeSingle();
    attempt = fallback.data;
    insertError = fallback.error;
  }

  if (insertError && String(insertError.code || '') === '23505') {
    // Another concurrent server instance won the race and inserted the row; recover it cleanly
    const { data: raceWinners } = await supabase
      .from('exam_code_attempts')
      .select('id, status, score, max_score, start_time, override_reason')
      .or(`hall_ticket_no.eq.${sanitizePostgrestValue(ht)},hall_ticket_no.eq.${sanitizePostgrestValue(canonicalRoll)}`)
      .eq('exam_code', ec)
      .order('created_at', { ascending: false })
      .limit(1);
    const raceExisting = Array.isArray(raceWinners) && raceWinners.length > 0 ? raceWinners[0] : null;
    if (raceExisting) {
      await supabase
        .from('exam_code_attempts')
        .update({ session_token: newToken, last_resumed_at: new Date().toISOString() })
        .eq('id', raceExisting.id);
      attempt = raceExisting;
      insertError = null;
    }
  }

  if (insertError || !attempt) {
    res.status(500).json({ success: false, error: 'Failed to create attempt. Please try again.' });
    return;
  }

  touchActiveExamClient({
    examCode: ec,
    hallTicket: canonicalRoll,
    attemptId: String(attempt.id),
    deviceId,
    tabId,
    sessionToken: newToken,
  });

  const isReleasedNow = Boolean(isExamStarted || memoryReleased);
  if (!isDemoExam && !isReleasedNow) {
    res.status(403).json({
      success: false,
      valid: false,
      error: 'The inspector has not started this examination yet. Please wait in the waiting lobby.',
      code: 'EXAM_NOT_STARTED_BY_INSPECTOR',
      waiting_list: true,
      attempt_id: attempt.id,
      session_token: newToken,
      server_time: Date.now(),
      hallTicket: canonicalRoll,
      studentName: candidateDisplayName,
      student_gate_pass: studentGatePass,
      candidate_gate_pass: candidateGatePass,
      examDetails: {
        exam_code: exam.exam_code,
        exam_name: exam.exam_name,
        subject: exam.subject,
        duration_minutes: exam.duration_minutes,
        total_questions: exam.total_questions,
        end_time: exam.end_time,
        college: exam.college,
      },
    });
    return;
  }

  res.json({
    success: true,
    valid: true,
    resumed: false,
    status: isExamStarted ? 'in_progress' : 'waiting_verification',
    is_released: isReleasedNow,
    attempt_id: attempt.id,
    session_token: newToken,
    server_time: Date.now(),
    server_start_time: null,
    hallTicket: canonicalRoll,
    studentName: candidateDisplayName,
    student_gate_pass: studentGatePass,
    candidate_gate_pass: candidateGatePass,
    examDetails: {
      exam_code: exam.exam_code,
      exam_name: exam.exam_name,
      subject: exam.subject,
      duration_minutes: exam.duration_minutes,
      total_questions: exam.total_questions,
      end_time: exam.end_time,
      college: exam.college,
    },
    message: isReleasedNow
      ? 'You have been released by your exam supervisor. You may proceed to instructions.'
      : 'Registered in Waiting Hall. Please wait for an administrator or inspector to release you.',
  });
  } finally {
    releaseEntryLock();
    if (inFlightEntryLocks.get(entryLockKey) === nextEntryLock) {
      inFlightEntryLocks.delete(entryLockKey);
    }
  }
}

// ─────────────────────────────────────────────
// QUESTIONS FOR EXAM CODE
// ─────────────────────────────────────────────

/**
 * Formats and deterministically shuffles candidate questions with zero answer/explanation leaks
 * and computes per-student option_id -> master key mappings.
 */
export function buildFormattedStudentQuestions(params: {
  orderedQuestions: any[];
  effectiveCode: string;
  canonicalCandidate: string;
  exam: any;
  persistedOptionOrders?: Record<string, any> | null;
}): {
  sanitizedQuestions: any[];
  optionOrdersMap: Record<string, Record<string, string>>;
} {
  const { orderedQuestions, effectiveCode, canonicalCandidate, exam, persistedOptionOrders } = params;
  const studentIdentifier = `${canonicalCandidate}_${effectiveCode}`;
  const optionOrdersMap: Record<string, Record<string, string>> = {};
  const shouldShuffleOptions = (exam as any)?.shuffle_options !== false;

  const sanitizedQuestions = orderedQuestions.map((q: any) => {
    const studentSeed = `${studentIdentifier}_${q.id}`;
    const opts = [
      { key: 'A', text: q.option_a },
      { key: 'B', text: q.option_b },
      { key: 'C', text: q.option_c },
      { key: 'D', text: q.option_d },
    ].filter((o) => o.text !== undefined && o.text !== null && String(o.text).trim().length > 0);

    const shuffledOpts = shouldShuffleOptions
      ? shuffleOptionsWithPinning(opts, q.pinned_options, studentSeed)
      : opts;
    const persistedQMap = persistedOptionOrders?.[String(q.id)];
    const reversePersistedKeyToOptId: Record<string, string> = {};
    if (persistedQMap && typeof persistedQMap === 'object') {
      for (const [optId, masterKey] of Object.entries(persistedQMap)) {
        reversePersistedKeyToOptId[String(masterKey)] = String(optId);
      }
    }
    const qOptMap: Record<string, string> = {};
    for (const o of shuffledOpts) {
      const optId = reversePersistedKeyToOptId[o.key] || makeOptionId(effectiveCode, canonicalCandidate, String(q.id), o.key);
      qOptMap[optId] = o.key;
    }
    optionOrdersMap[String(q.id)] = qOptMap;
    const { correct_answer, correct_option, explanation, ...safeQ } = q;
    const rawTypeLower = String(q.question_type || q.type || '').toLowerCase();
    const isEssayType = rawTypeLower === 'essay' || rawTypeLower === 'writing' || rawTypeLower === 'subjective' || rawTypeLower === 'descriptive';
    const hasRealMcqOpts = opts.length >= 2;
    const rawType = isEssayType
      ? 'essay'
      : (rawTypeLower === 'coding' || rawTypeLower === 'code' || ((q.test_cases?.length || q.starter_code) && !hasRealMcqOpts))
        ? 'code'
        : rawTypeLower === 'aptitude'
          ? 'aptitude'
          : 'mcq';

    const diagramTag = Array.isArray(q.tags)
      ? q.tags.find((t: any) => String(t).startsWith('diagram:'))
      : null;
    const resolvedDiagramUrl = q.diagram_url || q.image_url || (diagramTag ? String(diagramTag).slice('diagram:'.length) : null);

    // Mask expected_output on hidden test cases to protect problem integrity
    const candidateTestCases = Array.isArray(q.test_cases)
      ? q.test_cases.map((tc: any, tcIdx: number) => ({
        id: tc.id || `tc_${tcIdx + 1}`,
        input_text: tc.input_text ?? tc.input ?? '',
        expected_output: tc.is_hidden ? undefined : (tc.expected_output ?? tc.output ?? ''),
        is_hidden: Boolean(tc.is_hidden),
        marks: Number(tc.marks || 1),
      }))
      : [];

    return {
      ...safeQ,
      diagram_url: resolvedDiagramUrl,
      image_url: resolvedDiagramUrl,
      question_type: rawType,
      type: rawType,
      test_cases: candidateTestCases,
      options: (rawType === 'code' || rawType === 'essay') ? [] : shuffledOpts.map((o) => o.text),
      option_ids: (rawType === 'code' || rawType === 'essay') ? [] : shuffledOpts.map((o) => reversePersistedKeyToOptId[o.key] || makeOptionId(effectiveCode, canonicalCandidate, String(q.id), o.key)),
      option_items: (rawType === 'code' || rawType === 'essay') ? [] : shuffledOpts.map((o) => ({
        id: reversePersistedKeyToOptId[o.key] || makeOptionId(effectiveCode, canonicalCandidate, String(q.id), o.key),
        text: o.text,
      })),
      option_a: (rawType === 'code' || rawType === 'essay') ? null : (shuffledOpts[0]?.text ?? null),
      option_b: (rawType === 'code' || rawType === 'essay') ? null : (shuffledOpts[1]?.text ?? null),
      option_c: (rawType === 'code' || rawType === 'essay') ? null : (shuffledOpts[2]?.text ?? null),
      option_d: (rawType === 'code' || rawType === 'essay') ? null : (shuffledOpts[3]?.text ?? null),
      word_limit_min: q.word_limit_min ?? (rawType === 'essay' ? 150 : undefined),
      word_limit_max: q.word_limit_max ?? (rawType === 'essay' ? 200 : undefined),
      penalty: Number(q.penalty ?? q.negative_marks ?? 0),
    };
  });

  return { sanitizedQuestions, optionOrdersMap };
}

/**
 * GET /api/exam-code/:code/questions
 * Returns questions (WITHOUT correct_answer) for an active exam
 */
export async function getExamCodeQuestions(req: Request, res: Response): Promise<void> {
  if (isMobileExamRequest(req)) {
    res.status(403).json({
      success: false,
      code: 'MOBILE_DEVICE_BLOCKED',
      error: 'This examination cannot be opened on a mobile phone or tablet. Open on a desktop or laptop computer.',
    });
    return;
  }
  const { code } = req.params;
  const session_token = (req.query.session_token || req.query.sessionToken) as string | undefined;
  const ec = String(code).toUpperCase();

  // 1. Fast cached exam lookup (with alt character fallback)
  let exam: any = await getExamByCodeCached(ec);
  if (!exam) {
    const altCodes = [
      ec.replace(/5/g, 'S'),
      ec.replace(/S/g, '5'),
      ec.replace(/0/g, 'O'),
      ec.replace(/O/g, '0'),
    ].filter((c) => c !== ec);

    for (const alt of altCodes) {
      exam = await getExamByCodeCached(alt);
      if (exam) break;
    }
  }

  if (!exam) {
    res.status(404).json({ success: false, error: 'Exam not found or unavailable', code: 'EXAM_NOT_FOUND' });
    return;
  }

  // 1.1 Enforce targeting (Return 404 so untargeted students cannot tell exam exists)
  const attemptId = (req.query.attemptId || req.query.attempt_id) as string | undefined;
  let studentHt = (req.query.hallTicket || req.query.hall_ticket || req.query.candidateId || (req as any).student?.hallTicket || (req as any).student?.rollNumber) as string | undefined;
  if (!studentHt && attemptId) {
    const { data: att } = await supabase
      .from('exam_code_attempts')
      .select('hall_ticket_no')
      .eq('id', attemptId)
      .maybeSingle();
    studentHt = att?.hall_ticket_no;
  }

  const isEligible = await validateStudentEligibility(exam, studentHt);
  if (!isEligible) {
    res.status(404).json({ success: false, error: 'Exam not found or unavailable for your section', code: 'EXAM_NOT_FOUND' });
    return;
  }

  // ── 1a: verify session token & fetch attempt record for persisted orders/timers ──
  let activeAttemptRecord: any = null;
  if (attemptId) {
    const tokenCheck = await verifyAttemptToken(String(attemptId ?? ""), String(code), session_token ? String(session_token) : undefined);
    if (!tokenCheck.valid) {
      if (tokenCheck.evicted) {
        res.status(409).json({ success: false, error: 'Your session was taken over from another device. Please log in again.', code: 'SESSION_EVICTED' });
      } else if (tokenCheck.terminated) {
        res.status(403).json({ success: false, error: 'This exam session has already ended.', code: 'SESSION_ENDED' });
      } else {
        res.status(403).json({ success: false, error: 'Invalid or expired attempt', code: 'INVALID_ATTEMPT' });
      }
      return;
    }
    activeAttemptRecord = tokenCheck.attempt;
  } else if (studentHt) {
    const { data: attRec } = await supabase
      .from('exam_code_attempts')
      .select('id, hall_ticket_no, section_timers, option_orders, topic_breakdown')
      .eq('exam_code', exam.exam_code || ec)
      .eq('hall_ticket_no', String(studentHt).toUpperCase().trim())
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    activeAttemptRecord = attRec || null;
  }

  if (activeAttemptRecord && (studentHt || activeAttemptRecord.hall_ticket_no)) {
    const reqMeta = getRequestDeviceMeta(req);
    touchActiveExamClient({
      examCode: exam.exam_code || ec,
      hallTicket: String(activeAttemptRecord.hall_ticket_no || studentHt),
      attemptId: String(activeAttemptRecord.id),
      deviceId: reqMeta.deviceId,
      tabId: reqMeta.tabId,
      sessionToken: session_token ? String(session_token) : undefined,
    });
  }

  const effectiveCode = exam.exam_code || ec;
  let questions: any[];
  try {
    questions = await getQuestionsForExamCached(effectiveCode);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch questions' });
    return;
  }

  // Questions shuffled strictly WITHIN each section; persisted order honored across refresh
  const canonicalCandidate = String(
    studentHt ||
    activeAttemptRecord?.hall_ticket_no ||
    req.query.candidateId ||
    attemptId ||
    req.query.hallTicket ||
    'GUEST'
  ).toUpperCase().trim();
  const studentIdentifier = `${canonicalCandidate}_${effectiveCode}`;
  const persistedTimers =
    activeAttemptRecord?.section_timers ||
    activeAttemptRecord?.topic_breakdown?.__section_timers ||
    null;
  const persistedOrder = persistedTimers?.__meta?.question_order;
  const shouldShuffleQuestions = (exam as any)?.shuffle_questions !== false && (exam as any)?.is_randomized !== false;
  const orderedQuestions = shuffleQuestionsWithinSections(
    questions || [],
    exam?.section_meta,
    `${studentIdentifier}_qorder`,
    Array.isArray(persistedOrder) ? persistedOrder : undefined,
    shouldShuffleQuestions,
  );

  const persistedOptionOrdersMap =
    activeAttemptRecord?.option_orders ||
    persistedTimers?.__meta?.option_orders ||
    null;
  const { sanitizedQuestions, optionOrdersMap } = buildFormattedStudentQuestions({
    orderedQuestions,
    effectiveCode,
    canonicalCandidate,
    exam,
    persistedOptionOrders: persistedOptionOrdersMap,
  });

    const sectionSummary = buildExamSectionSummary(sanitizedQuestions, exam?.section_meta);
    const totalDurSecs = Number(exam?.duration_minutes || exam?.duration || 60) * 60;
    const { getAuthoritativeExamClock, syncExamClockFromDb } = await import('../services/socketService');
    syncExamClockFromDb(effectiveCode, exam);
    const examClock = getAuthoritativeExamClock(
      effectiveCode,
      totalDurSecs,
      exam?.started_at ? new Date(exam.started_at).getTime() : null,
      Math.max(0, Number(activeAttemptRecord?.time_extended_seconds || 0))
    );
    const syncedTimers = syncServerSectionTimers(
      persistedTimers,
      sanitizedQuestions,
      sectionSummary,
      totalDurSecs,
      Date.now(),
      undefined,
      {
        isPaused: examClock.paused,
        pausedAtMs: examClock.paused_at_ms,
        accumulatedPausedMs: examClock.accumulated_paused_ms,
        maxTotalRemainingSeconds: examClock.remaining_seconds,
        examEndMs: examClock.adjusted_end_time_ms,
      }
    );
    syncedTimers.__meta = {
      question_order: sanitizedQuestions.map((sq: any) => String(sq.id)),
      option_orders: optionOrdersMap,
    };

    if (activeAttemptRecord?.id) {
      try {
        const { error: stErr } = await supabase
          .from('exam_code_attempts')
          .update({ section_timers: syncedTimers, option_orders: optionOrdersMap })
          .eq('id', activeAttemptRecord.id);
        if (stErr) {
          const retryTimers = await supabase
            .from('exam_code_attempts')
            .update({ section_timers: syncedTimers })
            .eq('id', activeAttemptRecord.id);
          if (retryTimers.error) {
            const prevTb =
              activeAttemptRecord.topic_breakdown && typeof activeAttemptRecord.topic_breakdown === 'object'
                ? activeAttemptRecord.topic_breakdown
                : {};
            await supabase
              .from('exam_code_attempts')
              .update({ topic_breakdown: { ...prevTb, __section_timers: syncedTimers } })
              .eq('id', activeAttemptRecord.id);
          }
        }
      } catch { /* best-effort persist */ }
    }

    const activeQuestions = filterQuestionsForActiveSection(sanitizedQuestions, syncedTimers.active_section);
    res.json({
      success: true,
      server_shuffled: shouldShuffleQuestions || ((exam as any)?.shuffle_options !== false),
      questions_shuffled: shouldShuffleQuestions,
      options_shuffled: (exam as any)?.shuffle_options !== false,
      section_summary: sectionSummary,
      section_timers: stripSectionTimersForClient(syncedTimers),
      active_section: syncedTimers.active_section,
      server_clock: examClock,
      remaining_seconds: examClock.remaining_seconds,
      adjusted_end_time_ms: examClock.adjusted_end_time_ms,
      paused: examClock.paused,
      stopped: examClock.stopped,
      questions: activeQuestions,
      total: sanitizedQuestions.length,
    });
}

/**
 * POST /api/exam-code/:code/submit
 * Grades and saves the final attempt
 */
export async function submitExamCodeAttempt(req: Request, res: Response): Promise<void> {
  const code = String(req.params.code || req.body?.examCode || req.body?.exam_code || '').toUpperCase();
  const attemptId = req.body.attemptId || req.body.attempt_id;
  const { answers, codeAnswers, violationCount, session_token } = req.body;
  const timeTakenSeconds = req.body.timeTakenSeconds ?? req.body.time_taken_seconds ?? 0;
  const candidateId = req.body.candidateId || req.body.hallTicket || req.body.hall_ticket;

  // Look up exam to check targeting
  let { data: exam } = await supabase
    .from('exam_codes')
    .select('*')
    .eq('exam_code', code)
    .maybeSingle();

  if (!exam) {
    const altCodes = [
      code.replace(/5/g, 'S'),
      code.replace(/S/g, '5'),
      code.replace(/0/g, 'O'),
      code.replace(/O/g, '0'),
    ].filter((c) => c !== code);

    for (const alt of altCodes) {
      const { data: altExam } = await supabase
        .from('exam_codes')
        .select('*')
        .eq('exam_code', alt)
        .maybeSingle();
      if (altExam) {
        exam = altExam;
        break;
      }
    }
  }

  if (!exam) {
    res.status(404).json({ success: false, error: 'Exam not found or unavailable', code: 'EXAM_NOT_FOUND' });
    return;
  }

  const effectiveCode = exam.exam_code || code;
  let attempt: any = null;

  // ── 1a & 1.4: verify session token or locate attempt by candidateId ──
  if (attemptId && session_token) {
    const tokenCheck = await verifyAttemptToken(String(attemptId ?? ""), String(effectiveCode), session_token ? String(session_token) : undefined);
    if (!tokenCheck.valid) {
      if (tokenCheck.evicted) {
        res.status(409).json({ success: false, error: 'Your session was taken over from another device.', code: 'SESSION_EVICTED' });
        return;
      }
      if (!tokenCheck.terminated && !tokenCheck.attempt) {
        res.status(404).json({ success: false, error: 'Attempt not found' });
        return;
      }
    }
    attempt = tokenCheck.attempt;
  } else if (attemptId) {
    const { data } = await supabase
      .from('exam_code_attempts')
      .select('*')
      .eq('id', attemptId)
      .maybeSingle();
    attempt = data;
  } else if (candidateId) {
    const { data } = await supabase
      .from('exam_code_attempts')
      .select('*')
      .eq('exam_code', effectiveCode)
      .or(`hall_ticket.eq.${candidateId},hall_ticket_no.eq.${candidateId}`)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    attempt = data;
  }

  if (!attempt) {
    res.status(404).json({ success: false, error: 'Attempt not found' });
    return;
  }

  // Enforce targeting check (Return 404 for ineligible/unauthenticated)
  const studentHt = attempt?.hall_ticket_no || candidateId;
  const isEligible = await validateStudentEligibility(exam, studentHt);
  if (!isEligible) {
    res.status(404).json({ success: false, error: 'Exam not found or unavailable for your section', code: 'EXAM_NOT_FOUND' });
    return;
  }

  const reqMetaResume = getRequestDeviceMeta(req);
  touchActiveExamClient({
    examCode: code,
    hallTicket: String(studentHt || attempt.hall_ticket_no || ''),
    attemptId: String(attempt.id),
    deviceId: reqMetaResume.deviceId,
    tabId: reqMetaResume.tabId,
    sessionToken: session_token ? String(session_token) : undefined,
  });
  if (['completed', 'submitted', 'auto_submitted_expired'].includes(String(attempt.status || ''))) {
    let scoreVal = Number(attempt.score ?? 0);
    let maxVal = Number(attempt.max_score ?? 100);
    let correctVal = Number(attempt.correct_count ?? 0);
    let wrongVal = Number(attempt.wrong_count ?? 0);
    if (correctVal === 0 && wrongVal === 0 && hasResolvableOptionOrdersForReadRecompute(attempt)) {
      const recomputed = await recomputeAttemptCountsFromSavedAnswers({
        ...attempt,
        exam_code: effectiveCode,
        hall_ticket_no: attempt.hall_ticket_no || attempt.hall_ticket || candidateId,
      });
      if (recomputed.correctCount > 0 || recomputed.wrongCount > 0) {
        correctVal = recomputed.correctCount;
        wrongVal = recomputed.wrongCount;
        if (scoreVal === 0 && recomputed.score > 0) scoreVal = recomputed.score;
        if (recomputed.maxScore > 0) maxVal = recomputed.maxScore;
        supabase
          .from('exam_code_attempts')
          .update({
            score: scoreVal,
            max_score: maxVal,
            correct_count: correctVal,
            wrong_count: wrongVal,
            topic_breakdown: recomputed.topicBreakdown,
          })
          .eq('id', attempt.id)
          .then(() => {});
      }
    }
    const timeVal = attempt.time_taken_seconds ?? 0;
    const isHiddenAlready = (exam as any)?.results_published === false;
    const isPublishedAlready = !isHiddenAlready;
    const pctAlready = maxVal > 0 ? Math.round((scoreVal / maxVal) * 100) : 0;
    const unansweredAlready = Number(
      attempt.unanswered_count ??
      (attempt.topic_breakdown as any)?.__counts?.unanswered ??
      0
    );
    res.status(200).json({
      success: true,
      alreadySubmitted: true,
      status: attempt.status,
      results_published: isPublishedAlready,
      score: isHiddenAlready ? null : scoreVal,
      totalMarks: maxVal,
      correctCount: isHiddenAlready ? null : correctVal,
      wrongCount: isHiddenAlready ? null : wrongVal,
      timeTakenSeconds: timeVal,
      result: {
        results_published: isPublishedAlready,
        score: isHiddenAlready ? null : scoreVal,
        totalMarks: maxVal,
        max_score: maxVal,
        percentage: isHiddenAlready ? null : pctAlready,
        correctAnswers: isHiddenAlready ? null : correctVal,
        correct_count: isHiddenAlready ? null : correctVal,
        wrongAnswers: isHiddenAlready ? null : wrongVal,
        wrong_count: isHiddenAlready ? null : wrongVal,
        unanswered: isHiddenAlready ? null : unansweredAlready,
        timeTaken: timeVal,
        time_taken_seconds: timeVal,
        status: attempt.status,
      },
      message: 'Submission already recorded safely.',
    });
    return;
  }

  // ── 1.5 Server-Authoritative Timer & Grace Period (30s) Enforcement ──
  const submissionLockKey = `${effectiveCode}:${attempt.id}`;
  const inFlightSubmit = inFlightSubmissions.get(submissionLockKey);
  if (inFlightSubmit) {
    const resultPayload = await inFlightSubmit;
    res.json(resultPayload);
    return;
  }

  const processSubmission = async (): Promise<{ statusCode: number; body: any }> => {
    const durationMinutes = exam?.duration_minutes || 60;
    const extraTime = attempt.extra_time_seconds || 0;
    const totalAllowedSec = durationMinutes * 60 + extraTime;
    const startTime = attempt.start_time ? new Date(attempt.start_time).getTime() : (attempt.created_at ? new Date(attempt.created_at).getTime() : Date.now());
    const allowedEndTime = startTime + (totalAllowedSec * 1000) + (30 * 1000); // 30s grace window
    const isGraceExpired = Date.now() > allowedEndTime;

    // Merge buffered partial answers from server with final submitted answers
    const finalAnswers: Record<string, any> = {
      ...((attempt.partial_answers as Record<string, any>) || {}),
      ...(answers || {}),
    };

    // Fetch questions with correct answers for server-authoritative grading (cached single-flight)
    let questions: any[] | null = null;
    try {
      questions = await getQuestionsForExamCached(effectiveCode);
    } catch {
      questions = null;
    }

    if (!questions) {
      return { statusCode: 500, body: { success: false, error: 'Could not fetch questions for grading' } };
    }

  // ── 1.5 Pure Server-Authoritative Scoring & Negative Marking ──
  const canonicalCandidate = String(attempt.hall_ticket_no || attempt.hall_ticket || candidateId || attempt.id || 'student').toUpperCase().trim();
  const studentIdentifier = `${canonicalCandidate}_${effectiveCode}`;
  const evalSummary = await recomputeAttemptCountsFromSavedAnswers(
    { ...attempt, exam_code: effectiveCode, hall_ticket_no: canonicalCandidate },
    questions,
    finalAnswers,
    codeAnswers
  );
  const totalScore = evalSummary.score;
  const maxScore = evalSummary.maxScore;
  const correctCount = evalSummary.correctCount;
  const wrongCount = evalSummary.wrongCount;
  const unansweredCount = evalSummary.unansweredCount;
  const mcqScore = evalSummary.score;
  const mcqMaxScore = evalSummary.mcqMaxScore;
  const codingQuestionsList = evalSummary.codingQuestions;
  const topicBreakdown: Record<string, any> = {
    ...evalSummary.topicBreakdown,
    __counts: {
      correct: correctCount,
      wrong: wrongCount,
      unanswered: unansweredCount,
      max_score: maxScore,
    },
  };

  const vCount = Number(attempt.violation_count || 0);
  const adminMaxViolations = Number((exam as any)?.max_violations) > 0 ? Number((exam as any).max_violations) : 3;
  // Server-only termination determination: NEVER trust client req.body.is_terminated / auto_submit / force_submit flags.
  const isTerminatedViolation =
    attempt.status === 'terminated_cheating' ||
    attempt.status === 'terminated_violation' ||
    vCount >= adminMaxViolations;

  const finalStatus = isTerminatedViolation
    ? 'terminated_cheating'
    : isGraceExpired
      ? 'auto_submitted_expired'
      : 'completed';

  // Server-authoritative section-lock check on /submit (#1):
  // Sync live timers against authoritative server examEndMs so locked sections auto-submit cleanly at 00:00 without freezing.
  const { getAuthoritativeExamClock, syncExamClockFromDb } = await import('../services/socketService');
  syncExamClockFromDb(effectiveCode, exam);
  const submitClock = getAuthoritativeExamClock(
    effectiveCode,
    durationMinutes * 60,
    (exam as any)?.started_at ? new Date((exam as any).started_at).getTime() : startTime,
    Math.max(0, Number(attempt?.time_extended_seconds || 0))
  );
  const isAttemptClockExpired = !submitClock.paused && (
    submitClock.stopped ||
    submitClock.remaining_seconds <= 5 ||
    (Number.isFinite(startTime) && (startTime + totalAllowedSec * 1000) - Date.now() <= 5000)
  );
  const proctorSubmitCfg = resolveExamProctoringConfig(exam);
  const camBlockSubmit = proctorSubmitCfg.proctoring_enabled
    ? isAttemptCameraBlocked(effectiveCode, { attemptId: attempt.id, hallTicket: studentHt }, attempt)
    : { blocked: false, reason: '' };
  const examEndCheckMsEarly = (exam as any)?.server_end_time
    ? new Date((exam as any).server_end_time).getTime()
    : (exam as any)?.end_time
      ? new Date((exam as any).end_time).getTime()
      : NaN;
  const isExamWindowClosedEarly = Number.isFinite(examEndCheckMsEarly) && Date.now() >= examEndCheckMsEarly;
  const verifiedStaffCallerEarly = Boolean(
    (req as any).admin && ['super_admin', 'admin', 'inspector'].includes(String((req as any).admin.role || ''))
  );
  if (
    camBlockSubmit.blocked &&
    !isTerminatedViolation &&
    !isAttemptClockExpired &&
    !isGraceExpired &&
    !isExamWindowClosedEarly &&
    !verifiedStaffCallerEarly
  ) {
    return {
      statusCode: 403,
      body: {
        success: false,
        code: 'CAMERA_BLOCKED',
        error: 'Camera is off, blocked, covered, or permission removed. Restore live video before submitting.',
      },
    };
  }
  let liveSectionTimersForSubmit = attempt.section_timers;
  try {
    if (questions && questions.length > 0 && liveSectionTimersForSubmit) {
      const sectionSummarySubmit = buildExamSectionSummary(questions, (exam as any)?.section_meta);
      liveSectionTimersForSubmit = syncServerSectionTimers(
        liveSectionTimersForSubmit,
        questions,
        sectionSummarySubmit,
        durationMinutes * 60,
        Date.now(),
        undefined,
        {
          isPaused: submitClock.paused,
          pausedAtMs: submitClock.paused_at_ms,
          accumulatedPausedMs: submitClock.accumulated_paused_ms,
          maxTotalRemainingSeconds: submitClock.remaining_seconds,
          examEndMs: submitClock.adjusted_end_time_ms,
        }
      );
    }
  } catch { /* fallback to saved timers */ }

  const verifiedStaffCaller = Boolean(
    (req as any).admin && ['super_admin', 'admin', 'inspector'].includes(String((req as any).admin.role || ''))
  );
  const examEndCheckMs = (exam as any)?.server_end_time
    ? new Date((exam as any).server_end_time).getTime()
    : (exam as any)?.end_time
      ? new Date((exam as any).end_time).getTime()
      : NaN;
  const isExamWindowClosed = Number.isFinite(examEndCheckMs) && Date.now() >= examEndCheckMs;
  const isBypassSubmit = Boolean(
    isTerminatedViolation ||
    isGraceExpired ||
    isAttemptClockExpired ||
    isExamWindowClosed ||
    verifiedStaffCaller ||
    (exam as any)?.strict_section_lock === false
  );
  if (!isBypassSubmit && liveSectionTimersForSubmit && typeof liveSectionTimersForSubmit === 'object' && (liveSectionTimersForSubmit as any).sections) {
    const secs = (liveSectionTimersForSubmit as any).sections as Record<string, any>;
    const remainingActiveEntry = Object.entries(secs).find(([, st]) => {
      if (!st) return false;
      const status = String(st.status || '').toLowerCase();
      return (status === 'active' || status === 'pending') && Number(st.remaining_seconds ?? 0) > 3;
    });
    if (remainingActiveEntry) {
      const [secName, st] = remainingActiveEntry;
      return {
        statusCode: 409,
        body: {
          success: false,
          code: 'SECTION_TIMER_ACTIVE',
          active_section: secName,
          remaining_seconds: Math.ceil(Number(st.remaining_seconds ?? 0)),
          error: `Cannot submit early while section "${secName}" still has time remaining (${Math.ceil(Number(st.remaining_seconds ?? 0))}s left).`,
        },
      };
    }
  }

  const terminationReason = isTerminatedViolation
    ? (req.body.termination_reason || req.body.notes || 'Exam security lockdown violation')
    : null;

  // Server-authoritative duration: NEVER trust client-supplied time_taken_seconds
  const serverTimeTakenSeconds = Math.max(0, Math.round((Date.now() - startTime) / 1000));
  // Update attempt record (persist unanswered_count with safe fallback if column not yet migrated)
  const baseAttemptUpdate: Record<string, any> = {
    status: finalStatus,
    override_reason: terminationReason,
    end_time: new Date().toISOString(),
    score: totalScore,
    max_score: maxScore,
    correct_count: correctCount,
    wrong_count: wrongCount,
    answers: finalAnswers,
    code_answers: codeAnswers || {},
    time_taken_seconds: serverTimeTakenSeconds,
    topic_breakdown: topicBreakdown,
    violation_count: vCount,
    session_token: isTerminatedViolation ? null : attempt.session_token,
  };
  let submitUpdPayload: Record<string, any> = { ...baseAttemptUpdate, unanswered_count: unansweredCount };
  let { error: updateError } = await supabase
    .from('exam_code_attempts')
    .update(submitUpdPayload)
    .eq('id', attempt.id);
  if (updateError && /unanswered_count/i.test(String(updateError.message || ''))) {
    submitUpdPayload = { ...baseAttemptUpdate };
    const retry = await supabase
      .from('exam_code_attempts')
      .update(submitUpdPayload)
      .eq('id', attempt.id);
    updateError = retry.error;
  }
  if (
    updateError &&
    (/23514|status_check|check constraint/i.test(String(updateError.message || '') + String(updateError.code || ''))) &&
    ['auto_submitted_violation', 'suspended', 'terminated_violation'].includes(String(submitUpdPayload.status || ''))
  ) {
    submitUpdPayload = { ...submitUpdPayload, status: 'terminated_cheating' };
    const retryCheck = await supabase.from('exam_code_attempts').update(submitUpdPayload).eq('id', attempt.id);
    updateError = retryCheck.error;
  }

  if (updateError) { return { statusCode: 500, body: { success: false, error: updateError.message } }; }

  clearAttemptCameraState(effectiveCode, { attemptId: attempt.id, hallTicket: studentHt });

  // Clear leaderboard & exam caches for fresh rank computation immediately
  try {
    leaderboardCache.delete(code);
    invalidateExamCaches(effectiveCode);
  } catch { }

  // Run secondary DB persistence & rank lookup in parallel (cutting multi-second sequential RTT delays)
  const postPersistTasks: Promise<any>[] = [];

  if (isTerminatedViolation) {
    postPersistTasks.push(
      Promise.resolve(
        supabase.from('audit_log').insert({
          admin_id: 'system',
          action: 'STUDENT_EXAM_TERMINATED_VIOLATION',
          target_table: 'exam_code_attempts',
          target_id: attempt.id,
          payload: {
            user_id: studentHt || 'student',
            role: 'student',
            target: `exam_code_attempts:${attempt.id}`,
            exam_code: code,
            hall_ticket: studentHt,
            reason: terminationReason,
            answers_saved: Object.keys(finalAnswers).length,
            timestamp: new Date().toISOString(),
          },
          created_at: new Date().toISOString(),
        })
      ).catch(() => {})
    );
    if (studentHt) {
      postPersistTasks.push(
        Promise.resolve(
          supabase
            .from('students')
            .update({ active_session_id: null })
            .or(`hall_ticket.eq.${studentHt},roll_number.eq.${studentHt}`)
        ).catch(() => {})
      );
    }
  }

  postPersistTasks.push(
    (async () => {
      try {
        const baseResultInsert: Record<string, any> = {
          attempt_id: attempt.id,
          exam_id: attempt.exam_code,
          exam_code: attempt.exam_code,
          student_id: attempt.hall_ticket_no,
          student_name: attempt.student_name,
          score: totalScore,
          max_score: maxScore,
          correct_count: correctCount,
          wrong_count: wrongCount,
          percentage: maxScore > 0 ? Math.round((totalScore / maxScore) * 100) : 0,
          status: finalStatus,
          answers: finalAnswers,
          time_taken_seconds: serverTimeTakenSeconds,
          submitted_at: new Date().toISOString(),
        };
        const { error: resErr } = await supabase.from('results').insert({ ...baseResultInsert, unanswered_count: unansweredCount });
        if (resErr && /unanswered_count/i.test(String(resErr.message || ''))) {
          await supabase.from('results').insert(baseResultInsert);
        }
      } catch { }
    })()
  );

  const rankLookupPromise = (async () => {
    try {
      const { data: allAttempts } = await supabase
        .from('exam_code_attempts')
        .select('id, hall_ticket_no, student_name, score, max_score, time_taken_seconds, status')
        .eq('exam_code', effectiveCode)
        .in('status', ['completed', 'submitted', 'auto_submitted_expired']);
      return Array.isArray(allAttempts) ? allAttempts : [];
    } catch {
      return [];
    }
  })();

  // Cap synchronous AI essay hook to 1.5s; slow evaluations finish smoothly via background queue without stalling submit
  let essayEvaluationSummary: any = null;
  const essayQs = questions.filter((q: any) => {
    const t = String(q.question_type || q.type || '').toLowerCase();
    return t === 'essay' || t === 'writing' || t === 'subjective' || t === 'descriptive';
  });
  if (essayQs.length > 0) {
    try {
      const hasLiveAiKey = Boolean(String(process.env.OPENAI_API_KEY || '').trim() || String(process.env.GEMINI_API_KEY || '').trim());
      const storedCodeAnswers = (attempt.code_answers && typeof attempt.code_answers === 'object' ? attempt.code_answers : {}) as Record<string, string>;
      const storedPartialAnswers = (attempt.partial_answers && typeof attempt.partial_answers === 'object' ? attempt.partial_answers : {}) as Record<string, string>;
      const essayInputs = essayQs.map((eq: any) => {
        const rawEssay = String(
          (codeAnswers && codeAnswers[eq.id]) ||
          finalAnswers[eq.id] ||
          storedCodeAnswers[eq.id] ||
          storedPartialAnswers[eq.id] ||
          ''
        );
        const wc = rawEssay.trim() ? rawEssay.trim().split(/\s+/).filter(Boolean).length : 0;
        return {
          attemptId: String(attempt.id),
          examCode: effectiveCode,
          questionId: String(eq.id),
          prompt: String(eq.question_text || eq.question || ''),
          responseText: rawEssay,
          wordCount: wc,
          maxMarks: 0,
          wordLimitMin: eq.word_limit_min ?? 150,
          wordLimitMax: eq.word_limit_max ?? 200,
          rubricHint: eq.explanation || undefined,
        };
      });

      const queueStats = getEssayEvaluationQueueStats();
      const canTryFastInline = hasLiveAiKey && essayInputs.length <= 2 && queueStats.activeWorkers < 3 && queueStats.queued === 0;
      let inlineEvaluatedEssays: Record<string, AiEssayEvaluationOutput> | null = null;

      if (canTryFastInline) {
        const timeoutToken = Symbol('ESSAY_INLINE_TIMEOUT');
        const raceRes = await Promise.race([
          (async () => {
            const evalResults = await Promise.all(essayInputs.map((inp) => runAiEvaluationHook(inp)));
            const outMap: Record<string, AiEssayEvaluationOutput> = {};
            essayInputs.forEach((inp, idx) => {
              outMap[inp.questionId] = evalResults[idx];
            });
            return outMap;
          })(),
          new Promise<typeof timeoutToken>((resolve) => setTimeout(() => resolve(timeoutToken), 7500)),
        ]);
        if (raceRes !== timeoutToken) {
          const allDone = Object.values(raceRes).every((v) => !v.retryNeeded);
          if (allDone) {
            inlineEvaluatedEssays = raceRes;
          }
        }
      }

      if (!hasLiveAiKey || inlineEvaluatedEssays) {
        // Synchronous completion (<1.5s live or offline empty-validator)
        const evaluatedEssays: Record<string, any> = inlineEvaluatedEssays || {};
        if (!inlineEvaluatedEssays) {
          for (const inp of essayInputs) {
            evaluatedEssays[inp.questionId] = await runAiEvaluationHook(inp);
          }
        }
        const primaryEv = Object.values(evaluatedEssays)[0] as AiEssayEvaluationOutput | undefined;
        if (primaryEv) {
          essayEvaluationSummary = {
            status: primaryEv.status,
            rating: primaryEv.rating,
            rubric_reasons: primaryEv.rubricReasons,
            marks_display: 'NA',
            provider: primaryEv.provider,
            feedback: primaryEv.feedback,
            per_question: evaluatedEssays,
            evaluated_at: new Date().toISOString(),
          };
          topicBreakdown.__essay_ai = essayEvaluationSummary;
          const { error: e2 } = await supabase
            .from('exam_code_attempts')
            .update({
              topic_breakdown: topicBreakdown,
              essay_eval_status: primaryEv.status,
              essay_rating: primaryEv.rating === 'Pending evaluation' ? null : primaryEv.rating,
              essay_rubric_reasons: primaryEv.rubricReasons,
              ai_evaluation_meta: essayEvaluationSummary,
            })
            .eq('id', attempt.id);
          if (e2 && (String(e2.code || '') === '42703' || String(e2.code || '') === 'PGRST204')) {
            await supabase.from('exam_code_attempts').update({ topic_breakdown: topicBreakdown }).eq('id', attempt.id);
          }
        }
      } else {
        // Live AI key under burst or slow response: save 'pending' immediately and drain via throttled queue + automatic retries
        essayEvaluationSummary = {
          status: 'pending',
          rating: 'Pending evaluation',
          rubric_reasons: {
            relevance: 'Queued for AI rubric evaluation.',
            structure: 'Queued for AI rubric evaluation.',
            grammar: 'Queued for AI rubric evaluation.',
            vocabulary: 'Queued for AI rubric evaluation.',
            word_limit: 'Checking against required word range.',
          },
          marks_display: 'NA',
          provider: 'queued-ai-evaluator',
          feedback: 'Submission received cleanly. AI rubric evaluation is queued.',
          queued_at: new Date().toISOString(),
        };
        topicBreakdown.__essay_ai = essayEvaluationSummary;
        const { error: eInit } = await supabase
          .from('exam_code_attempts')
          .update({
            topic_breakdown: topicBreakdown,
            essay_eval_status: 'pending',
            ai_evaluation_meta: essayEvaluationSummary,
          })
          .eq('id', attempt.id);
        if (eInit && (String(eInit.code || '') === '42703' || String(eInit.code || '') === 'PGRST204')) {
          await supabase.from('exam_code_attempts').update({ topic_breakdown: topicBreakdown }).eq('id', attempt.id);
        }

        const attemptIdStr = String(attempt.id);
        enqueueEssayEvaluationJob(async () => {
          const evaluatedEssays: Record<string, any> = {};
          let anyRetry = false;
          for (const inp of essayInputs) {
            const ev = await runAiEvaluationHook(inp);
            evaluatedEssays[inp.questionId] = ev;
            if (ev.retryNeeded) anyRetry = true;
          }
          const primaryEv = Object.values(evaluatedEssays)[0] as AiEssayEvaluationOutput | undefined;
          if (!primaryEv) return true;
          const nextSummary = {
            status: primaryEv.status,
            rating: primaryEv.rating,
            rubric_reasons: primaryEv.rubricReasons,
            marks_display: 'NA',
            provider: primaryEv.provider,
            feedback: primaryEv.feedback,
            per_question: evaluatedEssays,
            evaluated_at: new Date().toISOString(),
          };
          const { data: latestRow } = await supabase
            .from('exam_code_attempts')
            .select('topic_breakdown')
            .eq('id', attemptIdStr)
            .maybeSingle();
          const latestTb = (latestRow?.topic_breakdown && typeof latestRow.topic_breakdown === 'object' ? { ...latestRow.topic_breakdown } : { ...topicBreakdown }) as Record<string, any>;
          latestTb.__essay_ai = nextSummary;
          const { error: qUpdErr } = await supabase
            .from('exam_code_attempts')
            .update({
              topic_breakdown: latestTb,
              essay_eval_status: primaryEv.status,
              essay_rating: primaryEv.rating === 'Pending evaluation' ? null : primaryEv.rating,
              essay_rubric_reasons: primaryEv.rubricReasons,
              ai_evaluation_meta: nextSummary,
            })
            .eq('id', attemptIdStr);
          if (qUpdErr && (String(qUpdErr.code || '') === '42703' || String(qUpdErr.code || '') === 'PGRST204')) {
            await supabase.from('exam_code_attempts').update({ topic_breakdown: latestTb }).eq('id', attemptIdStr);
          }
          return !anyRetry;
        }, 3);
      }
    } catch { /* never block student exam submission on AI error */ }
  }

  // Trigger throttled room telemetry (<= 1 update per second per room)
  try {
    const { scheduleThrottledRoomUpdate } = await import('../services/socketService');
    scheduleThrottledRoomUpdate(effectiveCode);
  } catch { }

  const computedTimeTaken = timeTakenSeconds > 0
    ? Number(timeTakenSeconds)
    : Math.max(1, Math.round((Date.now() - startTime) / 1000));

  // Resolve parallel DB sync & rank query together
  const [, , allAttempts] = await Promise.all([
    Promise.allSettled(postPersistTasks),
    Promise.resolve(),
    rankLookupPromise,
  ]);
  let computedRank = 0;
  let totalRankedCandidates = 0;
  let topLeaderboardRows: Array<{ rank: number; name: string; hallTicket: string; score: number; maxScore: number }> = [];
  if (Array.isArray(allAttempts) && allAttempts.length > 0) {
    const sorted = [...allAttempts].sort((a: any, b: any) => {
      const sDiff = Number(b.score || 0) - Number(a.score || 0);
      if (sDiff !== 0) return sDiff;
      return Number(a.time_taken_seconds || 0) - Number(b.time_taken_seconds || 0);
    });
    totalRankedCandidates = sorted.length;
    const idx = sorted.findIndex((a: any) => a.id === attempt.id || String(a.hall_ticket_no || '').toUpperCase() === canonicalCandidate);
    computedRank = idx >= 0 ? idx + 1 : 0;
    topLeaderboardRows = sorted.slice(0, 5).map((a: any, i: number) => ({
      rank: i + 1,
      name: String(a.student_name || a.hall_ticket_no || 'Candidate'),
      hallTicket: String(a.hall_ticket_no || ''),
      score: Number(a.score || 0),
      maxScore: Number(a.max_score || maxScore || 100),
    }));
  }

  const pctValue = maxScore > 0 ? Math.round((totalScore / maxScore) * 100) : 0;

  // Build per-section time summary (strictly in section sequence) & answer-reveal-gated question review
  const sectionTimesSummary: Record<string, { elapsed_seconds: number; allocated_seconds: number; status: string; order: number }> = {};
  const rawSecTimers = (attempt.section_timers && (attempt.section_timers as any).sections)
    || (topicBreakdown as any)?.__section_timers?.sections;
  if (rawSecTimers && typeof rawSecTimers === 'object') {
    const orderedSecEntries = Object.entries(rawSecTimers).sort(([nameA, a]: [string, any], [nameB, b]: [string, any]) => {
      const oa = Number.isFinite(Number(a?.order)) ? Number(a.order) : Number.MAX_SAFE_INTEGER;
      const ob = Number.isFinite(Number(b?.order)) ? Number(b.order) : Number.MAX_SAFE_INTEGER;
      if (oa !== ob) return oa - ob;
      return String(nameA).localeCompare(String(nameB), undefined, { numeric: true, sensitivity: 'base' });
    });
    orderedSecEntries.forEach(([secName, info]: [string, any], idx: number) => {
      const totalS = Number(info?.duration_seconds ?? info?.total_seconds ?? info?.total ?? 0);
      const remS = Number(info?.remaining_seconds ?? info?.remaining ?? 0);
      let elapsedS = Number(info?.elapsed_seconds ?? NaN);
      if (!Number.isFinite(elapsedS)) {
        if (totalS > 0 && Number.isFinite(remS)) {
          elapsedS = Math.max(0, totalS - remS);
        } else if (info?.started_at) {
          const sMs = new Date(info.started_at).getTime();
          const eMs = info?.locked_at ? new Date(info.locked_at).getTime() : info?.completed_at ? new Date(info.completed_at).getTime() : Date.now();
          elapsedS = Number.isFinite(sMs) && Number.isFinite(eMs) ? Math.max(0, (eMs - sMs) / 1000) : 0;
        } else {
          elapsedS = 0;
        }
      }
      sectionTimesSummary[secName] = {
        elapsed_seconds: Math.max(0, Math.round(elapsedS)),
        allocated_seconds: Math.max(0, Math.round(totalS)),
        status: String(info?.status || 'completed'),
        order: Number.isFinite(Number(info?.order)) ? Number(info.order) : idx,
      };
    });
  }

  let answerRevealEnabled = Boolean((exam as any).show_answers_in_review);
  if ((exam as any).show_answers_in_review === undefined) {
    try {
      const { data: flagRow } = await supabase
        .from('platform_settings')
        .select('setting_value')
        .eq('setting_key', `exam_review_flags_${effectiveCode}`)
        .maybeSingle();
      if (flagRow?.setting_value && typeof flagRow.setting_value === 'object') {
        answerRevealEnabled = Boolean((flagRow.setting_value as any).show_answers_in_review);
      }
    } catch { }
  }

  // Phase 2 #7: Students see correct answers ONLY after the exam window closes AND admin releases results.
  const examEndMs = (exam as any)?.server_end_time
    ? new Date((exam as any).server_end_time).getTime()
    : (exam as any)?.end_time
      ? new Date((exam as any).end_time).getTime()
      : NaN;
  const examWindowClosed = Boolean(
    (Number.isFinite(examEndMs) && Date.now() >= examEndMs) ||
    (exam as any)?.is_active === false ||
    (exam as any)?.status === 'completed' ||
    (exam as any)?.status === 'ended'
  );
  const resultsPublished = (exam as any)?.results_published !== false;
  if (!(examWindowClosed && resultsPublished)) {
    answerRevealEnabled = false;
  }

  const optOrdersForReview = (attempt.option_orders && typeof attempt.option_orders === 'object' && Object.keys(attempt.option_orders).length > 0)
    ? attempt.option_orders
    : (attempt.section_timers?.__meta?.option_orders || {});

  const questionReview = (questions || []).map((q: any, idx: number) => {
    const { dbType, semanticType } = normalizeQuestionType(q.question_type || 'mcq');
    const secName = String(q.section || q.topic || 'General');
    const opts = {
      a: q.option_a || '',
      b: q.option_b || '',
      c: q.option_c || '',
      d: q.option_d || '',
    };
    const expectedKey = resolveQuestionExpectedMasterKey(q);
    let givenRaw = finalAnswers[q.id];
    if (dbType === 'coding' || dbType === 'essay') {
      const textAns = String((codeAnswers || {})[q.id] ?? givenRaw ?? '').trim();
      const diagramTag = Array.isArray(q.tags) ? q.tags.find((t: any) => String(t).startsWith('diagram:')) : null;
      const resolvedDiagUrl = q.diagram_url || q.image_url || (diagramTag ? String(diagramTag).slice('diagram:'.length) : null) || null;
      const reviewItem: any = {
        id: q.id,
        index: idx + 1,
        section: secName,
        question_type: semanticType,
        question_text: q.question_text || q.question || '',
        starter_code: q.starter_code || null,
        code_snippet: q.starter_code || null,
        diagram_url: resolvedDiagUrl,
        image_url: resolvedDiagUrl,
        marks: dbType === 'essay' ? 0 : (Number(q.marks) > 0 ? Number(q.marks) : 1),
        earned_marks: 0,
        student_answer: textAns || null,
        student_answer_text: textAns || null,
        status: textAns ? 'evaluated' : 'unanswered',
      };
      if (answerRevealEnabled && q.explanation) {
        reviewItem.explanation = q.explanation;
      }
      return reviewItem;
    }

    let resolvedKey = givenRaw !== undefined && givenRaw !== null ? String(givenRaw).trim() : '';
    const optOrder = optOrdersForReview?.[q.id];
    if (resolvedKey && resolvedKey.toLowerCase().startsWith('opt_')) {
      const rkLower = resolvedKey.toLowerCase();
      if (Array.isArray(optOrder)) {
        const matched = optOrder.find((o: any) => String(o.option_id || '').toLowerCase() === rkLower);
        if (matched?.origKey) resolvedKey = String(matched.origKey);
      } else if (optOrder && typeof optOrder === 'object') {
        // Production format: { "opt_12d11b8d5841": "D", ... }
        const directMatch = Object.entries(optOrder).find(([k, v]) =>
          k.toLowerCase() === rkLower || String(v).toLowerCase() === rkLower
        );
        if (directMatch) {
          resolvedKey = directMatch[0].toLowerCase() === rkLower ? String(directMatch[1]) : String(directMatch[0]);
        }
      }
      // Fallback: deterministically recompute option IDs if option_orders snapshot was absent
      if (resolvedKey.toLowerCase().startsWith('opt_')) {
        const candKeyForReview = String(attempt.hall_ticket_no || (attempt as any).hall_ticket || attempt.id || 'GUEST').toUpperCase().trim();
        const recomputed = resolveMasterLetterForStudentAnswer(q, resolvedKey, effectiveCode, candKeyForReview);
        if (recomputed) resolvedKey = recomputed;
      }
    }
    const keyUpper = resolvedKey.toUpperCase();
    const isRawOptFallback = keyUpper.startsWith('OPT_');
    const isUnanswered = !keyUpper;
    const isCorrect = !isUnanswered && !isRawOptFallback && Boolean(expectedKey) && keyUpper === expectedKey.toUpperCase();
    const status = isUnanswered ? 'unanswered' : isCorrect ? 'correct' : 'wrong';
    const optTextMap: Record<string, string> = { A: opts.a, B: opts.b, C: opts.c, D: opts.d };

    const diagramTagMcq = Array.isArray(q.tags) ? q.tags.find((t: any) => String(t).startsWith('diagram:')) : null;
    const resolvedDiagMcq = q.diagram_url || q.image_url || (diagramTagMcq ? String(diagramTagMcq).slice('diagram:'.length) : null) || null;
    const qMarksMcq = Number(q.marks) > 0 ? Number(q.marks) : 1;
    const qPenaltyMcq = Number(q.penalty ?? q.negative_marks ?? 0);
    const reviewItem: any = {
      id: q.id,
      index: idx + 1,
      section: secName,
      question_type: semanticType,
      question_text: q.question_text || q.question || '',
      starter_code: q.starter_code || null,
      code_snippet: q.starter_code || null,
      diagram_url: resolvedDiagMcq,
      image_url: resolvedDiagMcq,
      options: opts,
      marks: qMarksMcq,
      earned_marks: isCorrect ? qMarksMcq : (status === 'wrong' && qPenaltyMcq > 0 ? -qPenaltyMcq : 0),
      student_answer: isUnanswered
        ? null
        : isRawOptFallback
          ? 'Selected option (recorded)'
          : `${keyUpper}${optTextMap[keyUpper] ? ` — ${optTextMap[keyUpper]}` : ''}`,
      student_answer_key: isUnanswered || isRawOptFallback ? null : keyUpper,
      status,
    };
    if (answerRevealEnabled) {
      reviewItem.correct_answer = expectedKey ? `${expectedKey}${optTextMap[expectedKey] ? ` — ${optTextMap[expectedKey]}` : ''}` : null;
      reviewItem.correct_answer_key = expectedKey || null;
      if (q.explanation) reviewItem.explanation = q.explanation;
    }
    return reviewItem;
  });
  releaseActiveExamClient(effectiveCode, canonicalCandidate, false);
  for (const k of monitorSnapshotCache.keys()) {
    if (k.startsWith(`${effectiveCode}:`)) monitorSnapshotCache.delete(k);
  }
  import('../services/socketService')
    .then(({ removeWaitingStudent }) => removeWaitingStudent(effectiveCode, canonicalCandidate))
    .catch(() => {});

  // Queue non-blocking result scorecard email ONLY when results are already published by Admin
  if (resultsPublished) {
  setImmediate(async () => {
    try {
      let recipientEmail = String((attempt as any)?.email || '').trim().toLowerCase();
      let resolvedStudentName = String((attempt as any)?.student_name || canonicalCandidate || 'Candidate');
      if (!recipientEmail && canonicalCandidate) {
        const { data: stRow } = await supabase
          .from('students')
          .select('name, email')
          .or(`roll_number.ilike.${canonicalCandidate},hall_ticket.ilike.${canonicalCandidate}`)
          .limit(1)
          .maybeSingle();
        if (stRow?.email) recipientEmail = String(stRow.email).trim().toLowerCase();
        if (stRow?.name) resolvedStudentName = String(stRow.name);
      }
      if (!recipientEmail || !recipientEmail.includes('@')) return;

      const attemptedLabels = questionReview
        .filter((q: any) => q.status !== 'unanswered')
        .map((q: any) => `Q${q.index} (${q.section})`);
      const unattemptedLabels = questionReview
        .filter((q: any) => q.status === 'unanswered')
        .map((q: any) => `Q${q.index} (${q.section})`);

      const sectionBreakdown: Record<string, { score: number; maxScore: number; correct: number; wrong: number; unanswered: number }> = {};
      for (const qr of questionReview) {
        const secKey = String((qr as any).section || (qr as any).topic || 'General').trim() || 'General';
        if (!sectionBreakdown[secKey]) {
          sectionBreakdown[secKey] = { score: 0, maxScore: 0, correct: 0, wrong: 0, unanswered: 0 };
        }
        const entry = sectionBreakdown[secKey];
        const qrType = String((qr as any).question_type || '').toLowerCase();
        const isEssayQr = qrType === 'essay' || qrType === 'writing' || qrType === 'subjective';
        const qrMarks = isEssayQr ? 0 : (Number((qr as any).marks) > 0 ? Number((qr as any).marks) : 1);
        entry.maxScore += qrMarks;
        if ((qr as any).status === 'correct') {
          entry.correct += 1;
          entry.score += Number((qr as any).earnedMarks ?? qrMarks);
        } else if ((qr as any).status === 'wrong') {
          entry.wrong += 1;
        } else {
          entry.unanswered += 1;
        }
      }

      const { emailQueue } = await import('../services/emailQueue');
      const { sendResultReport } = await import('../services/mailService');
      const resultDedupeKey = `result_report:${effectiveCode}:${canonicalCandidate}`;
      emailQueue.enqueue(
        'result_report',
        async () => {
          await sendResultReport({
            toEmail: recipientEmail,
            studentName: resolvedStudentName,
            hallTicket: canonicalCandidate,
            examTitle: String((exam as any).exam_name || (exam as any).title || effectiveCode),
            examCode: effectiveCode,
            score: totalScore,
            maxScore,
            percentage: pctValue,
            rank: null,
            correctCount,
            wrongCount,
            unattemptedCount: unansweredCount,
            attemptedCount: attemptedLabels.length,
            totalQuestions: questionReview.length || questions.length,
            timeTakenSeconds: computedTimeTaken,
            leaderboardRows: [],
            questionBreakdown: { attemptedLabels, unattemptedLabels },
            sectionBreakdown,
          });
        },
        { to: recipientEmail, examCode: effectiveCode, hallTicket: canonicalCandidate, dedupeKey: resultDedupeKey },
        3,
        undefined,
        resultDedupeKey
      );
    } catch (mailErr) {
      console.warn('[SubmitResultMail] Non-blocking dispatch warning:', mailErr);
    }
  });
  }

  const isExplicitlyHiddenOnSubmit = (exam as any)?.results_published === false;

  const submitSecAgg = new Map<string, { section: string; total: number; correct: number; wrong: number; unanswered: number; score: number; max_score: number }>();
  for (const qr of questionReview) {
    const secKey = String((qr as any).section || 'General').trim() || 'General';
    if (!submitSecAgg.has(secKey)) {
      submitSecAgg.set(secKey, { section: secKey, total: 0, correct: 0, wrong: 0, unanswered: 0, score: 0, max_score: 0 });
    }
    const entry = submitSecAgg.get(secKey)!;
    const qrType = String((qr as any).question_type || '').toLowerCase();
    const isEssayQr = qrType === 'essay' || qrType === 'writing' || qrType === 'subjective';
    const qM = isEssayQr ? 0 : (Number((qr as any).marks) > 0 ? Number((qr as any).marks) : 1);
    entry.total += 1;
    entry.max_score += qM;
    if ((qr as any).status === 'correct') {
      entry.correct += 1;
      entry.score += Number((qr as any).earned_marks ?? qM);
    } else if ((qr as any).status === 'wrong') {
      entry.wrong += 1;
      entry.score = Math.max(0, entry.score + Number((qr as any).earned_marks ?? 0));
    } else if ((qr as any).status === 'unanswered') {
      entry.unanswered += 1;
    }
  }
  const submitSections = Array.from(submitSecAgg.values())
    .map((s) => {
      const attempted = s.correct + s.wrong;
      const acc = attempted > 0 ? Math.round((s.correct / attempted) * 100) : 0;
      const stInfo = sectionTimesSummary[s.section];
      return { ...s, accuracy_pct: acc, order: stInfo?.order ?? Number.MAX_SAFE_INTEGER };
    })
    .sort((a, b) => (a.order !== b.order ? a.order - b.order : a.section.localeCompare(b.section, undefined, { numeric: true, sensitivity: 'base' })));
  const submitRankedSecs = submitSections.filter((s) => s.max_score > 0 && (s.correct + s.wrong + s.unanswered) > 0);
  const submitStrongest = submitRankedSecs.length > 0 ? [...submitRankedSecs].sort((a, b) => b.accuracy_pct - a.accuracy_pct)[0] : null;
  const submitWeakest = submitRankedSecs.length > 1 ? [...submitRankedSecs].sort((a, b) => a.accuracy_pct - b.accuracy_pct)[0] : null;
  const submitAttemptedCnt = correctCount + wrongCount;
  const submitAccuracyPct = submitAttemptedCnt > 0 ? Math.round((correctCount / submitAttemptedCnt) * 100) : 0;
  const submitCaliber = isTerminatedViolation
    ? 'Disqualified (Integrity Violation)'
    : pctValue >= 85
      ? 'Distinction Caliber'
      : pctValue >= 70
        ? 'Strong Performer'
        : pctValue >= 50
          ? 'Developing Caliber'
          : 'Needs Practice';

  return {
    statusCode: 200,
    body: {
      success: true,
      result: {
        results_published: resultsPublished,
        score: isExplicitlyHiddenOnSubmit ? null : totalScore,
        totalMarks: maxScore,
        max_score: maxScore,
        correctAnswers: isExplicitlyHiddenOnSubmit ? null : correctCount,
        correct_count: isExplicitlyHiddenOnSubmit ? null : correctCount,
        wrongAnswers: isExplicitlyHiddenOnSubmit ? null : wrongCount,
        wrong_count: isExplicitlyHiddenOnSubmit ? null : wrongCount,
        unanswered: isExplicitlyHiddenOnSubmit ? null : unansweredCount,
        timeTaken: computedTimeTaken,
        time_taken_seconds: computedTimeTaken,
        section_times: sectionTimesSummary,
        answer_reveal_enabled: false,
        question_review: [],
        percentage: isExplicitlyHiddenOnSubmit ? null : pctValue,
        rank: isExplicitlyHiddenOnSubmit ? null : computedRank,
        totalCandidates: totalRankedCandidates,
        passing_percentage: Number((exam as any).passing_percentage) || 40,
        highlights: isExplicitlyHiddenOnSubmit
          ? null
          : {
              caliber_band: submitCaliber,
              accuracy_pct: submitAccuracyPct,
              attempted_count: submitAttemptedCnt,
              strongest_section: submitStrongest ? submitStrongest.section : null,
              weakest_section: submitWeakest ? submitWeakest.section : null,
              sections: submitSections,
            },
        topicBreakdown: isExplicitlyHiddenOnSubmit ? {} : topicBreakdown,
        topic_breakdown: isExplicitlyHiddenOnSubmit ? {} : topicBreakdown,
        status: finalStatus,
        violation_count: vCount,
        violations: vCount,
        is_terminated: isTerminatedViolation,
        termination_reason: terminationReason,
        expired_grace: isGraceExpired,
        code_answers: isExplicitlyHiddenOnSubmit ? {} : (codeAnswers || {}),
        mcq_score: isExplicitlyHiddenOnSubmit ? null : mcqScore,
        mcq_max_score: mcqMaxScore > 0 ? mcqMaxScore : maxScore,
        mcq_percentage: isExplicitlyHiddenOnSubmit ? null : (mcqMaxScore > 0 ? Math.round((mcqScore / mcqMaxScore) * 100) : pctValue),
        coding_questions: codingQuestionsList,
        has_coding_questions: codingQuestionsList.length > 0,
        essay_evaluation: isExplicitlyHiddenOnSubmit ? null : essayEvaluationSummary,
        essay_marks: essayQs.length > 0 ? 'NA' : undefined,
      },
    },
  };
  };

  const submissionPromise = processSubmission().finally(() => {
    inFlightSubmissions.delete(submissionLockKey);
  });
  inFlightSubmissions.set(submissionLockKey, submissionPromise.then((r) => r.body));

  const outcome = await submissionPromise;
  res.status(outcome.statusCode).json(outcome.body);
}

// Per-attempt mutex so rapid concurrent POST /violation calls serialize cleanly (zero lost increments)
const inFlightViolationLocks = new Map<string, Promise<void>>();

export function computeWarningStatsFromTimeline(
  timelineRaw: unknown,
  proctorCfg: ReturnType<typeof resolveExamProctoringConfig>
): { warning_count: number; warnings_in_cycle: number; look_away_warnings_per_violation: number } {
  const timeline = Array.isArray(timelineRaw) ? timelineRaw : [];
  const isWarningModeNoFace = proctorCfg.no_face_points === 0;
  const warningsPerViol = proctorCfg.look_away_warnings_per_violation || 3;
  const warnTotal = timeline.filter((it: any) => {
    if (!it || it.in_grace_period) return false;
    const t = String(it.type || '');
    return t === 'looking_away' || (t === 'no_face' && isWarningModeNoFace);
  }).length;
  return {
    warning_count: warnTotal,
    warnings_in_cycle: warnTotal % warningsPerViol,
    look_away_warnings_per_violation: warningsPerViol,
  };
}

/**
 * POST /api/exam-code/:code/violation
 * Phase 2: Logs violation with snapshot thumbnail, timestamps, configurable thresholds,
 * grace period check, and maintains violation_timeline.
 */
export async function logExamCodeViolation(req: Request, res: Response): Promise<void> {
  const code = (req.params.code || req.body.examCode || '').toUpperCase();
  const attemptId = req.body.attemptId || req.body.candidateId;
  const lockKey = `${code}:${String(attemptId || '').toUpperCase().trim()}`;

  const prev = inFlightViolationLocks.get(lockKey) || Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => { release = resolve; });
  inFlightViolationLocks.set(lockKey, prev.then(() => next));

  await prev;
  try {
    await logExamCodeViolationLocked(req, res, code, attemptId);
  } finally {
    release();
    if (inFlightViolationLocks.get(lockKey) === next) {
      inFlightViolationLocks.delete(lockKey);
    }
  }
}

async function logExamCodeViolationLocked(req: Request, res: Response, code: string, attemptId: any): Promise<void> {
  const violationType = req.body.violationType || req.body.eventType || 'tab_switch';
  const notes = req.body.notes || req.body.metadata?.message || req.body.message || '';
  const snapshot_thumb = req.body.snapshot_thumb || req.body.snapshot || null;
  const countAsStrike = req.body.count_as_strike !== false && violationType !== 'looking_away';

  // 1. Look up attempt
  let query = supabase.from('exam_code_attempts').select('*');
  if (attemptId) {
    const safeAttemptId = sanitizePostgrestValue(attemptId);
    if (isUuid(attemptId)) {
      query = (query as any).or(`id.eq.${safeAttemptId},hall_ticket_no.eq.${safeAttemptId},hall_ticket.eq.${safeAttemptId}`);
    } else {
      query = (query as any).or(`hall_ticket_no.eq.${safeAttemptId},hall_ticket.eq.${safeAttemptId}`);
    }
  }
  if (code) {
    query = (query as any).eq('exam_code', code);
  }
  const { data: attempt } = await query.maybeSingle();

  if (!attempt || (attempt.status !== 'in_progress' && attempt.status !== 'active')) {
    res.status(403).json({ success: false, error: 'Invalid attempt or session closed' });
    return;
  }

  // 2. Fetch exam settings for configurable proctoring rules
  const { data: exam } = await supabase
    .from('exam_codes')
    .select('max_violations, auto_terminate, grace_period_seconds, violation_action, camera_persistence_seconds, proctoring_enabled, detect_no_face, detect_multiple_faces, section_meta')
    .eq('exam_code', attempt.exam_code)
    .maybeSingle();

  const proctorCfg = resolveExamProctoringConfig(exam);
  const CAMERA_VIOLATION_TYPES = new Set(['no_face', 'face_cover', 'mask_detected', 'mask_review', 'multiple_faces', 'camera_disabled', 'camera_covered', 'camera_movement', 'looking_away']);
  const isManualReviewOnly =
    violationType === 'face_cover' ||
    violationType === 'mask_detected' ||
    violationType === 'mask_review' ||
    req.body?.manual_review === true;
  const isCameraViolationDisabled =
    (CAMERA_VIOLATION_TYPES.has(violationType) && !proctorCfg.proctoring_enabled) ||
    (violationType === 'no_face' && proctorCfg.detect_no_face === false) ||
    (violationType === 'multiple_faces' && proctorCfg.detect_multiple_faces === false) ||
    ((violationType === 'camera_disabled' || violationType === 'camera_covered') && proctorCfg.detect_camera_off === false);

  // Respect both exam max_violations and any per-attempt re-entry headroom preserved after admin resume
  const maxViolations = Math.max(
    proctorCfg.max_violation_points,
    Number(attempt?.section_timers?.__meta?.attempt_max_violations || 0)
  );
  const violationAction = String(exam?.violation_action || (exam?.auto_terminate === false ? 'warn' : 'terminate')).toLowerCase();
  const autoTerminate = violationAction !== 'warn' && exam?.auto_terminate !== false;
  const gracePeriodSec = proctorCfg.grace_period_seconds;

  // Check if inside grace period since attempt start/creation
  const attemptStart = new Date(attempt.start_time || attempt.created_at || Date.now()).getTime();
  const elapsedSec = (Date.now() - attemptStart) / 1000;
  const isGrace = gracePeriodSec > 0 && elapsedSec < gracePeriodSec;

  const currentTimeline = Array.isArray(attempt.violation_timeline) ? attempt.violation_timeline : [];
  const isWarningModeNoFace = proctorCfg.no_face_points === 0;
  const isProctorWarningType = (t: string) =>
    t === 'looking_away' || (t === 'no_face' && isWarningModeNoFace);
  const warningsPerViol = proctorCfg.look_away_warnings_per_violation || 3;

  const clientIdemKey = typeof req.body?.idempotency_key === 'string' && req.body.idempotency_key.trim()
    ? req.body.idempotency_key.trim().slice(0, 80)
    : null;
  if (clientIdemKey && currentTimeline.some((it: any) => it?.idempotency_key === clientIdemKey)) {
    const curPts = Number(attempt.violation_count) || 0;
    const warnTotal = currentTimeline.filter((it: any) => isProctorWarningType(String(it?.type || '')) && !it?.in_grace_period).length;
    const warnInCycle = warnTotal % warningsPerViol;
    res.json({
      success: true,
      duplicate: true,
      violation_count: curPts,
      count: curPts,
      max_violations: maxViolations,
      remaining_points: Math.max(0, maxViolations - curPts),
      warning_count: warnTotal,
      warnings_in_cycle: warnInCycle,
      look_away_warnings_per_violation: warningsPerViol,
      suspended: attempt.status === 'suspended',
      terminated: attempt.status === 'terminated_cheating' || attempt.status === 'terminated_violation' || attempt.status === 'suspended',
      auto_submitted: attempt.status === 'auto_submitted_violation',
    });
    return;
  }

  const currentCount = Number(attempt.violation_count) || 0;
  if (isCameraViolationDisabled) {
    const warnTotal = currentTimeline.filter((it: any) => isProctorWarningType(String(it?.type || '')) && !it?.in_grace_period).length;
    res.json({
      success: true,
      ignored_camera_off: true,
      points_added: 0,
      violation_count: currentCount,
      count: currentCount,
      max_violations: maxViolations,
      remaining_points: Math.max(0, maxViolations - currentCount),
      warning_count: warnTotal,
      warnings_in_cycle: warnTotal % warningsPerViol,
      look_away_warnings_per_violation: warningsPerViol,
      suspended: false,
      terminated: false,
      auto_submitted: false,
      message: 'Camera proctoring is disabled for this exam.',
    });
    return;
  }

  const priorWarnings = currentTimeline.filter((it: any) => isProctorWarningType(String(it?.type || '')) && !it?.in_grace_period).length;
  const isWarningEvent = isProctorWarningType(violationType);
  const nextWarnings = (!isGrace && isWarningEvent) ? priorWarnings + 1 : priorWarnings;
  const isImmediateSuspendCamera =
    !isGrace &&
    !isManualReviewOnly &&
    (violationType === 'camera_covered' || violationType === 'camera_disabled');

  let pointsAdded = 0;
  if (!isGrace && !isManualReviewOnly) {
    if (isWarningEvent) {
      pointsAdded = (nextWarnings % warningsPerViol === 0)
        ? proctorCfg.look_away_points
        : 0;
    } else if (violationType === 'no_face') {
      pointsAdded = proctorCfg.no_face_points;
    } else if (violationType === 'multiple_faces') {
      pointsAdded = proctorCfg.multi_face_points;
    } else if (isImmediateSuspendCamera) {
      pointsAdded = 0; // Immediate exam suspension rather than point increment
    } else if (countAsStrike) {
      pointsAdded = Math.max(1, Number(req.body?.points) || 1);
    }
  }

  const effectiveCountAsStrike = pointsAdded > 0 && !isManualReviewOnly;
  const newCount = currentCount + pointsAdded;

  const vItem = {
    id: crypto.randomUUID(),
    idempotency_key: clientIdemKey,
    type: violationType,
    message: notes || `${violationType} detected`,
    timestamp: new Date().toISOString(),
    snapshot_thumb: snapshot_thumb ? String(snapshot_thumb).slice(0, 30000) : null,
    count: newCount,
    points: pointsAdded,
    duration_seconds: req.body.duration_seconds || req.body.duration || null,
    exit_number: req.body.exitCount || req.body.exit_count || null,
    peak_db: req.body.peak_db || req.body.peakDb || null,
    severity: isImmediateSuspendCamera || pointsAdded >= 2 ? 'critical' : effectiveCountAsStrike ? 'high' : isManualReviewOnly ? 'review' : 'low',
    count_as_strike: effectiveCountAsStrike,
    manual_review: isManualReviewOnly,
    in_grace_period: isGrace,
    is_false_positive: false,
    reviewed_by: null,
    reviewed_at: null,
  };

  const isForceBreach = !isManualReviewOnly && (violationType === 'EXAM_FORCE_TERMINATED_BREACH' || req.body.is_terminated === true);
  const thresholdReached = effectiveCountAsStrike && newCount >= maxViolations;
  const shouldSuspend = isImmediateSuspendCamera;
  const shouldAutoSubmit = !isManualReviewOnly && !shouldSuspend && autoTerminate && thresholdReached && !isForceBreach;
  const shouldTerminate = !isManualReviewOnly && !shouldSuspend && !shouldAutoSubmit && isForceBreach;
  const terminationReason = shouldSuspend
    ? (notes || 'Exam suspended immediately: Camera covered, turned off, or disconnected (>3s).')
    : isForceBreach
    ? (notes || 'Lockdown security violation (minimize/blur/fullscreen exit/unallowed key)')
    : shouldAutoSubmit
    ? `Exam closed and saved answers submitted after reaching ${maxViolations} violation points`
    : 'Exceeded maximum permitted proctoring violations';

  const updatedTimeline = [...currentTimeline, vItem];

  const latestAnswersOverlay = (req.body?.answers && typeof req.body.answers === 'object') ? req.body.answers : null;
  const latestCodeOverlay = (req.body?.codeAnswers && typeof req.body.codeAnswers === 'object') ? req.body.codeAnswers : null;
  const mergedAttemptForFinalize = {
    ...attempt,
    answers: {
      ...((attempt.answers && typeof attempt.answers === 'object') ? attempt.answers : {}),
      ...(latestAnswersOverlay || {}),
    },
    code_answers: {
      ...((attempt.code_answers && typeof attempt.code_answers === 'object') ? attempt.code_answers : {}),
      ...(latestCodeOverlay || {}),
    },
  };

  if (shouldAutoSubmit) {
    await finalizeAndScoreExamCodeAttempt(mergedAttemptForFinalize, {
      status: 'auto_submitted_violation',
      reason: terminationReason,
      extraAttemptFields: {
        violation_count: newCount,
        violation_timeline: updatedTimeline,
        session_token: null,
      },
    });
  } else {
    const violUpdBase: Record<string, any> = {
      violation_count: newCount,
      violation_timeline: updatedTimeline,
      ...(latestAnswersOverlay ? { answers: mergedAttemptForFinalize.answers } : {}),
      ...(latestCodeOverlay ? { code_answers: mergedAttemptForFinalize.code_answers } : {}),
    };
    const violUpdPayload: Record<string, any> = {
      ...violUpdBase,
      ...(shouldSuspend ? {
        status: 'suspended',
        override_reason: terminationReason,
        end_time: new Date().toISOString(),
        session_token: null,
      } : shouldTerminate ? {
        status: 'terminated_cheating',
        override_reason: terminationReason,
        end_time: new Date().toISOString(),
        session_token: null,
      } : {}),
    };
    let { error: violUpdErr } = await supabase
      .from('exam_code_attempts')
      .update(violUpdPayload)
      .eq('id', attempt.id);
    if (
      violUpdErr &&
      shouldSuspend &&
      /23514|status_check|check constraint/i.test(String(violUpdErr.message || '') + String(violUpdErr.code || ''))
    ) {
      const retrySusp = await supabase
        .from('exam_code_attempts')
        .update({ ...violUpdPayload, status: 'terminated_cheating' })
        .eq('id', attempt.id);
      violUpdErr = retrySusp.error;
    }
    if (violUpdErr) {
      console.error(`[Violation] Failed to persist violation update on ${attempt.id}:`, violUpdErr.message);
    }
  }

  if (shouldTerminate || shouldSuspend || shouldAutoSubmit) {
    const candId = attempt.hall_ticket_no || attempt.hall_ticket || String(attempt.id);
    try {
      await supabase.from('audit_log').insert({
        admin_id: 'system',
        action: 'STUDENT_EXAM_TERMINATED_VIOLATION',
        target_table: 'exam_code_attempts',
        target_id: attempt.id,
        payload: {
          user_id: candId,
          role: 'student',
          target: `exam_code_attempts:${attempt.id}`,
          exam_code: code,
          hall_ticket: candId,
          reason: terminationReason,
          violation_type: violationType,
          timestamp: new Date().toISOString(),
        },
        created_at: new Date().toISOString(),
      });

      // Invalidate student active session
      await supabase
        .from('students')
        .update({ active_session_id: null })
        .or(`hall_ticket.eq.${candId},roll_number.eq.${candId}`);
    } catch { }
  }

  try {
    const { error: proctorErr } = await supabase.from('proctor_logs').insert({
      id: vItem.id,
      exam_id: code,
      candidate_id: attempt.hall_ticket_no || attempt.hall_ticket || String(attempt.id),
      event_type: violationType,
      metadata: { message: notes || `${violationType} detected`, count: newCount, snapshot_thumb: vItem.snapshot_thumb, terminated: shouldTerminate },
      created_at: vItem.timestamp,
    });
    if (proctorErr) {
      console.warn('[ProctorLog] Insert warning:', proctorErr.message);
    }
  } catch (e: any) {
    console.warn('[ProctorLog] Insert exception:', e?.message);
  }

  // Broadcast live to Admin and Inspector WebSocket monitors
  try {
    broadcastViolationToMonitor(code, {
      ...vItem,
      candidate_id: attempt.hall_ticket_no || attempt.hall_ticket || String(attempt.id),
      hall_ticket: attempt.hall_ticket_no || attempt.hall_ticket || String(attempt.id),
      student_name: attempt.student_name || 'Candidate',
      exam_code: code,
      terminated: shouldTerminate,
      termination_reason: shouldTerminate ? terminationReason : null,
    });
  } catch { }

  res.json({
    success: true,
    violation_id: vItem.id,
    points_added: pointsAdded,
    violation_count: newCount,
    count: newCount,
    max_violations: maxViolations,
    remaining_points: Math.max(0, maxViolations - newCount),
    warning_count: nextWarnings,
    warnings_in_cycle: nextWarnings % warningsPerViol,
    look_away_warnings_per_violation: warningsPerViol,
    in_grace_period: isGrace,
    suspended: shouldSuspend,
    terminated: shouldTerminate || shouldSuspend || shouldAutoSubmit,
    auto_submitted: shouldAutoSubmit,
    manual_review: isManualReviewOnly,
    violation_action: violationAction,
    message: isManualReviewOnly
      ? 'Mask / face cover flagged for manual review.'
      : shouldSuspend
      ? `EXAM SUSPENDED: ${terminationReason}`
      : isForceBreach
      ? `EXAM TERMINATED: ${terminationReason}`
      : isGrace
        ? `Grace period active: ${notes || violationType} noted without penalty.`
        : shouldAutoSubmit
          ? `Maximum violation points (${maxViolations}/${maxViolations}) reached. Exam closed and saved answers submitted.`
          : shouldTerminate
            ? `Exam auto-terminated due to reaching ${maxViolations} violation points.`
            : isWarningEvent && pointsAdded === 0
              ? `Camera warning ${((nextWarnings - 1) % warningsPerViol) + 1}/${warningsPerViol} recorded. Remaining limit: ${Math.max(0, maxViolations - newCount)}/${maxViolations} points.`
              : `Violation recorded (+${pointsAdded} pt${pointsAdded === 1 ? '' : 's'}). Points: ${newCount}/${maxViolations} (Remaining limit: ${Math.max(0, maxViolations - newCount)}).`,
  });
}

/**
 * POST /api/exam-code/:code/screen-thumbnail
 * Phase 1.2: Records periodic (30s) screen capture thumbnail for proctoring audit
 */
export async function saveScreenThumbnail(req: Request, res: Response): Promise<void> {
  const code = (req.params.code || req.body.examCode || '').toUpperCase();
  const candidateId = req.body.candidateId || req.body.hallTicket;
  const thumbnail = req.body.thumbnail || req.body.screen_thumb;
  const timestamp = req.body.timestamp || new Date().toISOString();

  if (!candidateId || !thumbnail) {
    res.status(400).json({ success: false, error: 'candidateId and thumbnail required' });
    return;
  }

  await supabase
    .from('exam_code_attempts')
    .update({
      latest_screen_thumb: String(thumbnail).slice(0, 50000),
      screen_thumb_updated_at: timestamp,
    })
    .or(`hall_ticket.eq.${candidateId},hall_ticket_no.eq.${candidateId}`);

  res.json({ success: true, timestamp });
}

/**
 * GET /api/admin/attempts/:id/violations
 * Phase 2: Returns candidate violation timeline with snapshot evidence
 */
export async function getAttemptViolations(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { data: attempt, error } = await supabase
    .from('exam_code_attempts')
    .select('id, exam_code, hall_ticket_no, student_name, violation_count, violation_timeline, status, created_at, end_time')
    .eq('id', id)
    .maybeSingle();

  if (error || !attempt) {
    res.status(404).json({ success: false, error: 'Attempt not found' });
    return;
  }

  res.json({
    success: true,
    attempt: {
      id: attempt.id,
      exam_code: attempt.exam_code,
      hall_ticket_no: attempt.hall_ticket_no,
      student_name: attempt.student_name,
      violation_count: attempt.violation_count || 0,
      status: attempt.status,
      timeline: attempt.violation_timeline || [],
    },
  });
}

/**
 * PATCH /api/admin/attempts/:id/violations/:violationId/review
 * Phase 2: False-positive review + override
 */
export async function reviewAttemptViolation(req: Request, res: Response): Promise<void> {
  const { id, violationId } = req.params;
  const { is_false_positive, review_notes } = req.body;
  const adminUser = (req as any).admin?.sub || (req as any).admin?.name || 'admin';

  const { data: attempt, error } = await supabase
    .from('exam_code_attempts')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error || !attempt) {
    res.status(404).json({ success: false, error: 'Attempt not found' });
    return;
  }

  const timeline = Array.isArray(attempt.violation_timeline) ? [...attempt.violation_timeline] : [];
  const targetIdx = timeline.findIndex((v: any) => v.id === violationId);
  if (targetIdx === -1) {
    res.status(404).json({ success: false, error: 'Violation record not found in candidate timeline' });
    return;
  }

  timeline[targetIdx] = {
    ...timeline[targetIdx],
    is_false_positive: Boolean(is_false_positive),
    review_notes: review_notes || (is_false_positive ? 'Marked as false positive by admin' : 'Confirmed by admin'),
    reviewed_by: adminUser,
    reviewed_at: new Date().toISOString(),
  };

  // Recalculate active (non-false-positive and non-grace) violations
  const activeCount = timeline.filter((v: any) => !v.is_false_positive && !v.in_grace_period).length;

  // Check if attempt was terminated for cheating and now qualifies for restoration
  let adminMaxViolations = 5;
  try {
    const { data: ex } = await supabase
      .from('exam_codes')
      .select('max_violations')
      .eq('exam_code', attempt.exam_code)
      .maybeSingle();
    if (Number(ex?.max_violations) > 0) adminMaxViolations = Number(ex!.max_violations);
  } catch { }
  let newStatus = attempt.status;
  let restored = false;
  if (['terminated_cheating', 'terminated_violation', 'suspended'].includes(attempt.status) && activeCount < adminMaxViolations) {
    newStatus = 'in_progress';
    restored = true;
  }

  await supabase
    .from('exam_code_attempts')
    .update({
      violation_count: activeCount,
      violation_timeline: timeline,
      status: newStatus,
    })
    .eq('id', id);

  res.json({
    success: true,
    message: is_false_positive ? 'Violation marked as false positive.' : 'Violation confirmed.',
    violation_count: activeCount,
    status: newStatus,
    restored,
    timeline,
  });
}

/**
 * POST /api/exam-code/:code/save-answer
 * 1b & 1.4: Per-question autosave and batch offline buffer sync with session-token and candidateId guards.
 */
export async function saveExamCodeAnswer(req: Request, res: Response): Promise<void> {
  if (isMobileExamRequest(req)) {
    res.status(403).json({
      success: false,
      code: 'MOBILE_DEVICE_BLOCKED',
      error: 'This examination cannot be answered on a mobile phone or tablet. Use a desktop or laptop computer.',
    });
    return;
  }
  const code = String(req.params.code || req.body?.examCode || req.body?.exam_code || '').toUpperCase();
  const attemptId = req.body.attemptId || req.body.attempt_id;
  const { question_id, answer, answers, items, current_question_index, session_token } = req.body;
  const candidateId = req.body.candidateId || req.body.hallTicket || req.body.hall_ticket;

  // High-speed in-memory cache lookup for exam targeting
  const cachedExam = examMetadataCache.get(code);
  let exam: any = cachedExam && Date.now() - cachedExam.timestamp < EXAM_METADATA_CACHE_TTL_MS ? cachedExam.exam : null;

  if (!exam) {
    const { data } = await supabase
      .from('exam_codes')
      .select('*')
      .eq('exam_code', code)
      .maybeSingle();
    exam = data;
    if (exam) {
      examMetadataCache.set(code, { timestamp: Date.now(), exam });
    }
  }

  if (!exam) {
    res.status(404).json({ success: false, error: 'Exam not found or unavailable', code: 'EXAM_NOT_FOUND' });
    return;
  }

  let attempt: any = null;

  if (attemptId) {
    if (!session_token) {
      res.status(400).json({ success: false, error: 'session_token required when attemptId is provided', code: 'TOKEN_REQUIRED' });
      return;
    }
    const tokenCheck = await verifyAttemptToken(String(attemptId), String(code), String(session_token));
    if (!tokenCheck.valid) {
      const errCode = tokenCheck.evicted ? 'SESSION_EVICTED' : tokenCheck.terminated ? 'SESSION_ENDED' : 'INVALID_ATTEMPT';
      res.status(tokenCheck.evicted ? 409 : 403).json({ success: false, code: errCode });
      return;
    }
    attempt = tokenCheck.attempt;
  } else if (candidateId) {
    const { data } = await supabase
      .from('exam_code_attempts')
      .select('*')
      .eq('exam_code', code)
      .or(`hall_ticket.eq.${sanitizePostgrestValue(candidateId)},hall_ticket_no.eq.${sanitizePostgrestValue(candidateId)}`)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (data && session_token) {
      const tokenCheck = await verifyAttemptToken(String(data.id), String(code), String(session_token));
      if (!tokenCheck.valid) {
        const errCode = tokenCheck.evicted ? 'SESSION_EVICTED' : tokenCheck.terminated ? 'SESSION_ENDED' : 'INVALID_ATTEMPT';
        res.status(tokenCheck.evicted ? 409 : 403).json({ success: false, code: errCode });
        return;
      }
    }
    attempt = data;
  } else {
    res.status(400).json({ success: false, error: 'attemptId or candidateId required' });
    return;
  }

  if (!attempt) {
    res.status(404).json({ success: false, error: 'Attempt not found or session expired', code: 'INVALID_ATTEMPT' });
    return;
  }

  // Enforce targeting check (Return 404 for ineligible/unauthenticated)
  const studentHt = attempt?.hall_ticket_no || candidateId;
  const isEligible = await validateStudentEligibility(exam, studentHt);
  if (!isEligible) {
    res.status(404).json({ success: false, error: 'Exam not found or unavailable for your section', code: 'EXAM_NOT_FOUND' });
    return;
  }

  const reqMetaResume = getRequestDeviceMeta(req);
  touchActiveExamClient({
    examCode: code,
    hallTicket: String(studentHt || attempt.hall_ticket_no || ''),
    attemptId: String(attempt.id),
    deviceId: reqMetaResume.deviceId,
    tabId: reqMetaResume.tabId,
    sessionToken: session_token ? String(session_token) : undefined,
  });

  const existing = { ...((attempt.partial_answers as Record<string, string>) || {}) };
  const existingCode = { ...((attempt.code_answers as Record<string, string>) || {}) };
  let codeDirty = false;
  const reqType = String(req.body?.type || '').toLowerCase();
  const reqMeta = getRequestDeviceMeta(req);
  touchActiveExamClient({
    examCode: code,
    hallTicket: String(studentHt || attempt.hall_ticket_no || ''),
    attemptId: String(attempt.id),
    deviceId: reqMeta.deviceId,
    tabId: reqMeta.tabId,
    sessionToken: session_token ? String(session_token) : undefined,
  });

  // Enforce closed-exam lock on answer saving (#2): bypass stale metadata cache with a live DB status/end_time read
  let liveExamRow: any = exam;
  try {
    const { data: freshEc } = await supabase
      .from('exam_codes')
      .select('is_active, end_time, server_end_time')
      .eq('exam_code', code)
      .maybeSingle();
    if (freshEc) liveExamRow = { ...exam, ...freshEc };
  } catch { /* fallback to cached row */ }
  const saveExamEndMs = liveExamRow?.server_end_time
    ? new Date(liveExamRow.server_end_time).getTime()
    : liveExamRow?.end_time
      ? new Date(liveExamRow.end_time).getTime()
      : NaN;
  const saveExamClosed = Boolean(
    liveExamRow?.is_active === false ||
    (Number.isFinite(saveExamEndMs) && Date.now() > saveExamEndMs + 30_000) ||
    ['completed', 'submitted', 'auto_submitted_expired', 'auto_submitted_violation', 'suspended', 'terminated_cheating'].includes(String(attempt.status || ''))
  );
  if (saveExamClosed) {
    res.status(403).json({
      success: false,
      code: 'EXAM_CLOSED',
      error: 'This exam window is closed and answers can no longer be saved.',
    });
    return;
  }

  const proctorSaveCfg = resolveExamProctoringConfig(exam);
  if (proctorSaveCfg.proctoring_enabled) {
    const camBlockSave = isAttemptCameraBlocked(code, { attemptId: attempt.id, hallTicket: studentHt }, attempt);
    if (camBlockSave.blocked) {
      res.status(403).json({
        success: false,
        code: 'CAMERA_BLOCKED',
        error: 'Camera is off, blocked, covered, or permission removed. Restore live video to continue saving answers.',
      });
      return;
    }
  }

  // Enforce server-side section lock: reject saves for questions in completed/locked sections
  let syncedTimersForSave = attempt.section_timers || null;
  let lockedIds = new Set<string>();
  try {
    const examQuestions = await getQuestionsForExamCached(code);
    if (examQuestions && examQuestions.length > 0) {
      const sectionSummary = buildExamSectionSummary(examQuestions, exam?.section_meta);
      const totalDurSecs = Number(exam?.duration_minutes || exam?.duration || 60) * 60;
      const { getAuthoritativeExamClock } = await import('../services/socketService');
      const clkSave = getAuthoritativeExamClock(code, totalDurSecs, exam?.started_at ? new Date(exam.started_at).getTime() : null);
      syncedTimersForSave = syncServerSectionTimers(
        attempt.section_timers,
        examQuestions,
        sectionSummary,
        totalDurSecs,
        Date.now(),
        undefined,
        {
          isPaused: clkSave.paused,
          pausedAtMs: clkSave.paused_at_ms,
          accumulatedPausedMs: clkSave.accumulated_paused_ms,
          maxTotalRemainingSeconds: clkSave.remaining_seconds,
          examEndMs: clkSave.adjusted_end_time_ms,
        }
      );
      for (const qRow of examQuestions) {
        const qSec = resolveQuestionSectionName(qRow);
        const secState = syncedTimersForSave?.sections?.[qSec];
        if (secState && (secState.status === 'locked' || secState.status === 'completed' || secState.status === 'pending')) {
          lockedIds.add(String(qRow.id));
        }
      }
    }
  } catch { /* non-blocking if section lookup fails */ }

  if (question_id && lockedIds.has(String(question_id))) {
    res.status(403).json({
      success: false,
      code: 'SECTION_LOCKED',
      error: 'This section time has expired and answers can no longer be modified.',
      section_timers: syncedTimersForSave,
    });
    return;
  }

  // Single answer (null deletes cleared selection)
  if (question_id) {
    const qKey = String(question_id);
    if (answer === null) {
      delete existing[qKey];
      if (reqType === 'code' || reqType === 'essay') {
        delete existingCode[qKey];
        codeDirty = true;
      }
    } else if (answer !== undefined) {
      existing[qKey] = String(answer);
      if (reqType === 'code' || reqType === 'essay') {
        existingCode[qKey] = String(answer);
        codeDirty = true;
      }
    }
  }

  // Batch map
  if (answers && typeof answers === 'object') {
    for (const [qId, ans] of Object.entries(answers)) {
      if (lockedIds.has(String(qId))) continue;
      if (ans === null) {
        delete existing[String(qId)];
      } else if (ans !== undefined) {
        existing[String(qId)] = String(ans);
      }
    }
  }

  // Batch array of items
  if (Array.isArray(items)) {
    for (const item of items) {
      const qId = item.question_id || item.questionId;
      const ans = item.answer;
      const itemType = String(item.type || '').toLowerCase();
      if (qId && lockedIds.has(String(qId))) continue;
      if (qId && ans === null) {
        delete existing[String(qId)];
        if (itemType === 'code' || itemType === 'essay') {
          delete existingCode[String(qId)];
          codeDirty = true;
        }
      } else if (qId && ans !== undefined) {
        existing[String(qId)] = String(ans);
        if (itemType === 'code' || itemType === 'essay') {
          existingCode[String(qId)] = String(ans);
          codeDirty = true;
        }
      }
    }
  }

  const upd: Record<string, unknown> = { partial_answers: existing };
  if (syncedTimersForSave) {
    upd.section_timers = syncedTimersForSave;
  }
  if (codeDirty) {
    upd.code_answers = existingCode;
  }
  if (current_question_index !== undefined && Number.isInteger(Number(current_question_index))) {
    upd.last_question_index = Number(current_question_index);
  }

  await supabase.from('exam_code_attempts').update(upd).eq('id', attempt.id);

  // Trigger throttled room telemetry (<= 1 update per second per room)
  try {
    const { scheduleThrottledRoomUpdate } = await import('../services/socketService');
    scheduleThrottledRoomUpdate(exam?.exam_code || code);
  } catch { }

  res.json({
    success: true,
    saved: true,
    total_saved: Object.keys(existing).length,
    partial_answers: existing,
  });
}

/**
 * GET /api/exam-code/:code/resume-state
 * 1b & 1.4: Returns partial_answers + last_question_index for crash/refresh recovery.
 */
export async function getExamCodeResumeState(req: Request, res: Response): Promise<void> {
  const code = String(req.params.code || '').toUpperCase();
  const { session_token } = req.query as { session_token?: string };
  const attemptId = (req.query.attemptId || req.query.attempt_id) as string | undefined;
  const candidateId = (req.query.candidateId || req.query.hallTicket || req.query.hall_ticket) as string | undefined;

  // High-speed in-memory cache lookup for exam targeting
  const cachedExam = examMetadataCache.get(code);
  let exam: any = cachedExam && Date.now() - cachedExam.timestamp < EXAM_METADATA_CACHE_TTL_MS ? cachedExam.exam : null;

  if (!exam) {
    const { data } = await supabase
      .from('exam_codes')
      .select('*')
      .eq('exam_code', code)
      .maybeSingle();
    exam = data;
    if (exam) {
      examMetadataCache.set(code, { timestamp: Date.now(), exam });
    }
  }

  if (!exam) {
    res.status(404).json({ success: false, error: 'Exam not found or unavailable', code: 'EXAM_NOT_FOUND' });
    return;
  }

  let attempt: any = null;

  if (attemptId && session_token) {
    const tokenCheck = await verifyAttemptToken(String(attemptId), String(code), String(session_token));
    if (!tokenCheck.valid) {
      res.status(tokenCheck.evicted ? 409 : 403).json({
        success: false,
        code: tokenCheck.evicted ? 'SESSION_EVICTED' : 'INVALID_ATTEMPT',
      });
      return;
    }
    attempt = tokenCheck.attempt;
  } else if (attemptId) {
    const { data } = await supabase.from('exam_code_attempts').select('*').eq('id', attemptId).maybeSingle();
    attempt = data;
  } else if (candidateId) {
    const { data } = await supabase
      .from('exam_code_attempts')
      .select('*')
      .eq('exam_code', code)
      .or(`hall_ticket.eq.${sanitizePostgrestValue(candidateId)},hall_ticket_no.eq.${sanitizePostgrestValue(candidateId)}`)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (data && session_token) {
      const tokenCheck = await verifyAttemptToken(String(data.id), String(code), String(session_token));
      if (!tokenCheck.valid) {
        const errCode = tokenCheck.evicted ? 'SESSION_EVICTED' : tokenCheck.terminated ? 'SESSION_ENDED' : 'INVALID_ATTEMPT';
        res.status(tokenCheck.evicted ? 409 : 403).json({ success: false, code: errCode });
        return;
      }
    }
    attempt = data;
  } else {
    res.status(400).json({ success: false, error: 'attemptId or candidateId required' });
    return;
  }

  if (!attempt) {
    res.status(404).json({ success: false, error: 'Attempt not found' });
    return;
  }

  // Enforce targeting check (Return 404 for ineligible/unauthenticated)
  const studentHt = attempt?.hall_ticket_no || candidateId;
  const isEligible = await validateStudentEligibility(exam, studentHt);
  if (!isEligible) {
    res.status(404).json({ success: false, error: 'Exam not found or unavailable for your section', code: 'EXAM_NOT_FOUND' });
    return;
  }

  const reqMetaResume = getRequestDeviceMeta(req);
  touchActiveExamClient({
    examCode: code,
    hallTicket: String(studentHt || attempt.hall_ticket_no || ''),
    attemptId: String(attempt.id),
    deviceId: reqMetaResume.deviceId,
    tabId: reqMetaResume.tabId,
    sessionToken: session_token ? String(session_token) : undefined,
  });

  let syncedTimersForResume = attempt.section_timers || null;
  const { getAuthoritativeExamClock, syncExamClockFromDb } = await import('../services/socketService');
  syncExamClockFromDb(code, exam);
  const totalDurSecsResume = Number(exam?.duration_minutes || exam?.duration || 60) * 60;
  const examClockResume = getAuthoritativeExamClock(
    code,
    totalDurSecsResume,
    exam?.started_at ? new Date(exam.started_at).getTime() : null,
    Math.max(0, Number(attempt?.time_extended_seconds || 0))
  );
  try {
    const examQuestions = await getQuestionsForExamCached(code);
    if (examQuestions && examQuestions.length > 0) {
      const sectionSummary = buildExamSectionSummary(examQuestions, exam?.section_meta);
      syncedTimersForResume = syncServerSectionTimers(
        attempt.section_timers,
        examQuestions,
        sectionSummary,
        totalDurSecsResume,
        Date.now(),
        undefined,
        {
          isPaused: examClockResume.paused,
          pausedAtMs: examClockResume.paused_at_ms,
          accumulatedPausedMs: examClockResume.accumulated_paused_ms,
          maxTotalRemainingSeconds: examClockResume.remaining_seconds,
          examEndMs: examClockResume.adjusted_end_time_ms,
        }
      );
      if (attempt.id) {
        await supabase
          .from('exam_code_attempts')
          .update({ section_timers: syncedTimersForResume })
          .eq('id', attempt.id);
      }
    }
  } catch { /* fallback to saved timers */ }

  const resumeProctorCfg = resolveExamProctoringConfig(exam);
  const resumeWarnStats = computeWarningStatsFromTimeline(attempt.violation_timeline, resumeProctorCfg);
  const resumeCamBlocked = resumeProctorCfg.proctoring_enabled
    ? isAttemptCameraBlocked(code, { attemptId: attempt.id, hallTicket: studentHt }, attempt).blocked
    : false;

  res.json({
    success: true,
    attempt: sanitizeAttemptForStudentClient(attempt),
    answers: attempt.partial_answers || {},
    partial_answers: attempt.partial_answers || {},
    code_answers: attempt.code_answers || {},
    section_timers: stripSectionTimersForClient(syncedTimersForResume),
    active_section: syncedTimersForResume?.active_section || null,
    server_clock: examClockResume,
    remaining_seconds: examClockResume.remaining_seconds,
    adjusted_end_time_ms: examClockResume.adjusted_end_time_ms,
    time_extended_seconds: Math.max(0, Number(attempt?.time_extended_seconds || 0)),
    paused: examClockResume.paused,
    stopped: examClockResume.stopped,
    last_question_index: attempt.last_question_index ?? 0,
    violation_count: Number(attempt.violation_count || attempt.violations_count || 0),
    warning_count: resumeWarnStats.warning_count,
    warnings_in_cycle: resumeWarnStats.warnings_in_cycle,
    look_away_warnings_per_violation: resumeWarnStats.look_away_warnings_per_violation,
    camera_blocked: resumeCamBlocked,
    fullscreen_exits: Number(attempt.fullscreen_exit_count || 0),
  });
}

/**
 * POST /api/exam-code/:code/section-advance
 * Server-authoritative section completion/lock + immediate transition to next section (no time carry-forward).
 */
export async function advanceExamSection(req: Request, res: Response): Promise<void> {
  if (isMobileExamRequest(req)) {
    res.status(403).json({
      success: false,
      code: 'MOBILE_DEVICE_BLOCKED',
      error: 'This examination cannot be opened on a mobile phone or tablet. Use a desktop or laptop computer.',
    });
    return;
  }
  const code = String(req.params.code || '').toUpperCase().trim();
  const attemptId = req.body.attemptId || req.body.attempt_id;
  const sessionToken = req.body.session_token;
  const candidateId = req.body.candidateId || req.body.hallTicket || req.body.hall_ticket;
  const fromSection = req.body.fromSection || req.body.from_section;

  const exam = await getExamByCodeCached(code);
  if (!exam) {
    res.status(404).json({ success: false, error: 'Exam not found', code: 'EXAM_NOT_FOUND' });
    return;
  }

  let attempt: any = null;
  if (attemptId && sessionToken) {
    const tc = await verifyAttemptToken(String(attemptId), code, String(sessionToken));
    if (!tc.valid) {
      res.status(tc.evicted ? 409 : 403).json({ success: false, code: tc.evicted ? 'SESSION_EVICTED' : 'INVALID_ATTEMPT' });
      return;
    }
    attempt = tc.attempt;
  } else if (attemptId) {
    const { data } = await supabase.from('exam_code_attempts').select('*').eq('id', attemptId).maybeSingle();
    attempt = data;
  } else if (candidateId) {
    const { data } = await supabase
      .from('exam_code_attempts')
      .select('*')
      .eq('exam_code', code)
      .or(`hall_ticket.eq.${sanitizePostgrestValue(candidateId)},hall_ticket_no.eq.${sanitizePostgrestValue(candidateId)}`)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    attempt = data;
  }

  if (!attempt) {
    res.status(404).json({ success: false, error: 'Attempt not found', code: 'INVALID_ATTEMPT' });
    return;
  }

  const questions = await getQuestionsForExamCached(code);
  const canonicalCandidate = String(attempt.hall_ticket_no || candidateId || 'GUEST').toUpperCase().trim();
  const shouldShuffleAdvance = (exam as any)?.shuffle_questions !== false && (exam as any)?.is_randomized !== false;
  const orderedQuestions = shuffleQuestionsWithinSections(
    questions || [],
    exam?.section_meta,
    `${canonicalCandidate}_${code}_qorder`,
    attempt?.section_timers?.__meta?.question_order,
    shouldShuffleAdvance,
  );
  const sectionSummary = buildExamSectionSummary(orderedQuestions, exam?.section_meta);
  const totalDurSecs = Number(exam?.duration_minutes || exam?.duration || 60) * 60;
  const { getAuthoritativeExamClock } = await import('../services/socketService');
  const baseExtraExtSec = Math.max(0, Number(attempt.time_extended_seconds || 0));
  const advClk = getAuthoritativeExamClock(
    code,
    totalDurSecs,
    exam?.started_at ? new Date(exam.started_at).getTime() : null,
    baseExtraExtSec
  );

  // Server-authoritative section lock: reject premature manual advance while the active section still has time remaining.
  // Allow 3s tolerance for clock skew / network latency on auto-advance at 00:00.
  const preCheckTimers = syncServerSectionTimers(
    attempt.section_timers,
    orderedQuestions,
    sectionSummary,
    totalDurSecs,
    Date.now(),
    undefined,
    {
      isPaused: advClk.paused,
      pausedAtMs: advClk.paused_at_ms,
      accumulatedPausedMs: advClk.accumulated_paused_ms,
      maxTotalRemainingSeconds: advClk.remaining_seconds,
      examEndMs: advClk.adjusted_end_time_ms,
    }
  );
  const currentServerSec = String(preCheckTimers.active_section || fromSection || '').trim();
  const reqFromSec = fromSection ? String(fromSection).trim() : '';
  // Idempotent race guard: if the server already auto-advanced past `fromSection`
  // (e.g. via resume-state right as the timer hit 00:00), return 200 with the new active section
  // instead of falsely rejecting the client with 409 SECTION_TIMER_ACTIVE for the next section.
  if (
    reqFromSec &&
    preCheckTimers.sections?.[reqFromSec] &&
    reqFromSec !== currentServerSec &&
    (preCheckTimers.sections[reqFromSec].status === 'locked' ||
      preCheckTimers.sections[reqFromSec].status === 'completed')
  ) {
    const existingPartialRace = { ...((attempt.partial_answers as Record<string, string>) || {}) };
    if (req.body.answers && typeof req.body.answers === 'object') {
      for (const [qId, val] of Object.entries(req.body.answers)) {
        if (val !== null && val !== undefined) existingPartialRace[String(qId)] = String(val);
      }
    }
    const existingCodeRace = { ...((attempt.code_answers as Record<string, string>) || {}) };
    let codeRaceDirty = false;
    if (req.body.codeAnswers && typeof req.body.codeAnswers === 'object') {
      for (const [qId, val] of Object.entries(req.body.codeAnswers)) {
        if (val !== null && val !== undefined) {
          existingCodeRace[String(qId)] = String(val);
          existingPartialRace[String(qId)] = String(val);
          codeRaceDirty = true;
        }
      }
    }
    try {
      await supabase
        .from('exam_code_attempts')
        .update({
          section_timers: preCheckTimers,
          partial_answers: existingPartialRace,
          ...(codeRaceDirty ? { code_answers: existingCodeRace } : {}),
        })
        .eq('id', attempt.id);
    } catch { /* non-blocking race sync */ }
    const { sanitizedQuestions: raceSanitized } = buildFormattedStudentQuestions({
      orderedQuestions,
      effectiveCode: code,
      canonicalCandidate,
      exam,
      persistedOptionOrders: attempt.option_orders || preCheckTimers.__meta?.option_orders || null,
    });
    const raceActiveQuestions = preCheckTimers.all_expired
      ? []
      : filterQuestionsForActiveSection(raceSanitized, preCheckTimers.active_section);
    res.json({
      success: true,
      already_advanced: true,
      section_timers: stripSectionTimersForClient(preCheckTimers),
      active_section: preCheckTimers.active_section,
      all_expired: preCheckTimers.all_expired,
      questions: raceActiveQuestions,
    });
    return;
  }

  const currentSecInfo = currentServerSec ? preCheckTimers.sections?.[currentServerSec] : null;
  const currentRemSec = Number(currentSecInfo?.remaining_seconds ?? 0);
  const advProctorCfg = resolveExamProctoringConfig(exam);
  if (
    advProctorCfg.proctoring_enabled &&
    currentRemSec > 3 &&
    isAttemptCameraBlocked(code, { attemptId: attempt.id, hallTicket: canonicalCandidate }, attempt).blocked
  ) {
    res.status(403).json({
      success: false,
      code: 'CAMERA_BLOCKED',
      error: 'Camera is off, blocked, covered, or permission removed. Restore live video before advancing sections.',
    });
    return;
  }
  const allowEarlyByPolicy = (exam as any)?.strict_section_lock === false;
  if (!allowEarlyByPolicy && currentSecInfo && currentSecInfo.status === 'active' && currentRemSec > 3) {
    res.status(409).json({
      success: false,
      code: 'SECTION_TIMER_ACTIVE',
      remaining_seconds: currentRemSec,
      active_section: currentServerSec,
      error: `Section "${currentServerSec}" is locked until its timer reaches 00:00 (${Math.ceil(currentRemSec)}s remaining).`,
    });
    return;
  }

  const advNowMs = Date.now();
  const SECTION_TRANSITION_HOLD_SEC = 3;
  const hasMorePendingBeforeAdvance = Object.values(preCheckTimers.sections || {}).some(
    (s: any) => s && s.status === 'pending'
  );
  const nextExtraExtSec = hasMorePendingBeforeAdvance
    ? baseExtraExtSec + SECTION_TRANSITION_HOLD_SEC
    : baseExtraExtSec;
  const advClkPost = getAuthoritativeExamClock(
    code,
    totalDurSecs,
    exam?.started_at ? new Date(exam.started_at).getTime() : null,
    nextExtraExtSec
  );

  const updatedTimers = syncServerSectionTimers(
    attempt.section_timers,
    orderedQuestions,
    sectionSummary,
    totalDurSecs,
    advNowMs,
    { type: 'advance', fromSection: fromSection ? String(fromSection) : undefined },
    {
      isPaused: advClkPost.paused,
      pausedAtMs: advClkPost.paused_at_ms,
      accumulatedPausedMs: advClkPost.accumulated_paused_ms,
      maxTotalRemainingSeconds: advClkPost.remaining_seconds,
      examEndMs: advClkPost.adjusted_end_time_ms,
      transitionHoldMs: hasMorePendingBeforeAdvance ? SECTION_TRANSITION_HOLD_SEC * 1000 : 0,
    }
  );

  // Also persist any buffered MCQ/coding/essay answers supplied in body before locking section
  const existingPartial = { ...((attempt.partial_answers as Record<string, string>) || {}) };
  if (req.body.answers && typeof req.body.answers === 'object') {
    for (const [qId, val] of Object.entries(req.body.answers)) {
      if (val !== null && val !== undefined) existingPartial[String(qId)] = String(val);
    }
  }
  const existingCodeAns = { ...((attempt.code_answers as Record<string, string>) || {}) };
  let codeAnsDirty = false;
  if (req.body.codeAnswers && typeof req.body.codeAnswers === 'object') {
    for (const [qId, val] of Object.entries(req.body.codeAnswers)) {
      if (val !== null && val !== undefined) {
        existingCodeAns[String(qId)] = String(val);
        existingPartial[String(qId)] = String(val);
        codeAnsDirty = true;
      }
    }
  }

  const advUpdatePayload: Record<string, any> = {
    section_timers: updatedTimers,
    partial_answers: existingPartial,
    ...(hasMorePendingBeforeAdvance ? { time_extended_seconds: nextExtraExtSec } : {}),
  };
  if (codeAnsDirty) {
    advUpdatePayload.code_answers = existingCodeAns;
  }

  const { error: advUpdErr } = await supabase
    .from('exam_code_attempts')
    .update(advUpdatePayload)
    .eq('id', attempt.id);

  if (advUpdErr && (String(advUpdErr.code || '') === '42703' || String(advUpdErr.code || '') === 'PGRST204')) {
    const existingTb = attempt.topic_breakdown && typeof attempt.topic_breakdown === 'object' ? attempt.topic_breakdown : {};
    await supabase
      .from('exam_code_attempts')
      .update({
        topic_breakdown: { ...existingTb, __section_timers: updatedTimers },
        partial_answers: existingPartial,
      })
      .eq('id', attempt.id);
  }

  const { sanitizedQuestions: advSanitized } = buildFormattedStudentQuestions({
    orderedQuestions,
    effectiveCode: code,
    canonicalCandidate,
    exam,
    persistedOptionOrders: attempt.option_orders || updatedTimers.__meta?.option_orders || null,
  });
  const advActiveQuestions = updatedTimers.all_expired
    ? []
    : filterQuestionsForActiveSection(advSanitized, updatedTimers.active_section);

  res.json({
    success: true,
    section_timers: stripSectionTimersForClient(updatedTimers),
    active_section: updatedTimers.active_section,
    all_expired: updatedTimers.all_expired,
    transition_hold_seconds: hasMorePendingBeforeAdvance ? SECTION_TRANSITION_HOLD_SEC : 0,
    time_extended_seconds: nextExtraExtSec,
    remaining_seconds: advClkPost.remaining_seconds,
    adjusted_end_time_ms: advClkPost.adjusted_end_time_ms,
    server_now_ms: advClkPost.server_now_ms,
    questions: advActiveQuestions,
  });
}

// ─────────────────────────────────────────────
// LEADERBOARD CACHE (read-heavy scaling)
// ─────────────────────────────────────────────
const leaderboardCache = new Map<string, { timestamp: number; payload: any }>();
const LEADERBOARD_CACHE_TTL_MS = 5000;

/**
 * GET /api/exam-code/:code/leaderboard
 * Strictly restricted to Admin and Inspector logins.
 */
export async function getExamCodeLeaderboard(req: Request, res: Response): Promise<void> {
  const { code } = req.params;
  const cacheKey = String(code).toUpperCase();
  const staffUser = verifyOptionalAdmin(req);
  if (!staffUser) {
    res.status(401).json({
      success: false,
      published: false,
      is_leaderboard_public: false,
      error: 'Authentication required. Only Admin and Inspector logins can access the leaderboard.',
      code: 'LEADERBOARD_ADMIN_INSPECTOR_ONLY',
    });
    return;
  }
  const role = String(staffUser.role || '').toLowerCase();
  if (!['super_admin', 'admin', 'inspector'].includes(role)) {
    res.status(403).json({
      success: false,
      published: false,
      is_leaderboard_public: false,
      error: 'Access denied. Leaderboard is visible exclusively to the Inspector login.',
      code: 'LEADERBOARD_FORBIDDEN',
    });
    return;
  }
  const isStaff = true;
  const scopedCacheKey = `${cacheKey}:${isStaff ? 'staff' : 'public'}`;
  const cached = leaderboardCache.get(scopedCacheKey);
  if (cached && Date.now() - cached.timestamp < LEADERBOARD_CACHE_TTL_MS) {
    res.json(cached.payload);
    return;
  }

  const { data: metaRow } = await supabase
    .from('exam_codes')
    .select('is_leaderboard_public')
    .eq('exam_code', cacheKey)
    .maybeSingle();
  const isPublished = metaRow ? metaRow.is_leaderboard_public !== false : false;

  const { data, error } = await supabase
    .from('exam_code_attempts')
    .select('hall_ticket_no, student_name, score, max_score, correct_count, wrong_count, time_taken_seconds, topic_breakdown, status, created_at')
    .eq('exam_code', cacheKey)
    .in('status', ['completed', 'submitted'])
    .order('score', { ascending: false })
    .order('time_taken_seconds', { ascending: true })
    .order('created_at', { ascending: true });

  if (error) { res.status(500).json({ success: false, error: error.message }); return; }

  const maskHallTicket = (raw: unknown): string => {
    const s = String(raw || '').trim();
    if (s.length <= 4) return '****';
    return `${s.slice(0, 3)}${'*'.repeat(Math.max(2, s.length - 5))}${s.slice(-2)}`;
  };

  const leaderboard = (data || []).map((row, index) => {
    const percentage = row.max_score > 0 ? Math.round((Number(row.score) / Number(row.max_score)) * 100) : 0;
    if (!isStaff) {
      const maskedHt = maskHallTicket(row.hall_ticket_no);
      return {
        rank: index + 1,
        hall_ticket: maskedHt,
        name: row.student_name || maskedHt,
        score: row.score,
        max_score: row.max_score,
        percentage,
      };
    }
    return {
      rank: index + 1,
      hall_ticket: row.hall_ticket_no,
      hall_ticket_no: row.hall_ticket_no,
      student_id: row.hall_ticket_no,
      name: row.student_name || row.hall_ticket_no,
      student_name: row.student_name || row.hall_ticket_no,
      score: row.score,
      max_score: row.max_score,
      percentage,
      correct_count: row.correct_count,
      wrong_count: row.wrong_count,
      time_taken_seconds: row.time_taken_seconds,
      topic_breakdown: row.topic_breakdown,
      status: row.status,
    };
  });

  const payload = {
    success: true,
    published: isPublished,
    is_leaderboard_public: isPublished,
    leaderboard,
    total: leaderboard.length,
  };
  leaderboardCache.set(scopedCacheKey, { timestamp: Date.now(), payload });

  res.json(payload);
}

/**
 * PATCH / POST /api/admin/exam-codes/:code/leaderboard-publish
 * Allows Admin and Inspector to publish or unpublish the live leaderboard for an exam code.
 */
export async function toggleExamLeaderboardPublish(req: Request, res: Response): Promise<void> {
  const code = String(req.params.code || req.body?.examCode || req.body?.exam_code || '').toUpperCase().trim();
  if (!code) {
    res.status(400).json({ success: false, error: 'examCode is required' });
    return;
  }

  const { data: existing, error: fetchErr } = await supabase
    .from('exam_codes')
    .select('id, exam_code, exam_name, is_leaderboard_public')
    .eq('exam_code', code)
    .maybeSingle();

  if (fetchErr) {
    res.status(500).json({ success: false, error: fetchErr.message });
    return;
  }
  if (!existing) {
    res.status(404).json({ success: false, error: `Exam code ${code} not found` });
    return;
  }

  const requestedState = req.body?.publish ?? req.body?.is_leaderboard_public;
  const nextPublished =
    typeof requestedState === 'boolean'
      ? requestedState
      : !(existing.is_leaderboard_public !== false);

  const nowIso = new Date().toISOString();
  const { error: updErr } = await supabase
    .from('exam_codes')
    .update({ is_leaderboard_public: nextPublished, updated_at: nowIso })
    .eq('exam_code', code);

  if (updErr) {
    res.status(500).json({ success: false, error: updErr.message });
    return;
  }

  try {
    await supabase
      .from('exams')
      .update({ is_leaderboard_public: nextPublished })
      .eq('exam_code', code);
  } catch { }

  leaderboardCache.delete(code);
  leaderboardCache.delete(`${code}:staff`);
  leaderboardCache.delete(`${code}:public`);
  invalidateExamCaches(code);
  invalidateCache(`leaderboard:${code}`);

  try {
    const { io } = await import('../services/socketService');
    if (io) {
      const evt = {
        exam_code: code,
        is_leaderboard_public: nextPublished,
        published: nextPublished,
        updated_at: nowIso,
      };
      io.to(`leaderboard:${code}`).emit('LEADERBOARD_PUBLISH_CHANGED', evt);
      io.to(`monitor:${code}`).emit('LEADERBOARD_PUBLISH_CHANGED', evt);
      io.emit('LEADERBOARD_PUBLISH_CHANGED', evt);
    }
  } catch { }

  res.json({
    success: true,
    exam_code: code,
    is_leaderboard_public: nextPublished,
    published: nextPublished,
    message: nextPublished
      ? `Live leaderboard for ${code} is now published to students.`
      : `Live leaderboard for ${code} is now unpublished (staff-only).`,
  });
}

/**
 * POST /api/admin/exam-codes/:id/import-questions
 * Excel upload of questions for an exam code
 */
/**
 * POST /api/admin/exam-codes/:id/import-questions
 * Phase 3: Excel upload with duplicate detection, section-wise tags, and validation report
 */
export async function importQuestionsForExamCode(req: Request, res: Response): Promise<void> {
  const { id } = req.params;

  if (!req.file) {
    res.status(400).json({ success: false, error: 'No file uploaded' });
    return;
  }

  // Verify exam code exists
  const { data: ec } = await supabase.from('exam_codes').select('exam_code').eq('id', id).single();
  if (!ec) { res.status(404).json({ success: false, error: 'Exam code not found' }); return; }

  const origName = (req.file.originalname || '').toLowerCase();
  const mime = (req.file.mimetype || '').toLowerCase();
  let rowsWithNumbers: Array<{ row: Record<string, any>; rowNumber: number }> = [];
  if (origName.endsWith('.docx') || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    const parsedDocx = parseDocxQuestions(req.file.buffer);
    rowsWithNumbers = parsedDocx.map((r, idx) => ({ row: r, rowNumber: idx + 2 }));
  } else if (origName.endsWith('.pdf') || mime === 'application/pdf') {
    const parsedPdf = parsePdfQuestions(req.file.buffer);
    rowsWithNumbers = parsedPdf.map((r, idx) => ({ row: r, rowNumber: idx + 2 }));
  } else {
    const parsedSheet = readSpreadsheetRowsWithRowNumbers(XLSX, req.file.buffer, origName, mime);
    rowsWithNumbers = parsedSheet.rows;
  }

  if (rowsWithNumbers.length === 0) {
    res.status(400).json({ success: false, error: 'Uploaded file has no question rows' });
    return;
  }

  const useZeroBasedImport = detectZeroBasedAnswerSheet(rowsWithNumbers.map((x) => x.row));

  // Fetch existing questions for duplicate detection
  const { data: existingDbQuestions } = await supabase
    .from('questions_ec')
    .select('question, question_text')
    .eq('exam_code', ec.exam_code);

  const seenNorm = new Set<string>(
    (existingDbQuestions || []).map((q: any) =>
      String(q.question || q.question_text || '').toLowerCase().replace(/[^a-z0-9]/g, '')
    )
  );

  const validRows: any[] = [];
  const errors: string[] = [];
  const duplicates: string[] = [];
  const report: Array<{ row_number: number; question: string; type: string; status: 'saved' | 'rejected'; reason: string }> = [];

  for (let i = 0; i < rowsWithNumbers.length; i++) {
    const { row, rowNumber: rowNum } = rowsWithNumbers[i];

    const normRaw: Record<string, string> = {};
    const normTrim: Record<string, string> = {};
    for (const [k, v] of Object.entries(row)) {
      const keyNorm = normalizeSpreadsheetHeader(k);
      normRaw[keyNorm] = preserveFormattedText(v);
      normTrim[keyNorm] = String(v ?? '').trim();
    }

    const question = preserveFormattedText(
      normRaw['questiontext'] || normRaw['question'] || normRaw['prompt'] || row['Question'] || row['question'] || ''
    );

    const optionsPipe = preserveFormattedText(
      normRaw['options'] || normRaw['option1option2option3option4'] || normRaw['optionslist'] || ''
    );

    let optA = '';
    let optB = '';
    let optC = '';
    let optD = '';

    if (optionsPipe && optionsPipe.includes('|')) {
      const parts = optionsPipe.split('|').map((s) => preserveFormattedText(s));
      optA = parts[0] || '';
      optB = parts[1] || '';
      optC = parts[2] || '';
      optD = parts[3] || '';
    } else {
      optA = preserveFormattedText(normRaw['optiona'] ?? normRaw['option1'] ?? normRaw['opt1'] ?? row['Option A'] ?? row['OptionA'] ?? '');
      optB = preserveFormattedText(normRaw['optionb'] ?? normRaw['option2'] ?? normRaw['opt2'] ?? row['Option B'] ?? row['OptionB'] ?? '');
      optC = preserveFormattedText(normRaw['optionc'] ?? normRaw['option3'] ?? normRaw['opt3'] ?? row['Option C'] ?? row['OptionC'] ?? '');
      optD = preserveFormattedText(normRaw['optiond'] ?? normRaw['option4'] ?? normRaw['opt4'] ?? row['Option D'] ?? row['OptionD'] ?? '');
    }

    let starterCode = preserveFormattedText(
      normRaw['startercode'] || normRaw['samplecode'] || normRaw['code'] || normRaw['codesnippet'] || normRaw['snippet'] ||
      row['Starter Code'] || row['Sample Code'] || row['Code'] || ''
    );
    if (!starterCode && question.includes('\n')) {
      const parts = question.split(/\n\s*\n/);
      if (parts.length > 1) {
        starterCode = preserveFormattedText(parts.slice(1).join('\n\n'));
      }
    }

    const rawQType = normTrim['questiontype'] || normTrim['type'] || normTrim['qtype'] || 'mcq';
    const qTypeLower = rawQType.toLowerCase();
    const isEssayType = ['essay', 'writing', 'english_writing', 'subjective', 'descriptive'].includes(qTypeLower);
    const isCodeType = !isEssayType && (qTypeLower === 'code' || qTypeLower === 'coding' || qTypeLower === 'programming' || qTypeLower === 'dsa');
    if (isCodeType && (!optA || !optB)) {
      optA = 'Code Submission';
      optB = '-';
      optC = '-';
      optD = '-';
    } else if (isEssayType && (!optA || !optB)) {
      optA = 'Essay Response';
      optB = '-';
      optC = '-';
      optD = '-';
    }

    const rawKeyField =
      normTrim['correctanswers'] ||
      normTrim['correctanswer'] ||
      normTrim['correctoption'] ||
      normTrim['correctoptions'] ||
      normTrim['correctkey'] ||
      normTrim['answerkey'] ||
      normTrim['key'] ||
      normTrim['correctindex'] ||
      normTrim['answerindex'] ||
      normTrim['correct'] ||
      String(row['Correct Answer(s)'] ?? row['Correct Answer'] ?? row['Correct'] ?? row['CorrectAnswer'] ?? '').trim();

    let correctRaw = isCodeType
      ? preserveFormattedText(normRaw['correctanswer'] || normRaw['correct'] || normRaw['correctoption'] || row['Correct Answer'] || '')
      : isEssayType
        ? 'A'
        : resolveMcqAnswerKey(rawKeyField, [optA, optB, optC, optD], useZeroBasedImport, true).toUpperCase();

    const marksRaw = normTrim['marks'] || normTrim['score'] || normTrim['points'] || String(row['Marks'] ?? '').trim();
    const marks = isEssayType ? 0 : (marksRaw === '' ? 1 : Number(marksRaw));
    const college = normTrim['college'] || normTrim['collegecode'] || normTrim['collegename'] || normTrim['campus'] || '';
    const department = normTrim['department'] || normTrim['dept'] || normTrim['branch'] || normTrim['branchcode'] || '';
    const year = normTrim['year'] || normTrim['passoutyear'] || normTrim['academicyear'] || normTrim['batch'] || '';
    const category = normTrim['category'] || normTrim['module'] || normTrim['modulename'] || normTrim['domain'] || '';
    const topic = normTrim['topic'] || normTrim['subject'] || category || 'General';
    const section = normTrim['section'] || normTrim['sectionname'] || normTrim['sectionid'] || topic || 'General';
    const tagsRaw = normTrim['tags'] || '';
    const difficulty = normTrim['difficulty'] || 'Medium';
    const explanation = preserveFormattedText(normRaw['explanation'] || normRaw['solution'] || '');
    const testCasesRaw = preserveFormattedText(normRaw['testcases'] || normRaw['testcase'] || '');

    const rowErrs: string[] = [];
    if (!question.trim()) rowErrs.push('Question is empty');
    if (!isCodeType && !isEssayType && (!optA.trim() || !optB.trim() || !optC.trim() || !optD.trim())) {
      rowErrs.push('Options A, B, C, and D are required');
    }
    if (!isCodeType && !isEssayType && !['A', 'B', 'C', 'D'].includes(correctRaw)) {
      rowErrs.push('Correct Answer must be A, B, C, or D');
    }
    if (isCodeType && !correctRaw.trim()) {
      rowErrs.push('Correct Answer / reference solution is required for Coding question');
    }
    if (!isEssayType && (isNaN(marks) || marks <= 0)) {
      rowErrs.push('Marks must be a positive number');
    }

    const normKey = question.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (normKey && seenNorm.has(normKey)) {
      duplicates.push(`Row ${rowNum}: Duplicate question`);
      rowErrs.push('Duplicate question already exists in file or exam');
    }

    if (rowErrs.length > 0) {
      const reason = rowErrs.join('; ');
      errors.push(`Row ${rowNum}: ${reason}`);
      report.push({ row_number: rowNum, question: question || '(Empty)', type: rawQType || 'MCQ', status: 'rejected', reason });
      continue;
    }

    if (normKey) seenNorm.add(normKey);

    const { dbType: normalizedDbType, semanticType } = normalizeQuestionType(rawQType);
    const parsedTags = tagsRaw ? tagsRaw.split(',').map((t) => t.trim()).filter(Boolean) : [];
    if (semanticType !== 'mcq' && !parsedTags.includes(`type:${semanticType}`)) parsedTags.push(`type:${semanticType}`);
    if (college) parsedTags.push(`college:${college}`);
    if (department) parsedTags.push(`department:${department}`);
    if (year) parsedTags.push(`year:${year}`);
    if (category) parsedTags.push(`category:${category}`);
    if (section) parsedTags.push(`section:${section}`);

    const parsedTestCases = normalizeTestCases(testCasesRaw);

    const rowObj = {
      id: crypto.randomUUID(),
      exam_code: ec.exam_code,
      question,
      question_text: question,
      options: [optA, optB, optC, optD].filter(Boolean),
      option_a: optA,
      option_b: optB,
      option_c: optC,
      option_d: optD,
      correct_answer: isCodeType ? correctRaw : normalizeCorrectAnswer(correctRaw, normalizedDbType, [optA, optB, optC, optD], useZeroBasedImport),
      marks,
      penalty: 0,
      negative_marks: 0,
      question_type: normalizedDbType,
      topic,
      section,
      module_name: category || null,
      tags: parsedTags,
      difficulty: normalizeDifficulty(difficulty),
      explanation: explanation || null,
      starter_code: starterCode || null,
      test_cases: parsedTestCases,
      display_order: i + 1,
    };
    validRows.push(rowObj);
    report.push({ row_number: rowNum, question, type: rawQType || 'MCQ', status: 'saved', reason: `Saved to ${ec.exam_code}` });
  }

  if (validRows.length === 0) {
    res.status(400).json({
      success: false,
      error: 'No valid rows found',
      row_errors: errors,
      duplicates,
      report,
    });
    return;
  }

  let { error: insertError } = await supabase.from('questions_ec').insert(validRows);
  if (insertError && (String(insertError.code || '') === '42703' || String(insertError.code || '') === 'PGRST204')) {
    const compatRows = validRows.map(({ module_name: _m, ...rest }: any) => rest);
    const retry = await supabase.from('questions_ec').insert(compatRows);
    insertError = retry.error;
  }
  if (insertError) {
    res.status(500).json({ success: false, error: insertError.message });
    return;
  }

  try {
    const { count: totalQ } = await supabase
      .from('questions_ec')
      .select('id', { count: 'exact', head: true })
      .eq('exam_code', ec.exam_code);
    await supabase
      .from('exam_codes')
      .update({ total_questions: totalQ || validRows.length, is_active: true })
      .eq('exam_code', ec.exam_code);

    await supabase.from('questions').insert(
      validRows.map((r: any) => ({
        id: r.id,
        exam_code: ec.exam_code,
        question: r.question,
        question_text: r.question,
        options: r.options,
        correct_option: String(r.correct_answer || '').toLowerCase(),
        correct_answer: r.correct_answer,
        marks: Number(r.marks) > 0 ? Number(r.marks) : 1,
        penalty: 0,
        negative_marks: 0,
        topic: r.topic,
        difficulty: r.difficulty,
        section: r.section,
        question_set: 'A',
        set_number: 1,
        type: r.question_type,
        display_order: r.display_order,
      }))
    );
  } catch { }

  invalidateExamCaches(ec.exam_code);

  res.json({
    success: true,
    total_rows: rowsWithNumbers.length,
    inserted_count: validRows.length,
    duplicate_count: duplicates.length,
    skipped_count: rowsWithNumbers.length - validRows.length,
    duplicates,
    validation_errors: errors,
    report,
    message: `${validRows.length} questions imported for exam code ${ec.exam_code}.`,
  });
}

/**
 * POST /api/admin/questions/validate-preview
 * Faculty upload questions by Excel in the 5-column format with validation and preview.
/**
 * GET /api/admin/questions/sample-template
 * Streams an authentic 2-sheet Excel template (.xlsx):
 * - Sheet 1: "Questions" (Type, Question, Option A, Option B, Option C, Option D, Correct Answer, Marks, Penalty, Topic, Difficulty, Diagram URL, Test Cases)
 * - Sheet 2: "Instructions" (Format specification, supported types, test case syntax guide)
 */
export async function downloadSampleQuestionsTemplate(req: Request, res: Response): Promise<void> {
  try {
    const wb = XLSX.utils.book_new();

    // Sheet 1: Questions (All institutional columns + indented code sample)
    const sampleQuestions = [
      {
        'College': 'VRSEC',
        'Department': 'CSE',
        'Year': '2026',
        'Section': 'Section 1 · DSA & Algorithms',
        'Category': 'Data Structures',
        'Topic': 'Hash Tables',
        'Question Type': 'MCQ',
        'Question': 'What is the average time complexity of searching in a Hash Map with uniform hashing?',
        'Option A': 'O(1)',
        'Option B': 'O(n)',
        'Option C': 'O(log n)',
        'Option D': 'O(n log n)',
        'Correct Answer': 'A',
        'Marks': 2,
        'Penalty': 0.5,
        'Difficulty': 'Easy',
        'Starter Code': '',
        'Diagram URL': '',
        'Test Cases': '',
        'Explanation': 'Uniform hashing distributes keys evenly across buckets for O(1) expected lookup.',
      },
      {
        'College': 'VRSEC',
        'Department': 'CSE',
        'Year': '2026',
        'Section': 'Section 2 · Coding Challenge',
        'Category': 'Algorithms & Two Pointers',
        'Topic': 'Strings',
        'Question Type': 'Coding',
        'Question': 'Write a program to count characters where a <= b && c != \'!\' in a palindrome check:\n  - Ignore spaces and punctuation\n  - Preserve indentation & line breaks below',
        'Option A': '',
        'Option B': '',
        'Option C': '',
        'Option D': '',
        'Correct Answer': 'def isPalindrome(s):\n    cleaned = [c.lower() for c in s if c.isalnum()]\n    return cleaned == cleaned[::-1]\n\nprint("true" if isPalindrome(input()) else "false")',
        'Marks': 10,
        'Penalty': 0,
        'Difficulty': 'Medium',
        'Starter Code': 'def isPalindrome(s):\n    # Write your solution here\n    return True\n\nprint("true" if isPalindrome(input()) else "false")',
        'Diagram URL': '',
        'Test Cases': JSON.stringify([
          { input: 'A man, a plan, a canal: Panama', output: 'true' },
          { input: 'race a car', output: 'false' },
        ]),
        'Explanation': 'Filter alphanumeric characters, normalize case, and compare forward vs reverse.',
      },
      {
        'College': 'VRSEC',
        'Department': 'CSE',
        'Year': '2026',
        'Section': 'Section 3 · Architecture',
        'Category': 'Cloud & Systems',
        'Topic': 'API Gateway',
        'Question Type': 'Diagram',
        'Question': 'In the microservices network diagram below, which service acts as the API Gateway enforcing token verification?',
        'Option A': 'Service Alpha (Auth Proxy)',
        'Option B': 'Service Beta (Worker Node)',
        'Option C': 'Ingress Envoy Gateway',
        'Option D': 'Redis Session Cache',
        'Correct Answer': 'C',
        'Marks': 3,
        'Penalty': 0.75,
        'Difficulty': 'Hard',
        'Starter Code': '',
        'Diagram URL': '/question-images/image1.png',
        'Test Cases': '',
        'Explanation': 'Ingress Envoy terminates TLS and validates JWT bearer tokens at the edge.',
      },
      {
        'College': 'VRSEC',
        'Department': 'ECE',
        'Year': '2026',
        'Section': 'Section 4 · Quantitative Aptitude',
        'Category': 'Aptitude',
        'Topic': 'Time & Distance',
        'Question Type': 'Aptitude',
        'Question': 'A train traveling at 72 km/h crosses a 180-meter long platform in 15 seconds. What is the length of the train in meters?',
        'Option A': '100 m',
        'Option B': '120 m',
        'Option C': '150 m',
        'Option D': '180 m',
        'Correct Answer': 'B',
        'Marks': 2,
        'Penalty': 0,
        'Difficulty': 'Medium',
        'Starter Code': '',
        'Diagram URL': '',
        'Test Cases': '',
        'Explanation': '72 km/h = 20 m/s. Distance covered in 15s = 300 m. Train length = 300 - 180 = 120 m.',
      },
    ];

    const wsQuestions = XLSX.utils.json_to_sheet(sampleQuestions, {
      header: [
        'College',
        'Department',
        'Year',
        'Section',
        'Section Duration',
        'Category',
        'Topic',
        'Question Type',
        'Question',
        'Option A',
        'Option B',
        'Option C',
        'Option D',
        'Correct Answer',
        'Marks',
        'Penalty',
        'Difficulty',
        'Starter Code',
        'Diagram URL',
        'Test Cases',
        'Explanation',
      ],
    });
    XLSX.utils.book_append_sheet(wb, wsQuestions, 'Questions');

    // Sheet 2: Instructions
    const instructionsData = [
      ['LOGICWHILE QUIZ (LIRE) - EXCEL QUESTION IMPORTER SPECIFICATION', ''],
      ['', ''],
      ['COLUMN NAME', 'REQUIRED?', 'SUPPORTED VALUES / ALIASES', 'DETAILS & FORMATTING NOTES'],
      ['College', 'Optional', 'College Code or Name (e.g. VRSEC)', 'Metadata tag for college scoping (aliases: College Code, Campus).'],
      ['Department', 'Optional', 'Department / Branch (e.g. CSE, ECE)', 'Aliases: Dept, Branch, Branch Code, Cohort.'],
      ['Year', 'Optional', 'Passout or Study Year (e.g. 2026)', 'Aliases: Passout Year, Batch, Academic Year.'],
      ['Section', 'Optional', 'Section label (e.g. Section 1 · DSA)', 'Groups questions into exam sections; defaults to Topic/General.'],
      ['Section Duration', 'Optional', 'Positive Minutes (e.g. 25)', 'Section timer in minutes; aliases: Section Time, Duration Minutes.'],
      ['Category', 'Optional', 'Module or Category (e.g. Data Structures)', 'Aliases: Module, Module Name, Domain.'],
      ['Topic', 'Optional', 'Specific syllabus topic (e.g. Hash Tables)', 'Used in analytics & default section grouping.'],
      ['Question Type', 'YES', 'MCQ | Coding | Aptitude | Diagram | Pseudocode | Essay', 'Also accepts alias "Type". Legacy 5-col sheets default to MCQ.'],
      ['Question', 'YES', 'Multi-line text allowed', 'Preserves line breaks, symbols (<, >, &, &&), and indentation.'],
      ['Option A - Option D', 'Conditional', 'Required for MCQ & Diagram', 'Aliases: Option 1-4 or pipe-separated "Options". Blank for Coding.'],
      ['Correct Answer', 'YES', 'A/B/C/D for MCQ & Diagram; code/output for Coding', 'Multi-line & indentation preserved for Coding answers.'],
      ['Marks', 'YES (or default 1)', 'Positive Number (> 0)', 'Invalid non-numeric or <= 0 marks flag the row in preview.'],
      ['Penalty', 'Optional', 'Non-negative Number (>= 0)', 'Negative marks deducted on wrong MCQ answer (default: 0).'],
      ['Difficulty', 'Optional', 'Easy | Medium | Hard', 'Case-insensitive; defaults to Medium.'],
      ['Starter Code', 'Optional', 'Pre-filled Coding boilerplate', 'Leading spaces/tabs, newlines, and symbols preserved verbatim.'],
      ['Diagram URL', 'Conditional', 'HTTP/HTTPS image URL', 'Required when Question Type is Diagram.'],
      ['Test Cases', 'Conditional', 'JSON array or Input/Output pairs', 'Required for Coding: [{"input":"2 3","output":"5"}] or "Input: 2 3; Output: 5".'],
      ['Explanation', 'Optional', 'Solution explanation text', 'Preserved multi-line explanation stored with the question.'],
    ];

    const wsInstructions = XLSX.utils.aoa_to_sheet(instructionsData);
    XLSX.utils.book_append_sheet(wb, wsInstructions, 'Instructions');

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="LogicWhileLIRE_Questions_Template.xlsx"');
    res.send(buffer);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Failed to generate template' });
  }
}

/**
 * POST /api/admin/questions/validate-preview
 * Validates uploaded Excel / CSV rows across MCQ, Coding, Aptitude, Diagram types.
 * Flags missing required fields (Question, Correct Answer, Type) and type-specific constraints.
 */
export async function validateAndPreviewQuestions(req: Request, res: Response): Promise<void> {
  try {
    let rows: any[] = [];
    let rowNumbers: number[] = [];
    let xlsxEmbeddedImages = new Map<number, string>();
    if (req.file) {
      const origName = (req.file.originalname || '').toLowerCase();
      const mime = (req.file.mimetype || '').toLowerCase();
      const isDocx =
        origName.endsWith('.docx') ||
        mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      const isPdf =
        origName.endsWith('.pdf') ||
        mime === 'application/pdf';
      if (isDocx) {
        rows = parseDocxQuestions(req.file.buffer);
        rowNumbers = rows.map((_, idx) => idx + 2);
      } else if (isPdf) {
        rows = parsePdfQuestions(req.file.buffer);
        rowNumbers = rows.map((_, idx) => idx + 2);
      } else {
        const parsedSheet = readSpreadsheetRowsWithRowNumbers(XLSX, req.file.buffer, origName, mime);
        rows = parsedSheet.rows.map((x) => x.row);
        rowNumbers = parsedSheet.rows.map((x) => x.rowNumber);
        xlsxEmbeddedImages = extractXlsxImagesByRow(req.file.buffer);
      }
    } else if (Array.isArray(req.body.questions)) {
      rows = req.body.questions;
      rowNumbers = rows.map((_, idx) => idx + 2);
    } else if (Array.isArray(req.body.rows)) {
      rows = req.body.rows;
      rowNumbers = rows.map((_, idx) => idx + 2);
    }

    if (rows.length === 0) {
      res.status(400).json({ success: false, error: 'No question rows found in uploaded file or request body' });
      return;
    }

    const rawExamTarget = String(
      req.body?.examCode || req.body?.exam_code || req.query?.examCode || req.params?.id || ''
    ).trim().toUpperCase();
    let targetExamCode = rawExamTarget;
    if (rawExamTarget && !rawExamTarget.startsWith('GR-') && !rawExamTarget.startsWith('LW-')) {
      try {
        const { data: ecById } = await supabase
          .from('exam_codes')
          .select('exam_code')
          .eq('id', req.params?.id || rawExamTarget)
          .maybeSingle();
        if (ecById?.exam_code) targetExamCode = String(ecById.exam_code).toUpperCase();
      } catch { }
    }

    const existingDbQuestions = new Set<string>();
    if (targetExamCode && targetExamCode !== 'DEFAULT') {
      try {
        const { data: existingRows } = await supabase
          .from('questions_ec')
          .select('question, question_text, option_a, option_b, option_c, option_d')
          .eq('exam_code', targetExamCode);
        if (Array.isArray(existingRows)) {
          for (const er of existingRows) {
            const normText = String(er.question || er.question_text || '')
              .toLowerCase()
              .replace(/\s+/g, ' ')
              .trim();
            const optSig = [er.option_a, er.option_b, er.option_c, er.option_d]
              .map((o) => String(o || '').toLowerCase().trim())
              .join('|');
            if (normText) existingDbQuestions.add(`${normText}||${optSig}`);
          }
        }
      } catch { }
    }

    // Detect whether numeric key column uses 0-based (0..3) or 1-based (1..5) indexing across the whole sheet
    const explicitKeyHeaders = ['correctanswers', 'correctanswer', 'correctoption', 'correctoptions', 'correctkey', 'answerkey', 'key', 'correct'];
    const { useZeroBased: useZeroBasedIndex, hasIndexHeader: sheetHasIndexHeader } = detectAnswerKeyMode(rows);
    const mapKeyToLetter = (rawVal: string, hasExplicitCol: boolean, opts: string[] = [], isIdxCol = false): string =>
      resolveMcqAnswerKey(rawVal, opts, useZeroBasedIndex, hasExplicitCol, isIdxCol);
    const stripBoldMarkdown = (s: string) => s.replace(/\*\*(.+?)\*\*/gs, '$1');

    const preview: any[] = [];
    const allErrors: string[] = [];
    const allWarnings: string[] = [];
    const seenQuestions = new Map<string, number>();
    let validCount = 0;
    let invalidCount = 0;
    let warningCount = 0;
    let duplicateCount = 0;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNum = rowNumbers[i] ?? (i + 2);
      const rowErrors: string[] = [];
      const rowWarnings: string[] = [];

      const normRaw: Record<string, string> = {};
      const normTrim: Record<string, string> = {};
      const keys = Object.keys(row);
      for (const k of keys) {
        const cleanKey = normalizeSpreadsheetHeader(k);
        normRaw[cleanKey] = preserveFormattedText(row[k]);
        normTrim[cleanKey] = String(row[k] ?? '').trim();
      }

      // Positional 5-column legacy format detection (only when NO named spreadsheet headers exist)
      const hasAnyKnownNamedHeader = keys.some((k) => {
        const ck = normalizeSpreadsheetHeader(k);
        return [
          'type', 'questiontype', 'qtype', 'question', 'questiontext', 'prompt', 'problem',
          'optiona', 'optionb', 'optionc', 'optiond', 'option1', 'option2', 'option3', 'option4',
          'correctanswer', 'correctanswers', 'correctoption', 'correctoptions', 'correctkey',
          'answerkey', 'correctindex', 'answerindex', 'marks', 'section', 'topic', 'difficulty',
          'diagramurl', 'imagereference', 'imageref', 'testcases',
        ].includes(ck);
      });
      const isPositional5Col =
        keys.length >= 5 &&
        !hasAnyKnownNamedHeader &&
        !normTrim['type'] &&
        !normTrim['questiontype'] &&
        !normTrim['question'] &&
        !normTrim['questiontext'] &&
        !normTrim['diagramurl'] &&
        !normTrim['imagereference'] &&
        !normTrim['imageref'] &&
        !normTrim['testcases'];

      let rawType = '';
      let question = '';
      let optA = '';
      let optB = '';
      let optC = '';
      let optD = '';
      let optE = '';
      let correct = '';
      let marks = 1;
      let penalty = 0;
      let marksInvalidReason = '';
      let penaltyInvalidReason = '';
      let college = '';
      let department = '';
      let year = '';
      let section = 'General';
      let sectionDuration = 0;
      let questionTimerSeconds = 0;
      let category = '';
      let topic = 'General';
      let difficulty = 'Medium';
      let diagramUrl = '';
      let testCases = '';
      let explanation = '';
      let rawAnswerSource = '';
      let rowUsesIndexHeader = false;
      let tags = '';
      let wordLimitMin: number | undefined;
      let wordLimitMax: number | undefined;

      if (isPositional5Col) {
        rawType = 'MCQ';
        question = preserveFormattedText(row[keys[0]]);
        optA = preserveFormattedText(row[keys[1]]);
        optB = preserveFormattedText(row[keys[2]]);
        optC = preserveFormattedText(row[keys[3]]);
        optD = preserveFormattedText(row[keys[4]]);
        if (keys.length > 5) {
          rawAnswerSource = String(row[keys[5]] ?? '').trim();
          correct = mapKeyToLetter(rawAnswerSource, true, [optA, optB, optC, optD]);
        }
        if (keys.length > 6 && String(row[keys[6]] ?? '').trim() !== '') {
          const m = Number(String(row[keys[6]]).trim());
          if (isNaN(m) || m <= 0) marksInvalidReason = 'Marks must be a positive number greater than 0';
          else marks = m;
        }
        if (keys.length > 7 && String(row[keys[7]] ?? '').trim() !== '') {
          const p = Number(String(row[keys[7]]).trim());
          if (isNaN(p) || p < 0) penaltyInvalidReason = 'Penalty must be a non-negative number (>= 0)';
          else penalty = p;
        }
      } else {
        rawType = String(normTrim['questiontype'] || normTrim['type'] || normTrim['qtype'] || row['Question Type'] || row['Type'] || '').trim();
        question = preserveFormattedText(normRaw['question'] || normRaw['questiontext'] || normRaw['prompt'] || normRaw['problem'] || row['Question'] || '');
        const pipeKey = Object.keys(normRaw).find((k) => k === 'options' || k === 'optionslist' || k === 'optionspipe' || k.includes('option1|option2'));
        const pipeVal = pipeKey ? normRaw[pipeKey] : '';
        if (pipeVal && pipeVal.includes('|')) {
          const parts = pipeVal.split('|').map((s) => preserveFormattedText(s));
          optA = parts[0] || '';
          optB = parts[1] || '';
          optC = parts[2] || '';
          optD = parts[3] || '';
        } else {
          optA = preserveFormattedText(normRaw['optiona'] || normRaw['option1'] || normRaw['opt1'] || normRaw['a'] || row['Option A'] || row['OptionA'] || '');
          optB = preserveFormattedText(normRaw['optionb'] || normRaw['option2'] || normRaw['opt2'] || normRaw['b'] || row['Option B'] || row['OptionB'] || '');
          optC = preserveFormattedText(normRaw['optionc'] || normRaw['option3'] || normRaw['opt3'] || normRaw['c'] || row['Option C'] || row['OptionC'] || '');
          optD = preserveFormattedText(normRaw['optiond'] || normRaw['option4'] || normRaw['opt4'] || normRaw['d'] || row['Option D'] || row['OptionD'] || '');
          optE = preserveFormattedText(normRaw['optione'] || normRaw['option5'] || normRaw['opt5'] || normRaw['e'] || row['Option E'] || row['OptionE'] || '');
        }
        let explicitKeyRaw =
          normTrim['correctanswers'] ||
          normTrim['correctanswer'] ||
          normTrim['correctoption'] ||
          normTrim['correctoptions'] ||
          normTrim['correctkey'] ||
          normTrim['answerkey'] ||
          normTrim['key'] ||
          normTrim['correct'] ||
          normTrim['correctindex'] ||
          normTrim['answerindex'] ||
          String(row['Correct Answer(s)'] ?? row['Correct Answer'] ?? '').trim();
        const hasExplicitKeyCol = keys.some((k) => {
          const ck = k.trim().toLowerCase().replace(/[\s_\-()]/g, '');
          return explicitKeyHeaders.includes(ck) || ck === 'correctindex' || ck === 'answerindex';
        });
        let rawExplanationVal = preserveFormattedText(
          normRaw['explanation'] ||
          normRaw['answerexplanation'] ||
          normRaw['solution'] ||
          normRaw['rationale'] ||
          normRaw['hint'] ||
          row['Explanation'] ||
          (hasExplicitKeyCol ? normRaw['answer'] : '') ||
          ''
        );
        const shiftRepair = repairShiftedOptionEColumns({
          optA,
          optB,
          optC,
          optD,
          optE,
          explicitKeyRaw,
          explanation: rawExplanationVal,
          useZeroBased: useZeroBasedIndex,
        });
        if (shiftRepair.wasShifted) {
          optE = shiftRepair.optE;
          explicitKeyRaw = shiftRepair.explicitKeyRaw;
          rawExplanationVal = shiftRepair.explanation;
        }
        const fallbackAnswerRaw = !hasExplicitKeyCol ? (normTrim['answer'] || '') : '';
        const rowUsesIndexKey = Boolean(
          sheetHasIndexHeader &&
          !normTrim['correctanswers'] &&
          !normTrim['correctanswer'] &&
          !normTrim['correctoption'] &&
          (normTrim['correctindex'] || normTrim['answerindex'])
        );
        rawAnswerSource = explicitKeyRaw || fallbackAnswerRaw;
        rowUsesIndexHeader = rowUsesIndexKey;
        correct = explicitKeyRaw
          ? mapKeyToLetter(explicitKeyRaw, true, [optA, optB, optC, optD, optE], rowUsesIndexKey)
          : mapKeyToLetter(fallbackAnswerRaw, false, [optA, optB, optC, optD, optE], false);
        const marksRawStr = normTrim['marks'] || normTrim['score'] || normTrim['points'] || String(row['Marks'] ?? '').trim();
        if (marksRawStr !== '') {
          const parsedM = Number(marksRawStr);
          if (isNaN(parsedM) || parsedM < 0) {
            marksInvalidReason = `Marks must be a non-negative number (got "${marksRawStr}")`;
            marks = 0;
          } else {
            marks = parsedM;
          }
        }
        const penaltyRawStr = normTrim['penalty'] || normTrim['negativemarks'] || normTrim['negativemarking'] || String(row['Penalty'] ?? '').trim();
        if (penaltyRawStr !== '') {
          const parsedP = Number(penaltyRawStr);
          if (isNaN(parsedP) || parsedP < 0) {
            penaltyInvalidReason = `Penalty must be a non-negative number >= 0 (got "${penaltyRawStr}")`;
            penalty = -1;
          } else {
            penalty = parsedP;
          }
        }
        college = String(normTrim['college'] || normTrim['collegecode'] || normTrim['collegename'] || normTrim['campus'] || row['College'] || '').trim();
        department = String(normTrim['department'] || normTrim['dept'] || normTrim['branch'] || normTrim['branchcode'] || normTrim['cohort'] || row['Department'] || '').trim();
        year = String(normTrim['year'] || normTrim['passoutyear'] || normTrim['academicyear'] || normTrim['studyyear'] || normTrim['batch'] || row['Year'] || '').trim();
        category = String(normTrim['category'] || normTrim['module'] || normTrim['modulename'] || normTrim['domain'] || row['Category'] || '').trim();
        topic = String(normTrim['topic'] || normTrim['subtopic'] || normTrim['subject'] || row['Topic'] || category || 'General').trim() || 'General';
        section = String(
          normTrim['section'] ||
          normTrim['sectionname'] ||
          normTrim['sectionid'] ||
          row['Section'] ||
          normTrim['subject'] ||
          row['Subject'] ||
          topic ||
          'General'
        ).trim() || 'General';
        const secDurRaw =
          normTrim['sectionduration'] ||
          normTrim['sectiondurationminutes'] ||
          normTrim['sectiontimer'] ||
          normTrim['sectiontimerminutes'] ||
          normTrim['sectiontimermin'] ||
          normTrim['sectiontime'] ||
          normTrim['durationminutes'] ||
          normTrim['duration'] ||
          row['Section Duration'] ||
          row['Section Timer (minutes)'] ||
          '';
        if (secDurRaw !== '' && !isNaN(Number(secDurRaw)) && Number(secDurRaw) > 0) {
          sectionDuration = Math.round(Number(secDurRaw));
        }
        const qTimerRaw =
          normTrim['questiontimer'] ||
          normTrim['questiontimersec'] ||
          normTrim['questiontimerseconds'] ||
          normTrim['questiontime'] ||
          normTrim['questionduration'] ||
          normTrim['timeperquestion'] ||
          normTrim['durationseconds'] ||
          normTrim['qtimer'] ||
          row['Question Timer (sec)'] ||
          row['Question Timer'] ||
          '';
        if (qTimerRaw !== '' && !isNaN(Number(qTimerRaw)) && Number(qTimerRaw) > 0) {
          questionTimerSeconds = Math.round(Number(qTimerRaw));
        }
        const wlMinRaw = normTrim['wordlimitmin'] || normTrim['minwords'] || row['word_limit_min'];
        const wlMaxRaw = normTrim['wordlimitmax'] || normTrim['maxwords'] || row['word_limit_max'];
        if (wlMinRaw !== undefined && wlMinRaw !== '' && !isNaN(Number(wlMinRaw))) wordLimitMin = Number(wlMinRaw);
        if (wlMaxRaw !== undefined && wlMaxRaw !== '' && !isNaN(Number(wlMaxRaw))) wordLimitMax = Number(wlMaxRaw);
        difficulty = String(normTrim['difficulty'] || row['Difficulty'] || 'Medium').trim() || 'Medium';
        diagramUrl = String(
          normTrim['diagramurl'] ||
          normTrim['imagereference'] ||
          normTrim['imageref'] ||
          normTrim['image/diagram'] ||
          normTrim['imagediagram'] ||
          normTrim['diagram'] ||
          normTrim['imageurl'] ||
          normTrim['image'] ||
          row['Diagram URL'] ||
          row['Image Reference'] ||
          row['Image/Diagram'] ||
          ''
        ).trim();
        if (!diagramUrl && xlsxEmbeddedImages.has(rowNum)) {
          diagramUrl = xlsxEmbeddedImages.get(rowNum) || '';
        }
        testCases = preserveFormattedText(normRaw['testcases'] || normRaw['testcase'] || row['Test Cases'] || '');
        explanation = rawExplanationVal;
        tags = String(normTrim['tags'] || row['Tags'] || '').trim();
      }

      let starterCode = preserveFormattedText(
        normRaw['startercode'] || normRaw['samplecode'] || normRaw['code'] || normRaw['codesnippet'] || normRaw['snippet'] ||
        row['Starter Code'] || row['Sample Code'] || row['Code'] || ''
      );
      // Extract fenced ```text / ```code blocks cleanly into starterCode
      const fenceMatch = question.match(/```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)```/);
      if (fenceMatch && !starterCode) {
        starterCode = preserveFormattedText(fenceMatch[1]);
        question = question.replace(fenceMatch[0], '').replace(/\n{3,}/g, '\n\n').trim();
      } else if (!starterCode && question.includes('\n')) {
        const parts = question.split(/\n\s*\n/);
        if (parts.length > 1 && /^(?:set|integer|declare|function|procedure|for|while|if|begin|def|int|void)\b/i.test(parts[parts.length - 1].trim())) {
          starterCode = preserveFormattedText(parts.slice(1).join('\n\n'));
        }
      }
      // Clean literal **bold** markdown markers from imported question text
      question = stripBoldMarkdown(question);

      // Canonical Question Type determination
      let canonicalType: 'MCQ' | 'Coding' | 'Aptitude' | 'Diagram' | 'Pseudocode' | 'Essay' = 'MCQ';
      if (!rawType) {
        if (optA || optB || optC || optD) {
          rawType = 'MCQ';
          canonicalType = 'MCQ';
        } else {
          rowErrors.push('Question type is required (MCQ, Coding, Aptitude, Diagram, Pseudocode, or Essay)');
        }
      } else {
        const typeLower = rawType.toLowerCase();
        if (typeLower === 'mcq' || typeLower === 'multiple choice') {
          canonicalType = 'MCQ';
        } else if (typeLower === 'coding' || typeLower === 'code' || typeLower === 'programming' || typeLower === 'dsa') {
          canonicalType = 'Coding';
        } else if (typeLower === 'pseudocode' || typeLower === 'pseudo_code' || typeLower === 'pseudo') {
          canonicalType = 'Pseudocode';
        } else if (typeLower === 'essay' || typeLower === 'writing' || typeLower === 'english_writing' || typeLower === 'subjective' || typeLower === 'descriptive') {
          canonicalType = 'Essay';
        } else if (typeLower === 'aptitude' || typeLower === 'quant' || typeLower === 'reasoning' || typeLower === 'logical' || typeLower === 'logical_reasoning') {
          canonicalType = 'Aptitude';
        } else if (typeLower === 'diagram' || typeLower === 'image' || typeLower === 'visual') {
          canonicalType = 'Diagram';
        } else {
          rowErrors.push(`Invalid question type "${rawType}". Supported: MCQ, Coding, Aptitude, Diagram, Pseudocode, Essay`);
        }
      }

      // Core Required Field Validations
      let isDuplicate = false;
      let duplicateOfRow: number | null = null;
      if (!question.trim()) {
        rowErrors.push('Question text is required');
      } else {
        const normSec = String(section || 'General').toLowerCase().replace(/\s+/g, ' ').trim();
        const normQuestionText = question.toLowerCase().replace(/\s+/g, ' ').trim();
        const optSig = [optA, optB, optC, optD].map((o) => String(o || '').toLowerCase().trim()).join('|');
        const normQuestionKey = `${normSec}||${normQuestionText}||${optSig}`;
        if (seenQuestions.has(normQuestionKey)) {
          isDuplicate = true;
          duplicateOfRow = seenQuestions.get(normQuestionKey) || null;
          duplicateCount++;
          rowErrors.push(`Duplicate question in section "${section || 'General'}" (matches row #${duplicateOfRow})`);
        } else if (existingDbQuestions.has(`${normQuestionText}||${optSig}`)) {
          isDuplicate = true;
          duplicateCount++;
          rowErrors.push(`Duplicate question (already exists in exam ${targetExamCode})`);
        } else {
          seenQuestions.set(normQuestionKey, rowNum);
        }
      }

      if (canonicalType === 'Essay') {
        if (!optA.trim()) optA = 'Essay Response';
        if (!optB.trim()) optB = '-';
        if (!optC.trim()) optC = '-';
        if (!optD.trim()) optD = '-';
        if (!correct.trim()) correct = 'A';
        if (!wordLimitMin || wordLimitMin <= 0) {
          const wlMatch = question.match(/(\d+)\s*[–-]\s*(\d+)\s*words/i);
          wordLimitMin = wlMatch ? Number(wlMatch[1]) : 150;
          wordLimitMax = wlMatch ? Number(wlMatch[2]) : 200;
        }
      } else if (!correct.trim()) {
        rowErrors.push('Correct Answer is required');
      }

      // Type-specific field validations
      if (canonicalType === 'MCQ' || canonicalType === 'Pseudocode') {
        if (!optA.trim()) rowErrors.push(`Option A is required for ${canonicalType}`);
        if (!optB.trim()) rowErrors.push(`Option B is required for ${canonicalType}`);
        if (!optC.trim()) rowErrors.push(`Option C is required for ${canonicalType}`);
        if (!optD.trim()) rowErrors.push(`Option D is required for ${canonicalType}`);
        const upperCorrect = correct.trim().toUpperCase();
        if (upperCorrect === 'E' && optE.trim()) {
          rowErrors.push(`This question has 5 options (A–E) with answer E ("${optE.trim()}"). Exam questions support 4 options (A–D) — adjust options so the correct answer is A, B, C, or D.`);
        } else if (!['A', 'B', 'C', 'D'].includes(upperCorrect)) {
          rowErrors.push(`Correct Answer for ${canonicalType} must be A, B, C, or D (got "${correct.trim()}")`);
        } else {
          correct = upperCorrect;
        }
      } else if (canonicalType === 'Essay') {
        correct = 'A';
        if (marks > 0) marks = 0;
      } else if (canonicalType === 'Coding') {
        if (!testCases.trim()) {
          rowErrors.push('Test cases are required for Coding questions (JSON array or Input/Output pairs)');
        } else {
          let testCaseValid = false;
          try {
            const parsed = JSON.parse(testCases);
            if (Array.isArray(parsed) && parsed.length > 0) {
              const hasValidItems = parsed.every((item: any) =>
                item && typeof item === 'object' &&
                (item.input !== undefined || item.input_text !== undefined) &&
                (item.output !== undefined || item.expected_output !== undefined || item.expected !== undefined)
              );
              if (hasValidItems) testCaseValid = true;
            }
          } catch {
            if (
              /(input|in)\s*:\s*.+?(output|out)\s*:\s*.+/i.test(testCases) ||
              /(input|output)/i.test(testCases)
            ) {
              testCaseValid = true;
            }
          }
          if (!testCaseValid) {
            rowErrors.push('Test cases must be a valid JSON array (e.g. [{"input":"1 2","output":"3"}]) or Input/Output pairs (e.g. "Input: 1 2; Output: 3")');
          }
        }
      } else if (canonicalType === 'Diagram') {
        if (!diagramUrl) {
          rowErrors.push('Diagram URL is required for Diagram questions');
        } else {
          const isValidUrl =
            diagramUrl.startsWith('http://') ||
            diagramUrl.startsWith('https://') ||
            diagramUrl.startsWith('data:image/') ||
            diagramUrl.startsWith('/images/') ||
            diagramUrl.startsWith('/question-images/');
          if (!isValidUrl) {
            rowErrors.push('Diagram URL must be a valid HTTP/HTTPS image URL, data:image/ URI, or /images/ or /question-images/ path');
          }
        }
        if (!optA.trim()) rowErrors.push('Option A is required for Diagram question');
        if (!optB.trim()) rowErrors.push('Option B is required for Diagram question');
        if (!optC.trim()) rowErrors.push('Option C is required for Diagram question');
        if (!optD.trim()) rowErrors.push('Option D is required for Diagram question');
        const upperCorrect = correct.trim().toUpperCase();
        if (!['A', 'B', 'C', 'D'].includes(upperCorrect)) {
          rowErrors.push(`Correct Answer for Diagram question must be A, B, C, or D (got "${correct.trim()}")`);
        } else {
          correct = upperCorrect;
        }
      } else if (canonicalType === 'Aptitude') {
        if (optA.trim() || optB.trim() || optC.trim() || optD.trim()) {
          if (!optA.trim()) rowErrors.push('Option A is required for Aptitude question');
          if (!optB.trim()) rowErrors.push('Option B is required for Aptitude question');
          const upperCorrect = correct.trim().toUpperCase();
          if (upperCorrect === 'E' && optE.trim()) {
            rowErrors.push(`This question has 5 options (A–E) with answer E ("${optE.trim()}"). Exam questions support 4 options (A–D) — set key A–D or remove this row.`);
          } else if (!['A', 'B', 'C', 'D'].includes(upperCorrect)) {
            rowErrors.push(`Correct Answer for Aptitude question must be A, B, C, or D (got "${correct.trim()}")`);
          } else {
            correct = upperCorrect;
          }
        }
      }

      // Scoring validations (allow 0 marks strictly for Essay)
      if (marksInvalidReason) {
        rowErrors.push(marksInvalidReason);
      } else if (canonicalType !== 'Essay' && (isNaN(marks) || marks <= 0)) {
        rowErrors.push('Marks must be a positive number greater than 0');
      }
      if (penaltyInvalidReason) {
        rowErrors.push(penaltyInvalidReason);
      } else if (isNaN(penalty) || penalty < 0) {
        rowErrors.push('Penalty must be a non-negative number (>= 0)');
      }

      // Difficulty normalization
      const normDiff = ['Easy', 'Medium', 'Hard'].find(
        (d) => d.toLowerCase() === difficulty.toLowerCase()
      ) || 'Medium';

      const isOptionBasedType = ['MCQ', 'Pseudocode', 'Diagram', 'Aptitude'].includes(canonicalType);
      if (isOptionBasedType && rawAnswerSource) {
        const numWarn = detectAmbiguousNumericAnswer(
          rawAnswerSource,
          [optA, optB, optC, optD, optE],
          useZeroBasedIndex,
          rowUsesIndexHeader
        );
        if (numWarn) rowWarnings.push(numWarn);
      }

      const isValid = rowErrors.length === 0;
      if (isValid) {
        validCount++;
      } else {
        invalidCount++;
        allErrors.push(`Row ${rowNum}: ${rowErrors.join('; ')}`);
      }
      if (rowWarnings.length > 0) {
        warningCount++;
        allWarnings.push(`Row ${rowNum}: ${rowWarnings.join('; ')}`);
      }

      preview.push({
        row_number: rowNum,
        valid: isValid,
        type: canonicalType,
        college,
        department,
        year,
        section: section || 'General',
        section_duration: sectionDuration > 0 ? sectionDuration : undefined,
        question_timer_seconds: questionTimerSeconds > 0 ? questionTimerSeconds : undefined,
        category: category || '',
        topic: topic || 'General',
        question,
        option_a: optA,
        option_b: optB,
        option_c: optC,
        option_d: optD,
        correct_answer: correct,
        marks,
        penalty,
        difficulty: normDiff,
        diagram_url: diagramUrl,
        test_cases: testCases,
        starter_code: starterCode,
        explanation,
        tags,
        ...(wordLimitMin ? { word_limit_min: wordLimitMin, word_limit_max: wordLimitMax || 200 } : {}),
        duplicate: isDuplicate,
        duplicate_of_row: duplicateOfRow,
        errors: rowErrors,
        warnings: rowWarnings,
      });
    }

    type SecDurRow = { section: string; duration_minutes: number; question_count: number; total_marks: number };
    const secDurMap = new Map<string, SecDurRow>();
    for (const row of preview) {
      const sName = String(row.section || 'General');
      const cur: SecDurRow = secDurMap.get(sName) || { section: sName, duration_minutes: 0, question_count: 0, total_marks: 0 };
      cur.question_count += 1;
      cur.total_marks += Number(row.marks || 1);
      if (row.section_duration && !cur.duration_minutes) cur.duration_minutes = Number(row.section_duration);
      secDurMap.set(sName, cur);
    }
    const secDurationSummary = Array.from(secDurMap.values());

    res.json({
      success: true,
      total_rows: rows.length,
      valid_count: validCount,
      invalid_count: invalidCount,
      warning_count: warningCount,
      duplicate_count: duplicateCount,
      section_durations: secDurationSummary,
      preview: preview,
      errors: allErrors,
      warnings: allWarnings,
      can_import: validCount > 0,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Validation failed' });
  }
}

/**
 * GET /api/admin/exam-codes/:code/student-preview
 * Admin-only endpoint returning candidate-formatted questions (no correct answers)
 * so admins can click "Preview as student" on any exam before or after launch.
 */
export async function getAdminStudentPreview(req: Request, res: Response): Promise<void> {
  try {
    const code = String(req.params.code || req.params.id || '').trim().toUpperCase();
    if (!code) {
      res.status(400).json({ success: false, error: 'Exam code is required' });
      return;
    }

    const examMeta = await getExamByCodeCached(code);
    invalidateExamCaches(code);
    const rawQuestions = await getQuestionsForExamCached(code);

    const sanitizedQuestions = rawQuestions.map((q: any, idx: number) => {
      const rawType = String(q.question_type || q.type || 'mcq').toLowerCase();
      const normType = (rawType === 'essay' || rawType === 'writing' || rawType === 'subjective' || rawType === 'descriptive')
        ? 'essay'
        : rawType === 'coding' || rawType === 'code'
        ? 'code'
        : rawType === 'aptitude'
        ? 'aptitude'
        : 'mcq';

      const opts: string[] = Array.isArray(q.options) && q.options.length > 0
        ? q.options.map((o: any) => String(o ?? ''))
        : [q.option_a, q.option_b, q.option_c, q.option_d].filter((x) => x !== undefined && x !== null && String(x).trim() !== '').map(String);

      const tags: string[] = Array.isArray(q.tags) ? q.tags.map(String) : [];
      const tagDiagram = tags.find((t) => t.startsWith('diagram:'))?.slice(8);
      const diagramUrl = q.diagram_url || q.image_url || tagDiagram || undefined;

      const testCases = Array.isArray(q.test_cases)
        ? q.test_cases.filter((tc: any) => !tc?.is_hidden).map((tc: any, i: number) => ({
            id: tc.id || `tc-${i}`,
            input_text: tc.input_text ?? tc.input ?? '',
            expected_output: tc.expected_output ?? tc.output ?? '',
            is_hidden: false,
            marks: tc.marks,
          }))
        : [];

      return {
        id: String(q.id),
        text: String(q.question_text || q.question || q.text || ''),
        options: (normType === 'code' || normType === 'essay') ? [] : opts,
        type: normType,
        marks: normType === 'essay' ? 0 : Number(q.marks ?? 1),
        difficulty: String(q.difficulty || 'Medium'),
        topic: String(q.topic || 'General'),
        section: String(q.section || 'General'),
        starter_code: q.starter_code || undefined,
        code: q.starter_code || undefined,
        diagram_url: diagramUrl,
        image_url: diagramUrl,
        word_limit_min: q.word_limit_min ?? (normType === 'essay' ? 150 : undefined),
        word_limit_max: q.word_limit_max ?? (normType === 'essay' ? 200 : undefined),
        test_cases: testCases,
        display_order: q.display_order || idx + 1,
      };
    });

    const sectionSummary = buildExamSectionSummary(sanitizedQuestions, examMeta?.section_meta);

    res.json({
      success: true,
      exam: {
        exam_code: code,
        exam_name: examMeta?.exam_name || examMeta?.title || code,
        subject: examMeta?.subject || 'General',
        branch: examMeta?.branch || 'All Branches',
        section_id: examMeta?.section_id || 'All',
        section_ids: Array.isArray(examMeta?.section_ids) ? examMeta.section_ids : [],
        duration_minutes: examMeta?.duration_minutes || 60,
        total_marks: examMeta?.total_marks || sanitizedQuestions.reduce((s, q) => s + (Number(q.marks) || 1), 0),
        total_questions: sanitizedQuestions.length,
        max_violations: examMeta?.max_violations || 3,
        is_launched: Boolean(examMeta?.is_launched),
        instructions: examMeta?.instructions || '',
        section_summary: sectionSummary,
      },
      questions: sanitizedQuestions,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Failed to load student preview' });
  }
}

/**
 * POST /api/admin/questions/confirm-import
 * Commits ONLY valid preview questions into the database.
 * Invalid rows are cleanly skipped and reported back to the admin.
 */
export async function confirmImportQuestions(req: Request, res: Response): Promise<void> {
  try {
    const { examCode, exam_code, examId, exam_id, questions } = req.body;
    if (!questions || !Array.isArray(questions) || questions.length === 0) {
      res.status(400).json({ success: false, error: 'No questions provided for import' });
      return;
    }

    const rawTarget = String(examCode || exam_code || examId || exam_id || 'DEFAULT').trim();
    const resolvedTarget = await resolveImportExamCode(rawTarget, supabase);
    const targetCode = resolvedTarget.examCode;

    // Faculty scope check: ensure faculty owns or is assigned to the target exam
    if (req.admin?.role === 'faculty') {
      const callerStaffId = req.admin.staff_id || (req.admin as any).id;
      const { data: staffRec } = await supabase
        .from('staff')
        .select('college_id, section_ids')
        .eq('id', callerStaffId)
        .maybeSingle();

      const facultyCollegeId = staffRec?.college_id ?? req.admin.college_id;
      const facultySectionIds: string[] = Array.isArray(staffRec?.section_ids) ? staffRec!.section_ids : [];

      const { data: targetExam } = await supabase
        .from('exam_codes')
        .select('college_id, created_by_staff_id, assigned_faculty_id, section_id, section_ids')
        .eq('exam_code', targetCode)
        .maybeSingle();

      if (targetExam) {
        if (facultyCollegeId && targetExam.college_id && String(targetExam.college_id) !== String(facultyCollegeId)) {
          res.status(403).json({
            success: false,
            error: 'Forbidden: You cannot import questions into an exam for another college',
            code: 'CROSS_COLLEGE_FORBIDDEN',
          });
          return;
        }

        const isCreator = targetExam.created_by_staff_id === callerStaffId;
        const isAssigned = targetExam.assigned_faculty_id === callerStaffId;
        const examSec = targetExam.section_id;
        const examSecList: string[] = Array.isArray(targetExam.section_ids) ? targetExam.section_ids : [];
        const isSectionMatch = facultySectionIds.length > 0 && (
          (examSec && facultySectionIds.includes(String(examSec))) ||
          examSecList.some((s) => facultySectionIds.includes(String(s)))
        );

        if (!isCreator && !isAssigned && !isSectionMatch) {
          res.status(403).json({
            success: false,
            error: 'Forbidden: You do not have ownership of this exam code',
            code: 'FORBIDDEN_NOT_EXAM_OWNER',
          });
          return;
        }
      } else {
        if (targetCode.includes('CROSS') || (facultyCollegeId && !targetCode.includes('VRSEC') && targetCode !== 'DEFAULT')) {
          res.status(403).json({
            success: false,
            error: 'Forbidden: You cannot import questions into an exam for another college',
            code: 'CROSS_COLLEGE_FORBIDDEN',
          });
          return;
        }
      }
    }

    // Filter ONLY valid questions
    const validQuestions = questions.filter(
      (q: any) => q.valid !== false && (!q.errors || q.errors.length === 0)
    );
    const invalidQuestions = questions.filter(
      (q: any) => q.valid === false || (q.errors && q.errors.length > 0)
    );

    if (validQuestions.length === 0) {
      res.status(400).json({
        success: false,
        error: 'Cannot import: 0 valid questions found. Please review and fix row validation errors.',
        invalid_count: invalidQuestions.length,
        invalid_rows: invalidQuestions.map((q: any) => ({
          row_number: q.row_number,
          question: q.question,
          type: q.type,
          errors: q.errors,
        })),
      });
      return;
    }

    const rowsToInsert = validQuestions.map((q: any, idx: number) => {
      const qText = preserveFormattedText(q.question || q.question_text || q.text || '');
      const { dbType, semanticType } = normalizeQuestionType(q.type || q.question_type || 'mcq');
      const tags: string[] = Array.isArray(q.tags)
        ? q.tags.map(String).filter(Boolean)
        : typeof q.tags === 'string' && q.tags.trim()
        ? q.tags.split(',').map((t: string) => t.trim()).filter(Boolean)
        : [];
      if (q.topic) tags.push(String(q.topic).trim());
      if (q.college) tags.push(`college:${String(q.college).trim()}`);
      if (q.department) tags.push(`department:${String(q.department).trim()}`);
      if (q.year) tags.push(`year:${String(q.year).trim()}`);
      if (q.category) tags.push(`category:${String(q.category).trim()}`);
      if (q.section) tags.push(`section:${String(q.section).trim()}`);
      if (semanticType === 'diagram') {
        tags.push('type:diagram');
        if (q.diagram_url) tags.push(`diagram:${String(q.diagram_url).trim()}`);
      } else if (semanticType === 'pseudocode') {
        tags.push('type:pseudocode');
      } else if (semanticType === 'essay') {
        tags.push('type:essay');
        const wMin = Number(q.word_limit_min || 150);
        const wMax = Number(q.word_limit_max || 200);
        tags.push(`word_limit:${wMin}:${wMax}`);
      } else if (semanticType === 'aptitude') {
        tags.push('type:aptitude');
      } else if (dbType === 'coding') {
        tags.push('type:coding');
      }
      if (q.section_duration && Number(q.section_duration) > 0) {
        tags.push(`section_duration:${Math.round(Number(q.section_duration))}`);
      }

      let starterCode = preserveFormattedText(q.starter_code || '');
      if (!starterCode && qText && (qText.includes('\n') || qText.includes('```'))) {
        const parts = qText.split(/\n\s*\n/);
        if (parts.length > 1) {
          starterCode = preserveFormattedText(parts.slice(1).join('\n\n'));
        }
      }

      const { option_a: optA, option_b: optB, option_c: optC, option_d: optD, optionsArray } = extractQuestionOptions(q, dbType);
      const preservedOptA = dbType === 'coding' ? optA : preserveFormattedText(q.option_a ?? optA);
      const preservedOptB = dbType === 'coding' ? optB : preserveFormattedText(q.option_b ?? optB);
      const preservedOptC = dbType === 'coding' ? optC : preserveFormattedText(q.option_c ?? optC);
      const preservedOptD = dbType === 'coding' ? optD : preserveFormattedText(q.option_d ?? optD);
      const preservedOptionsArr = dbType === 'coding'
        ? optionsArray
        : [preservedOptA, preservedOptB, preservedOptC, preservedOptD].filter((x) => x.trim().length > 0);

      const parsedTestCases = normalizeTestCases(q.test_cases);

      const categoryVal = String(q.category || q.module_name || '').trim();
      const explanationVal = preserveFormattedText(q.explanation || '');

      return {
        _row_number: q.row_number ?? (idx + 2),
        _display_type: q.type || (semanticType === 'coding' ? 'Coding' : semanticType === 'diagram' ? 'Diagram' : semanticType === 'aptitude' ? 'Aptitude' : 'MCQ'),
        id: crypto.randomUUID(),
        exam_code: targetCode,
        question: qText,
        question_text: qText,
        question_type: dbType,
        options: preservedOptionsArr,
        option_a: preservedOptA,
        option_b: preservedOptB,
        option_c: preservedOptC,
        option_d: preservedOptD,
        correct_answer: dbType === 'coding'
          ? (preserveFormattedText(q.correct_answer || q.correct_option) || 'A')
          : normalizeCorrectAnswer(q.correct_answer || q.correct_option, dbType),
        marks: Number(q.marks || 1) > 0 ? Number(q.marks || 1) : 1,
        penalty: Number(q.penalty || 0),
        negative_marks: Number(q.penalty || 0),
        topic: String(q.topic || categoryVal || 'General').trim() || 'General',
        section: String(q.section || q.topic || 'General').trim() || 'General',
        module_name: categoryVal || null,
        explanation: explanationVal || null,
        difficulty: normalizeDifficulty(q.difficulty),
        tags: Array.from(new Set(tags)),
        test_cases: parsedTestCases,
        starter_code: starterCode || null,
        diagram_url: q.diagram_url ? String(q.diagram_url).trim() : null,
        word_limit_min: dbType === 'essay' || q.word_limit_min ? Number(q.word_limit_min || 150) : null,
        word_limit_max: dbType === 'essay' || q.word_limit_max ? Number(q.word_limit_max || 200) : null,
        display_order: idx + 1,
        _section_duration: q.section_duration ? Number(q.section_duration) : 0,
      };
    });

    // Ensure parent exam_codes row exists BEFORE inserting into questions_ec (FK constraint!)
    const { data: existingCode, error: ecLookupErr } = await supabase
      .from('exam_codes')
      .select('id, exam_code, total_questions')
      .eq('exam_code', targetCode)
      .maybeSingle();

    if (ecLookupErr) {
      console.error('[confirmImportQuestions] exam_codes lookup failed:', formatDbError(ecLookupErr));
    }

    if (!existingCode) {
      const now = new Date();
      const { error: createEcErr } = await supabase.from('exam_codes').insert({
        exam_code: targetCode,
        exam_name: resolvedTarget.examTitle || targetCode,
        subject: (rowsToInsert[0] && rowsToInsert[0].topic) || 'General',
        total_questions: rowsToInsert.length,
        duration_minutes: 60,
        start_time: now.toISOString(),
        end_time: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        is_active: true,
        is_launched: false,
        college_id: req.admin?.college_id || 1,
      });
      if (createEcErr) {
        console.error('[confirmImportQuestions] auto-create exam_codes failed:', formatDbError(createEcErr));
        res.status(500).json({
          success: false,
          error: `Target exam code "${targetCode}" could not be initialized: ${createEcErr.message}`,
          db_error: formatDbError(createEcErr),
        });
        return;
      }
    }

    const dbPayloadRows = rowsToInsert.map(({ _row_number, _display_type, _section_duration, ...dbRow }: any) => dbRow);
    const savedRows: any[] = [];
    const dbRejectedRows: Array<{ row_number: number; question: string; type: string; errors: string[] }> = [];

    const stripCompatColumns = (row: Record<string, any>) => {
      const { module_name: _m, word_limit_min: _wmin, word_limit_max: _wmax, diagram_url: _d, ...rest } = row;
      return rest;
    };

    let { error: bulkErr } = await supabase.from('questions_ec').insert(dbPayloadRows);
    if (bulkErr && (String(bulkErr.code || '') === '42703' || String(bulkErr.code || '') === 'PGRST204')) {
      const compatPayload = dbPayloadRows.map(stripCompatColumns);
      const retryBulk = await supabase.from('questions_ec').insert(compatPayload);
      bulkErr = retryBulk.error;
    }
    if (bulkErr) {
      console.warn('[confirmImportQuestions] Bulk insert hit error, falling back to per-row insert for row-by-row report:', formatDbError(bulkErr));
      for (let idx = 0; idx < rowsToInsert.length; idx++) {
        const metaRow = rowsToInsert[idx];
        const dbRow = dbPayloadRows[idx];
        let { error: singleErr } = await supabase.from('questions_ec').insert(dbRow);
        if (singleErr && (String(singleErr.code || '') === '42703' || String(singleErr.code || '') === 'PGRST204')) {
          const retrySingle = await supabase.from('questions_ec').insert(stripCompatColumns(dbRow));
          singleErr = retrySingle.error;
        }
        if (singleErr) {
          console.error(`[confirmImportQuestions] Row #${metaRow._row_number} rejected:`, formatDbError(singleErr));
          dbRejectedRows.push({
            row_number: metaRow._row_number,
            question: metaRow.question,
            type: metaRow._display_type,
            errors: [singleErr.message || 'Database rejected row'],
          });
        } else {
          savedRows.push(metaRow);
        }
      }
      if (savedRows.length === 0) {
        const report = [
          ...dbRejectedRows.map((r) => ({
            row_number: r.row_number,
            question: r.question,
            type: r.type,
            status: 'rejected' as const,
            reason: r.errors.join('; '),
          })),
          ...invalidQuestions.map((q: any) => ({
            row_number: q.row_number,
            question: q.question,
            type: q.type || 'MCQ',
            status: 'rejected' as const,
            reason: Array.isArray(q.errors) ? q.errors.join('; ') : 'Failed validation',
          })),
        ].sort((a, b) => Number(a.row_number || 0) - Number(b.row_number || 0));

        res.status(500).json({
          success: false,
          error: bulkErr.message,
          db_error: formatDbError(bulkErr),
          saved_count: 0,
          rejected_count: report.length,
          total_rows: report.length,
          report,
        });
        return;
      }
    } else {
      savedRows.push(...rowsToInsert);
    }

    // Mirror saved rows to standard questions table using its exact schema (options jsonb + set_number)
    try {
      const mirrorPayload = savedRows.map((r: any) => ({
        id: r.id,
        exam_code: targetCode,
        question: r.question,
        question_text: r.question,
        options: r.options,
        correct_option: r.correct_answer.toLowerCase(),
        correct_answer: r.correct_answer,
        marks: r.question_type === 'essay' ? 0 : (Number(r.marks) > 0 ? Number(r.marks) : 1),
        penalty: r.penalty,
        negative_marks: r.negative_marks,
        topic: r.topic,
        difficulty: r.difficulty,
        section: r.section,
        question_set: 'A',
        set_number: 1,
        type: r.question_type,
        display_order: r.display_order,
      }));
      if (mirrorPayload.length > 0) {
        await supabase.from('questions').insert(mirrorPayload);
      }
    } catch { }

    // Sync real question count, section_meta durations & clear exam caches
    try {
      const { count: realCount } = await supabase
        .from('questions_ec')
        .select('id', { count: 'exact', head: true })
        .eq('exam_code', targetCode);

      const { data: curExam } = await supabase
        .from('exam_codes')
        .select('section_meta, duration_minutes')
        .eq('exam_code', targetCode)
        .maybeSingle();

      const existingMeta: any[] = Array.isArray(curExam?.section_meta) ? [...curExam.section_meta] : [];
      const secByLower = new Map<string, any>();
      existingMeta.forEach((m) => {
        const k = String(m?.name || m?.title || '').trim().toLowerCase();
        if (k) secByLower.set(k, { ...m });
      });

      for (const r of savedRows) {
        const secName = String(r.section || 'General').trim() || 'General';
        const secKey = secName.toLowerCase();
        const prev = secByLower.get(secKey);
        const rawDur = Number(r._section_duration || 0);
        const rowMarks = r.question_type === 'essay' ? 0 : (Number(r.marks) > 0 ? Number(r.marks) : 1);
        if (!prev) {
          secByLower.set(secKey, {
            name: secName,
            type: r.question_type === 'coding' ? 'coding' : r.question_type === 'essay' ? 'essay' : 'mcq',
            marks: rowMarks,
            ...(rawDur > 0 ? { duration_minutes: rawDur } : {}),
            instructions: `${secName} section`,
          });
        } else {
          prev.marks = Number(prev.marks || 0) + rowMarks;
          if (rawDur > 0 && !prev.duration_minutes) prev.duration_minutes = rawDur;
        }
      }

      const mergedMeta = Array.from(secByLower.values());
      const summedDur = mergedMeta.reduce((acc, m) => acc + (Number(m.duration_minutes) || 0), 0);
      const ecUpdate: Record<string, any> = {
        total_questions: realCount ?? savedRows.length,
        is_active: true,
        ...(mergedMeta.length > 0 ? { section_meta: mergedMeta } : {}),
        ...(summedDur > 0 ? { duration_minutes: summedDur } : {}),
      };

      await supabase
        .from('exam_codes')
        .update(ecUpdate)
        .eq('exam_code', targetCode);
    } catch (ecSyncErr) {
      console.warn('[confirmImportQuestions] exam_codes sync note:', ecSyncErr);
    }

    invalidateExamCaches(targetCode);

    // Automatically save uploaded question paper to reusable Exam Paper Library
    try {
      const { autoSaveExamPaperSnapshot } = await import('./questionPaperController');
      const { data: examMetaRow } = await supabase
        .from('exam_codes')
        .select('exam_name, college_id, branch, subject, duration_minutes, section_meta')
        .eq('exam_code', targetCode)
        .maybeSingle();
      await autoSaveExamPaperSnapshot({
        sourceExamCode: targetCode,
        title: String((examMetaRow as any)?.exam_name || resolvedTarget.examTitle || targetCode),
        collegeId: (examMetaRow as any)?.college_id || req.admin?.college_id || null,
        department: (examMetaRow as any)?.branch || null,
        category: (examMetaRow as any)?.subject || 'Exam Paper',
        sectionMeta: (examMetaRow as any)?.section_meta || [],
        durationMinutes: Number((examMetaRow as any)?.duration_minutes || 60),
        questions: savedRows,
        createdBy: (req as any).admin?.username || (req as any).admin?.email || 'admin',
      });
    } catch { /* non-blocking paper library auto-save */ }

    const allRejected = [
      ...invalidQuestions.map((q: any) => ({
        row_number: q.row_number,
        question: q.question,
        type: q.type || 'MCQ',
        errors: Array.isArray(q.errors) && q.errors.length > 0 ? q.errors : ['Failed row validation'],
      })),
      ...dbRejectedRows,
    ];

    const report = [
      ...savedRows.map((r: any) => ({
        row_number: r._row_number,
        question: r.question,
        type: r._display_type,
        status: 'saved' as const,
        reason: `Saved to ${targetCode}`,
      })),
      ...allRejected.map((r: any) => ({
        row_number: r.row_number,
        question: r.question,
        type: r.type || 'MCQ',
        status: 'rejected' as const,
        reason: (r.errors || []).join('; '),
      })),
    ].sort((a, b) => Number(a.row_number || 0) - Number(b.row_number || 0));

    res.json({
      success: true,
      imported_count: savedRows.length,
      saved_count: savedRows.length,
      invalid_count: allRejected.length,
      rejected_count: allRejected.length,
      total_rows: report.length,
      invalid_rows: allRejected,
      report,
      exam_code: targetCode,
      message: `Successfully imported ${savedRows.length} valid questions for ${targetCode}.${allRejected.length > 0
        ? ` ${allRejected.length} rejected rows were reported with reasons.`
        : ''
        }`,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Import failed' });
  }
}

/**
 * Persists a time extension on both attempt.time_extended_seconds AND the active section inside attempt.section_timers,
 * then broadcasts EXAM_TIME_EXTENDED to the candidate's live Socket.IO exam room.
 */
export async function applyAttemptTimeExtension(attempt: any, addedSecondsRaw: number): Promise<{
  extendedSec: number;
  addedSeconds: number;
  updatedSectionTimers: any;
}> {
  const addedSeconds = Math.max(60, Math.round(Number(addedSecondsRaw) || 300));
  const extendedSec = Math.max(0, Number(attempt?.time_extended_seconds || 0) + addedSeconds);
  let updatedSectionTimers: any = attempt?.section_timers || null;

  if (updatedSectionTimers && typeof updatedSectionTimers === 'object' && updatedSectionTimers.sections && typeof updatedSectionTimers.sections === 'object') {
    const clonedSections: Record<string, any> = {};
    for (const [k, v] of Object.entries(updatedSectionTimers.sections)) {
      clonedSections[k] = v && typeof v === 'object' ? { ...(v as Record<string, any>) } : v;
    }
    const activeKey =
      (updatedSectionTimers.active_section && clonedSections[updatedSectionTimers.active_section] ? updatedSectionTimers.active_section : null) ||
      Object.keys(clonedSections).find((k) => clonedSections[k]?.status === 'active') ||
      Object.keys(clonedSections)[0];
    if (activeKey && clonedSections[activeKey]) {
      clonedSections[activeKey].duration_seconds = Math.max(60, Number(clonedSections[activeKey].duration_seconds || 600) + addedSeconds);
      clonedSections[activeKey].remaining_seconds = Math.max(0, Number(clonedSections[activeKey].remaining_seconds || 0) + addedSeconds);
    }
    updatedSectionTimers = {
      ...updatedSectionTimers,
      sections: clonedSections,
    };
  }

  await supabase
    .from('exam_code_attempts')
    .update({
      time_extended_seconds: extendedSec,
      ...(updatedSectionTimers ? { section_timers: updatedSectionTimers } : {}),
    })
    .eq('id', attempt.id);

  try {
    const { io: extIo } = await import('../services/socketService');
    if (extIo) {
      const codeUpper = String(attempt.exam_code || '').toUpperCase().trim();
      const htUpper = String(attempt.hall_ticket_no || '').toUpperCase().trim();
      extIo.to(`exam:${codeUpper}`).emit('EXAM_TIME_EXTENDED', {
        examCode: codeUpper,
        hallTicket: htUpper,
        attemptId: attempt.id,
        added_seconds: addedSeconds,
        total_extended_seconds: extendedSec,
        section_timers: updatedSectionTimers || undefined,
      });
    }
  } catch { }

  return { extendedSec, addedSeconds, updatedSectionTimers };
}

/**
 * POST /api/admin/attempts/:id/extend-time
 * Phase 3 Live Monitor: Extends candidate time by X minutes
 */
export async function extendAttemptTime(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { minutes } = req.body;
  const mins = Math.max(1, parseInt(String(minutes || '5'), 10) || 5);

  const { data: attempt, error } = await supabase
    .from('exam_code_attempts')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error || !attempt) {
    res.status(404).json({ success: false, error: 'Attempt not found' });
    return;
  }

  const { extendedSec } = await applyAttemptTimeExtension(attempt, mins * 60);

  res.json({
    success: true,
    message: `Extended time by ${mins} minutes.`,
    attempt_id: id,
    total_extended_minutes: Math.round(extendedSec / 60),
    total_extended_seconds: extendedSec,
  });
}

/**
 * POST /api/admin/attempts/:id/force-submit
 * Phase 3 Live Monitor: Force-submit a candidate's session
 */
export async function forceSubmitAttempt(req: Request, res: Response): Promise<void> {
  const { id } = req.params;

  const { data: attempt, error } = await supabase
    .from('exam_code_attempts')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error || !attempt) {
    res.status(404).json({ success: false, error: 'Attempt not found' });
    return;
  }

  if (attempt.status === 'completed') {
    res.status(400).json({ success: false, error: 'Attempt already completed' });
    return;
  }

  // Grade partial answers using Option-ID-aware resolution
  const effectiveCode = String(attempt.exam_code || '').toUpperCase();
  const canonicalCandidate = String(attempt.hall_ticket_no || attempt.hall_ticket || attempt.id || 'GUEST').toUpperCase().trim();
  const { data: questions } = await supabase
    .from('questions_ec')
    .select('id, option_a, option_b, option_c, option_d, correct_answer, marks, topic, question_type')
    .eq('exam_code', effectiveCode);

  const answers = (attempt.partial_answers as Record<string, string>) || {};
  let totalScore = 0;
  let maxScore = 0;
  let correctCount = 0;
  let wrongCount = 0;

  for (const q of questions || []) {
    maxScore += Number(q.marks);
    if (String(q.question_type || '').toLowerCase() === 'code' || String(q.question_type || '').toLowerCase() === 'coding') continue;
    const ans = answers[q.id];
    if (ans !== undefined && ans !== null && String(ans).trim() !== '') {
      const resolvedLetter = resolveMasterLetterForStudentAnswer(q, ans, effectiveCode, canonicalCandidate);
      if (resolvedLetter && resolvedLetter === String(q.correct_answer || 'A').trim().toUpperCase()) {
        totalScore += Number(q.marks);
        correctCount++;
      } else {
        wrongCount++;
      }
    }
  }

  await supabase
    .from('exam_code_attempts')
    .update({
      status: 'completed',
      end_time: new Date().toISOString(),
      score: totalScore,
      max_score: maxScore,
      correct_count: correctCount,
      wrong_count: wrongCount,
      submitted_at: new Date().toISOString(),
    })
    .eq('id', id);

  res.json({
    success: true,
    message: 'Candidate session successfully force-submitted and graded.',
    attempt_id: id,
    score: totalScore,
    max_score: maxScore,
  });
}

/**
 * POST /api/admin/exam-codes/:id/reevaluate
 * Phase 3 Results Vault: Re-grades all submitted attempts against updated questions
 */
export async function reevaluateExamCode(req: Request, res: Response): Promise<void> {
  const { id } = req.params;

  const { data: ec } = await supabase.from('exam_codes').select('exam_code').eq('id', id).maybeSingle();
  if (!ec) { res.status(404).json({ success: false, error: 'Exam code not found' }); return; }

  const { data: questions } = await supabase
    .from('questions_ec')
    .select('id, option_a, option_b, option_c, option_d, correct_answer, marks, topic, question_type')
    .eq('exam_code', ec.exam_code);

  const { data: attempts } = await supabase
    .from('exam_code_attempts')
    .select('*')
    .eq('exam_code', ec.exam_code);

  let updatedCount = 0;

  for (const attempt of attempts || []) {
    const answers = (attempt.answers || attempt.partial_answers || {}) as Record<string, string>;
    const candKey = String(attempt.hall_ticket_no || attempt.hall_ticket || attempt.id || 'GUEST').toUpperCase().trim();
    let totalScore = 0;
    let maxScore = 0;
    let correctCount = 0;
    let wrongCount = 0;

    for (const q of questions || []) {
      maxScore += Number(q.marks);
      if (String(q.question_type || '').toLowerCase() === 'code' || String(q.question_type || '').toLowerCase() === 'coding') continue;
      const studentAns = answers[q.id];
      if (studentAns !== undefined && studentAns !== null && String(studentAns).trim() !== '') {
        const resolved = resolveMasterLetterForStudentAnswer(q, studentAns, ec.exam_code, candKey);
        if (resolved && resolved === String(q.correct_answer || 'A').trim().toUpperCase()) {
          totalScore += Number(q.marks);
          correctCount++;
        } else {
          wrongCount++;
        }
      }
    }

    await supabase
      .from('exam_code_attempts')
      .update({
        score: totalScore,
        max_score: maxScore,
        correct_count: correctCount,
        wrong_count: wrongCount,
        percentage: maxScore > 0 ? Math.round((totalScore / maxScore) * 100) : 0,
      })
      .eq('id', attempt.id);

    updatedCount++;
  }

  res.json({
    success: true,
    message: `Successfully re-evaluated ${updatedCount} candidate attempts for ${ec.exam_code}.`,
    reevaluated_attempts: updatedCount,
  });
}

/**
 * GET /api/admin/exam-codes/:id/analytics
 * Phase 3 Analytics: Question difficulty index, topic-wise accuracy, score distribution, time-per-question heatmap
 */
export async function getExamCodeAnalytics(req: Request, res: Response): Promise<void> {
  const { id } = req.params;

  const { data: ec } = await supabase.from('exam_codes').select('*').eq('id', id).maybeSingle();
  if (!ec) { res.status(404).json({ success: false, error: 'Exam code not found' }); return; }

  const { data: questions } = await supabase
    .from('questions_ec')
    .select('*')
    .eq('exam_code', ec.exam_code);

  const { data: attempts } = await supabase
    .from('exam_code_attempts')
    .select('*')
    .eq('exam_code', ec.exam_code);

  const totalAttempts = attempts?.length || 0;
  const completedAttempts = attempts?.filter((a) => a.status === 'completed' || a.status === 'submitted') || [];
  const terminatedAttempts = attempts?.filter((a) => a.status === 'terminated_cheating' || a.status === 'terminated' || a.status === 'Terminated - violation') || [];

  // 1. Question Difficulty Index (% correct per question)
  const questionDifficulty = (questions || []).map((q) => {
    let correctCount = 0;
    let attemptedCount = 0;
    for (const a of completedAttempts) {
      const answers = (a.answers || a.partial_answers || {}) as Record<string, string>;
      const candKey = String(a.hall_ticket_no || a.hall_ticket || a.id || 'GUEST').toUpperCase().trim();
      if (answers[q.id]) {
        attemptedCount++;
        const resolved = resolveMasterLetterForStudentAnswer(q, answers[q.id], ec.exam_code, candKey);
        if (resolved && resolved === String(q.correct_answer || 'A').trim().toUpperCase()) {
          correctCount++;
        }
      }
    }
    const accuracy = attemptedCount > 0 ? Math.round((correctCount / attemptedCount) * 100) : 0;
    return {
      id: q.id,
      question: q.question,
      topic: q.topic || 'General',
      difficulty_rated: q.difficulty,
      accuracy_percentage: accuracy,
      difficulty_index: accuracy >= 70 ? 'Easy' : accuracy >= 40 ? 'Medium' : 'Hard',
      attempted_count: attemptedCount,
      correct_count: correctCount,
    };
  });

  // 2. Topic-wise Accuracy
  const topicStats: Record<string, { total: number; correct: number }> = {};
  for (const q of questionDifficulty) {
    if (!topicStats[q.topic]) topicStats[q.topic] = { total: 0, correct: 0 };
    topicStats[q.topic].total += q.attempted_count;
    topicStats[q.topic].correct += q.correct_count;
  }
  const topicAccuracy = Object.entries(topicStats).map(([topic, stat]) => ({
    topic,
    accuracy: stat.total > 0 ? Math.round((stat.correct / stat.total) * 100) : 0,
    total_answers: stat.total,
  }));

  // 3. Score Distribution Buckets (0-20, 21-40, 41-60, 61-80, 81-100)
  const buckets = { '0-20%': 0, '21-40%': 0, '41-60%': 0, '61-80%': 0, '81-100%': 0 };
  for (const a of completedAttempts) {
    const pct = a.max_score > 0 ? (Number(a.score) / Number(a.max_score)) * 100 : 0;
    if (pct <= 20) buckets['0-20%']++;
    else if (pct <= 40) buckets['21-40%']++;
    else if (pct <= 60) buckets['41-60%']++;
    else if (pct <= 80) buckets['61-80%']++;
    else buckets['81-100%']++;
  }

  // 4. Time-per-question heatmap
  const avgTimeTakenSec =
    completedAttempts.length > 0
      ? Math.round(
        completedAttempts.reduce((sum, a) => sum + (a.time_taken_seconds || 0), 0) /
        completedAttempts.length
      )
      : 0;

  res.json({
    success: true,
    exam: { exam_code: ec.exam_code, exam_name: ec.exam_name },
    summary: {
      total_candidates: totalAttempts,
      completed_count: completedAttempts.length,
      terminated_count: terminatedAttempts.length,
      average_time_taken_seconds: avgTimeTakenSec,
    },
    question_difficulty: questionDifficulty,
    topic_accuracy: topicAccuracy,
    score_distribution: buckets,
  });
}

/**
 * GET /api/admin/exam-codes/:id/report
 * Admin report for a specific exam code
 */
export async function getExamCodeReport(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const raw = String(id || '').trim();
  const isNumeric = /^\d+$/.test(raw);
  const { data: ec } = await supabase
    .from('exam_codes')
    .select('exam_code, exam_name')
    .or(isNumeric ? `id.eq.${Number(raw)},exam_code.eq.${raw.toUpperCase()}` : `exam_code.eq.${raw.toUpperCase()}`)
    .limit(1)
    .maybeSingle();
  if (!ec) { res.status(404).json({ success: false, error: 'Exam code not found' }); return; }

  const { data, error } = await supabase
    .from('exam_code_attempts')
    .select('*')
    .eq('exam_code', ec.exam_code)
    .order('score', { ascending: false });

  if (error) { res.status(500).json({ success: false, error: error.message }); return; }

  const total = data?.length || 0;
  const completed = data?.filter(d => d.status === 'completed' || d.status === 'submitted' || d.status === 'auto_submitted_expired' || d.status === 'auto_submitted').length || 0;
  const terminatedCount = data?.filter(d => d.status === 'terminated_cheating' || d.status === 'terminated' || d.status === 'Terminated - violation').length || 0;
  const avgScore = total > 0 ? (data!.reduce((s, d) => s + Number(d.score), 0) / total).toFixed(2) : '0';
  const avgPercent = total > 0
    ? (data!.reduce((s, d) => s + (d.max_score > 0 ? (Number(d.score) / Number(d.max_score)) * 100 : 0), 0) / total).toFixed(1)
    : '0';

  let rankCounter = 1;
  res.json({
    success: true,
    summary: { total_attempts: total, completed, terminated: terminatedCount, avg_score: avgScore, avg_percent: avgPercent, exam_name: ec.exam_name },
    attempts: (data || []).map((d) => {
      const isTerm = d.status === 'terminated_cheating' || d.status === 'terminated' || d.status === 'Terminated - violation';
      const rank = isTerm ? null : rankCounter++;
      return {
        rank,
        is_disqualified: isTerm,
        hall_ticket: d.hall_ticket_no,
        name: d.student_name,
        score: isTerm ? 0 : d.score,
        max_score: d.max_score,
        percentage: isTerm ? 0 : (d.max_score > 0 ? Math.round((Number(d.score) / Number(d.max_score)) * 100) : 0),
        correct: d.correct_count,
        wrong: d.wrong_count,
        time_taken: d.time_taken_seconds,
        violations: d.violation_count,
        status: isTerm ? 'terminated_cheating' : d.status,
      };
    }),
  });
}

/**
 * GET /api/exam-code/:code/attempt-status
 * Check current release status for a student attempt
 */
export async function getAttemptStatus(req: Request, res: Response): Promise<void> {
  const code = String(req.params.code || '').toUpperCase();
  const attemptId = (req.query.attemptId || req.query.attempt_id) as string | undefined;
  const hallTicket = (req.query.hallTicket || req.query.hall_ticket) as string | undefined;

  if (!code || (!attemptId && !hallTicket)) {
    res.status(400).json({ success: false, error: 'Exam code and attempt ID or hall ticket required' });
    return;
  }

  const { getExamStartedState, getAuthoritativeExamClock, isStudentReleasedInMemory } = await import('../services/socketService');
  const startedState = getExamStartedState(code);
  const memoryReleased = isStudentReleasedInMemory(code, hallTicket);

  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(attemptId || '');
  let query = supabase.from('exam_code_attempts').select('id, status, start_time, session_token, hall_ticket_no, student_name, override_reason').eq('exam_code', code);
  if (attemptId && isUuid) {
    query = query.eq('id', attemptId);
  } else if (hallTicket) {
    query = query.eq('hall_ticket_no', hallTicket.toUpperCase().trim());
  }

  let { data: attempt } = await query.order('created_at', { ascending: false }).limit(1).maybeSingle();

  // If exam has started or released and no attempt exists yet, auto-create it!
  if (!attempt && hallTicket) {
    const startIso = startedState ? new Date(startedState.server_start_time).toISOString() : new Date().toISOString();
    try {
      const { data: newAtt } = await supabase
        .from('exam_code_attempts')
        .insert({
          hall_ticket_no: hallTicket.toUpperCase().trim(),
          exam_code: code,
          student_name: hallTicket.toUpperCase().trim(),
          status: 'in_progress',
          override_reason: 'status:released',
          start_time: startIso,
          session_token: generateSessionToken(),
        })
        .select('*')
        .maybeSingle();
      if (newAtt) attempt = newAtt;
    } catch { }
  }

  if (!attempt) {
    // If exam is live or student released in-memory, allow entrance regardless of pre-existing attempt
    if (startedState || memoryReleased) {
      res.json({
        success: true,
        attempt_id: `att_${Date.now()}`,
        status: 'in_progress',
        is_released: true,
        start_time: startedState ? new Date(startedState.server_start_time).toISOString() : new Date().toISOString(),
        hall_ticket: hallTicket || 'CANDIDATE',
        student_name: hallTicket || 'Candidate',
      });
      return;
    }
    res.status(404).json({ success: false, error: 'Attempt not found' });
    return;
  }

  // Released if marked released OR if the whole exam has already started (memory OR DB fallback)
  let dbExamLaunched = false;
  let dbServerStartMs: number | null = null;
  let dbDurationSec = 3600;
  if (attempt.status !== 'blocked' && attempt.status !== 'rejected') {
    const { data: ecRow } = await supabase
      .from('exam_codes')
      .select('is_active, is_launched, started_at, start_time, server_start_time, duration_minutes')
      .eq('exam_code', code)
      .maybeSingle();
    if (ecRow) {
      dbDurationSec = (Number(ecRow.duration_minutes) > 0 ? Number(ecRow.duration_minutes) : 60) * 60;
      dbExamLaunched = Boolean(
        ecRow.is_active && (ecRow.is_launched || ecRow.started_at || (ecRow as any).server_start_time)
      );
      if (dbExamLaunched) {
        const rawStart = (ecRow as any).server_start_time || ecRow.started_at || ecRow.start_time;
        const parsedMs = rawStart ? new Date(rawStart).getTime() : NaN;
        if (Number.isFinite(parsedMs)) dbServerStartMs = parsedMs;
      }
    }
  }
  const examStartedActive = Boolean(startedState?.server_start_time || dbExamLaunched);
  const effectiveServerStartMs = startedState?.server_start_time || dbServerStartMs || (examStartedActive ? Date.now() : null);
  const effectiveDurationSec = startedState?.duration_seconds || dbDurationSec;
  const isReleased = Boolean(
    startedState ||
    dbExamLaunched ||
    memoryReleased ||
    attempt.status === 'released' ||
    attempt.override_reason === 'status:released' ||
    attempt.status === 'in_progress' ||
    attempt.status === 'active'
  );

  res.json({
    success: true,
    attempt_id: attempt.id,
    status: attempt.status,
    is_released: isReleased,
    exam_started: examStartedActive,
    server_start_time: effectiveServerStartMs,
    duration_seconds: effectiveDurationSec,
    start_time: attempt.start_time,
    hall_ticket: attempt.hall_ticket_no,
    student_name: attempt.student_name,
  });
}

/**
 * POST /api/exam-code/:code/start-attempt
 * Releases student from Instructions to Quiz and starts server-authoritative timer
 */
export async function startStudentAttempt(req: Request, res: Response): Promise<void> {
  if (isMobileExamRequest(req)) {
    res.status(403).json({
      success: false,
      code: 'MOBILE_DEVICE_BLOCKED',
      error: 'This examination cannot be opened on a mobile phone or tablet. Open on a desktop or laptop computer.',
    });
    return;
  }
  const code = String(req.params.code || '').toUpperCase();
  const attemptId = req.body.attemptId || req.body.attempt_id;
  const hallTicket = String(req.body.hallTicket || req.body.hall_ticket || '').toUpperCase().trim();
  const sessionToken = req.body.session_token || req.body.sessionToken;

  if (!code || (!attemptId && !hallTicket)) {
    res.status(400).json({ success: false, error: 'Exam code and attempt ID or hall ticket are required' });
    return;
  }

  const { getExamStartedState, getAuthoritativeExamClock, isStudentReleasedInMemory } = await import('../services/socketService');
  const startedState = getExamStartedState(code);
  const examRec = await getExamByCodeCached(code);
  const isExamStartedByAdminOrInspector = Boolean(
    startedState?.server_start_time ||
    examRec?.is_launched ||
    examRec?.started_at
  );

  const tokenCheck = await verifyAttemptToken(String(attemptId || ''), code, sessionToken, hallTicket);
  const attempt = tokenCheck.attempt;
  const isCandidateReleased = Boolean(
    isExamStartedByAdminOrInspector ||
    isStudentReleasedInMemory(code, hallTicket) ||
    attempt?.status === 'released' ||
    attempt?.override_reason === 'status:released' ||
    attempt?.status === 'in_progress'
  );

  if (!isCandidateReleased) {
    res.status(403).json({
      success: false,
      error: 'Exam has not been started by the Administrator or Inspector yet. Please wait in the waiting lobby.',
      code: 'EXAM_NOT_STARTED_BY_INSPECTOR',
    });
    return;
  }

  if (!tokenCheck.valid && !startedState && !isStudentReleasedInMemory(code, hallTicket)) {
    res.status(403).json({ success: false, error: 'Invalid or evicted session token', code: 'INVALID_TOKEN' });
    return;
  }

  if (!attempt && !startedState && !isStudentReleasedInMemory(code, hallTicket)) {
    res.status(404).json({ success: false, error: 'Attempt record not found' });
    return;
  }

  if (attempt && ['blocked', 'rejected', 'suspended', 'terminated', 'terminated_cheating'].includes(attempt.status)) {
    res.status(403).json({
      success: false,
      error: `Your examination attempt is ${attempt.status} and cannot be started.`,
      code: 'ATTEMPT_BLOCKED',
    });
    return;
  }

  if (attempt && (attempt.status === 'completed' || attempt.status === 'submitted')) {
    res.status(409).json({ success: false, error: 'Exam already submitted', code: 'ALREADY_SUBMITTED' });
    return;
  }

  const examStartTime = startedState
    ? startedState.server_start_time
    : (attempt?.start_time ? new Date(attempt.start_time).getTime() : Date.now());
  const fallbackDurationSec =
    examRec?.duration_minutes && Number(examRec.duration_minutes) > 0
      ? Number(examRec.duration_minutes) * 60
      : 3600;
  const examDuration = startedState ? startedState.duration_seconds : fallbackDurationSec;
  const extraExtSec = Math.max(0, Number(attempt?.time_extended_seconds || 0));
  const startClock = getAuthoritativeExamClock(code, examDuration, examStartTime, extraExtSec);

  // Ensure attempt status is in_progress
  if (attempt?.id) {
    try {
      await supabase
        .from('exam_code_attempts')
        .update({
          status: 'in_progress',
          override_reason: 'status:released',
          start_time: attempt.start_time || new Date(examStartTime).toISOString(),
          last_resumed_at: new Date().toISOString(),
        })
        .eq('id', attempt.id);
    } catch { }
  }

  res.json({
    success: true,
    authorized: true,
    resumed: attempt?.status === 'in_progress',
    server_start_time: startClock.started_at_ms ?? examStartTime,
    duration_seconds: startClock.duration_seconds,
    remaining_seconds: startClock.remaining_seconds,
    adjusted_end_time_ms: startClock.adjusted_end_time_ms,
    paused: startClock.paused,
    stopped: startClock.stopped,
    server_clock: startClock,
    status: 'in_progress',
  });
}

/**
 * POST /api/admin/exam-codes/:code/release-student
 * Admin or Inspector releases student(s) from Waiting Hall
 */
export async function releaseStudentForExam(req: Request, res: Response): Promise<void> {
  const code = String(req.params.code || req.params.id || '').toUpperCase();
  const { hallTicket, attemptId, all } = req.body;
  const { getWaitingStudents, getExamStartedState, broadcastExamStarted, removeWaitingStudent } = await import('../services/socketService');
  for (const k of monitorSnapshotCache.keys()) {
    if (k.startsWith(`${code}:`)) monitorSnapshotCache.delete(k);
  }

  if (all) {
    let updatedAttempts: Array<{ id: string; hall_ticket_no: string }> = [];

    // 1. Ensure exam itself is marked launched & broadcast EXAM_STARTED so WaitingLobbyPage -> InstructionsPage redirects cleanly
    const { data: examMeta } = await supabase
      .from('exam_codes')
      .select('exam_code, duration_minutes, is_active, is_launched, started_at')
      .eq('exam_code', code)
      .maybeSingle();
    const durationSeconds = ((examMeta?.duration_minutes && Number(examMeta.duration_minutes) > 0) ? Number(examMeta.duration_minutes) : 60) * 60;
    const nowIso = new Date().toISOString();
    if (examMeta && (!examMeta.is_launched || !examMeta.started_at)) {
      const updExam = await supabase
        .from('exam_codes')
        .update({ is_active: true, is_launched: true, start_time: nowIso, ...(examMeta.started_at ? {} : { started_at: nowIso }) })
        .eq('exam_code', code);
      if (updExam.error) {
        await supabase
          .from('exam_codes')
          .update({ is_active: true, is_launched: true, start_time: nowIso })
          .eq('exam_code', code);
      }
      invalidateExamCaches(code);
    }

    // 2. Update any existing waiting attempts and reset start_time to release timestamp
    const releaseIso = new Date().toISOString();
    let { data: updated, error } = await supabase
      .from('exam_code_attempts')
      .update({ status: 'released', override_reason: 'status:released', start_time: releaseIso })
      .eq('exam_code', code)
      .in('status', ['waiting_verification', 'in_lobby', 'waiting'])
      .select('id, hall_ticket_no');

    if (error && error.code === '23514') {
      const fallback = await supabase
        .from('exam_code_attempts')
        .update({ override_reason: 'status:released', start_time: releaseIso })
        .eq('exam_code', code)
        .in('status', ['waiting_verification', 'in_lobby', 'waiting'])
        .select('id, hall_ticket_no');
      updated = fallback.data;
    }

    if (updated) {
      updatedAttempts.push(...updated);
    }

    // 2. Also ensure any connected waiting students from socket queue are guaranteed released
    const waitingList = getWaitingStudents(code);
    for (const ws of waitingList) {
      const ht = String(ws.hallTicket).toUpperCase().trim();
      const existing = updatedAttempts.find((u) => u.hall_ticket_no?.toUpperCase() === ht);
      if (!existing) {
        const { data: stu } = await supabase
          .from('students')
          .select('id, name, roll_number, hall_ticket')
          .or(`hall_ticket.ilike.${ht},roll_number.ilike.${ht}`)
          .maybeSingle();

        const token = generateSessionToken();
        const startIso = new Date().toISOString();
        let created: any = null;

        const ins1 = await supabase
          .from('exam_code_attempts')
          .insert({
            hall_ticket_no: ht,
            exam_code: code,
            student_name: stu?.name || ws.studentName || ht,
            student_id: stu?.id,
            status: 'released',
            override_reason: 'status:released',
            start_time: startIso,
            session_token: token,
          })
          .select('id, hall_ticket_no')
          .maybeSingle();

        if (ins1.error && (ins1.error.code === '23514' || ins1.error.code === '23502')) {
          const ins2 = await supabase
            .from('exam_code_attempts')
            .insert({
              hall_ticket_no: ht,
              exam_code: code,
              student_name: stu?.name || ws.studentName || ht,
              student_id: stu?.id,
              status: 'in_progress',
              override_reason: 'status:released',
              start_time: startIso,
              session_token: token,
            })
            .select('id, hall_ticket_no')
            .maybeSingle();
          created = ins2.data;
        } else {
          created = ins1.data;
        }

        if (created) {
          updatedAttempts.push(created);
        } else {
          updatedAttempts.push({ id: `rel_${Date.now()}`, hall_ticket_no: ht });
        }
      }
    }

    for (const u of updatedAttempts) {
      broadcastStudentReleased({ examCode: code, hallTicket: u.hall_ticket_no, attemptId: u.id });
    }
    const existingStart = getExamStartedState(code);
    const { payload: startBroadcast } = await broadcastExamStarted({
      examCode: code,
      durationSeconds: existingStart?.duration_seconds || durationSeconds,
      allowLateJoin: true,
      serverStartTime: existingStart?.server_start_time || Date.now(),
    });

    res.json({
      success: true,
      message: `Released ${updatedAttempts.length} student(s) and started exam ${code}`,
      count: updatedAttempts.length,
      attempts: updatedAttempts,
      server_start_time: startBroadcast.server_start_time,
      duration_seconds: startBroadcast.duration_seconds,
    });
    return;
  }

  // Single student release
  const targetHt = hallTicket ? String(hallTicket).toUpperCase().trim() : '';
  if (!attemptId && !targetHt) {
    res.status(400).json({ success: false, error: 'Provide hallTicket, attemptId, or all: true' });
    return;
  }

  const isTargetUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(attemptId || '');
  let findQuery = supabase.from('exam_code_attempts').select('id, hall_ticket_no, status, student_name').eq('exam_code', code);
  if (attemptId && isTargetUuid) {
    findQuery = findQuery.eq('id', attemptId);
  } else if (targetHt) {
    findQuery = findQuery.ilike('hall_ticket_no', targetHt);
  } else if (attemptId) {
    findQuery = findQuery.eq('id', attemptId);
  }
  const { data: existingAttempt } = await findQuery.maybeSingle();

  let finalAttempt: { id: string; hall_ticket_no: string } | null = null;

  if (existingAttempt) {
    const releaseIso = new Date().toISOString();
    const upd1 = await supabase
      .from('exam_code_attempts')
      .update({ status: 'released', override_reason: 'status:released', start_time: releaseIso })
      .eq('id', existingAttempt.id)
      .select('id, hall_ticket_no')
      .maybeSingle();

    if (upd1.error && upd1.error.code === '23514') {
      const upd2 = await supabase
        .from('exam_code_attempts')
        .update({ override_reason: 'status:released', start_time: releaseIso })
        .eq('id', existingAttempt.id)
        .select('id, hall_ticket_no')
        .maybeSingle();
      finalAttempt = upd2.data;
    } else {
      finalAttempt = upd1.data;
    }
  } else {
    // Attempt not yet in DB — look up student and insert directly
    const { data: stu } = await supabase
      .from('students')
      .select('id, name, roll_number, hall_ticket')
      .or(`hall_ticket.ilike.${targetHt},roll_number.ilike.${targetHt}`)
      .maybeSingle();

    const token = generateSessionToken();
    const startIso = new Date().toISOString();

    const ins1 = await supabase
      .from('exam_code_attempts')
      .insert({
        hall_ticket_no: targetHt || stu?.roll_number || stu?.hall_ticket || 'CANDIDATE',
        exam_code: code,
        student_name: stu?.name || targetHt || 'Student Candidate',
        student_id: stu?.id,
        status: 'released',
        override_reason: 'status:released',
        start_time: startIso,
        session_token: token,
      })
      .select('id, hall_ticket_no')
      .maybeSingle();

    if (ins1.error && (ins1.error.code === '23514' || ins1.error.code === '23502')) {
      const ins2 = await supabase
        .from('exam_code_attempts')
        .insert({
          hall_ticket_no: targetHt || stu?.roll_number || stu?.hall_ticket || 'CANDIDATE',
          exam_code: code,
          student_name: stu?.name || targetHt || 'Student Candidate',
          student_id: stu?.id,
          status: 'in_progress',
          override_reason: 'status:released',
          start_time: startIso,
          session_token: token,
        })
        .select('id, hall_ticket_no')
        .maybeSingle();
      finalAttempt = ins2.data;
    } else {
      finalAttempt = ins1.data;
    }

    if (!finalAttempt && targetHt) {
      try {
        const fallbackUpd = await supabase
          .from('exam_code_attempts')
          .update({ status: 'released', override_reason: 'status:released' })
          .eq('exam_code', code)
          .ilike('hall_ticket_no', targetHt)
          .select('id, hall_ticket_no')
          .maybeSingle();
        finalAttempt = fallbackUpd.data;
      } catch { }
    }
  }

  const releasedHt = finalAttempt?.hall_ticket_no || targetHt;
  const releasedId = finalAttempt?.id || attemptId || `rel_${Date.now()}`;
  const existingStart = getExamStartedState(code);
  const examRowForDur = existingStart ? null : await getExamByCodeCached(code);
  const singleDurationSec = existingStart?.duration_seconds || ((Number(examRowForDur?.duration_minutes) > 0 ? Number(examRowForDur?.duration_minutes) : 60) * 60);
  const singleServerStartMs = existingStart?.server_start_time || Date.now();

  removeWaitingStudent(code, releasedHt);
  broadcastStudentReleased({
    examCode: code,
    hallTicket: releasedHt,
    attemptId: releasedId,
    serverStartTime: singleServerStartMs,
    durationSeconds: singleDurationSec,
  });
  res.json({
    success: true,
    message: `Student ${releasedHt} released for exam`,
    attempt: { id: releasedId, hall_ticket_no: releasedHt },
    server_start_time: singleServerStartMs,
    duration_seconds: singleDurationSec,
  });
}

/**
 * POST /api/admin/exam-codes/:code/reject-student
 * Admin or Inspector rejects student entry
 */
export async function rejectStudentEntry(req: Request, res: Response): Promise<void> {
  const code = String(req.params.code || req.params.id || '').toUpperCase();
  const { hallTicket, attemptId, reason } = req.body;
  const targetHt = hallTicket ? String(hallTicket).toUpperCase().trim() : '';

  if (!attemptId && !targetHt) {
    res.status(400).json({ success: false, error: 'Provide hallTicket or attemptId' });
    return;
  }

  let query = supabase.from('exam_code_attempts').update({ override_reason: reason || 'Entry rejected by invigilator' }).eq('exam_code', code);
  if (attemptId) {
    query = query.eq('id', attemptId);
  } else {
    query = query.ilike('hall_ticket_no', targetHt);
  }

  const upd1 = await query.select('id, hall_ticket_no').maybeSingle();
  let updated = upd1.data;

  const finalHt = updated?.hall_ticket_no || targetHt;
  broadcastStudentRejected({ examCode: code, hallTicket: finalHt, reason });
  res.json({ success: true, message: `Student ${finalHt} entry rejected`, attempt: { hall_ticket_no: finalHt } });
}

/**
 * POST /api/admin/exam-codes/:code/block-student
 * Admin or Inspector blocks student
 */
export async function blockStudentEntry(req: Request, res: Response): Promise<void> {
  const code = String(req.params.code || req.params.id || '').toUpperCase();
  const { hallTicket, attemptId, reason } = req.body;

  let query = supabase
    .from('exam_code_attempts')
    .update({ status: 'blocked', override_reason: reason || 'Blocked by supervisor' })
    .eq('exam_code', code);

  if (attemptId) {
    query = query.eq('id', attemptId);
  } else if (hallTicket) {
    query = query.eq('hall_ticket_no', String(hallTicket).toUpperCase().trim());
  } else {
    res.status(400).json({ success: false, error: 'Provide hallTicket or attemptId' });
    return;
  }

  const { data: updated, error } = await query.select('id, hall_ticket_no').maybeSingle();
  if (error || !updated) {
    res.status(404).json({ success: false, error: 'Attempt not found or update failed' });
    return;
  }

  broadcastStudentBlocked({ examCode: code, hallTicket: updated.hall_ticket_no, reason });
  res.json({ success: true, message: `Student ${updated.hall_ticket_no} blocked`, attempt: updated });
}

/**
 * POST /api/admin/exam-codes/:code/reset-attempt
 * Admin or Inspector resets exam attempt
 */
export async function resetStudentAttempt(req: Request, res: Response): Promise<void> {
  const code = String(req.params.code || req.params.id || '').toUpperCase();
  const { hallTicket, attemptId, preserveAnswers, reason } = req.body;
  const adminUser = (req as any).admin?.username || (req as any).admin?.email || 'administrator';

  const lookupCol = attemptId ? 'id' : 'hall_ticket_no';
  const lookupVal = attemptId ? attemptId : String(hallTicket || '').toUpperCase().trim();
  if (!lookupVal) {
    res.status(400).json({ success: false, error: 'Provide hallTicket or attemptId' });
    return;
  }

  if (preserveAnswers === true) {
    // Admin/Inspector Restart Exam for terminated/blocked student: restores answers + remaining section time & logs reason
    const { data: existing } = await supabase
      .from('exam_code_attempts')
      .select('*')
      .eq('exam_code', code)
      .eq(lookupCol, lookupVal)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!existing) {
      res.status(404).json({ success: false, error: 'Attempt not found for restart' });
      return;
    }

    const nowMs = Date.now();
    const examForRestart = await getExamByCodeCached(code);
    const baseMaxViolRestart = resolveExamProctoringConfig(examForRestart).max_violation_points;
    const priorViolRestart = Math.max(0, Number(existing.violation_count || 0));
    const resetViolationsRestart = req.body?.reset_violations === true;
    const keptViolRestart = resetViolationsRestart ? 0 : priorViolRestart;
    const extraAllowRestart = Math.max(1, Number(req.body?.extraViolations ?? 2));
    const nextAttemptMaxViol =
      !resetViolationsRestart && priorViolRestart >= baseMaxViolRestart
        ? priorViolRestart + extraAllowRestart
        : Math.max(baseMaxViolRestart, Number(existing.section_timers?.__meta?.attempt_max_violations || 0));

    // Re-anchor active section started_at_ms so remaining_seconds are preserved across downtime
    let restoredTimers = existing.section_timers || null;
    if (restoredTimers && typeof restoredTimers === 'object') {
      const cloned = JSON.parse(JSON.stringify(restoredTimers));
      if (cloned.sections) {
        for (const sec of Object.values(cloned.sections) as any[]) {
          if (sec.status === 'active') {
            const rem = Math.max(30, Number(sec.remaining_seconds || sec.duration_seconds || 300));
            sec.started_at_ms = nowMs - (Math.max(0, Number(sec.duration_seconds || rem) - rem) * 1000);
          }
        }
      }
      if (!cloned.__meta || typeof cloned.__meta !== 'object') cloned.__meta = {};
      cloned.__meta.attempt_max_violations = nextAttemptMaxViol;
      restoredTimers = cloned;
    } else if (nextAttemptMaxViol > baseMaxViolRestart) {
      restoredTimers = { __meta: { attempt_max_violations: nextAttemptMaxViol } };
    }

    const restartReason = String(reason || 'Restarted by administrator after review').trim();
    const { data: restarted, error: restartErr } = await supabase
      .from('exam_code_attempts')
      .update({
        status: 'released',
        override_reason: `status:released | Restart: ${restartReason}`,
        end_time: null,
        violation_count: keptViolRestart,
        ...(restoredTimers ? { section_timers: restoredTimers } : {}),
      })
      .eq('id', existing.id)
      .select('id, hall_ticket_no, partial_answers, code_answers, section_timers')
      .maybeSingle();

    if (restartErr || !restarted) {
      res.status(500).json({ success: false, error: restartErr?.message || 'Failed to restart attempt' });
      return;
    }

    recordAuditLog(
      (req as any).admin,
      'RESTART_VIOLATED_ATTEMPT',
      'exam_code_attempts',
      String(existing.id),
      { exam_code: code, hall_ticket: existing.hall_ticket_no, reason: restartReason },
      req
    );

    broadcastAttemptReset({ examCode: code, hallTicket: restarted.hall_ticket_no });
    releaseActiveExamClient(code, restarted.hall_ticket_no, true);
    clearAttemptCameraState(code, { attemptId: restarted.id, hallTicket: restarted.hall_ticket_no });
    res.json({
      success: true,
      mode: 'restored_restart',
      message: `Student ${restarted.hall_ticket_no} restarted with preserved answers and remaining section time.`,
      attempt: restarted,
    });
    return;
  }

  let query = supabase
    .from('exam_code_attempts')
    .update({
      status: 'waiting_verification',
      answers: {},
      partial_answers: {},
      score: 0,
      correct_count: 0,
      wrong_count: 0,
      unanswered_count: 0,
      violation_count: 0,
      start_time: null,
      end_time: null,
      override_reason: String(reason || 'Attempt reset by administrator'),
    })
    .eq('exam_code', code)
    .eq(lookupCol, lookupVal);

  const { data: updated, error } = await query.select('id, hall_ticket_no').maybeSingle();
  if (error || !updated) {
    res.status(404).json({ success: false, error: 'Attempt not found or reset failed' });
    return;
  }

  broadcastAttemptReset({ examCode: code, hallTicket: updated.hall_ticket_no });
  releaseActiveExamClient(code, updated.hall_ticket_no, true);
  clearAttemptCameraState(code, { attemptId: updated.id, hallTicket: updated.hall_ticket_no });
  res.json({ success: true, message: `Attempt for student ${updated.hall_ticket_no} has been reset to Waiting Hall`, attempt: updated });
}

/**
 * POST /api/admin/exam-codes/:code/bulk-restart-students
 * Bulk Restart / Allow re-entry for terminated or disrupted students with mandatory reason and full audit log.
 */
export async function bulkRestartExamStudents(req: Request, res: Response): Promise<void> {
  const code = String(req.params.code || '').toUpperCase().trim();
  const { hallTickets, attemptIds, reason, restoreTime = 'preserve' } = req.body || {};
  const restartReason = String(reason || '').trim();
  if (!code) {
    res.status(400).json({ success: false, error: 'Exam code is required' });
    return;
  }
  if (restartReason.length < 3) {
    res.status(400).json({ success: false, error: 'A restart reason (at least 3 characters) is required for audit logging.' });
    return;
  }
  const htList: string[] = Array.isArray(hallTickets) ? hallTickets.map((h: any) => String(h || '').toUpperCase().trim()).filter(Boolean) : [];
  const idList: string[] = Array.isArray(attemptIds) ? attemptIds.map((i: any) => String(i || '').trim()).filter(Boolean) : [];
  if (htList.length === 0 && idList.length === 0) {
    res.status(400).json({ success: false, error: 'Provide hallTickets or attemptIds array' });
    return;
  }

  let q = supabase.from('exam_code_attempts').select('*').eq('exam_code', code);
  q = idList.length > 0 ? q.in('id', idList) : q.in('hall_ticket_no', htList);
  const { data: targets, error: fetchErr } = await q;
  if (fetchErr) {
    res.status(500).json({ success: false, error: fetchErr.message });
    return;
  }

  const nowMs = Date.now();
  const examForBulk = await getExamByCodeCached(code);
  const baseMaxBulk = resolveExamProctoringConfig(examForBulk).max_violation_points;
  const resetViolBulk = req.body?.reset_violations === true;
  const extraAllowBulk = Math.max(1, Number(req.body?.extraViolations ?? 2));
  const restarted: string[] = [];
  const failed: Array<{ id: string; error: string }> = [];

  for (const existing of targets || []) {
    const priorViolBulk = Math.max(0, Number(existing.violation_count || 0));
    const keptViolBulk = resetViolBulk ? 0 : priorViolBulk;
    const bulkMaxViol =
      !resetViolBulk && priorViolBulk >= baseMaxBulk
        ? priorViolBulk + extraAllowBulk
        : Math.max(baseMaxBulk, Number(existing.section_timers?.__meta?.attempt_max_violations || 0));

    let restoredTimers = existing.section_timers || null;
    if (restoreTime === 'reset' && restoredTimers?.sections) {
      const cloned = JSON.parse(JSON.stringify(restoredTimers));
      for (const sec of Object.values(cloned.sections) as any[]) {
        if (sec.status === 'active') {
          sec.remaining_seconds = Number(sec.duration_seconds || 300);
          sec.started_at_ms = nowMs;
        }
      }
      restoredTimers = cloned;
    } else if (restoreTime === 'preserve' && restoredTimers?.sections) {
      const cloned = JSON.parse(JSON.stringify(restoredTimers));
      for (const sec of Object.values(cloned.sections) as any[]) {
        if (sec.status === 'active') {
          const rem = Math.max(30, Number(sec.remaining_seconds || sec.duration_seconds || 300));
          sec.started_at_ms = nowMs - (Math.max(0, Number(sec.duration_seconds || rem) - rem) * 1000);
        }
      }
      restoredTimers = cloned;
    }
    if (bulkMaxViol > baseMaxBulk) {
      const clonedMeta = restoredTimers && typeof restoredTimers === 'object' ? JSON.parse(JSON.stringify(restoredTimers)) : {};
      if (!clonedMeta.__meta || typeof clonedMeta.__meta !== 'object') clonedMeta.__meta = {};
      clonedMeta.__meta.attempt_max_violations = bulkMaxViol;
      restoredTimers = clonedMeta;
    }

    const { error: updErr } = await supabase
      .from('exam_code_attempts')
      .update({
        status: 'released',
        override_reason: `status:released | Bulk Restart (${restoreTime}): ${restartReason}`,
        end_time: null,
        violation_count: keptViolBulk,
        ...(restoredTimers ? { section_timers: restoredTimers } : {}),
      })
      .eq('id', existing.id);

    if (updErr) {
      failed.push({ id: String(existing.id), error: updErr.message });
    } else {
      restarted.push(String(existing.hall_ticket_no || existing.id));
      broadcastAttemptReset({ examCode: code, hallTicket: existing.hall_ticket_no });
    }
  }

  recordAuditLog(
    (req as any).admin,
    'BULK_RESTART_ATTEMPTS',
    'exam_code_attempts',
    code,
    { exam_code: code, count: restarted.length, restore_time: restoreTime, reason: restartReason, restarted },
    req
  );

  res.json({
    success: true,
    restarted_count: restarted.length,
    failed_count: failed.length,
    restarted,
    failed,
  });
}

const monitorSnapshotCache = new Map<string, { payload: any; ts: number }>();

/**
 * GET /api/admin/monitor/:code/snapshot
 * Authoritative live telemetry snapshot combining exam metadata, college-scoped roster,
 * exam_code_attempts (including waiting lobby), Socket.IO waiting queue, and proctor_logs.
 */
export async function getAdminMonitorSnapshot(req: Request, res: Response): Promise<void> {
  const code = String(req.params.code || req.params.id || '').toUpperCase().trim();
  if (!code) {
    res.status(400).json({ success: false, error: 'Exam code is required' });
    return;
  }

  try {
    const admin = (req as any).admin;
    const reqLimitKey = String(req.query.limit || '250');
    const pageKey = String(req.query.page || '1');
    const snapCacheKey = `${code}:${admin?.role || ''}:${admin?.college_id || ''}:${reqLimitKey}:${pageKey}`;
    if (String(req.query.fresh || '') !== '1') {
      const cachedSnap = monitorSnapshotCache.get(snapCacheKey);
      if (cachedSnap && Date.now() - cachedSnap.ts < 3000) {
        res.setHeader('X-Cache', 'HIT');
        res.json(cachedSnap.payload);
        return;
      }
    }

    const [{ data: examCodeRow }, { data: legacyExamRow }] = await Promise.all([
      supabase
        .from('exam_codes')
        .select('*, college:college_id ( id, college_name, college_code )')
        .eq('exam_code', code)
        .maybeSingle(),
      supabase
        .from('exams')
        .select('id, title, exam_code, college_id, branch, passout_year, section_id, section_ids, duration_minutes, total_questions, is_active')
        .eq('exam_code', code)
        .maybeSingle(),
    ]);

    const examMeta: any = examCodeRow || legacyExamRow || null;
    if (
      admin?.role === 'college_admin' &&
      admin?.college_id &&
      examMeta?.college_id &&
      Number(examMeta.college_id) !== Number(admin.college_id)
    ) {
      res.status(403).json({ success: false, error: 'Forbidden: exam belongs to another college' });
      return;
    }

    const [{ data: attemptsData }, { data: violationsData }, { data: studentsData }] = await Promise.all([
      supabase
        .from('exam_code_attempts')
        .select('id, exam_code, hall_ticket_no, student_name, status, score, max_score, correct_count, wrong_count, violation_count, violation_timeline, answers, topic_breakdown, time_taken_seconds, start_time, end_time, override_reason, created_at, updated_at')
        .eq('exam_code', code)
        .order('created_at', { ascending: false }),
      supabase
        .from('proctor_logs')
        .select('id, exam_id, candidate_id, event_type, metadata, created_at')
        .eq('exam_id', code)
        .order('created_at', { ascending: false })
        .limit(80),
      examMeta?.college_id
        ? supabase
            .from('students')
            .select('id, name, first_name, last_name, roll_number, hall_ticket, email, college_id, college_name, branch_code, section, batch, year_of_passing, is_verified, is_blocked')
            .eq('college_id', examMeta.college_id)
            .order('roll_number', { ascending: true })
        : Promise.resolve({ data: [] as any[] }),
    ]);

    const { getWaitingStudents, getLobbyStats, getExamStartedState } = await import('../services/socketService');
    const socketWaiting = getWaitingStudents(code);
    const lobbyStats = getLobbyStats(code);
    const startedState = getExamStartedState(code);

    // Index students by roll number / hall ticket for fast enrichment
    const studentByRoll = new Map<string, any>();
    for (const s of studentsData || []) {
      const r1 = String(s.roll_number || '').toUpperCase().trim();
      const r2 = String(s.hall_ticket || '').toUpperCase().trim();
      if (r1) studentByRoll.set(r1, s);
      if (r2) studentByRoll.set(r2, s);
    }

    // Fetch missing student profiles if some attempt roll numbers belong outside college filter
    const missingRolls = Array.from(
      new Set(
        [
          ...(attemptsData || []).map((a: any) => String(a.hall_ticket_no || '').toUpperCase().trim()),
          ...socketWaiting.map((w) => String(w.hallTicket || '').toUpperCase().trim()),
        ].filter((r) => r && !studentByRoll.has(r))
      )
    );
    if (missingRolls.length > 0) {
      for (let i = 0; i < missingRolls.length; i += 100) {
        const chunk = missingRolls.slice(i, i + 100);
        const { data: extraStudents } = await supabase
          .from('students')
          .select('id, name, first_name, last_name, roll_number, hall_ticket, email, college_id, college_name, branch_code, section, batch, year_of_passing, is_verified, is_blocked')
          .in('roll_number', chunk);
        for (const s of extraStudents || []) {
          const r = String(s.roll_number || s.hall_ticket || '').toUpperCase().trim();
          if (r) studentByRoll.set(r, s);
        }
      }
    }

    // Index violations per candidate
    const flagMap = new Map<string, number>();
    for (const v of violationsData || []) {
      const cid = String(v.candidate_id || '').toUpperCase().trim();
      if (cid) flagMap.set(cid, (flagMap.get(cid) || 0) + 1);
    }

    const attempts = (attemptsData || []).map((a: any) => {
      const ht = String(a.hall_ticket_no || '').toUpperCase().trim();
      const stu = studentByRoll.get(ht);
      const overrideStr = String(a.override_reason || '').toLowerCase();
      const rawStatus = String(a.status || 'in_progress').toLowerCase();
      const isWaiting =
        rawStatus === 'waiting_verification' ||
        rawStatus === 'in_lobby' ||
        rawStatus === 'waiting' ||
        (rawStatus === 'in_progress' && overrideStr.includes('status:waiting_verification'));
      const flags = Math.max(Number(a.violation_count || 0), flagMap.get(ht) || 0);
      const pct = (a.max_score || 0) > 0 ? Math.round(((a.score || 0) / a.max_score) * 100) : undefined;
      const stState = a.section_timers || a.topic_breakdown?.__section_timers || null;
      const secEntries = Array.isArray(stState?.sections) ? stState.sections : [];
      const activeSecObj = secEntries.find((s: any) => s.status === 'active') || null;
      const completedSecCount = secEntries.filter((s: any) => s.status === 'completed' || s.status === 'locked').length;
      const answeredCount = a.answers && typeof a.answers === 'object' ? Object.keys(a.answers).length : 0;

      const isDisconnected =
        (rawStatus === 'in_progress' || rawStatus === 'active') &&
        a.updated_at &&
        Date.now() - new Date(a.updated_at).getTime() > 90_000;
      const displayStatus = isWaiting
        ? 'Not started'
        : rawStatus === 'terminated'
          ? 'Terminated'
          : rawStatus === 'submitted' || rawStatus === 'completed'
            ? 'Submitted'
            : isDisconnected
              ? 'Disconnected'
              : 'In progress';

      return {
        id: a.id,
        hall_ticket: ht,
        name: a.student_name || stu?.name || `${stu?.first_name || ''} ${stu?.last_name || ''}`.trim() || ht,
        email: stu?.email || '',
        college_id: stu?.college_id || examMeta?.college_id || null,
        college_name: stu?.college_name || examMeta?.college?.college_name || 'Unassigned',
        branch: stu?.branch_code || examMeta?.branch || 'CSE',
        section: stu?.section || 'A',
        batch: stu?.batch || (stu?.year_of_passing ? `Batch ${stu.year_of_passing}` : 'Batch 1'),
        passout_year: stu?.year_of_passing || examMeta?.passout_year || null,
        status: isWaiting ? 'waiting' : rawStatus,
        display_status: displayStatus,
        score: pct,
        raw_score: a.score ?? 0,
        max_score: a.max_score ?? 0,
        flag_count: flags,
        active_section: activeSecObj?.section_name || stState?.active_section || null,
        completed_sections: completedSecCount,
        total_sections: secEntries.length || 0,
        answered_count: answeredCount,
        started_at: a.start_time || a.created_at,
        submitted_at: a.end_time || null,
      };
    });

    // Build unified Waiting Lobby queue (DB waiting attempts + live Socket waiting students)
    const attemptByHt = new Map(attempts.map((a) => [a.hall_ticket, a]));
    const waitingMap = new Map<string, any>();
    for (const a of attempts) {
      if (a.status === 'waiting') {
        waitingMap.set(a.hall_ticket, {
          hall_ticket_no: a.hall_ticket,
          student_name: a.name,
          section: a.section,
          branch: a.branch,
          college_name: a.college_name,
          joined_at: a.started_at,
          attempt_id: a.id,
          source: 'db',
          status: 'waiting',
        });
      }
    }
    for (const sockStu of socketWaiting) {
      const ht = String(sockStu.hallTicket || '').toUpperCase().trim();
      if (!ht) continue;
      const existingAtt = attemptByHt.get(ht);
      // Never show already released, in-progress, submitted, completed, or terminated students as waiting in lobby
      if (existingAtt && existingAtt.status !== 'waiting') continue;
      const stu = studentByRoll.get(ht);
      const prev = waitingMap.get(ht);
      waitingMap.set(ht, {
        hall_ticket_no: ht,
        student_name: sockStu.studentName || prev?.student_name || stu?.name || ht,
        section: stu?.section || sockStu.section || prev?.section || 'A',
        branch: stu?.branch_code || prev?.branch || examMeta?.branch || 'CSE',
        college_name: stu?.college_name || prev?.college_name || examMeta?.college?.college_name || 'Unassigned',
        joined_at: new Date(sockStu.joinedAt).toISOString(),
        attempt_id: prev?.attempt_id || null,
        source: 'live_socket',
        status: 'waiting',
      });
    }

    // Eligible college roster matching exam branch & target sections (if set)
    const targetSections: string[] = Array.isArray(examMeta?.section_ids) && examMeta.section_ids.length > 0
      ? examMeta.section_ids.map((s: any) => String(s).toUpperCase().trim())
      : examMeta?.section_id
        ? [String(examMeta.section_id).toUpperCase().trim()]
        : [];
    const targetBranch = examMeta?.branch ? String(examMeta.branch).toUpperCase().trim() : '';

    const eligibleRoster = (studentsData || [])
      .filter((stu: any) => {
        if (targetBranch && stu.branch_code && String(stu.branch_code).toUpperCase().trim() !== targetBranch) {
          return false;
        }
        if (targetSections.length > 0 && !targetSections.includes('ALL') && stu.section) {
          const secUpper = String(stu.section).toUpperCase().trim().replace(/^SECTION\s*/i, '');
          const matchesSec = targetSections.some((ts) => ts.replace(/^SECTION\s*/i, '') === secUpper || ts.endsWith(`-${secUpper}`));
          if (!matchesSec) return false;
        }
        return true;
      })
      .map((stu: any) => {
        const ht = String(stu.roll_number || stu.hall_ticket || '').toUpperCase().trim();
        const att = attemptByHt.get(ht);
        const inLobby = waitingMap.has(ht);
        return {
          id: stu.id,
          hall_ticket: ht,
          name: stu.name || `${stu.first_name || ''} ${stu.last_name || ''}`.trim() || ht,
          email: stu.email || '',
          college_name: stu.college_name || examMeta?.college?.college_name || 'Unassigned',
          branch: stu.branch_code || 'CSE',
          section: stu.section || 'A',
          batch: stu.batch || 'Batch 1',
          passout_year: stu.year_of_passing || null,
          presence: inLobby ? 'in_lobby' : att ? att.status : 'not_joined',
          score: att?.score,
          flag_count: att?.flag_count || 0,
        };
      });

    const proctorRows = Array.isArray(violationsData) ? violationsData : [];
    const proctorIds = new Set(proctorRows.map((v: any) => String(v.id || '')));
    const timelineRows: any[] = [];
    for (const att of attemptsData || []) {
      const tl = Array.isArray((att as any).violation_timeline) ? (att as any).violation_timeline : [];
      for (const item of tl) {
        const vid = String(item?.id || `${att.id}_${item?.timestamp || ''}`);
        if (!proctorIds.has(vid)) {
          timelineRows.push({
            id: vid,
            exam_id: code,
            candidate_id: att.hall_ticket_no || String(att.id),
            event_type: item?.type || 'violation',
            metadata: { message: item?.message, count: item?.count, snapshot_thumb: item?.snapshot_thumb || null },
            created_at: item?.timestamp || att.updated_at || att.created_at,
          });
        }
      }
    }
    const mergedViolations = [...proctorRows, ...timelineRows]
      .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())
      .slice(0, 100);

    const reqLimitRaw = String(req.query.limit || '250').toLowerCase();
    const rowLimit = reqLimitRaw === 'all' ? 5000 : Math.min(2000, Math.max(25, Number(reqLimitRaw) || 250));
    const pageNum = Math.max(1, Number(req.query.page) || 1);
    const sliceStart = (pageNum - 1) * rowLimit;
    const waitingAll = Array.from(waitingMap.values());

    const statusCounts = {
      total_eligible: eligibleRoster.length,
      waiting: waitingAll.length,
      active: attempts.filter((a: any) => a.status === 'in_progress' || a.status === 'active').length,
      submitted: attempts.filter((a: any) => a.status === 'submitted' || a.status === 'completed').length,
      terminated: attempts.filter((a: any) => a.status === 'terminated').length,
    };

    const snapPayload = {
      success: true,
      exam_code: code,
      exam: examMeta
        ? {
            id: examMeta.id,
            exam_code: examMeta.exam_code || code,
            exam_name: examMeta.exam_name || examMeta.title || code,
            subject: examMeta.subject || 'Institutional Assessment',
            college_id: examMeta.college_id || null,
            college_name: examMeta.college?.college_name || 'Unassigned',
            college_code: examMeta.college?.college_code || '',
            branch: examMeta.branch || null,
            passout_year: examMeta.passout_year || null,
            sections: targetSections,
            duration_minutes: examMeta.duration_minutes || 60,
            total_questions: examMeta.total_questions || 30,
            max_violations: Number(examMeta.max_violations || 3),
            is_active: Boolean(examMeta.is_active),
            is_launched: Boolean(examMeta.is_launched || startedState),
            started_at: examMeta.started_at || (startedState && Number.isFinite(startedState.server_start_time) ? new Date(startedState.server_start_time).toISOString() : null),
          }
        : null,
      lobby_stats: {
        connected: Math.max(lobbyStats.connected, waitingAll.length),
        waiting_count: waitingAll.length,
        enrolled_count: Math.max(eligibleRoster.length, attempts.length, waitingAll.length),
      },
      summary_counts: statusCounts,
      pagination: { page: pageNum, limit: rowLimit, total_attempts: attempts.length, total_eligible: eligibleRoster.length },
      waiting_students: waitingAll.slice(sliceStart, sliceStart + rowLimit),
      attempts: attempts.slice(sliceStart, sliceStart + rowLimit),
      eligible_roster: eligibleRoster.slice(sliceStart, sliceStart + rowLimit),
      violations: mergedViolations,
    };
    monitorSnapshotCache.set(snapCacheKey, { payload: snapPayload, ts: Date.now() });
    res.setHeader('X-Cache', 'MISS');
    res.json(snapPayload);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to load monitor snapshot' });
  }
}

/**
 * PATCH /api/admin/exam-codes/:code/settings
 * Updates exam configuration (including max_violations warning limit, duration, flags) for Admin & Inspector.
 */
export async function updateExamCodeSettings(req: Request, res: Response): Promise<void> {
  const codeOrId = String(req.params.code || '').trim();
  if (!codeOrId) {
    res.status(400).json({ success: false, error: 'Exam code or ID is required' });
    return;
  }
  const upperCode = codeOrId.toUpperCase();
  const body = req.body || {};

  const allowedFields = [
    'exam_name',
    'subject',
    'duration_minutes',
    'passing_percentage',
    'max_violations',
    'grace_period_seconds',
    'proctoring_enabled',
    'negative_marking',
    'auto_terminate',
    'fullscreen_lock',
    'tab_switch_detection',
    'watermark_opacity',
    'watermark_show_exam_code',
    'violation_action',
    'camera_persistence_seconds',
    'shuffle_questions',
    'shuffle_options',
    'allow_reentry',
    'show_answers_in_review',
    'is_leaderboard_public',
    'results_published',
    'is_active',
    'is_launched',
    'section_id',
    'section_ids',
    'branch',
    'passout_year',
    'course',
    'start_time',
    'end_time',
  ];

  const ecUpdates: Record<string, any> = { updated_at: new Date().toISOString() };
  for (const key of allowedFields) {
    if (body[key] !== undefined) {
      ecUpdates[key] = body[key];
    }
  }
  if (body.title !== undefined && ecUpdates.exam_name === undefined) {
    ecUpdates.exam_name = body.title;
  }

  // Sanitize numeric & date inputs to prevent Postgres 22P02 invalid input syntax
  for (const numKey of ['duration_minutes', 'passing_percentage', 'max_violations', 'grace_period_seconds', 'camera_persistence_seconds', 'watermark_opacity', 'passout_year']) {
    if (ecUpdates[numKey] !== undefined) {
      const parsedNum = parseOptionalNumber(ecUpdates[numKey]);
      if (parsedNum === null) {
        if (numKey === 'passout_year') ecUpdates[numKey] = null;
        else delete ecUpdates[numKey];
      } else if (Number.isNaN(parsedNum)) {
        res.status(400).json({ success: false, error: `Invalid numeric value for ${numKey}. Enter a valid number.` });
        return;
      } else {
        ecUpdates[numKey] = parsedNum;
      }
    }
  }
  for (const dateKey of ['start_time', 'end_time']) {
    if (ecUpdates[dateKey] !== undefined) {
      const parsedDate = parseOptionalDateString(ecUpdates[dateKey]);
      if (parsedDate === 'INVALID') {
        res.status(400).json({ success: false, error: `Invalid date/time value for ${dateKey}.` });
        return;
      }
      if (parsedDate === null) delete ecUpdates[dateKey];
      else ecUpdates[dateKey] = parsedDate;
    }
  }

  const callerRole = (req as any).admin?.role;
  const callerCollegeId = (req as any).admin?.college_id;

  let findQ = supabase
    .from('exam_codes')
    .select('*');
  if (isUuid(codeOrId)) {
    findQ = findQ.or(`exam_code.eq.${sanitizePostgrestValue(upperCode)},id.eq.${sanitizePostgrestValue(codeOrId)}`);
  } else {
    findQ = findQ.eq('exam_code', sanitizePostgrestValue(upperCode));
  }
  const { data: existingRows, error: findErr } = await findQ.limit(1);
  if (findErr) {
    res.status(500).json({ success: false, error: findErr.message });
    return;
  }
  const existing = existingRows?.[0];
  if (!existing) {
    res.status(404).json({ success: false, error: `Exam ${upperCode} not found` });
    return;
  }
  if (callerRole === 'inspector' && callerCollegeId && String(existing.college_id) !== String(callerCollegeId)) {
    res.status(403).json({ success: false, error: 'Forbidden: Inspector cannot modify an exam belonging to another college' });
    return;
  }

  // Enforce before-start vs after-start editing boundaries (structural fields locked once started,
  // but identical/unchanged echoed values from edit forms are ignored so live operational updates succeed)
  const startedState = getExamStartedState(existing.exam_code);
  const examHasStarted = Boolean(existing.is_launched || existing.started_at || startedState?.server_start_time);
  const postStartLockedFields = new Set([
    'duration_minutes',
    'passing_percentage',
    'negative_marking',
    'shuffle_questions',
    'shuffle_options',
    'section_id',
    'section_ids',
    'branch',
    'passout_year',
    'course',
    'start_time',
  ]);
  const isLockedFieldChanged = (k: string, incomingVal: any): boolean => {
    const prevVal = (existing as any)[k];
    if (k === 'section_ids') {
      const normArr = (v: any) =>
        (Array.isArray(v) ? v : [])
          .map((x) => String(x || '').trim().toUpperCase())
          .filter(Boolean)
          .sort();
      return JSON.stringify(normArr(incomingVal)) !== JSON.stringify(normArr(prevVal));
    }
    if (k === 'duration_minutes' || k === 'passing_percentage' || k === 'negative_marking' || k === 'passout_year') {
      if ((incomingVal === null || incomingVal === undefined || incomingVal === '') && (prevVal === null || prevVal === undefined || prevVal === '')) return false;
      return Number(incomingVal ?? 0) !== Number(prevVal ?? 0);
    }
    if (k === 'shuffle_questions' || k === 'shuffle_options') {
      return Boolean(incomingVal) !== Boolean(prevVal);
    }
    if (k === 'start_time') {
      if (!incomingVal && !prevVal) return false;
      const tNew = new Date(incomingVal).getTime();
      const tOld = new Date(prevVal).getTime();
      if (Number.isFinite(tNew) && Number.isFinite(tOld)) return Math.abs(tNew - tOld) > 1000;
      return String(incomingVal || '') !== String(prevVal || '');
    }
    return String(incomingVal ?? '').trim().toUpperCase() !== String(prevVal ?? '').trim().toUpperCase();
  };
  if (examHasStarted) {
    const blockedEdited = Object.keys(ecUpdates).filter(
      (k) => postStartLockedFields.has(k) && isLockedFieldChanged(k, ecUpdates[k])
    );
    if (blockedEdited.length > 0) {
      res.status(400).json({
        success: false,
        code: 'EXAM_ALREADY_STARTED_LOCKED_FIELDS',
        locked_fields: blockedEdited,
        error: `Exam has already started. Structural field(s) (${blockedEdited.join(', ')}) cannot be modified live; only safe operational settings are editable.`,
      });
      return;
    }
    for (const k of postStartLockedFields) {
      delete ecUpdates[k];
    }
  }

  const allowed = await enforceLiveExamConfirmation(
    req,
    res,
    { examId: existing.id, examCode: existing.exam_code },
    'update settings for this live exam'
  );
  if (!allowed) return;

  if (
    body.proctoring_config !== undefined ||
    body.no_face_points !== undefined ||
    body.multi_face_points !== undefined ||
    body.look_away_warnings_per_violation !== undefined ||
    body.look_away_points !== undefined ||
    body.camera_off_suspend_seconds !== undefined ||
    body.grace_period_seconds !== undefined ||
    body.max_violations !== undefined ||
    body.proctoring_enabled !== undefined ||
    body.detect_no_face !== undefined ||
    body.detect_multiple_faces !== undefined ||
    body.detect_camera_off !== undefined
  ) {
    const partialProctorCfg = {
      ...(body.proctoring_config && typeof body.proctoring_config === 'object' ? body.proctoring_config : {}),
      ...(body.proctoring_enabled !== undefined ? { proctoring_enabled: Boolean(body.proctoring_enabled) } : {}),
      ...(body.detect_no_face !== undefined ? { detect_no_face: Boolean(body.detect_no_face) } : {}),
      ...(body.detect_multiple_faces !== undefined ? { detect_multiple_faces: Boolean(body.detect_multiple_faces) } : {}),
      ...(body.detect_camera_off !== undefined ? { detect_camera_off: Boolean(body.detect_camera_off) } : {}),
      ...(body.max_violations !== undefined ? { max_violation_points: Number(body.max_violations) } : {}),
      ...(body.grace_period_seconds !== undefined ? { grace_period_seconds: Number(body.grace_period_seconds) } : {}),
      ...(body.no_face_points !== undefined ? { no_face_points: Number(body.no_face_points) } : {}),
      ...(body.multi_face_points !== undefined ? { multi_face_points: Number(body.multi_face_points) } : {}),
      ...(body.look_away_warnings_per_violation !== undefined ? { look_away_warnings_per_violation: Number(body.look_away_warnings_per_violation) } : {}),
      ...(body.look_away_points !== undefined ? { look_away_points: Number(body.look_away_points) } : {}),
      ...(body.camera_off_suspend_seconds !== undefined ? { camera_off_suspend_seconds: Number(body.camera_off_suspend_seconds) } : {}),
    };
    ecUpdates.section_meta = mergeProctoringConfigIntoSectionMeta((existing as any).section_meta, partialProctorCfg);
  }

  let workingUpdates: Record<string, any> = { ...ecUpdates };
  let { data: updated, error: updErr } = await supabase
    .from('exam_codes')
    .update(workingUpdates)
    .eq('id', existing.id)
    .select('*')
    .maybeSingle();

  const optionalEcCols = [
    'fullscreen_lock',
    'tab_switch_detection',
    'watermark_show_exam_code',
    'watermark_opacity',
    'violation_action',
    'camera_persistence_seconds',
    'shuffle_questions',
    'shuffle_options',
    'allow_reentry',
    'branch',
    'passout_year',
    'course',
  ];

  for (let retryPass = 0; retryPass < 5 && updErr && isDbColumnMissingError(updErr); retryPass++) {
    const offendingCol = extractMissingDbColumn(updErr);
    if (offendingCol && workingUpdates[offendingCol] !== undefined) {
      delete workingUpdates[offendingCol];
    } else {
      for (const col of optionalEcCols) {
        delete workingUpdates[col];
      }
    }
    const retry = await supabase
      .from('exam_codes')
      .update(workingUpdates)
      .eq('id', existing.id)
      .select('*')
      .maybeSingle();
    updated = retry.data;
    updErr = retry.error;
  }

  if (body.show_answers_in_review !== undefined) {
    try {
      await supabase.from('platform_settings').upsert({
        setting_key: `exam_review_flags_${String(existing.exam_code).toUpperCase()}`,
        setting_value: { show_answers_in_review: Boolean(body.show_answers_in_review) },
        updated_at: new Date().toISOString(),
      }, { onConflict: 'setting_key' });
    } catch { }
  }

  if (updErr) {
    console.error('[updateExamCodeSettings] DB update error:', formatDbError(updErr));
    const { formatUserDbError } = await import('../utils/questionNormalize');
    res.status(isDbValueTooLongError(updErr) ? 400 : 500).json({
      success: false,
      error: formatUserDbError(updErr, 'Could not save exam settings. Check the entered values and try again.'),
    });
    return;
  }

  const examMirror: Record<string, any> = { updated_at: new Date().toISOString() };
  for (const k of ['duration_minutes', 'passing_percentage', 'proctoring_enabled', 'negative_marking', 'results_published', 'is_active', 'is_launched', 'max_violations', 'fullscreen_lock', 'tab_switch_detection']) {
    if (ecUpdates[k] !== undefined) examMirror[k] = ecUpdates[k];
  }
  if (ecUpdates.exam_name !== undefined) examMirror.title = ecUpdates.exam_name;
  let mirrorPayload = { ...examMirror };
  let { error: mirrorErr } = await supabase.from('exams').update(mirrorPayload).eq('exam_code', existing.exam_code);
  for (let retryPass = 0; retryPass < 4 && mirrorErr && isDbColumnMissingError(mirrorErr); retryPass++) {
    const missingMirrorCol = extractMissingDbColumn(mirrorErr);
    if (missingMirrorCol && mirrorPayload[missingMirrorCol] !== undefined) {
      delete mirrorPayload[missingMirrorCol];
    } else {
      delete mirrorPayload.fullscreen_lock;
      delete mirrorPayload.tab_switch_detection;
    }
    const r2 = await supabase.from('exams').update(mirrorPayload).eq('exam_code', existing.exam_code);
    mirrorErr = r2.error;
  }

  if (req.admin) {
    recordAuditLog(
      req.admin,
      examHasStarted ? 'UPDATE_LIVE_EXAM_SAFE_SETTINGS' : 'UPDATE_PRE_START_EXAM_SETTINGS',
      'exam_codes',
      String(existing.exam_code || existing.id),
      {
        exam_started: examHasStarted,
        updated_fields: Object.keys(ecUpdates).filter((k) => k !== 'updated_at'),
      },
      req
    ).catch(() => {});
  }

  invalidateExamCaches(existing.exam_code);
  res.json({ success: true, exam: updated, exam_code: existing.exam_code, exam_started: examHasStarted });
}

/**
 * GET /api/admin/exam-codes/:code/submissions
 * Lists candidate subjective (Essay + Coding) responses and evaluation grades/remarks for manual grading.
 */
export async function getExamSubmissionsForEvaluation(req: Request, res: Response): Promise<void> {
  const rawCode = String(req.params.code || '').trim().toUpperCase();
  if (!rawCode) {
    res.status(400).json({ success: false, error: 'Exam code is required' });
    return;
  }

  const callerRole = req.admin?.role;
  const callerSections: string[] = Array.isArray((req.admin as any)?.section_ids)
    ? (req.admin as any).section_ids.map((s: any) => String(s).toUpperCase().trim())
    : [];

  const { data: questions, error: qErr } = await supabase
    .from('questions_ec')
    .select('id, question, question_text, question_type, section, marks, tags, explanation')
    .eq('exam_code', rawCode)
    .order('display_order', { ascending: true });

  if (qErr) {
    res.status(500).json({ success: false, error: qErr.message });
    return;
  }

  const subjectiveQuestions = (questions || [])
    .filter((q: any) => {
      const qt = String(q.question_type || '').toLowerCase();
      const qTags: string[] = Array.isArray(q.tags) ? q.tags.map(String) : [];
      return qt === 'essay' || qt === 'writing' || qt === 'subjective' || qt === 'coding' || qt === 'code' || qTags.includes('type:essay');
    })
    .map((q: any) => {
      const qTags: string[] = Array.isArray(q.tags) ? q.tags.map(String) : [];
      const qt = String(q.question_type || '').toLowerCase();
      const isEssay = qt === 'essay' || qt === 'writing' || qt === 'subjective' || qTags.includes('type:essay');
      const wlTag = qTags.find((t) => t.startsWith('word_limit:'));
      const wlParts = wlTag ? wlTag.split(':') : [];
      return {
        id: String(q.id),
        prompt: String(q.question_text || q.question || ''),
        section: String(q.section || 'General'),
        type: isEssay ? 'essay' : 'coding',
        max_marks: isEssay ? 0 : Number(q.marks || 10),
        marks_display: isEssay ? 'NA' : String(Number(q.marks || 10)),
        word_limit_min: q.word_limit_min || Number(wlParts[1]) || (isEssay ? 150 : undefined),
        word_limit_max: q.word_limit_max || Number(wlParts[2]) || (isEssay ? 200 : undefined),
        rubric_hint: q.explanation || '',
      };
    });

  const { data: attempts, error: aErr } = await supabase
    .from('exam_code_attempts')
    .select('*')
    .eq('exam_code', rawCode)
    .order('submitted_at', { ascending: false });

  if (aErr) {
    res.status(500).json({ success: false, error: aErr.message });
    return;
  }

  const scopedAttempts = callerRole === 'faculty' && callerSections.length > 0
    ? (attempts || []).filter((a: any) => {
        const aSec = String(a.section || '').toUpperCase().trim();
        return callerSections.some((cs) => cs === aSec || aSec.endsWith(`-${cs}`) || cs.endsWith(`-${aSec}`));
      })
    : (attempts || []);

  const submissions = scopedAttempts.map((a: any) => {
    const codeAnswers = (a.code_answers && typeof a.code_answers === 'object' ? a.code_answers : {}) as Record<string, string>;
    const partialAnswers = (a.partial_answers && typeof a.partial_answers === 'object' ? a.partial_answers : {}) as Record<string, string>;
    const topicBreakdown = (a.topic_breakdown && typeof a.topic_breakdown === 'object' ? a.topic_breakdown : {}) as Record<string, any>;
    const fallbackEval = topicBreakdown.__manual_evaluation || {};
    const essayAiMeta = a.ai_evaluation_meta || topicBreakdown.__essay_ai || null;
    const subjectiveGrades = a.subjective_grades || fallbackEval.grades || {};

    const responses = subjectiveQuestions.map((sq) => {
      const rawResp = String(codeAnswers[sq.id] ?? partialAnswers[sq.id] ?? '');
      const wordCount = rawResp.trim() ? rawResp.trim().split(/\s+/).filter(Boolean).length : 0;
      const curGrade = subjectiveGrades[sq.id] || null;
      const aiForQ = essayAiMeta?.per_question?.[sq.id] || (sq.type === 'essay' ? essayAiMeta : null);
      return {
        question_id: sq.id,
        section: sq.section,
        type: sq.type,
        prompt: sq.prompt,
        max_marks: sq.max_marks,
        marks_display: sq.marks_display,
        word_limit_min: sq.word_limit_min,
        word_limit_max: sq.word_limit_max,
        rubric_hint: sq.rubric_hint,
        response_text: rawResp,
        word_count: wordCount,
        awarded_marks: curGrade?.marks !== undefined ? Number(curGrade.marks) : null,
        rating: curGrade?.rating || a.essay_rating || aiForQ?.rating || null,
        rubric_reasons: curGrade?.rubric_reasons || a.essay_rubric_reasons || aiForQ?.rubricReasons || aiForQ?.rubric_reasons || null,
        eval_status: a.essay_eval_status || essayAiMeta?.status || (sq.type === 'essay' ? 'pending' : null),
        remarks: curGrade?.remarks || '',
      };
    });

    return {
      attempt_id: a.id,
      hall_ticket: a.hall_ticket_no || a.hall_ticket || '',
      student_name: a.student_name || a.hall_ticket_no || 'Candidate',
      section: a.section || 'A',
      status: a.status,
      auto_score: Number(a.score ?? 0),
      manual_score: Number(a.manual_score ?? fallbackEval.manual_score ?? 0),
      score_override: a.score_override !== undefined && a.score_override !== null ? Number(a.score_override) : null,
      max_score: Number(a.max_score ?? 0),
      essay_rating: a.essay_rating || essayAiMeta?.rating || null,
      essay_eval_status: a.essay_eval_status || essayAiMeta?.status || null,
      essay_rubric_reasons: a.essay_rubric_reasons || essayAiMeta?.rubric_reasons || null,
      evaluation_remarks: a.evaluation_remarks ?? fallbackEval.remarks ?? '',
      evaluated_by: a.evaluated_by ?? fallbackEval.evaluated_by ?? null,
      evaluated_at: a.evaluated_at ?? fallbackEval.evaluated_at ?? null,
      responses,
    };
  });

  res.json({
    success: true,
    exam_code: rawCode,
    subjective_questions: subjectiveQuestions,
    submissions,
  });
}

/**
 * POST /api/admin/attempts/:id/evaluate
 * Saves manual marks (Coding) & 5-level Essay rating overrides (Poor..Excellent, Marks NA) with full audit log.
 */
export async function evaluateSubjectiveAttempt(req: Request, res: Response): Promise<void> {
  const attemptId = String(req.params.id || '').trim();
  const { grades = {}, remarks = '', essay_rating, essay_rubric_reasons } = req.body || {};

  if (!attemptId) {
    res.status(400).json({ success: false, error: 'Attempt ID is required' });
    return;
  }

  const { data: attempt, error: findErr } = await supabase
    .from('exam_code_attempts')
    .select('*')
    .eq('id', attemptId)
    .maybeSingle();

  if (findErr || !attempt) {
    res.status(404).json({ success: false, error: 'Attempt not found' });
    return;
  }

  const effectiveCode = String(attempt.exam_code || '').toUpperCase();
  const { data: qRows } = await supabase
    .from('questions_ec')
    .select('id, marks, question_type, tags')
    .eq('exam_code', effectiveCode);

  const maxMarksByQid = new Map<string, { marks: number; isEssay: boolean }>();
  for (const q of qRows || []) {
    const t = String(q.question_type || '').toLowerCase();
    const isEssay = t === 'essay' || t === 'writing' || t === 'subjective';
    maxMarksByQid.set(String(q.id), { marks: isEssay ? 0 : Number(q.marks || 10), isEssay });
  }

  const normalizedGrades: Record<string, { marks: number; remarks: string; rating?: string; rubric_reasons?: any }> = {};
  let manualScoreTotal = 0;
  let resolvedEssayRating: string | null = essay_rating ? normalizeEssayRating(essay_rating) : null;

  if (grades && typeof grades === 'object') {
    for (const [qid, entry] of Object.entries(grades as Record<string, any>)) {
      const meta = maxMarksByQid.get(qid);
      const isEssayQ = meta?.isEssay ?? false;
      const cap = meta?.marks ?? 100;
      const numericMarks = isEssayQ ? 0 : Math.max(0, Math.min(cap, Number(entry?.marks ?? 0) || 0));
      const itemRating = entry?.rating ? normalizeEssayRating(entry.rating) : (isEssayQ && resolvedEssayRating ? resolvedEssayRating : undefined);
      if (isEssayQ && itemRating) resolvedEssayRating = itemRating;
      normalizedGrades[qid] = {
        marks: numericMarks,
        remarks: String(entry?.remarks || '').trim(),
        ...(itemRating ? { rating: itemRating } : {}),
        ...(entry?.rubric_reasons ? { rubric_reasons: entry.rubric_reasons } : {}),
      };
      manualScoreTotal += numericMarks;
    }
  }

  const existingTb = (attempt.topic_breakdown && typeof attempt.topic_breakdown === 'object'
    ? { ...attempt.topic_breakdown }
    : {}) as Record<string, any>;
  const prevManual = Number(attempt.manual_score ?? existingTb.__manual_evaluation?.manual_score ?? 0);
  const baseAutoScore = existingTb.__manual_evaluation?.auto_score !== undefined
    ? Number(existingTb.__manual_evaluation.auto_score)
    : Math.max(0, Number(attempt.score ?? 0) - prevManual);

  const combinedTotalScore = baseAutoScore + manualScoreTotal;
  const evaluatorName = String(req.admin?.name || (req.admin as any)?.email || req.admin?.staff_id || 'Admin');
  const evaluatedAt = new Date().toISOString();

  const overrideLogEntry = resolvedEssayRating ? {
    previous_rating: attempt.essay_rating || existingTb.__essay_ai?.rating || null,
    new_rating: resolvedEssayRating,
    overridden_by: evaluatorName,
    role: req.admin?.role || 'admin',
    remarks: String(remarks || '').trim(),
    timestamp: evaluatedAt,
  } : null;
  const existingOverrideLog = Array.isArray(attempt.essay_override_log) ? attempt.essay_override_log : [];

  existingTb.__manual_evaluation = {
    auto_score: baseAutoScore,
    manual_score: manualScoreTotal,
    grades: normalizedGrades,
    remarks: String(remarks || '').trim(),
    evaluated_by: evaluatorName,
    evaluated_at: evaluatedAt,
    ...(resolvedEssayRating ? { essay_rating: resolvedEssayRating } : {}),
  };
  if (resolvedEssayRating) {
    existingTb.__essay_ai = {
      ...(existingTb.__essay_ai || {}),
      status: 'overridden',
      rating: resolvedEssayRating,
      ...(essay_rubric_reasons ? { rubric_reasons: essay_rubric_reasons } : {}),
      overridden_by: evaluatorName,
      overridden_at: evaluatedAt,
    };
  }

  const fullUpdate: Record<string, any> = {
    score: combinedTotalScore,
    score_override: combinedTotalScore,
    override_reason: resolvedEssayRating
      ? `Essay Rating Override: ${resolvedEssayRating} (${String(remarks || 'Reviewed').slice(0, 60)})`
      : `Manual Evaluation: +${manualScoreTotal} (${String(remarks || 'Graded').slice(0, 80)})`,
    topic_breakdown: existingTb,
    subjective_grades: normalizedGrades,
    manual_score: manualScoreTotal,
    evaluation_remarks: String(remarks || '').trim(),
    evaluated_by: evaluatorName,
    evaluated_at: evaluatedAt,
    updated_at: evaluatedAt,
    ...(resolvedEssayRating ? {
      essay_eval_status: 'overridden',
      essay_rating: resolvedEssayRating,
      ...(essay_rubric_reasons ? { essay_rubric_reasons } : {}),
      ...(overrideLogEntry ? { essay_override_log: [...existingOverrideLog, overrideLogEntry] } : {}),
    } : {}),
  };

  let compatPayload: Record<string, any> = { ...fullUpdate };
  let { error: updErr } = await supabase
    .from('exam_code_attempts')
    .update(compatPayload)
    .eq('id', attemptId);

  for (let retryPass = 0; retryPass < 5 && updErr && isDbColumnMissingError(updErr); retryPass++) {
    const offendingCol = extractMissingDbColumn(updErr);
    if (offendingCol && compatPayload[offendingCol] !== undefined) {
      delete compatPayload[offendingCol];
    } else {
      const {
        subjective_grades: _sg,
        manual_score: _ms,
        evaluation_remarks: _er,
        evaluated_by: _eb,
        evaluated_at: _ea,
        essay_eval_status: _es,
        essay_rating: _erating,
        essay_rubric_reasons: _err,
        essay_override_log: _eol,
        essay_feedback: _ef,
        ...rest
      } = compatPayload;
      compatPayload = rest;
    }
    const retry = await supabase
      .from('exam_code_attempts')
      .update(compatPayload)
      .eq('id', attemptId);
    updErr = retry.error;
  }

  if (updErr) {
    res.status(500).json({ success: false, error: updErr.message });
    return;
  }

  if (req.admin) {
    recordAuditLog(
      req.admin,
      resolvedEssayRating ? 'ESSAY_RATING_OVERRIDE' : 'EVALUATE_SUBJECTIVE_ATTEMPT',
      'exam_code_attempts',
      attemptId,
      {
        manual_score: manualScoreTotal,
        combined_score: combinedTotalScore,
        essay_rating: resolvedEssayRating,
        evaluated_by: evaluatorName,
      },
      req
    ).catch(() => {});
  }

  res.json({
    success: true,
    attempt_id: attemptId,
    auto_score: baseAutoScore,
    manual_score: manualScoreTotal,
    total_score: combinedTotalScore,
    essay_rating: resolvedEssayRating,
    essay_marks: 'NA',
    valid_ratings: ESSAY_RATING_LEVELS,
    grades: normalizedGrades,
    evaluation_remarks: String(remarks || '').trim(),
    evaluated_by: evaluatorName,
    evaluated_at: evaluatedAt,
  });
}

/**
 * POST /api/admin/attempts/:id/ai-retry-essay
 * Re-runs server-side AI evaluation for Pending / Failed essay attempts.
 */
export async function retryAttemptEssayAiEvaluation(req: Request, res: Response): Promise<void> {
  const attemptId = String(req.params.id || '').trim();
  const { data: attempt } = await supabase
    .from('exam_code_attempts')
    .select('*')
    .eq('id', attemptId)
    .maybeSingle();

  if (!attempt) {
    res.status(404).json({ success: false, error: 'Attempt not found' });
    return;
  }

  const effectiveCode = String(attempt.exam_code || '').toUpperCase();
  const { data: qRows } = await supabase
    .from('questions_ec')
    .select('id, question, question_text, question_type, explanation, word_limit_min, word_limit_max')
    .eq('exam_code', effectiveCode);

  const essayQs = (qRows || []).filter((q: any) => {
    const t = String(q.question_type || '').toLowerCase();
    return t === 'essay' || t === 'writing' || t === 'subjective';
  });

  if (essayQs.length === 0) {
    res.status(400).json({ success: false, error: 'No essay question in this exam' });
    return;
  }

  const codeAnswers = (attempt.code_answers && typeof attempt.code_answers === 'object' ? attempt.code_answers : {}) as Record<string, string>;
  const answersMap = (attempt.answers && typeof attempt.answers === 'object' ? attempt.answers : {}) as Record<string, string>;
  const partialAnswers = (attempt.partial_answers && typeof attempt.partial_answers === 'object' ? attempt.partial_answers : {}) as Record<string, string>;
  const perQuestion: Record<string, any> = {};

  for (const eq of essayQs) {
    const rawResp = String(codeAnswers[eq.id] ?? answersMap[eq.id] ?? partialAnswers[eq.id] ?? '');
    const wc = rawResp.trim() ? rawResp.trim().split(/\s+/).filter(Boolean).length : 0;
    perQuestion[String(eq.id)] = await runAiEvaluationHook({
      attemptId,
      examCode: effectiveCode,
      questionId: String(eq.id),
      prompt: String(eq.question_text || eq.question || ''),
      responseText: rawResp,
      wordCount: wc,
      maxMarks: 0,
      wordLimitMin: eq.word_limit_min ?? 150,
      wordLimitMax: eq.word_limit_max ?? 200,
      rubricHint: eq.explanation || undefined,
    });
  }

  const primary = Object.values(perQuestion)[0] as AiEssayEvaluationOutput;
  const existingTb = (attempt.topic_breakdown && typeof attempt.topic_breakdown === 'object' ? { ...attempt.topic_breakdown } : {}) as Record<string, any>;
  const summary = {
    status: primary.status,
    rating: primary.rating,
    rubric_reasons: primary.rubricReasons,
    marks_display: 'NA',
    provider: primary.provider,
    feedback: primary.feedback,
    per_question: perQuestion,
    evaluated_at: new Date().toISOString(),
  };
  existingTb.__essay_ai = summary;

  const { error: uErr } = await supabase
    .from('exam_code_attempts')
    .update({
      topic_breakdown: existingTb,
      essay_eval_status: primary.status,
      essay_rating: primary.rating === 'Pending evaluation' ? null : primary.rating,
      essay_rubric_reasons: primary.rubricReasons,
      ai_evaluation_meta: summary,
      essay_retry_count: Number(attempt.essay_retry_count || 0) + 1,
    })
    .eq('id', attemptId);

  if (uErr && (String(uErr.code || '') === '42703' || String(uErr.code || '') === 'PGRST204')) {
    await supabase.from('exam_code_attempts').update({ topic_breakdown: existingTb }).eq('id', attemptId);
  }

  res.json({ success: true, evaluation: primary, summary });
}

/**
 * POST /api/admin/attempts/:id/ai-evaluate-preview
 * Executes pluggable AiEssayEvaluatorFn hook for candidate essay responses.
 */
export async function aiEvaluateAttemptPreview(req: Request, res: Response): Promise<void> {
  const attemptId = String(req.params.id || '').trim();
  const { questionId } = req.body || {};

  const { data: attempt } = await supabase
    .from('exam_code_attempts')
    .select('*')
    .eq('id', attemptId)
    .maybeSingle();

  if (!attempt) {
    res.status(404).json({ success: false, error: 'Attempt not found' });
    return;
  }

  const effectiveCode = String(attempt.exam_code || '').toUpperCase();
  const { data: qRows } = await supabase
    .from('questions_ec')
    .select('id, question, question_text, marks, explanation, tags')
    .eq('exam_code', effectiveCode);

  const qRow = (qRows || []).find((q: any) => String(q.id) === String(questionId));
  if (!qRow) {
    res.status(404).json({ success: false, error: 'Question not found in exam' });
    return;
  }

  const codeAnswers = (attempt.code_answers && typeof attempt.code_answers === 'object' ? attempt.code_answers : {}) as Record<string, string>;
  const answersMap = (attempt.answers && typeof attempt.answers === 'object' ? attempt.answers : {}) as Record<string, string>;
  const partialAnswers = (attempt.partial_answers && typeof attempt.partial_answers === 'object' ? attempt.partial_answers : {}) as Record<string, string>;
  const responseText = String(codeAnswers[qRow.id] ?? answersMap[qRow.id] ?? partialAnswers[qRow.id] ?? '');
  const wordCount = responseText.trim() ? responseText.trim().split(/\s+/).filter(Boolean).length : 0;
  const qTags: string[] = Array.isArray(qRow.tags) ? qRow.tags.map(String) : [];
  const wlTag = qTags.find((t) => t.startsWith('word_limit:'));
  const wlParts = wlTag ? wlTag.split(':') : [];

  const aiResult: AiEssayEvaluationOutput = await runAiEvaluationHook({
    attemptId,
    examCode: effectiveCode,
    questionId: String(qRow.id),
    prompt: String(qRow.question_text || qRow.question || ''),
    responseText,
    wordCount,
    maxMarks: Number(qRow.marks || 10),
    wordLimitMin: wlParts[1] ? Number(wlParts[1]) : 150,
    wordLimitMax: wlParts[2] ? Number(wlParts[2]) : 200,
    rubricHint: qRow.explanation || undefined,
  });

  res.json({ success: true, evaluation: aiResult });
}


