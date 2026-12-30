import { Router } from 'express';
import { deleteExam } from '../controllers/adminController';
import {
  exportExamCodePaperXlsx,
  saveExamCodeToPaperLibrary,
} from '../controllers/examPaperExportController';
import multer from 'multer';
import { adminAuth, requireRole, requireCollegeScope, requireFacultyPermission } from '../middleware/adminAuth';
import { auditLog } from '../middleware/auditLog';
import { supabase } from '../db/supabase';
import { sanitizePostgrestValue } from '../utils/sanitizeFilter';
import { isMobileExamRequest } from '../utils/requestAuth';
import { getCollegeAccessOptions } from '../services/collegeAccessService';
import {
  listColleges,
  createCollege,
  updateCollege,
  archiveCollege,
  deleteCollege,
  bulkImportCollegesHandler,
  listExamCodes,
  createExamCode,
  toggleExamCode,
  getExamCodeQR,
  importQuestionsForExamCode,
  validateAndPreviewQuestions,
  confirmImportQuestions,
  downloadSampleQuestionsTemplate,
  deterministicShuffle,
  makeOptionId,
  generateSessionToken,
  getExamCodeReport,
  getAttemptViolations,
  reviewAttemptViolation,
  extendAttemptTime,
  forceSubmitAttempt,
  reevaluateExamCode,
  getExamCodeAnalytics,
  allocateQuestionPaper,
  lockQuestionPaper,
  replaceQuestionPaper,
  validateStudentEligibility,
  getExamByCodeCached,
  getQuestionsForExamCached,
  invalidateExamCaches,
  getAdminStudentPreview,
  updateExamCodeSettings,
  toggleExamLeaderboardPublish,
  verifyAttemptToken,
} from '../controllers/examCodeController';
import {
  checkConcurrentDeviceConflict,
  evictPriorAttemptSockets,
  touchActiveExamClient,
  releaseActiveExamClient,
  recordEphemeralCamSnapshot,
  getEphemeralCamSnapshots,
  setAttemptCameraBlocked,
  isAttemptCameraBlocked,
} from '../services/socketService';
import { extractQuestionOptions, normalizeQuestionType } from '../utils/questionNormalize';
import { buildExamSectionSummary } from '../utils/examSections';
import {
  shuffleQuestionsWithinSections,
  shuffleOptionsWithPinning,
  syncServerSectionTimers,
  stripSectionTimersForClient,
  filterQuestionsForActiveSection,
  sanitizeExamForStudentClient,
} from '../utils/sectionShuffleAndTimers';
import {
  verifyExamEntry,
  getExamCodeQuestions,
  submitExamCodeAttempt,
  logExamCodeViolation,
  getExamCodeLeaderboard,
  saveExamCodeAnswer,
  getExamCodeResumeState,
  advanceExamSection,
  saveScreenThumbnail,
  getAttemptStatus,
  startStudentAttempt,
  releaseStudentForExam,
  rejectStudentEntry,
  blockStudentEntry,
  resetStudentAttempt,
  bulkRestartExamStudents,
  getAdminMonitorSnapshot,
  getExamSubmissionsForEvaluation,
  evaluateSubjectiveAttempt,
  aiEvaluateAttemptPreview,
  retryAttemptEssayAiEvaluation,
} from '../controllers/examCodeController';
import { enrollRateLimit, answerRateLimit, enterExamRateLimit } from '../middleware/rateLimiter';
import { validateBody, verifyExamEntrySchema, saveExamCodeAnswerSchema, submitExamCodeSchema } from '../middleware/validate';


const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

// ─── PUBLIC ROUTES (no auth) ───────────────────────────────────

// Public list of colleges for dropdown
router.get('/colleges', listColleges);

