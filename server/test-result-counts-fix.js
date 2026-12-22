'use strict';

process.env.PORT = '0';
process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-mock-jwt-key-2026-xyz';

const assert = require('assert');
const http = require('http');
const jwt = require('jsonwebtoken');
const { Readable } = require('stream');

const { supabase } = require('./dist/db/supabase');
const { recomputeAttemptCountsFromSavedAnswers } = require('./dist/controllers/examCodeController');

let app;
let server;

async function request(method, path, body = null, headers = {}) {
  return new Promise((resolve) => {
    const payload = body ? JSON.stringify(body) : '';
    const socket = new Readable({ read() {} });
    socket.remoteAddress = '127.0.0.1';
    socket.encrypted = false;
    socket.destroy = () => {};

    const req = new http.IncomingMessage(socket);
    req.method = method.toUpperCase();
    req.url = path;
    const normalizedHeaders = {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(payload)),
      'x-load-test': 'true',
    };
    for (const [k, v] of Object.entries(headers)) {
      normalizedHeaders[k.toLowerCase()] = v;
    }
    req.headers = normalizedHeaders;
    req.connection = socket;
    req.socket = socket;

    const chunks = [];
    const res = new http.ServerResponse(req);
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    res.write = function (chunk, ...args) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return origWrite(chunk, ...args);
    };
    res.end = function (chunk, ...args) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString('utf8');
      let data = {};
      try {
        data = JSON.parse(raw);
      } catch {
        data = { raw };
      }
      resolve({ status: res.statusCode, data });
      return origEnd(chunk, ...args);
    };

    app(req, res);
    setImmediate(() => {
      if (payload) req.push(payload);
      req.push(null);
    });
  });
}

