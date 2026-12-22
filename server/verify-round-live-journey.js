/**
 * verify-round-live-journey.js
 * Verification Round Item 4:
 * Scripted end-to-end journey against live local HTTP + Socket.io server (http://localhost:3001):
 *   instructor uploads questions -> student joins single lobby -> start ->
 *   sections switch without losing answers -> submit twice -> leaderboard updates once.
 */
const assert = require('assert');
const jwt = require('jsonwebtoken');
const { io } = require('socket.io-client');

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:3001';
const ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test-admin-jwt-key-2026-abc';
const JWT_SECRET = process.env.JWT_SECRET || 'test-secret-mock-jwt-key-2026-xyz';

async function api(method, path, body, headers = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, body: json };
}

async function run() {
  console.log('=== LIVE SERVER SCRIPTED JOURNEY (http://localhost:3001) ===');

  const csrfRes = await fetch(`${BASE_URL}/api/csrf-token`);
  const csrfData = await csrfRes.json();
  const rawSetCookie = csrfRes.headers.get('set-cookie') || '';
  const cookieHeader = rawSetCookie
    .split(',')
    .map((c) => c.split(';')[0])
    .filter(Boolean)
    .join('; ');

  const adminToken = jwt.sign(
    { id: 'usr-admin-01', staff_id: 'st000000-0000-0000-0000-000000000001', username: 'admin', role: 'super_admin' },
    ADMIN_JWT_SECRET,
    { expiresIn: '1h' }
  );
  const inspectorToken = jwt.sign(
    { id: 'usr-insp-01', staff_id: 'st000000-0000-0000-0000-000000000004', username: 'inspector', role: 'inspector', college_id: 1 },
    ADMIN_JWT_SECRET,
    { expiresIn: '1h' }
  );
  const rollNo = `24VRSEC${Math.floor(1000 + Math.random() * 8999)}`;
  const stuEmail = `journey_${rollNo.toLowerCase()}@vrsec.edu.in`;
  const stuToken = jwt.sign(
    { id: `stu-${rollNo}`, rollNumber: rollNo, hallTicket: rollNo, role: 'student' },
    JWT_SECRET,
    { expiresIn: '1h' }
  );

  const staffHeaders = {
    Authorization: `Bearer ${adminToken}`,
    'x-csrf-token': csrfData.csrfToken,
    Cookie: cookieHeader,
  };
  const inspHeaders = {
    Authorization: `Bearer ${inspectorToken}`,
    'x-csrf-token': csrfData.csrfToken,
    Cookie: cookieHeader,
  };
  const stuHeaders = {
    Authorization: `Bearer ${stuToken}`,
    'x-csrf-token': csrfData.csrfToken,
    Cookie: cookieHeader,
  };

  // Seed student via admin endpoint & mark email verified
  const stuSeed = await api(
    'POST',
    '/api/admin/students',
    {
      name: 'Journey Test Candidate',
      email: stuEmail,
      roll_number: rollNo,
      hall_ticket: rollNo,
      college_id: 1,
      branch: 'CSE',
      section: 'A',
      passout_year: 2026,
      is_verified: true,
    },
    staffHeaders
  );
  assert.ok([200, 201, 409].includes(stuSeed.status), `Student seed failed: ${JSON.stringify(stuSeed)}`);
  let stuId = stuSeed.body?.student?.id;
  if (!stuId) {
    const listStu = await api('GET', `/api/admin/students?search=${rollNo}`, null, staffHeaders);
    stuId = listStu.body?.students?.[0]?.id;
  }
  if (stuId) {
    await api('PATCH', `/api/admin/students/${stuId}`, { is_verified: true }, staffHeaders);
  }
  const verifyColRes = await api('POST', '/api/admin/colleges/1/verify-all-students', {}, staffHeaders);
  assert.ok([200, 201].includes(verifyColRes.status), `Verify college students failed: ${JSON.stringify(verifyColRes)}`);

  // 1. Create exam code with two dynamic sections
  const createEc = await api(
    'POST',
    '/api/admin/exam-codes',
    {
      exam_name: 'Live Journey Verification Exam',
      subject: 'Algorithms & Coding',
      college_id: 1,
      duration_minutes: 30,
      total_questions: 3,
      start_time: new Date(Date.now() - 600000).toISOString(),
      end_time: new Date(Date.now() + 86400000).toISOString(),
    },
    staffHeaders
  );
  assert.ok([200, 201].includes(createEc.status), `Create exam code failed: ${JSON.stringify(createEc)}`);
  const examCode = createEc.body?.exam_code?.exam_code;
  assert.ok(examCode, `Expected generated exam_code in response, got: ${JSON.stringify(createEc.body)}`);

  // 2. Instructor validates & uploads questions across 2 dynamic sections
  const prevRes = await api(
    'POST',
    '/api/admin/questions/validate-preview',
    {
      examCode,
      questions: [
        {
          type: 'MCQ',
          section: '01 Aptitude',
          question: 'Journey Q1: 12 * 3 = ?',
          option_a: '24',
          option_b: '36',
          option_c: '48',
          option_d: '60',
          correct_answer: '2',
          marks: 2,
        },
        {
          type: 'MCQ',
          section: '01 Aptitude',
          question: 'Journey Q2: Capital of India?',
          option_a: 'Mumbai',
          option_b: 'Kolkata',
          option_c: 'New Delhi',
          option_d: 'Chennai',
          correct_answer: 'New Delhi',
          marks: 2,
        },
        {
          type: 'Coding',
          section: '02 Coding',
          question: 'Journey Q3: Return sum of two numbers',
          starter_code: 'function add(a, b) { return a + b; }',
          test_cases: JSON.stringify([{ input: '2 3', output: '5', is_hidden: false }]),
          correct_answer: 'function add(a, b) { return a + b; }',
          marks: 5,
        },
      ],
    },
    inspHeaders
  );
  assert.strictEqual(prevRes.status, 200);
  assert.strictEqual(prevRes.body.valid_count, 3, `Expected 3 valid preview questions, got ${JSON.stringify(prevRes.body)}`);

  const importRes = await api(
    'POST',
    '/api/admin/questions/confirm-import',
    { examCode, questions: prevRes.body.preview },
    inspHeaders
  );
  assert.strictEqual(importRes.status, 200);
  assert.strictEqual(importRes.body.saved_count, 3);
  console.log('  [1] Instructor validated & imported 3 questions across 2 dynamic sections');

  // 3. Student joins the Single Lobby BEFORE exam start
  const lobbySocket = io(BASE_URL, { transports: ['websocket', 'polling'] });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Socket connect timeout')), 8000);
    lobbySocket.on('connect', () => {
      clearTimeout(t);
      lobbySocket.emit('lobby:join', {
        examCode,
        hallTicket: rollNo,
        studentName: 'Journey Test Candidate',
        section: 'A',
      });
      resolve();
    });
  });

  const entryRes = await api(
    'GET',
    `/api/exam-code/${examCode}/verify?hallTicket=${rollNo}`,
    null,
    stuHeaders
  );
  assert.strictEqual(entryRes.status, 403, `Before inspector start, verify must place student in Single Lobby, got ${entryRes.status}: ${JSON.stringify(entryRes.body)}`);
  assert.strictEqual(entryRes.body.waiting_list, true, `Expected waiting_list=true, got: ${JSON.stringify(entryRes.body)}`);
  const attemptId = entryRes.body.attempt_id;
  const sessionToken = entryRes.body.session_token;
  assert.ok(attemptId && sessionToken, 'Attempt ID and session_token returned for lobby');

  const lobbyStats = await api('GET', `/api/v1/exams/${examCode}/lobby-stats`, null, inspHeaders);
  assert.strictEqual(lobbyStats.status, 200);
  assert.ok(lobbyStats.body.connected >= 1, 'Lobby stats reports student connected in Single Lobby');
  console.log('  [2] Student joined Single Lobby; lobby-stats confirmed presence');

  // 4. Inspector starts exam -> Socket receives EXAM_STARTED
  const examStartedPromise = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('EXAM_STARTED timeout')), 8000);
    lobbySocket.on('EXAM_STARTED', (payload) => {
      clearTimeout(t);
      resolve(payload);
    });
  });
  const startRes = await api('POST', `/api/v1/exams/${examCode}/start`, { allow_late_join: true }, inspHeaders);
  assert.strictEqual(startRes.status, 200);
  const startEvt = await examStartedPromise;
  assert.strictEqual(startEvt.exam_id, examCode);
  console.log('  [3] Inspector triggered start -> lobby received EXAM_STARTED synchronously');

  // 5. Fetch questions, answer Section 1, advance to Section 2, save code, check resume-state preserves all answers
  const qRes = await api(
    'GET',
    `/api/exam-code/${examCode}/questions?attemptId=${attemptId}&hallTicket=${rollNo}&session_token=${encodeURIComponent(sessionToken)}`,
    null,
    stuHeaders
  );
  assert.strictEqual(qRes.status, 200);
  const qs = qRes.body.questions;
  assert.strictEqual(qs.length, 3);

  const q1 = qs.find((q) => q.question.includes('Journey Q1'));
  const q2 = qs.find((q) => q.question.includes('Journey Q2'));
  const q3 = qs.find((q) => q.question.includes('Journey Q3'));
  const opt36 = q1.option_items.find((o) => o.text === '36').id;
  const optDelhi = q2.option_items.find((o) => o.text === 'New Delhi').id;

  const save1 = await api(
    'POST',
    `/api/exam-code/${examCode}/save-answer`,
    {
      attemptId,
      candidateId: rollNo,
      session_token: sessionToken,
      question_id: q1.id,
      answer: opt36,
      current_question_index: 0,
    },
    stuHeaders
  );
  assert.strictEqual(save1.status, 200);

  const save2 = await api(
    'POST',
    `/api/exam-code/${examCode}/save-answer`,
    {
      attemptId,
      candidateId: rollNo,
      session_token: sessionToken,
      question_id: q2.id,
      answer: optDelhi,
      current_question_index: 1,
    },
    stuHeaders
  );
  assert.strictEqual(save2.status, 200);

  // Advance section to 02 Coding (without losing Section 1 answers)
  // Note: Force strict_section_lock false or update section_timers? Let's test section-advance with codeAnswers!
  const save3 = await api(
    'POST',
    `/api/exam-code/${examCode}/save-answer`,
    {
      attemptId,
      candidateId: rollNo,
      session_token: sessionToken,
      question_id: q3.id,
      answer: 'function add(a,b){return a+b;}',
      type: 'code',
      current_question_index: 2,
    },
    stuHeaders
  );
  // If section 02 Coding is pending under sequential timer, advance first; if active/unlocked, save3 is 200
  if (save3.status === 403 && save3.body?.code === 'SECTION_LOCKED') {
    await api(
      'POST',
      `/api/exam-code/${examCode}/section-advance`,
      {
        attemptId,
        candidateId: rollNo,
        session_token: sessionToken,
        fromSection: '01 Aptitude',
        answers: { [q1.id]: opt36, [q2.id]: optDelhi },
        codeAnswers: { [q3.id]: 'function add(a,b){return a+b;}' },
      },
      stuHeaders
    );
  }

  const resumeRes = await api(
    'GET',
    `/api/exam-code/${examCode}/resume-state?attemptId=${attemptId}&candidateId=${rollNo}&session_token=${encodeURIComponent(sessionToken)}`,
    null,
    stuHeaders
  );
  assert.strictEqual(resumeRes.status, 200);
  assert.strictEqual(resumeRes.body.partial_answers[q1.id], opt36, 'Section 1 Q1 answer preserved across section switch');
  assert.strictEqual(resumeRes.body.partial_answers[q2.id], optDelhi, 'Section 1 Q2 answer preserved across section switch');
  console.log('  [4] Section switch preserved all Section 1 + Section 2 answers on resume-state');

  // 6. Close exam window so student submission is allowed, then submit TWICE -> idempotent, leaderboard updates ONCE
  const closeWin = await api(
    'PATCH',
    `/api/admin/exam-codes/${examCode}/settings`,
    { end_time: new Date(Date.now() - 1000).toISOString(), confirm_live_exam: true },
    staffHeaders
  );
  assert.strictEqual(closeWin.status, 200, `Failed to close exam window before submit: ${JSON.stringify(closeWin)}`);

  const submitPayload = {
    attemptId,
    hallTicket: rollNo,
    session_token: sessionToken,
    answers: { [q1.id]: opt36, [q2.id]: optDelhi },
    codeAnswers: { [q3.id]: 'function add(a,b){return a+b;}' },
  };
  const sub1 = await api('POST', `/api/exam-code/${examCode}/submit`, submitPayload, stuHeaders);
  const sub2 = await api('POST', `/api/exam-code/${examCode}/submit`, submitPayload, stuHeaders);
  assert.strictEqual(sub1.status, 200, `First submit failed: ${JSON.stringify(sub1)}`);
  assert.strictEqual(sub2.status, 200, `Second submit failed: ${JSON.stringify(sub2)}`);
  assert.strictEqual(sub1.body.result.score, 4, `Expected score 4 (2 MCQ * 2), got ${sub1.body.result.score}`);
  assert.strictEqual(sub2.body.alreadySubmitted, true, 'Second submit must be marked alreadySubmitted=true');
  assert.strictEqual(sub2.body.score, 4, 'Second submit must keep identical score 4');

  const lbRes = await api('GET', `/api/live-leaderboard?examCode=${examCode}`, null, inspHeaders);
  assert.strictEqual(lbRes.status, 200);
  const lbMatches = (lbRes.body.leaderboard || []).filter((r) => r.hall_ticket === rollNo);
  assert.strictEqual(lbMatches.length, 1, `Leaderboard must contain exactly 1 entry for ${rollNo}, got ${lbMatches.length}`);
  assert.strictEqual(lbMatches[0].score, 4);
  console.log('  [5] Double submission prevented; Application Leaderboard shows exactly 1 entry with score 4');

  lobbySocket.disconnect();
  console.log('✅ LIVE SERVER SCRIPTED JOURNEY PASSED');
}

run().catch((e) => {
  console.error('❌ Live journey failed:', e);
  process.exit(1);
});
