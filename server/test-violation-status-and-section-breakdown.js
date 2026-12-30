'use strict';

process.env.PORT = '0';
process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-mock-jwt-key-2026-xyz';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test-admin-jwt-key-2026-abc';

const assert = require('assert');
const { shuffleOptionsWithPinning } = require('./dist/utils/sectionShuffleAndTimers');
const { hydrateStudentTargeting } = require('./dist/utils/academicYear');
const { findAffectedLiveExams } = require('./dist/utils/liveExamGuard');
const { recomputeAttemptCountsFromSavedAnswers, buildFormattedStudentQuestions } = require('./dist/controllers/examCodeController');
const { finalizeAndScoreExamCodeAttempt } = require('./dist/services/autoSubmitService');
const { registerAiEssayEvaluator } = require('./dist/services/essayEvaluationHook');
const { supabase } = require('./dist/db/supabase');

(async () => {
  console.log('=== TEST: Violation Status Constraint Fallback, Section Breakdown, Pseudocode Options, Option Shuffle & Synchronous Essay AI ===');

  // 1. Pseudocode MCQ with starter_code MUST retain A/B/C/D options on resume/reload
  const pseudocodeMcq = {
    id: 'q-pseudo-1',
    section: 'Pseudocode',
    topic: 'Arrays and Loops',
    question_type: 'mcq',
    question_text: 'What is the output?',
    starter_code: 'Set A = [3, 8, 2, 7, 4, 6]',
    option_a: '58 13 30',
    option_b: '55 7 30',
    option_c: '58 7 30',
    option_d: '58 7 24',
    correct_answer: 'C',
    marks: 1,
  };
  const { sanitizedQuestions, optionOrdersMap } = buildFormattedStudentQuestions({
    orderedQuestions: [pseudocodeMcq],
    effectiveCode: 'TESTCODE1',
    canonicalCandidate: '24HU1A0501',
    exam: { shuffle_options: true },
  });
  assert.strictEqual(sanitizedQuestions.length, 1);
  assert.strictEqual(sanitizedQuestions[0].question_type, 'mcq', 'Pseudocode MCQ with 4 options must remain mcq, not code');
  assert.strictEqual(sanitizedQuestions[0].options.length, 4, 'Pseudocode MCQ must retain all 4 options on reload');
  assert.ok(optionOrdersMap['q-pseudo-1'] && Object.keys(optionOrdersMap['q-pseudo-1']).length === 4, 'Option IDs must be built for Pseudocode MCQ');

  // 2. shuffleOptionsWithPinning must derange unpinned options cleanly across seeds
  const origOpts = [
    { key: 'A', text: 'Opt 1' },
    { key: 'B', text: 'Opt 2' },
    { key: 'C', text: 'Opt 3' },
    { key: 'D', text: 'Opt 4' },
  ];
  for (let i = 0; i < 20; i++) {
    const shuf = shuffleOptionsWithPinning(origOpts, null, `CAND_${i}_EX1_Q99`);
    assert.strictEqual(shuf.length, 4);
    const anyMoved = shuf.some((o, idx) => o.key !== origOpts[idx].key);
    assert.ok(anyMoved, `Seed ${i} must permute options`);
    const everyMoved = shuf.every((o, idx) => o.key !== origOpts[idx].key);
    assert.ok(everyMoved, `Seed ${i} should avoid leaving any unpinned option in canonical A/B/C/D slot`);
  }

  // 3. __section_breakdown tracks canonical sections alongside topicBreakdown
  const essayQ = {
    id: 'q-essay-1',
    section: 'English Writing',
    topic: 'Essay Writing',
    question_type: 'essay',
    question_text: 'Discuss AI in education.',
    marks: 0,
  };
  const evalSummary = await recomputeAttemptCountsFromSavedAnswers(
    {
      exam_code: 'TESTCODE1',
      hall_ticket_no: '24HU1A0501',
      option_orders: optionOrdersMap,
    },
    [pseudocodeMcq, essayQ],
    {
      'q-pseudo-1': Object.entries(optionOrdersMap['q-pseudo-1']).find(([, v]) => v === 'C')[0],
    },
    {
      'q-essay-1': 'Artificial intelligence supports personalized tutoring when guided carefully by educators.',
    }
  );
  assert.strictEqual(evalSummary.score, 1);
  assert.ok(evalSummary.topicBreakdown.__section_breakdown, '__section_breakdown must be generated');
  assert.strictEqual(evalSummary.topicBreakdown.__section_breakdown['Pseudocode'].correct, 1);
  assert.strictEqual(evalSummary.topicBreakdown.__section_breakdown['Pseudocode'].score, 1);
  assert.strictEqual(evalSummary.topicBreakdown.__section_breakdown['English Writing'].total, 1);
  assert.strictEqual(evalSummary.topicBreakdown.__section_breakdown['English Writing'].unanswered, 0);

  // 4. finalizeAndScoreExamCodeAttempt falls back cleanly if Postgres rejects auto_submitted_violation CHECK constraint (23514)
  const realFrom = supabase.from.bind(supabase);
  let sawFallbackToTerminatedCheating = false;
  const fakeAttemptId = 'att-check-constraint-fallback';

  supabase.from = (table) => {
    const builder = realFrom(table);
    if (table !== 'exam_code_attempts') return builder;
    const origUpdate = builder.update.bind(builder);
    builder.update = (payload) => {
      if (payload && payload.status === 'auto_submitted_violation') {
        return {
          eq: async () => ({
            data: null,
            error: {
              code: '23514',
              message: 'new row for relation "exam_code_attempts" violates check constraint "exam_code_attempts_status_check"',
            },
          }),
        };
      }
      if (payload && payload.status === 'terminated_cheating') {
        sawFallbackToTerminatedCheating = true;
        return { eq: async () => ({ data: [payload], error: null }) };
      }
      return origUpdate(payload);
    };
    return builder;
  };

  try {
    await finalizeAndScoreExamCodeAttempt(
      {
        id: fakeAttemptId,
        exam_code: 'TESTCODE1',
        hall_ticket_no: '24HU1A0501',
        student_name: 'Test Student',
        answers: {},
        code_answers: {},
        start_time: new Date(Date.now() - 30000).toISOString(),
      },
      {
        status: 'auto_submitted_violation',
        reason: 'Exam closed after reaching 3 violation points',
      }
    );
    assert.strictEqual(
      sawFallbackToTerminatedCheating,
      true,
      'Must automatically fallback from auto_submitted_violation to terminated_cheating on 23514 CHECK constraint error'
    );
  } finally {
    supabase.from = realFrom;
    registerAiEssayEvaluator(null);
  }

  // 5. hydrateStudentTargeting infers course from branch_code when course is null
  const hydratedStu = await hydrateStudentTargeting(
    {
      id: 'stu-hydrate-1',
      name: 'Charan Sai',
      roll_number: '24HU1A515',
      hall_ticket: '24HU1A515',
      college_id: '98',
      college_name: 'CSK',
      course: null,
      branch_code: 'CSE',
      section: 'CSE-A',
    },
    supabase
  );
  assert.strictEqual(hydratedStu.course, 'B.Tech', 'Must infer B.Tech course for CSE branch when DB course is null');

  // 6. liveExamGuard must ignore stopped/expired exams even when is_launched=true, and enforce branch/year scope
  await supabase.from('exam_codes').insert([
    {
      id: 9801,
      exam_code: 'EX-STOPPED-LAUNCHED',
      exam_name: 'Old Launched Stopped Exam',
      college_id: 98,
      branch: 'CSE',
      passout_year: 2028,
      section_ids: ['A'],
      is_active: false,
      is_launched: true,
      end_time: new Date(Date.now() - 86400000).toISOString(),
    },
    {
      id: 9802,
      exam_code: 'EX-LIVE-OTHER-YOP',
      exam_name: 'Active Other Batch Exam',
      college_id: 98,
      branch: 'CSE',
      passout_year: 2026,
      section_ids: ['A'],
      is_active: true,
      is_launched: true,
      end_time: new Date(Date.now() + 86400000).toISOString(),
    },
    {
      id: 9803,
      exam_code: 'EX-LIVE-MATCHING',
      exam_name: 'Active Matching Live Exam',
      college_id: 98,
      branch: 'CSE',
      passout_year: 2028,
      section_ids: ['CSE-A'],
      is_active: true,
      is_launched: true,
      end_time: new Date(Date.now() + 86400000).toISOString(),
    },
  ]);
  const liveImpact = await findAffectedLiveExams({
    collegeId: 98,
    hallTicket: 'ZZTEST2028A01',
    branch: 'CSE',
    section: 'A',
    passoutYear: 2028,
  });
  const liveCodes = liveImpact.map((x) => x.exam_code);
  assert.strictEqual(liveCodes.includes('EX-STOPPED-LAUNCHED'), false, 'Stopped/expired launched exam must not block delete');
  assert.strictEqual(liveCodes.includes('EX-LIVE-OTHER-YOP'), false, 'Different passout_year exam must not block student delete');
  assert.strictEqual(liveCodes.includes('EX-LIVE-MATCHING'), true, 'Matching active live exam must still warn admin');

  console.log('ALL CHECKS PASSED: Violation status fallback, Pseudocode options preservation, option derangement, section breakdown, student course hydration, and liveExamGuard checks.');
})();
