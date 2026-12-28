import { supabase } from '../db/supabase';
import { resolveMasterLetterForStudentAnswer, invalidateExamCaches } from '../controllers/examCodeController';
import { resolveQuestionExpectedMasterKey } from '../utils/questionNormalize';
import { autoSubmitSession } from './sessionService';
import {
  runAiEvaluationHook,
  enqueueEssayEvaluationJob,
  type AiEssayEvaluationOutput,
} from './essayEvaluationHook';

/**
 * Find all in-progress sessions (standard exam_sessions and exam_code_attempts)
 * that have exceeded their end_time and auto-submit them.
 * Called by the cron job every 30 seconds (Phase D6 Spec).
 */
export async function autoSubmitExpiredSessions(): Promise<void> {
  const now = new Date().toISOString();

  // 1. Auto-submit expired exam_sessions (Participant / OTP flow)
  const { data: expiredSessions, error } = await supabase
    .from('exam_sessions')
    .select('id')
    .eq('status', 'in_progress')
    .lt('end_time', now);

  if (error) {
    console.error('[AutoSubmit Cron] Failed to query expired sessions:', error.message);
  } else if (expiredSessions && expiredSessions.length > 0) {
    console.log(`[AutoSubmit Cron] Found ${expiredSessions.length} expired session(s). Auto-submitting...`);
    await Promise.allSettled(
      expiredSessions.map((session) =>
        autoSubmitSession(session.id, 'timer_expired_cron').catch((err) =>
          console.error(`[AutoSubmit Cron] Failed for session ${session.id}:`, err)
        )
      )
    );
  }

  // 2. Auto-submit expired exam_code_attempts (Exam Code flow)
  await autoSubmitExpiredExamCodeAttempts(now);
}

export interface AutoSubmitResult {
  attemptId: string;
  examCode: string;
  reason: 'attempt_end_time' | 'exam_window_closed';
  score: number;
  maxScore: number;
  correctCount: number;
  wrongCount: number;
  unansweredCount: number;
}