// Public read-only student direct-login options for a selected college (by id or college_code)
router.get('/colleges/:codeOrId/access-options', async (req, res) => {
  try {
    const raw = String(req.params.codeOrId || '').trim();
    if (!raw) {
      return res.status(400).json({ success: false, error: 'College identifier required' });
    }
    const isNumeric = /^\d+$/.test(raw);
    let q = supabase
      .from('colleges')
      .select('id, college_name, college_code, is_active, registration_enabled');
    q = isNumeric ? q.eq('id', Number(raw)) : q.ilike('college_code', raw);
    const { data: college } = await q.maybeSingle();
    if (!college) {
      return res.status(404).json({ success: false, error: 'College not found' });
    }
    const options = await getCollegeAccessOptions(college.id);
    return res.json({
      success: true,
      college,
      options,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to load college options' });
  }
});

// Student exam entry verification (NO OTP) — rate-limited & validated
router.post('/verify-exam-entry', enterExamRateLimit, validateBody(verifyExamEntrySchema), verifyExamEntry);


// Adapters for EnterExamPage & QuizPage routes
router.get('/exam-code/:code/verify', enterExamRateLimit, (req, res) => {
  req.body = {
    examCode: req.params.code,
    hallTicket: req.query.hallTicket || req.body?.hallTicket,
    device_id: req.query.device_id || req.query.deviceId || req.headers['x-device-id'] || req.body?.device_id,
    tab_id: req.query.tab_id || req.query.tabId || req.headers['x-tab-id'] || req.body?.tab_id,
    session_token: req.query.session_token || req.query.sessionToken || req.body?.session_token,
  };
  return verifyExamEntry(req, res);
});
router.post('/exam-code/:code/verify', enterExamRateLimit, (req, res) => {
  req.body = {
    examCode: req.params.code,
    hallTicket: req.body?.hallTicket || req.query.hallTicket,
    device_id: req.body?.device_id || req.body?.deviceId || req.headers['x-device-id'] || req.query.device_id,
    tab_id: req.body?.tab_id || req.body?.tabId || req.headers['x-tab-id'] || req.query.tab_id,
    session_token: req.body?.session_token || req.body?.sessionToken || req.query.session_token,
  };
  return verifyExamEntry(req, res);
});
router.post('/exam-code/:code/validate', enterExamRateLimit, (req, res) => {
  req.body = {
    examCode: req.params.code,
    hallTicket: req.body?.hallTicket || req.query.hallTicket,
    device_id: req.body?.device_id || req.body?.deviceId || req.headers['x-device-id'] || req.query.device_id,
    tab_id: req.body?.tab_id || req.body?.tabId || req.headers['x-tab-id'] || req.query.tab_id,
    session_token: req.body?.session_token || req.body?.sessionToken || req.query.session_token,
  };
  return verifyExamEntry(req, res);
});

// Start session endpoint: returns exam + questions
const handleExamCodeStart = async (req: any, res: any) => {
  if (isMobileExamRequest(req)) {
    return res.status(403).json({
      success: false,
      code: 'MOBILE_DEVICE_BLOCKED',
      error: 'This examination cannot be opened on a mobile phone or tablet. Use a desktop or laptop computer.',
    });
  }
  const code = String(req.params.code).trim().toUpperCase();
  const hallTicket = String(req.query.hallTicket || req.body?.hallTicket || 'GUEST').trim().toUpperCase();

  try {
    const exam = await getExamByCodeCached(code);

    if (!exam) {
      return res.status(404).json({ success: false, error: 'Exam not found or unavailable', code: 'EXAM_NOT_FOUND' });
    }

    // Enforce student targeting, email verification, and preload exam questions in parallel for fast exam launch
    const safeHt = sanitizePostgrestValue(hallTicket);
    const effectiveCodePre = exam.exam_code || code;
    const [isEligible, studentQueryRes, attemptQueryRes, preloadedQuestions] = await Promise.all([
      validateStudentEligibility(exam, hallTicket),
      supabase
        .from('students')
        .select('id, name, email, is_verified')
        .or(`hall_ticket.eq.${safeHt},roll_number.eq.${safeHt}`)
        .limit(10),
      supabase
        .from('exam_code_attempts')
        .select('id, status, start_time, override_reason, session_token, section_timers, time_extended_seconds, partial_answers, answers, code_answers, violation_count, violation_timeline, last_question_index, fullscreen_exit_count')
        .eq('exam_code', effectiveCodePre)
        .eq('hall_ticket_no', hallTicket)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      getQuestionsForExamCached(effectiveCodePre),
    ]);

    if (!isEligible) {
      return res.status(404).json({ success: false, error: 'Exam not found or unavailable for your section', code: 'EXAM_NOT_FOUND' });
    }

    const studentRecord = studentQueryRes.data?.[0];

    if (studentRecord && studentRecord.is_verified === false) {
      return res.status(403).json({
        success: false,
        error: 'Your email address is not verified. Please verify your email before starting this examination.',
        code: 'EMAIL_NOT_VERIFIED',
      });
    }

    // Enforce inspector start OR individual student release (allows single-student Release from Monitor Lobby!)
    const isDemoExam = false;
    const effectiveCode = effectiveCodePre;
    const isExamStarted = Boolean(
      exam.started_at ||
      exam.is_launched
    );
    const { getExamStartedState, isStudentReleasedInMemory } = await import('../services/socketService');
    let startedState: any = getExamStartedState(code) || getExamStartedState(effectiveCode);
    const attRowPre = attemptQueryRes.data;
    const isIndividuallyReleased = Boolean(
      isStudentReleasedInMemory(code, hallTicket) ||
      isStudentReleasedInMemory(effectiveCode, hallTicket) ||
      attRowPre?.status === 'released' ||
      attRowPre?.override_reason === 'status:released' ||
      attRowPre?.status === 'in_progress'
    );
    if (!isDemoExam && !isExamStarted && !startedState && !isIndividuallyReleased) {
      return res.status(403).json({
        success: false,
        error: 'The inspector has not started this examination yet. Please wait in the waiting lobby.',
        code: 'EXAM_NOT_STARTED_BY_INSPECTOR',
        waiting_list: true,
        exam_name: exam.exam_name || exam.name || code,
        duration_minutes: exam.duration_minutes || 60,
        total_questions: exam.total_questions || 0,
      });
    }

    // Enforce candidate release / lobby status & prevent re-entering submitted attempts
    let existingAttemptStartMs: number | null = null;
    let existingAttemptId: string | null = null;
    let existingAttemptToken: string | null = null;
    let existingAttemptOverride: string | null = null;
    let existingSectionTimers: any = null;
    let existingTopicBreakdown: any = null;
    let existingExtendedSec = 0;
    if (!isDemoExam) {
      const attemptRecord = attemptQueryRes.data;

      if (attemptRecord) {
        existingAttemptId = String(attemptRecord.id);
        existingAttemptToken = attemptRecord.session_token ? String(attemptRecord.session_token) : null;
        existingAttemptOverride = attemptRecord.override_reason ? String(attemptRecord.override_reason) : null;
        existingSectionTimers = attemptRecord.section_timers || null;
        existingTopicBreakdown = (attemptRecord as any).topic_breakdown || null;
        existingExtendedSec = Math.max(0, Number(attemptRecord.time_extended_seconds || 0));
        if (['completed', 'submitted', 'auto_submitted_expired', 'auto_submitted_violation'].includes(attemptRecord.status)) {
          return res.status(409).json({
            success: false,
            error: 'You have already completed this exam. Each student can attempt only once.',
            code: 'ALREADY_ATTEMPTED',
          });
        }
        if (['terminated', 'Terminated - violation', 'terminated_cheating', 'terminated_violation', 'suspended', 'blocked', 'rejected'].includes(attemptRecord.status)) {
          return res.status(403).json({
            success: false,
            error: attemptRecord.status === 'suspended'
              ? 'Your examination attempt was suspended due to camera obstruction or disconnection. Only an administrator or inspector can restart your attempt.'
              : `Your examination attempt is ${attemptRecord.status} and cannot be resumed.`,
            code: attemptRecord.status === 'suspended' ? 'ATTEMPT_SUSPENDED' : 'ATTEMPT_BLOCKED',
          });
        }
        if (attemptRecord.status === 'waiting_verification' || attemptRecord.status === 'in_lobby') {
          if (isExamStarted || startedState) {
            // Exam is live by central dispatch: student auto-enters live exam
            const freshStartIso = new Date().toISOString();
            await supabase
              .from('exam_code_attempts')
              .update({ status: 'in_progress', override_reason: 'status:released', start_time: freshStartIso })
              .eq('id', attemptRecord.id);
            existingAttemptStartMs = Date.now();
          } else {
            return res.status(403).json({
              success: false,
              error: 'You have not been released by your administrator or inspector yet. Please wait in the waiting lobby.',
              code: 'EXAM_NOT_STARTED_BY_INSPECTOR',
              waiting_list: true,
              exam_name: exam.exam_name || exam.name || code,
              duration_minutes: exam.duration_minutes || 60,
              total_questions: exam.total_questions || 0,
            });
          }
        } else if (attemptRecord.status === 'released' || attemptRecord.override_reason === 'status:released') {
          // Released from lobby: start attempt timer cleanly if not yet started in_progress
          const relStartMs = attemptRecord.start_time ? new Date(attemptRecord.start_time).getTime() : 0;
          const durMs = (exam?.duration_minutes || exam?.duration || 60) * 60 * 1000;
          if (!relStartMs || Date.now() - relStartMs >= durMs) {
            existingAttemptStartMs = Date.now();
          } else {
            existingAttemptStartMs = relStartMs;
          }
        } else if (attemptRecord.status === 'in_progress' && attemptRecord.start_time) {
          existingAttemptStartMs = new Date(attemptRecord.start_time).getTime();
        }
      }
    }

    let questions = preloadedQuestions;
    if (!questions || questions.length === 0) {
      invalidateExamCaches(effectiveCode);
      questions = await getQuestionsForExamCached(effectiveCode);
    }

    if (!questions || questions.length === 0) {
      return res.status(400).json({
        success: false,
        code: 'NO_QUESTIONS_ASSIGNED',
        error: `Exam ${effectiveCode} has 0 questions saved. Please contact your exam administrator to add questions.`,
      });
    }

    const studentIdentifier = `${hallTicket}_${effectiveCode}`;
    const persistedOrder = existingSectionTimers?.__meta?.question_order;
    const shouldShuffleQuestions = exam?.shuffle_questions !== false && exam?.is_randomized !== false;
    const shouldShuffleOptions = exam?.shuffle_options !== false;
    const orderedQuestions = shuffleQuestionsWithinSections(
      questions,
      exam?.section_meta,
      `${studentIdentifier}_qorder`,
      Array.isArray(persistedOrder) ? persistedOrder : undefined,
      shouldShuffleQuestions,
    );

    const optionOrdersMap: Record<string, Record<string, string>> = {};
    const formattedQuestions = orderedQuestions.map((q: any) => {
      const studentSeed = `${studentIdentifier}_${q.id}`;
      const { dbType, semanticType } = normalizeQuestionType(q.question_type || q.type || 'mcq');
      const extracted = extractQuestionOptions(q, dbType);
      const origOpts = [
        { key: 'A', text: extracted.option_a },
        { key: 'B', text: extracted.option_b },
        { key: 'C', text: extracted.option_c },
        { key: 'D', text: extracted.option_d },
      ].filter((o) => o.text !== undefined && o.text !== null && String(o.text).trim().length > 0);
      const shuffledOpts = shouldShuffleOptions
        ? shuffleOptionsWithPinning(origOpts, q.pinned_options, studentSeed)
        : origOpts;
      const qOptMap: Record<string, string> = {};
      for (const o of shuffledOpts) {
        qOptMap[makeOptionId(effectiveCode, hallTicket, String(q.id), o.key)] = o.key;
      }
      optionOrdersMap[String(q.id)] = qOptMap;

      const tagsArr = Array.isArray(q.tags) ? q.tags.map(String) : [];
      const isEssayByType = dbType === 'essay' || String(q.question_type || q.type || '').toLowerCase() === 'essay' || tagsArr.includes('type:essay');
      const isCodingByType = !isEssayByType && (dbType === 'coding' || tagsArr.includes('type:coding'));
      const hasRealMcqOpts = origOpts.length >= 2 && !(origOpts[0]?.text === 'Code Submission' && origOpts[1]?.text === '-');
      const rawType = isEssayByType
        ? 'essay'
        : (isCodingByType || (Array.isArray(q.test_cases) && q.test_cases.length > 0 && !hasRealMcqOpts))
        ? 'code'
        : (semanticType === 'aptitude' || tagsArr.includes('type:aptitude'))
          ? 'aptitude'
          : 'mcq';

      const diagramTag = Array.isArray(q.tags)
        ? q.tags.find((t: any) => String(t).startsWith('diagram:'))
        : null;
      const resolvedDiagramUrl = q.diagram_url || q.image_url || (diagramTag ? String(diagramTag).slice('diagram:'.length) : null);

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
        id: q.id,
        question: q.question || q.question_text || 'Question',
        question_text: q.question || q.question_text || 'Question',
        text: q.question || q.question_text || 'Question',
        options: (rawType === 'code' || rawType === 'essay') ? [] : shuffledOpts.map((o) => o.text),
        option_ids: (rawType === 'code' || rawType === 'essay') ? [] : shuffledOpts.map((o) => makeOptionId(effectiveCode, hallTicket, String(q.id), o.key)),
        option_items: (rawType === 'code' || rawType === 'essay') ? [] : shuffledOpts.map((o) => ({
          id: makeOptionId(effectiveCode, hallTicket, String(q.id), o.key),
          text: o.text,
        })),
        option_a: (rawType === 'code' || rawType === 'essay') ? null : (shuffledOpts[0]?.text ?? null),
        option_b: (rawType === 'code' || rawType === 'essay') ? null : (shuffledOpts[1]?.text ?? null),
        option_c: (rawType === 'code' || rawType === 'essay') ? null : (shuffledOpts[2]?.text ?? null),
        option_d: (rawType === 'code' || rawType === 'essay') ? null : (shuffledOpts[3]?.text ?? null),
        question_type: rawType,
        type: rawType,
        marks: rawType === 'essay' ? 0 : (q.marks || 1),
        word_limit_min: q.word_limit_min ?? (rawType === 'essay' ? 150 : undefined),
        word_limit_max: q.word_limit_max ?? (rawType === 'essay' ? 200 : undefined),
        penalty: Number(q.penalty ?? q.negative_marks ?? 0),
        difficulty: q.difficulty || 'Medium',
        topic: q.topic || 'General',
        section: q.section || q.module_name || q.topic || 'General',
        module_name: q.module_name || null,
        diagram_url: resolvedDiagramUrl,
        image_url: resolvedDiagramUrl,
        starter_code: q.starter_code || null,
        code: q.starter_code || null,
        test_cases: candidateTestCases,
      };
    });

    const sectionSummary = buildExamSectionSummary(formattedQuestions, exam?.section_meta);
    const computedTotalMarks = formattedQuestions.reduce((sum: number, q: any) => sum + (q.type === 'essay' ? 0 : (Number(q.marks) || 1)), 0);

    const nowMs = Date.now();
    const durationMinutes = exam?.duration_minutes || exam?.duration || 60;
    const baseDurationSec = startedState?.duration_seconds || (durationMinutes * 60);
    const { getAuthoritativeExamClock, syncExamClockFromDb } = await import('../services/socketService');
    syncExamClockFromDb(effectiveCode, exam);

    // Never use scheduled window opening `exam.start_time` as the candidate's live attempt timer start.
    // Prefer live inspector dispatch time, recent exam.started_at, or active attempt start_time.
    let officialStartTime = nowMs;
    const examStartedAtMs = exam?.started_at ? new Date(exam.started_at).getTime() : 0;
    const totalWindowMs = (baseDurationSec + existingExtendedSec) * 1000;

    if (startedState?.server_start_time && (nowMs - startedState.server_start_time) < totalWindowMs) {
      officialStartTime = startedState.server_start_time;
    } else if (examStartedAtMs > 0 && (nowMs - examStartedAtMs) >= 0 && (nowMs - examStartedAtMs) < totalWindowMs) {
      officialStartTime = examStartedAtMs;
    } else if (existingAttemptStartMs && (nowMs - existingAttemptStartMs) >= 0 && (nowMs - existingAttemptStartMs) < totalWindowMs) {
      officialStartTime = existingAttemptStartMs;
    }

    const startClock = getAuthoritativeExamClock(effectiveCode, baseDurationSec, officialStartTime, existingExtendedSec);
    const syncedSectionTimers = syncServerSectionTimers(
      existingSectionTimers,
      formattedQuestions,
      sectionSummary,
      baseDurationSec,
      nowMs,
      undefined,
      {
        isPaused: startClock.paused,
        pausedAtMs: startClock.paused_at_ms,
        accumulatedPausedMs: startClock.accumulated_paused_ms,
        maxTotalRemainingSeconds: startClock.remaining_seconds,
        examEndMs: startClock.adjusted_end_time_ms,
        initialSectionStartMs: officialStartTime,
      }
    );
    syncedSectionTimers.__meta = {
      ...(existingSectionTimers?.__meta && typeof existingSectionTimers.__meta === 'object' ? existingSectionTimers.__meta : {}),
      question_order: formattedQuestions.map((fq: any) => String(fq.id)),
      option_orders: optionOrdersMap,
    };

    const timeLeftSeconds = Math.max(1, startClock.remaining_seconds);
    const endTimeIso = new Date(startClock.adjusted_end_time_ms || (officialStartTime + totalWindowMs)).toISOString();

    // Record active attempt in exam_code_attempts & enforce strict single-device execution
    const providedToken = String(req.query.session_token || req.body?.session_token || '').trim();
    const deviceId = String(req.query.device_id || req.query.deviceId || req.body?.device_id || req.headers['x-device-id'] || '').trim() || undefined;
    const tabId = String(req.query.tab_id || req.query.tabId || req.body?.tab_id || req.headers['x-tab-id'] || '').trim() || undefined;

    if (!isDemoExam && hallTicket !== 'GUEST' && existingAttemptId) {
      const deviceConflict = checkConcurrentDeviceConflict({
        examCode: effectiveCode,
        hallTicket,
        deviceId,
        tabId,
        sessionToken: providedToken || undefined,
      });
      if (deviceConflict.conflict) {
        return res.status(409).json({
          success: false,
          code: deviceConflict.code || 'CONCURRENT_DEVICE_ACTIVE',
          error: deviceConflict.message,
        });
      }
    }

    const isAlreadyEnteredQuiz = existingAttemptOverride === 'status:quiz_entered';
    const isSameSessionContinuing = Boolean(providedToken && existingAttemptToken && providedToken === existingAttemptToken);
    const shouldRotateToken = Boolean(isAlreadyEnteredQuiz && existingAttemptToken && !isSameSessionContinuing);

    const freshSessionToken = (!isDemoExam && hallTicket !== 'GUEST')
      ? (shouldRotateToken ? generateSessionToken() : (existingAttemptToken || generateSessionToken()))
      : undefined;
    let activeAttemptId: string | null = existingAttemptId;
    try {
      if (existingAttemptId) {
        const { error: updAttErr } = await supabase
          .from('exam_code_attempts')
          .update({
            status: 'in_progress',
            override_reason: 'status:quiz_entered',
            start_time: new Date(officialStartTime).toISOString(),
            section_timers: syncedSectionTimers,
            option_orders: optionOrdersMap,
            ...(freshSessionToken ? { session_token: freshSessionToken, last_resumed_at: new Date().toISOString() } : {}),
          })
          .eq('id', existingAttemptId);
        if (updAttErr) {
          const prevTb =
            existingTopicBreakdown && typeof existingTopicBreakdown === 'object'
              ? existingTopicBreakdown
              : {};
          await supabase
            .from('exam_code_attempts')
            .update({
              status: 'in_progress',
              override_reason: 'status:quiz_entered',
              start_time: new Date(officialStartTime).toISOString(),
              topic_breakdown: { ...prevTb, __section_timers: syncedSectionTimers },
              ...(freshSessionToken ? { session_token: freshSessionToken, last_resumed_at: new Date().toISOString() } : {}),
            })
            .eq('id', existingAttemptId);
        }
      } else {
        const { data: upserted, error: upsErr } = await supabase
          .from('exam_code_attempts')
          .upsert({
            hall_ticket_no: hallTicket,
            exam_code: effectiveCode,
            student_name: (studentRecord as any)?.name || hallTicket,
            status: 'in_progress',
            override_reason: 'status:quiz_entered',
            start_time: new Date(officialStartTime).toISOString(),
            section_timers: syncedSectionTimers,
            option_orders: optionOrdersMap,
            ...(freshSessionToken ? { session_token: freshSessionToken } : {}),
          }, { onConflict: 'hall_ticket_no,exam_code' })
          .select('id')
          .maybeSingle();
        if (upsErr) {
          const retryUps = await supabase
            .from('exam_code_attempts')
            .upsert({
              hall_ticket_no: hallTicket,
              exam_code: effectiveCode,
              student_name: (studentRecord as any)?.name || hallTicket,
              status: 'in_progress',
              override_reason: 'status:quiz_entered',
              start_time: new Date(officialStartTime).toISOString(),
              topic_breakdown: { __section_timers: syncedSectionTimers },
              ...(freshSessionToken ? { session_token: freshSessionToken } : {}),
            }, { onConflict: 'hall_ticket_no,exam_code' })
            .select('id')
            .maybeSingle();
          if (retryUps.data?.id) activeAttemptId = String(retryUps.data.id);
        } else if (upserted?.id) {
          activeAttemptId = String(upserted.id);
        }
      }
    } catch (attemptSyncErr: any) {
      console.error('[ExamStart] Failed to persist active attempt session state:', attemptSyncErr?.message || attemptSyncErr);
      return res.status(500).json({
        success: false,
        error: 'Database error recording active exam session. Please retry.',
      });
    }

    if (!isDemoExam && hallTicket !== 'GUEST') {
      if (shouldRotateToken) {
        evictPriorAttemptSockets({
          examCode: effectiveCode,
          hallTicket,
          attemptId: activeAttemptId || undefined,
          sessionToken: freshSessionToken,
          deviceId,
          tabId,
        });
      } else {
        touchActiveExamClient({
          examCode: effectiveCode,
          hallTicket,
          attemptId: activeAttemptId || undefined,
          deviceId,
          tabId,
          sessionToken: freshSessionToken,
        });
      }
    }

    const activeFormattedQuestions = filterQuestionsForActiveSection(formattedQuestions, syncedSectionTimers.active_section);
    const safeExamMeta = sanitizeExamForStudentClient(exam);
    const resolvedProctorCfg = (await import('../utils/proctoringConfig')).resolveExamProctoringConfig(exam);
    const attemptViolationCap = Math.max(
      resolvedProctorCfg.max_violation_points,
      Number(syncedSectionTimers?.__meta?.attempt_max_violations || 0)
    );
    const startAtt = attemptQueryRes.data as any;
    const isWarnNoFace = resolvedProctorCfg.no_face_points === 0;
    const warnPerViol = resolvedProctorCfg.look_away_warnings_per_violation || 3;
    const rawStartTimeline = Array.isArray(startAtt?.violation_timeline) ? startAtt.violation_timeline : [];
    const totalStartWarnings = rawStartTimeline.filter((it: any) => {
      const t = String(it?.type || '');
      return !it?.in_grace_period && (t === 'looking_away' || (t === 'no_face' && isWarnNoFace));
    }).length;
    const startCamBlocked = resolvedProctorCfg.proctoring_enabled && startAtt
      ? isAttemptCameraBlocked(effectiveCode, { attemptId: activeAttemptId || undefined, hallTicket }, startAtt).blocked
      : false;

    return res.json({
      success: true,
      server_shuffled: shouldShuffleQuestions || shouldShuffleOptions,
      questions_shuffled: shouldShuffleQuestions,
      options_shuffled: shouldShuffleOptions,
      server_time: startClock.server_now_ms,
      time_left_seconds: timeLeftSeconds,
      remaining_seconds: startClock.remaining_seconds,
      adjusted_end_time_ms: startClock.adjusted_end_time_ms,
      paused: startClock.paused,
      stopped: startClock.stopped,
      server_clock: startClock,
      time_extended_seconds: existingExtendedSec,
      section_timers: stripSectionTimersForClient(syncedSectionTimers),
      active_section: syncedSectionTimers.active_section,
      attempt_id: activeAttemptId,
      session_token: freshSessionToken,
      sessionId: `sess_${effectiveCode}_${hallTicket}_${nowMs}`,
      resume_state: {
        partial_answers: startAtt?.partial_answers || startAtt?.answers || {},
        code_answers: startAtt?.code_answers || {},
        last_question_index: Number(startAtt?.last_question_index ?? 0),
        violation_count: Number(startAtt?.violation_count || 0),
        warning_count: totalStartWarnings,
        warnings_in_cycle: totalStartWarnings % warnPerViol,
        look_away_warnings_per_violation: warnPerViol,
        camera_blocked: startCamBlocked,
        fullscreen_exits: Number(startAtt?.fullscreen_exit_count || 0),
      },
      exam: {
        ...safeExamMeta,
        exam_code: effectiveCode,
        exam_name: exam?.exam_name || exam?.name || effectiveCode,
        subject: exam?.subject || 'Assessment',
        branch: exam?.branch || 'All Branches',
        section_id: exam?.section_id || (Array.isArray(exam?.section_ids) ? exam.section_ids[0] : 'A') || 'All',
        section_ids: Array.isArray(exam?.section_ids) ? exam.section_ids : [],
        college_code: exam?.college_code || exam?.college?.college_code || '',
        college_name: exam?.college_name || exam?.college?.college_name || '',
        total_marks: Number(exam?.total_marks) > 0 ? Number(exam?.total_marks) : computedTotalMarks,
        duration_minutes: durationMinutes,
        duration_seconds: startClock.duration_seconds,
        time_left_seconds: timeLeftSeconds,
        total_questions: formattedQuestions.length,
        server_start_time: officialStartTime,
        started_at: new Date(officialStartTime).toISOString(),
        end_time: endTimeIso,
        max_violations: attemptViolationCap,
        proctoring_config: {
          ...resolvedProctorCfg,
          max_violation_points: attemptViolationCap,
        },
        watermark_opacity: Number(exam?.watermark_opacity) > 0 ? Number(exam.watermark_opacity) : 0.08,
        violation_action: exam?.violation_action || 'terminate',
        camera_persistence_seconds: Number(exam?.camera_persistence_seconds) > 0 ? Number(exam.camera_persistence_seconds) : 4,
        instructions: exam?.instructions || '',
        section_meta: Array.isArray(exam?.section_meta)
          ? exam.section_meta.filter((m: any) => m && m.type !== '__proctoring_config' && m.name !== '__proctoring_config')
          : [],
        section_summary: sectionSummary,
      },
      questions: activeFormattedQuestions,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: 'Failed to start session' });
  }
};
router.get('/exam-code/:code/start', enterExamRateLimit, handleExamCodeStart);
router.post('/exam-code/:code/start', enterExamRateLimit, handleExamCodeStart);

// Get questions for a quiz session
router.get('/exam-code/:code/questions', getExamCodeQuestions);

// Per-question autosave (1b)
router.post('/exam-code/:code/save-answer', answerRateLimit, validateBody(saveExamCodeAnswerSchema), saveExamCodeAnswer);
router.post('/exam-code/:code/answer', answerRateLimit, saveExamCodeAnswer);

// Resume state after refresh/crash (1b)
router.get('/exam-code/:code/resume-state', getExamCodeResumeState);
router.get('/exam-code/:code/resume', getExamCodeResumeState);

// Server-authoritative section advance/lock (Phase 2)
router.post('/exam-code/:code/section-advance', answerRateLimit, advanceExamSection);

// Submit answers
router.post('/exam-code/:code/submit', submitExamCodeAttempt);

// Log violation
router.post('/exam-code/:code/violation', logExamCodeViolation);
router.post('/proctor/violation', logExamCodeViolation);
router.post('/proctor/log', logExamCodeViolation);
router.post('/exam-code/:code/screen-thumbnail', saveScreenThumbnail);

// Public leaderboard per exam code
router.get('/exam-code/:code/leaderboard', getExamCodeLeaderboard);

// Waiting Hall & Attempt lifecycle (Priority 2)
router.get('/exam-code/:code/attempt-status', getAttemptStatus);
router.post('/exam-code/:code/start-attempt', enterExamRateLimit, startStudentAttempt);

// Admin & Inspector Waiting Hall controls (Priority 2)
router.post('/admin/exam-codes/:code/release-student', adminAuth, requireRole('super_admin', 'inspector'), auditLog('RELEASE_STUDENT', 'exam_code_attempts'), releaseStudentForExam);
router.post('/exam-code/:code/release-student', adminAuth, requireRole('super_admin', 'inspector'), auditLog('RELEASE_STUDENT', 'exam_code_attempts'), releaseStudentForExam);
router.post('/admin/exam-codes/:code/reject-student', adminAuth, requireRole('super_admin', 'inspector'), auditLog('REJECT_STUDENT_ENTRY', 'exam_code_attempts'), rejectStudentEntry);
router.post('/exam-code/:code/reject-student', adminAuth, requireRole('super_admin', 'inspector'), auditLog('REJECT_STUDENT_ENTRY', 'exam_code_attempts'), rejectStudentEntry);
router.post('/admin/exam-codes/:code/block-student', adminAuth, requireRole('super_admin', 'inspector'), auditLog('BLOCK_STUDENT_ATTEMPT', 'exam_code_attempts'), blockStudentEntry);
router.post('/exam-code/:code/block-student', adminAuth, requireRole('super_admin', 'inspector'), auditLog('BLOCK_STUDENT_ATTEMPT', 'exam_code_attempts'), blockStudentEntry);
router.post('/admin/exam-codes/:code/reset-attempt', adminAuth, requireRole('super_admin', 'inspector'), auditLog('RESET_STUDENT_ATTEMPT', 'exam_code_attempts'), resetStudentAttempt);
router.post('/exam-code/:code/reset-attempt', adminAuth, requireRole('super_admin', 'inspector'), auditLog('RESET_STUDENT_ATTEMPT', 'exam_code_attempts'), resetStudentAttempt);
router.post('/admin/exam-codes/:code/restart-student', adminAuth, requireRole('super_admin', 'inspector'), auditLog('RESTART_VIOLATED_ATTEMPT', 'exam_code_attempts'), (req, res) => { req.body = { ...(req.body || {}), preserveAnswers: true }; return resetStudentAttempt(req, res); });
router.post('/admin/exam-codes/:code/bulk-restart-students', adminAuth, requireRole('super_admin', 'admin', 'inspector'), auditLog('BULK_RESTART_ATTEMPTS', 'exam_code_attempts'), bulkRestartExamStudents);
router.post('/exam-code/:code/bulk-restart-students', adminAuth, requireRole('super_admin', 'admin', 'inspector'), auditLog('BULK_RESTART_ATTEMPTS', 'exam_code_attempts'), bulkRestartExamStudents);
router.post('/exam-code/:code/restart-student', adminAuth, requireRole('super_admin', 'inspector'), auditLog('RESTART_VIOLATED_ATTEMPT', 'exam_code_attempts'), (req, res) => { req.body = { ...(req.body || {}), preserveAnswers: true }; return resetStudentAttempt(req, res); });

// ─── ADMIN ROUTES (require adminAuth) ─────────────────────────

// Colleges management (mutations restricted to super_admin)
router.get('/admin/colleges', adminAuth, listColleges);
router.post('/admin/colleges', adminAuth, requireRole('super_admin'), auditLog('CREATE_COLLEGE', 'colleges'), createCollege);
router.patch('/admin/colleges/:id', adminAuth, requireRole('super_admin'), auditLog('UPDATE_COLLEGE', 'colleges'), updateCollege);
router.post('/admin/colleges/:id/archive', adminAuth, requireRole('super_admin'), auditLog('ARCHIVE_COLLEGE', 'colleges'), archiveCollege);
router.delete('/admin/colleges/:id', adminAuth, requireRole('super_admin'), auditLog('DELETE_COLLEGE', 'colleges'), deleteCollege);
router.post('/admin/colleges/import', adminAuth, requireRole('super_admin'), upload.single('file'), bulkImportCollegesHandler);

// Exam codes management (super_admin creates exam codes; inspector manages exam settings & toggles)
router.get('/admin/exam-codes', adminAuth, listExamCodes);
router.post('/admin/exam-codes', adminAuth, requireRole('super_admin'), auditLog('CREATE_EXAM_CODE', 'exam_codes'), createExamCode);
router.patch('/admin/exam-codes/:id/toggle', adminAuth, requireRole('super_admin', 'inspector'), auditLog('TOGGLE_EXAM_CODE', 'exam_codes'), toggleExamCode);
router.delete('/admin/exam-codes/:id', adminAuth, requireRole('super_admin', 'inspector'), auditLog('DELETE_EXAM', 'exam_codes'), deleteExam);
router.patch('/admin/exam-codes/:code/settings', adminAuth, requireRole('super_admin', 'inspector'), auditLog('UPDATE_EXAM_SETTINGS', 'exam_codes'), updateExamCodeSettings);
router.patch('/admin/exam-codes/:code/leaderboard-publish', adminAuth, requireRole('super_admin', 'admin', 'inspector'), auditLog('TOGGLE_LEADERBOARD_PUBLISH', 'exam_codes'), toggleExamLeaderboardPublish);
router.post('/admin/exam-codes/:code/leaderboard-publish', adminAuth, requireRole('super_admin', 'admin', 'inspector'), auditLog('TOGGLE_LEADERBOARD_PUBLISH', 'exam_codes'), toggleExamLeaderboardPublish);
router.get('/admin/exam-codes/:id/qr', adminAuth, requireRole('super_admin', 'admin', 'inspector', 'college_admin'), getExamCodeQR);
router.get('/admin/exam-codes/:id/report', adminAuth, requireRole('super_admin', 'admin', 'inspector', 'faculty', 'college_admin'), getExamCodeReport);
router.post('/admin/exam-codes/:id/allocate', adminAuth, requireRole('super_admin', 'inspector'), auditLog('ALLOCATE_PAPER', 'exam_codes'), allocateQuestionPaper);
router.post('/admin/exam-codes/:id/lock-paper', adminAuth, requireRole('super_admin', 'inspector'), auditLog('LOCK_PAPER', 'exam_codes'), lockQuestionPaper);
router.post('/admin/exam-codes/:id/replace-paper', adminAuth, requireRole('super_admin', 'inspector'), auditLog('REPLACE_PAPER', 'exam_codes'), replaceQuestionPaper);

// Question import for exam codes (super_admin & inspector)
router.post(
  '/admin/exam-codes/:id/import-questions',
  adminAuth,
  requireRole('super_admin', 'inspector'),
  auditLog('IMPORT_QUESTIONS', 'exam_codes'),
  upload.single('file'),
  importQuestionsForExamCode
);
router.get('/admin/questions/sample-template', downloadSampleQuestionsTemplate);
router.get('/admin/exam-codes/sample-template', downloadSampleQuestionsTemplate);

router.post(
  '/admin/questions/validate-preview',
  adminAuth,
  requireFacultyPermission('create_questions'),
  upload.single('file'),
  validateAndPreviewQuestions
);
router.post(
  '/admin/questions/confirm-import',
  adminAuth,
  requireFacultyPermission('create_questions'),
  auditLog('CONFIRM_IMPORT_QUESTIONS', 'questions'),
  confirmImportQuestions
);
router.post(
  '/admin/exam-codes/:id/validate-preview',
  adminAuth,
  requireFacultyPermission('create_questions'),
  upload.single('file'),
  validateAndPreviewQuestions
);
router.get('/admin/exam-codes/:code/student-preview', adminAuth, requireRole('super_admin', 'admin', 'inspector', 'faculty'), getAdminStudentPreview);

// Phase 2: Violation timeline & false-positive review
router.get('/admin/attempts/:id/violations', adminAuth, requireRole('super_admin', 'admin', 'inspector', 'college_admin'), getAttemptViolations);
router.patch('/admin/attempts/:id/violations/:violationId/review', adminAuth, requireRole('super_admin', 'inspector'), auditLog('REVIEW_VIOLATION', 'proctor_logs'), reviewAttemptViolation);

// Phase 3: Live Monitor, Analytics & Results Vault (strictly Admin & Inspector only)
router.get('/admin/monitor/:code/snapshot', adminAuth, requireRole('super_admin', 'admin', 'inspector'), getAdminMonitorSnapshot);
router.get('/admin/exam-codes/:code/monitor-snapshot', adminAuth, requireRole('super_admin', 'admin', 'inspector'), getAdminMonitorSnapshot);
router.post('/admin/attempts/:id/extend-time', adminAuth, requireRole('super_admin', 'inspector'), auditLog('EXTEND_ATTEMPT_TIME', 'exam_code_attempts'), extendAttemptTime);
router.post('/admin/attempts/:id/force-submit', adminAuth, requireRole('super_admin', 'inspector'), auditLog('FORCE_SUBMIT_ATTEMPT', 'exam_code_attempts'), forceSubmitAttempt);

// Allow Re-Entry: reopens a wrongly-terminated attempt (super_admin only)
// Also accessible from /api/admin/attempts/:id/allow-reentry (registered in admin.ts)
router.post('/admin/exam-codes/:id/reevaluate', adminAuth, requireRole('super_admin', 'inspector'), auditLog('REEVALUATE_EXAM_CODE', 'exam_codes'), reevaluateExamCode);
router.get('/admin/exam-codes/:id/analytics', adminAuth, requireRole('super_admin', 'admin', 'inspector', 'faculty', 'college_admin'), getExamCodeAnalytics);
router.get('/admin/exam-codes/:code/submissions', adminAuth, requireRole('super_admin', 'inspector', 'faculty'), getExamSubmissionsForEvaluation);
router.get('/admin/exam-codes/:code/export-paper', adminAuth, requireRole('super_admin', 'admin', 'inspector', 'faculty'), exportExamCodePaperXlsx);
router.post('/admin/exam-codes/:code/save-to-library', adminAuth, requireRole('super_admin', 'admin', 'inspector', 'faculty'), auditLog('SAVE_EXAM_PAPER_TO_LIBRARY', 'question_papers'), saveExamCodeToPaperLibrary);
router.post('/admin/attempts/:id/evaluate', adminAuth, requireRole('super_admin', 'inspector', 'faculty'), auditLog('EVALUATE_SUBJECTIVE_ATTEMPT', 'exam_code_attempts'), evaluateSubjectiveAttempt);
router.post('/admin/attempts/:id/ai-evaluate-preview', adminAuth, requireRole('super_admin', 'inspector', 'faculty'), aiEvaluateAttemptPreview);
router.post('/admin/attempts/:id/ai-retry-essay', adminAuth, requireRole('super_admin', 'inspector', 'faculty'), retryAttemptEssayAiEvaluation);


  // Ephemeral HTTP fallback for live camera preview (RAM-only, zero DB/disk recording)
router.post('/exam-code/:code/camera-status', async (req, res) => {
  const code = String(req.params.code || req.body?.examCode || '').toUpperCase().trim();
  const hallTicket = String(req.body?.hallTicket || req.body?.candidateId || '').toUpperCase().trim();
  const attemptId = String(req.body?.attemptId || '').trim();
  const sessionToken = req.body?.session_token ? String(req.body.session_token).trim() : undefined;
  const blocked = Boolean(req.body?.blocked);
  const reason = String(req.body?.reason || (blocked ? 'camera_blocked' : 'ok')).slice(0, 64);
  const hasLiveVideo = Boolean(req.body?.hasLiveVideo);

  if (!code || !attemptId || !sessionToken) {
    return res.status(401).json({
      success: false,
      code: 'AUTH_REQUIRED',
      error: 'Valid attemptId and session_token required',
    });
  }

  const tc = await verifyAttemptToken(attemptId, code, sessionToken, hallTicket || undefined);
  if (!tc.valid || !tc.attempt) {
    return res.status(tc.evicted ? 409 : 403).json({
      success: false,
      code: tc.evicted ? 'SESSION_EVICTED' : 'INVALID_ATTEMPT',
    });
  }

  const exam = await getExamByCodeCached(code);
  const { resolveExamProctoringConfig } = await import('../utils/proctoringConfig');
  const proctCfg = resolveExamProctoringConfig(exam);
  if (!proctCfg.proctoring_enabled) {
    return res.json({ success: true, proctoring_enabled: false, camera_blocked: false });
  }

  // Only allow unblocking when client explicitly confirms live video is active
  const nextBlocked = blocked ? true : !hasLiveVideo;
  setAttemptCameraBlocked(
    code,
    { attemptId, hallTicket: tc.attempt.hall_ticket_no || hallTicket },
    nextBlocked,
    nextBlocked ? reason : 'ok'
  );

  try {
    const curTimers =
      tc.attempt.section_timers && typeof tc.attempt.section_timers === 'object'
        ? { ...tc.attempt.section_timers }
        : {};
    const curMeta =
      curTimers.__meta && typeof curTimers.__meta === 'object'
        ? { ...curTimers.__meta }
        : {};
    curMeta.camera_blocked = nextBlocked;
    curMeta.camera_blocked_reason = nextBlocked ? reason : null;
    curTimers.__meta = curMeta;
    await supabase
      .from('exam_code_attempts')
      .update({ section_timers: curTimers })
      .eq('id', tc.attempt.id);
  } catch { /* non-blocking metadata sync */ }

  return res.json({
    success: true,
    proctoring_enabled: true,
    camera_blocked: nextBlocked,
    reason: nextBlocked ? reason : 'ok',
  });
});

// Ephemeral HTTP fallback for live camera preview (RAM-only, zero DB/disk recording)
router.post('/exam-code/:code/cam-snapshot', async (req, res) => {
  const code = String(req.params.code || req.body?.examCode || '').toUpperCase().trim();
  const hallTicket = String(req.body?.hallTicket || '').toUpperCase().trim();
  const attemptId = String(req.body?.attemptId || '').trim();
  const sessionToken = req.body?.session_token ? String(req.body.session_token).trim() : undefined;
  const deviceId = req.body?.device_id ? String(req.body.device_id).trim() : undefined;
  const tabId = req.body?.tab_id ? String(req.body.tab_id).trim() : undefined;

  if (!code || !hallTicket) {
    return res.status(400).json({ success: false, error: 'examCode and hallTicket required' });
  }

  if (!attemptId || !sessionToken) {
    return res.status(401).json({
      success: false,
      code: 'AUTH_REQUIRED',
      error: 'Valid attemptId and session_token required',
    });
  }

  const tc = await verifyAttemptToken(attemptId, code, sessionToken, hallTicket);
  if (!tc.valid) {
    return res.status(tc.evicted ? 409 : 403).json({
      success: false,
      code: tc.evicted ? 'SESSION_EVICTED' : 'INVALID_ATTEMPT',
    });
  }

  touchActiveExamClient({
    examCode: code,
    hallTicket,
    attemptId: attemptId || undefined,
    deviceId,
    tabId,
    sessionToken,
  });

  const snap = recordEphemeralCamSnapshot({
    examCode: code,
    hallTicket,
    studentName: req.body?.studentName,
    attemptId: attemptId || undefined,
    currentSection: req.body?.currentSection,
    faceStatus: req.body?.faceStatus,
    hasCamera: req.body?.hasCamera,
    dataUrl: req.body?.dataUrl,
    violationCount: req.body?.violationCount,
  });

  return res.json({
    success: true,
    stored_in_db: false,
    accepted: Boolean(snap),
    camera_blocked: isAttemptCameraBlocked(code, { attemptId, hallTicket }, tc.attempt).blocked,
  });
});

router.get(
  '/admin/exam-codes/:code/cam-snapshots',
  adminAuth,
  requireRole('super_admin', 'admin', 'inspector'),
  (req, res) => {
    const code = String(req.params.code || '').toUpperCase().trim();
    const snapshots = getEphemeralCamSnapshots(code);
    return res.json({ success: true, exam_code: code, stored_in_db: false, snapshots });
  }
);

router.post(
  '/admin/exam-codes/:code/release-device',
  adminAuth,
  requireRole('super_admin', 'admin', 'inspector'),
  auditLog('RELEASE_DEVICE_LOCK', 'exam_code_attempts'),
  (req, res) => {
    const code = String(req.params.code || '').toUpperCase().trim();
    const hallTicket = String(req.body?.hallTicket || '').toUpperCase().trim();
    if (!code || !hallTicket) {
      return res.status(400).json({ success: false, error: 'Exam code and hallTicket are required' });
    }
    releaseActiveExamClient(code, hallTicket, true);
    return res.json({
      success: true,
      message: `Device lock cleared for ${hallTicket}. Student can now switch to a new device.`,
    });
  }
);

export default router;