(async () => {
  const srvMod = require('./dist/index.js');
  app = srvMod.app;
  server = srvMod.httpServer;

  console.log('================================================================');
  console.log('🧮 KNOWN ANSWER SHEET: CORRECT / WRONG COUNT & PAST ATTEMPT FIX');
  console.log('================================================================\n');

  const examCode = 'GR-RES-CNT99';
  const hallTicket = '24CNT001';
  const studentId = 'stu-cnt-001';
  const attemptId = 'att-cnt-001';
  const pastAttemptId = 'att-cnt-past';
  const sessionToken = 'tok-cnt-secret-99';

  await supabase.from('students').insert({
    id: studentId,
    name: 'Result Verification Student',
    email: 'cntverify@rvit.edu.in',
    roll_number: hallTicket,
    hall_ticket: hallTicket,
    college_id: 80,
    active_session_id: 'sess-cnt-1',
    is_active: true,
    is_verified: true,
  });

  await supabase.from('exam_codes').insert({
    exam_code: examCode,
    exam_name: 'Result Count Verification Exam',
    subject: 'Aptitude',
    college_id: 80,
    duration_minutes: 60,
    is_active: true,
    is_launched: true,
  });

  const knownQuestions = [
    {
      id: 'q-cnt-1',
      exam_code: examCode,
      section: '01 Reasoning',
      topic: 'Reasoning',
      question: 'MCQ 1 (2 marks, correct=B)',
      question_type: 'mcq',
      option_a: 'Alpha',
      option_b: 'Beta',
      option_c: 'Gamma',
      option_d: 'Delta',
      correct_answer: 'B',
      marks: 2,
      penalty: 0,
    },
    {
      id: 'q-cnt-2',
      exam_code: examCode,
      section: '02 Technical',
      topic: 'Technical',
      question: 'MCQ 2 (2 marks, correct=C)',
      question_type: 'mcq',
      option_a: 'One',
      option_b: 'Two',
      option_c: 'Three',
      option_d: 'Four',
      correct_answer: 'C',
      marks: 2,
      penalty: 0,
    },
    {
      id: 'q-cnt-3',
      exam_code: examCode,
      section: '03 Verbal',
      topic: 'Verbal',
      question: 'MCQ 3 (1 mark, negative 0.5, correct=A)',
      question_type: 'mcq',
      option_a: 'Right',
      option_b: 'Wrong1',
      option_c: 'Wrong2',
      option_d: 'Wrong3',
      correct_answer: 'A',
      marks: 1,
      penalty: 0.5,
    },
    {
      id: 'q-cnt-4',
      exam_code: examCode,
      section: '04 Pseudocode',
      topic: 'Pseudocode',
      question: 'MCQ 4 (1 mark, skipped, correct=D)',
      question_type: 'mcq',
      option_a: 'X',
      option_b: 'Y',
      option_c: 'Z',
      option_d: 'W',
      correct_answer: 'D',
      marks: 1,
      penalty: 0,
    },
    {
      id: 'q-cnt-5',
      exam_code: examCode,
      section: '07 Essay',
      topic: 'Essay Writing',
      question: 'Write an essay on resilience.',
      question_type: 'essay',
      marks: 0,
    },
  ];

  for (const q of knownQuestions) {
    await supabase.from('questions_ec').insert(q);
  }

  // Shuffled option order mapping: option IDs map back to original letters
  const optionOrders = {
    'q-cnt-1': { opt_shuffled_1: 'B', opt_shuffled_2: 'A', opt_shuffled_3: 'D', opt_shuffled_4: 'C' },
    'q-cnt-2': { opt_shuffled_a: 'C', opt_shuffled_b: 'D', opt_shuffled_c: 'A', opt_shuffled_d: 'B' },
    'q-cnt-3': { opt_shuffled_x: 'D', opt_shuffled_y: 'A' },
  };

  // Known answer sheet: 2 correct MCQs (q1=B, q2=C), 1 wrong MCQ (q3=D), 1 skipped MCQ (q4), 1 essay (q5)
  const knownAnswers = {
    'q-cnt-1': 'opt_shuffled_1', // maps to B (correct, +2)
    'q-cnt-2': 'opt_shuffled_a', // maps to C (correct, +2)
    'q-cnt-3': 'opt_shuffled_x', // maps to D (wrong, -0.5)
    'q-cnt-5': 'Resilience empowers learners to overcome setbacks.',
  };

  // 1. Direct helper check
  const directEval = await recomputeAttemptCountsFromSavedAnswers(
    {
      id: attemptId,
      exam_code: examCode,
      hall_ticket_no: hallTicket,
      answers: knownAnswers,
      option_orders: optionOrders,
    },
    knownQuestions
  );
  assert.strictEqual(directEval.correctCount, 2, 'Expected exactly 2 correct MCQs');
  assert.strictEqual(directEval.wrongCount, 1, 'Expected exactly 1 wrong MCQ');
  assert.strictEqual(directEval.unansweredCount, 1, 'Expected exactly 1 skipped MCQ (essay excluded)');
  assert.strictEqual(directEval.score, 3.5, 'Expected score 2 + 2 - 0.5 = 3.5');
  assert.strictEqual(directEval.maxScore, 6, 'Expected MCQ max score = 6 (essay = 0/NA)');
  console.log('  ✅ [1] recomputeAttemptCountsFromSavedAnswers computes exact 2 correct, 1 wrong, 1 skipped, 3.5/6');

  // 2. Submit + idempotent re-submit check
  await supabase.from('exam_code_attempts').insert({
    id: attemptId,
    exam_code: examCode,
    student_id: studentId,
    hall_ticket_no: hallTicket,
    student_name: 'Result Verification Student',
    status: 'in_progress',
    session_token: sessionToken,
    option_orders: optionOrders,
    start_time: new Date(Date.now() - 60000).toISOString(),
  });

  const sub1 = await request('POST', `/api/exam-code/${examCode}/submit`, {
    attemptId,
    candidateId: hallTicket,
    answers: knownAnswers,
  });
  assert.strictEqual(sub1.status, 200, `Expected 200 submit, got ${sub1.status}: ${JSON.stringify(sub1.data)}`);
  assert.strictEqual(sub1.data.result?.correct_count, 2);
  assert.strictEqual(sub1.data.result?.wrong_count, 1);
  assert.strictEqual(sub1.data.result?.score, 3.5);

  const sub2 = await request('POST', `/api/exam-code/${examCode}/submit`, {
    attemptId,
    candidateId: hallTicket,
    answers: knownAnswers,
  });
  assert.strictEqual(sub2.status, 200);
  assert.strictEqual(sub2.data.alreadySubmitted, true);
  assert.strictEqual(sub2.data.result?.correct_count, 2);
  assert.strictEqual(sub2.data.result?.wrong_count, 1);
  console.log('  ✅ [2] Initial + idempotent re-submit preserve exact 2 correct / 1 wrong / 3.5 score');

  // 3. Past attempt stored with 0/0 in DB gets recomputed in /result AND /student/dashboard
  await supabase.from('exam_code_attempts').update({
    correct_count: 0,
    wrong_count: 0,
    score: 0,
    partial_answers: knownAnswers,
    answers: {},
  }).eq('id', attemptId);

  const resResp = await request(
    'GET',
    `/api/exam-code/${examCode}/result?hallTicket=${encodeURIComponent(hallTicket)}&session_token=${encodeURIComponent(sessionToken)}`
  );
  assert.strictEqual(resResp.status, 200, `Result failed: ${JSON.stringify(resResp.data)}`);
  assert.strictEqual(resResp.data.data.correctAnswers, 2, 'Result endpoint recomputed correctAnswers=2');
  assert.strictEqual(resResp.data.data.wrongAnswers, 1, 'Result endpoint recomputed wrongAnswers=1');
  assert.strictEqual(resResp.data.data.unanswered, 1, 'Result endpoint recomputed unanswered=1');
  assert.strictEqual(resResp.data.data.score, 3.5, 'Result endpoint recomputed score=3.5');
  console.log('  ✅ [3] GET /api/exam-code/:code/result repairs past 0/0 attempts from saved/partial answers');

  // 4. Verify hardcoded DEMO result block was removed
  const stuToken = jwt.sign(
    {
      studentId,
      id: studentId,
      role: 'student',
      email: 'cntverify@rvit.edu.in',
      hallTicket,
      rollNumber: hallTicket,
      sessionId: 'sess-cnt-1',
    },
    process.env.JWT_SECRET || 'test-secret-mock-jwt-key-2026-xyz',
    { expiresIn: '1h' }
  );
  const demoResp = await request(
    'GET',
    `/api/exam-code/GR-FAKE-DEMO/result?hallTicket=${encodeURIComponent(hallTicket)}`,
    null,
    { Authorization: `Bearer ${stuToken}` }
  );
  assert.strictEqual(demoResp.status, 404, 'Hardcoded DEMO fake score 85 must be removed (expect 404)');
  console.log('  ✅ [4] Hardcoded DEMO mock score=85 response removed (returns 404)');

  // 5. Student dashboard past_results uses real correct_count/wrong_count (not hardcoded 0/0)
  const dashResp = await request('GET', '/api/student/dashboard', null, {
    Authorization: `Bearer ${stuToken}`,
  });
  assert.strictEqual(dashResp.status, 200, `Dashboard failed: ${JSON.stringify(dashResp.data)}`);
  const ecPast = (dashResp.data.past_results || dashResp.data.data?.past_results || []).find((r) => r.exam_id === examCode);
  assert.ok(ecPast, 'Dashboard past_results should include exam_code_attempts row');
  assert.strictEqual(ecPast.correct_count, 2, 'Dashboard past_results correct_count should be 2');
  assert.strictEqual(ecPast.wrong_count, 1, 'Dashboard past_results wrong_count should be 1');
  console.log('  ✅ [5] GET /api/student/dashboard returns real correct_count=2 and wrong_count=1');

  // 6. Legacy opt_* attempt without option_orders or section_timers.__meta.option_orders
  // MUST NOT be recomputed on read (score, correct_count, wrong_count stay preserved).
  const legacyExamCode = 'GR-RES-LEG99';
  const legacyAttemptId = 'att-cnt-legacy';
  const legacySessionTok = 'tok-cnt-legacy-99';
  await supabase.from('exam_codes').insert({
    exam_code: legacyExamCode,
    exam_name: 'Legacy Preserved Exam',
    subject: 'Aptitude',
    college_id: 80,
    duration_minutes: 60,
    is_active: true,
    is_launched: true,
  });
  await supabase.from('questions_ec').insert({
    id: 'q-leg-1',
    exam_code: legacyExamCode,
    section: '01 Reasoning',
    topic: 'Reasoning',
    question: 'Legacy Q1',
    question_type: 'mcq',
    option_a: 'A1',
    option_b: 'B1',
    option_c: 'C1',
    option_d: 'D1',
    correct_answer: 'B',
    marks: 1,
    penalty: 0,
  });
  await supabase.from('exam_code_attempts').insert({
    id: legacyAttemptId,
    exam_code: legacyExamCode,
    student_id: studentId,
    hall_ticket_no: hallTicket,
    student_name: 'Result Verification Student',
    status: 'completed',
    session_token: legacySessionTok,
    score: 0,
    max_score: 1,
    correct_count: 0,
    wrong_count: 0,
    partial_answers: { 'q-leg-1': 'opt_deadbeef1234' },
    answers: { 'q-leg-1': 'opt_deadbeef1234' },
    option_orders: null,
    section_timers: {},
  });

  const { hasResolvableOptionOrdersForReadRecompute } = require('./dist/controllers/examCodeController');
  assert.strictEqual(
    hasResolvableOptionOrdersForReadRecompute({
      answers: { 'q-leg-1': 'opt_deadbeef1234' },
      option_orders: null,
      section_timers: {},
    }),
    false,
    'Legacy attempt with opt_* answers and missing option_orders must NOT recompute on read'
  );

  const legResResp = await request(
    'GET',
    `/api/exam-code/${legacyExamCode}/result?hallTicket=${encodeURIComponent(hallTicket)}&session_token=${encodeURIComponent(legacySessionTok)}`
  );
  assert.strictEqual(legResResp.status, 200);
  assert.strictEqual(legResResp.data.data.score, 0, 'Legacy score preserved as 0');
  assert.strictEqual(legResResp.data.data.correctAnswers, 0, 'Legacy correct_count preserved as 0');
  assert.strictEqual(legResResp.data.data.wrongAnswers, 0, 'Legacy wrong_count preserved as 0 (not flipped to 1 wrong)');

  const dashRespAfter = await request('GET', '/api/student/dashboard', null, {
    Authorization: `Bearer ${stuToken}`,
  });
  assert.strictEqual(dashRespAfter.status, 200);
  const legPast = (dashRespAfter.data.past_results || dashRespAfter.data.data?.past_results || []).find((r) => r.exam_id === legacyExamCode);
  assert.ok(legPast, 'Legacy attempt should appear in dashboard past_results');
  assert.strictEqual(legPast.correct_count, 0, 'Legacy dashboard correct_count preserved as 0');
  assert.strictEqual(legPast.wrong_count, 0, 'Legacy dashboard wrong_count preserved as 0');
  console.log('  ✅ [6] Legacy opt_* attempt without option_orders is NEVER recomputed across read endpoints');

  console.log('\n🎉 ALL RESULT COUNT VERIFICATION CHECKS PASSED!');
  if (server && server.close) server.close();
  process.exit(0);
})();