export async function finalizeAndScoreExamCodeAttempt(
  attempt: Record<string, any>,
  opts: {
    status: string;
    reason?: string;
    now?: string;
    extraAttemptFields?: Record<string, any>;
  }
): Promise<AutoSubmitResult> {
  const now = opts.now || new Date().toISOString();
  const effectiveCode = String(attempt.exam_code || '').toUpperCase();
  const canonicalCandidate = String(attempt.hall_ticket_no || attempt.hall_ticket || attempt.id || 'GUEST').toUpperCase().trim();
  const { data: questions } = await supabase
    .from('questions_ec')
    .select('id, section, module_name, question, question_text, explanation, word_limit_min, word_limit_max, option_a, option_b, option_c, option_d, correct_answer, marks, penalty, negative_marks, topic, question_type')
    .eq('exam_code', effectiveCode);

  const mergedAnswers: Record<string, any> = {
    ...((attempt.answers && typeof attempt.answers === 'object') ? attempt.answers : {}),
    ...((attempt.partial_answers && typeof attempt.partial_answers === 'object') ? attempt.partial_answers : {}),
  };
  const attemptCodeAnswers: Record<string, any> =
    (attempt.code_answers && typeof attempt.code_answers === 'object') ? attempt.code_answers : {};

  const persistedOptionOrders: Record<string, Record<string, string>> =
    (attempt.option_orders && typeof attempt.option_orders === 'object' && Object.keys(attempt.option_orders).length > 0)
      ? attempt.option_orders
      : ((attempt.section_timers?.__meta?.option_orders && typeof attempt.section_timers.__meta.option_orders === 'object')
          ? attempt.section_timers.__meta.option_orders
          : {});

  let totalScore = 0;
  let maxScore = 0;
  let correctCount = 0;
  let wrongCount = 0;
  let unansweredCount = 0;
  const topicBreakdown: Record<string, { correct: number; wrong: number; score: number; maxScore: number }> = {};
  const sectionBreakdown: Record<string, { correct: number; wrong: number; unanswered: number; score: number; maxScore: number }> = {};

  for (const q of (questions || [])) {
    const qtLower = String(q.question_type || '').toLowerCase();
    const isEssay = qtLower === 'essay' || qtLower === 'writing' || qtLower === 'subjective' || qtLower === 'descriptive';
    const isCoding = qtLower === 'code' || qtLower === 'coding';
    const rawMarks = q.marks === null || q.marks === undefined ? 1 : Number(q.marks);
    const qMarks = Number.isFinite(rawMarks) && rawMarks >= 0 ? rawMarks : 1;
    const topic = q.topic || 'General';
    const secName = String((q as any).section || (q as any).module_name || topic || 'General').trim() || 'General';
    if (!topicBreakdown[topic]) {
      topicBreakdown[topic] = { correct: 0, wrong: 0, score: 0, maxScore: 0 };
    }
    if (!sectionBreakdown[secName]) {
      sectionBreakdown[secName] = { correct: 0, wrong: 0, unanswered: 0, score: 0, maxScore: 0 };
    }

    if (isEssay || isCoding) {
      const txtAns = String(attemptCodeAnswers[q.id] ?? mergedAnswers[q.id] ?? '').trim();
      if (!txtAns) sectionBreakdown[secName].unanswered++;
      continue;
    }

    maxScore += qMarks;
    topicBreakdown[topic].maxScore += qMarks;
    sectionBreakdown[secName].maxScore += qMarks;

    const studentAnswer = mergedAnswers[q.id];
    if (studentAnswer !== undefined && studentAnswer !== null && String(studentAnswer).trim() !== '') {
      const persistedOrder = persistedOptionOrders[String(q.id)];
      const resolvedLetter = resolveMasterLetterForStudentAnswer(
        q,
        studentAnswer,
        effectiveCode,
        canonicalCandidate,
        persistedOrder
      );
      const expected = resolveQuestionExpectedMasterKey(q);
      const penalty = Number(q.penalty ?? q.negative_marks ?? 0);

      if (resolvedLetter && resolvedLetter === expected) {
        totalScore += qMarks;
        correctCount++;
        topicBreakdown[topic].correct++;
        topicBreakdown[topic].score += qMarks;
        sectionBreakdown[secName].correct++;
        sectionBreakdown[secName].score += qMarks;
      } else {
        wrongCount++;
        if (penalty > 0) totalScore = Math.max(0, totalScore - penalty);
        topicBreakdown[topic].wrong++;
        sectionBreakdown[secName].wrong++;
      }
    } else {
      unansweredCount++;
      sectionBreakdown[secName].unanswered++;
    }
  }

  const topicBreakdownWithCounts: Record<string, any> = {
    ...topicBreakdown,
    __section_breakdown: sectionBreakdown,
    __counts: {
      correct: correctCount,
      wrong: wrongCount,
      unanswered: unansweredCount,
      max_score: maxScore,
    },
  };
  const attemptStartMs = attempt.start_time
    ? new Date(attempt.start_time).getTime()
    : attempt.created_at
      ? new Date(attempt.created_at).getTime()
      : NaN;
  const computedTimeTakenSec = Number.isFinite(attemptStartMs)
    ? Math.max(0, Math.round((new Date(now).getTime() - attemptStartMs) / 1000))
    : Number(attempt.time_taken_seconds || 0);

  const baseAutoUpdate: Record<string, any> = {
    status: opts.status,
    end_time: now,
    submitted_at: now,
    score: totalScore,
    max_score: maxScore,
    correct_count: correctCount,
    wrong_count: wrongCount,
    time_taken_seconds: computedTimeTakenSec,
    answers: mergedAnswers,
    topic_breakdown: topicBreakdownWithCounts,
    ...(opts.reason ? { override_reason: opts.reason } : {}),
    ...(opts.extraAttemptFields || {}),
  };
  let resolvedAttemptStatus = opts.status;
  let updatePayload: Record<string, any> = { ...baseAutoUpdate, unanswered_count: unansweredCount };
  let { error: autoErr } = await supabase
    .from('exam_code_attempts')
    .update(updatePayload)
    .eq('id', attempt.id);
  if (autoErr && /unanswered_count/i.test(String(autoErr.message || ''))) {
    updatePayload = { ...baseAutoUpdate };
    const r1 = await supabase.from('exam_code_attempts').update(updatePayload).eq('id', attempt.id);
    autoErr = r1.error;
  }
  if (
    autoErr &&
    (/23514|status_check|check constraint/i.test(String(autoErr.message || '') + String(autoErr.code || ''))) &&
    ['auto_submitted_violation', 'suspended', 'terminated_violation'].includes(String(updatePayload.status || ''))
  ) {
    resolvedAttemptStatus = 'terminated_cheating';
    updatePayload = { ...updatePayload, status: 'terminated_cheating' };
    const r2 = await supabase.from('exam_code_attempts').update(updatePayload).eq('id', attempt.id);
    autoErr = r2.error;
  }
  if (autoErr) {
    console.error(`[AutoSubmit] Failed to update attempt ${attempt.id} (${effectiveCode}):`, autoErr.message);
  }

  try {
    const { data: existingResult } = await supabase
      .from('results')
      .select('id')
      .eq('attempt_id', attempt.id)
      .limit(1)
      .maybeSingle();

    if (!existingResult) {
      const baseResultInsert: Record<string, any> = {
        attempt_id: attempt.id,
        exam_id: effectiveCode,
        exam_code: effectiveCode,
        student_id: attempt.hall_ticket_no || canonicalCandidate,
        student_name: attempt.student_name || canonicalCandidate,
        score: totalScore,
        max_score: maxScore,
        correct_count: correctCount,
        wrong_count: wrongCount,
        percentage: maxScore > 0 ? Math.round((totalScore / maxScore) * 100) : 0,
        status: resolvedAttemptStatus,
        answers: mergedAnswers,
        time_taken_seconds: computedTimeTakenSec,
        submitted_at: now,
      };
      let { error: resErr } = await supabase
        .from('results')
        .insert({ ...baseResultInsert, unanswered_count: unansweredCount });
      if (resErr && /unanswered_count/i.test(String(resErr.message || ''))) {
        const rr = await supabase.from('results').insert(baseResultInsert);
        resErr = rr.error;
      }
      if (resErr && /23514|status_check|check constraint/i.test(String(resErr.message || '') + String(resErr.code || ''))) {
        await supabase.from('results').insert({ ...baseResultInsert, status: 'terminated_cheating' });
      }
    }
  } catch { /* non-fatal results sync */ }

  invalidateExamCaches(effectiveCode);

  const essayQs = (questions || []).filter((q: any) => {
    const qt = String(q.question_type || '').toLowerCase();
    return qt === 'essay' || qt === 'writing' || qt === 'subjective' || qt === 'descriptive';
  });
  if (essayQs.length > 0) {
    const attemptIdStr = String(attempt.id);
    const essayInputs = essayQs.map((eq: any) => {
      const rawEssay = String(attemptCodeAnswers[eq.id] ?? mergedAnswers[eq.id] ?? '');
      const wc = rawEssay.trim() ? rawEssay.trim().split(/\s+/).filter(Boolean).length : 0;
      return {
        attemptId: attemptIdStr,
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
    enqueueEssayEvaluationJob(async () => {
      const evaluatedEssays: Record<string, any> = {};
      const evResults = await Promise.all(essayInputs.map((inp) => runAiEvaluationHook(inp)));
      let anyRetry = false;
      essayInputs.forEach((inp, idx) => {
        const ev = evResults[idx];
        evaluatedEssays[inp.questionId] = ev;
        if (ev?.retryNeeded) anyRetry = true;
      });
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
      const latestTb = { ...topicBreakdownWithCounts, __essay_ai: nextSummary };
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

  return {
    attemptId: String(attempt.id),
    examCode: effectiveCode,
    reason: opts.reason === 'exam_window_closed' ? 'exam_window_closed' : 'attempt_end_time',
    score: totalScore,
    maxScore,
    correctCount,
    wrongCount,
    unansweredCount,
  };
}

export async function autoSubmitExpiredExamCodeAttempts(now: string = new Date().toISOString()): Promise<AutoSubmitResult[]> {
  const nowMs = new Date(now).getTime();

  // Fetch all open in-progress exam_code_attempts (covers both attempt.end_time < now
  // AND attempts whose parent exam_codes window has closed while attempt.end_time is still open/null).
  const { data: openAttempts, error } = await supabase
    .from('exam_code_attempts')
    .select('id, exam_code, hall_ticket_no, hall_ticket, student_name, answers, code_answers, partial_answers, option_orders, section_timers, end_time, start_time, created_at, time_taken_seconds, violation_count')
    .eq('status', 'in_progress');

  if (error || !openAttempts || openAttempts.length === 0) return [];

  const uniqueCodes = Array.from(
    new Set(openAttempts.map((a: any) => String(a.exam_code || '').toUpperCase()).filter(Boolean))
  );

  const examWindowMap = new Map<string, { isClosed: boolean; endMs: number | null }>();
  if (uniqueCodes.length > 0) {
    const { data: examRows } = await supabase
      .from('exam_codes')
      .select('exam_code, is_active, end_time, server_end_time')
      .in('exam_code', uniqueCodes);

    for (const ex of (examRows || [])) {
      const code = String(ex.exam_code || '').toUpperCase();
      const endMsRaw = ex.server_end_time ? new Date(ex.server_end_time).getTime() : (ex.end_time ? new Date(ex.end_time).getTime() : NaN);
      const hasExpiredEnd = Number.isFinite(endMsRaw) && endMsRaw <= nowMs;
      const isClosed = ex.is_active === false || hasExpiredEnd;
      examWindowMap.set(code, { isClosed, endMs: Number.isFinite(endMsRaw) ? endMsRaw : null });
    }
  }

  const expiredAttempts: Array<{ attempt: any; reason: 'attempt_end_time' | 'exam_window_closed' }> = [];
  for (const attempt of openAttempts) {
    const code = String(attempt.exam_code || '').toUpperCase();
    const attemptEndMs = attempt.end_time ? new Date(attempt.end_time).getTime() : NaN;
    const examWin = examWindowMap.get(code);
    if (examWin?.isClosed) {
      expiredAttempts.push({ attempt, reason: 'exam_window_closed' });
    } else if (Number.isFinite(attemptEndMs) && attemptEndMs <= nowMs) {
      expiredAttempts.push({ attempt, reason: 'attempt_end_time' });
    }
  }

  if (expiredAttempts.length === 0) return [];

  console.log(`[AutoSubmit Cron] Found ${expiredAttempts.length} expired/closed exam_code_attempt(s). Auto-submitting...`);
  const results: AutoSubmitResult[] = [];

  for (const { attempt, reason } of expiredAttempts) {
    try {
      const res = await finalizeAndScoreExamCodeAttempt(attempt, {
        status: 'auto_submitted_expired',
        reason,
        now,
      });
      results.push(res);
    } catch (e) {
      console.error(`[AutoSubmit Cron] Failed for exam_code_attempt ${attempt.id}:`, e);
    }
  }

  return results;
}
