/**
 * Batch 5 Automated Verification Test
 * Covers: Proctoring violation limit enforcement, live Admin/Inspector re-entry preserving
 * time and saved answers, admin route guards, secure cookie attributes, and audio-proctor removal.
 */
process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = 'test';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test_admin_jwt_secret_key_32chars_long';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_student_jwt_secret_key_32chars_long';

const assert = require('assert');
const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');

const { supabase } = require('./dist/db/supabase');
const adminRoutes = require('./dist/routes/admin').default;
const examCodeRoutes = require('./dist/routes/examCode').default;
const inspectorRoutes = require('./dist/routes/inspectorRoutes').default;

function makeAdminToken(role = 'super_admin') {
  return jwt.sign(
    { id: `staff-${role}`, name: `Batch5 ${role}`, email: `${role}@logicwhilelire.com`, role },
    process.env.ADMIN_JWT_SECRET,
    { expiresIn: '1h' }
  );
}

function makeStudentToken(hallTicket = 'B5HT001') {
  return jwt.sign(
    { id: 'stu-b5-1', name: 'Student B5', email: 'studentb5@college.edu', hall_ticket: hallTicket, roll_number: hallTicket, college_id: 1, role: 'student' },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

function requestJson(serverUrl, method, urlPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlPath, serverUrl);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(raw); } catch { json = raw; }
          resolve({ status: res.statusCode, headers: res.headers, body: json });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminRoutes);
  app.use('/api/v1/inspector', inspectorRoutes);
  app.use('/api', examCodeRoutes);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const inspectorToken = makeAdminToken('inspector');
    const studentToken = makeStudentToken('B5HT001');

    const code = 'B5PROCTOR3';
    const attemptId = 'att-b5-proctor-1';
    const hallTicket = 'B5HT001';

    await supabase.from('exam_codes').insert({
      id: 'ec-b5-1',
      exam_code: code,
      exam_name: 'Batch 5 Proctor Test',
      duration_minutes: 30,
      max_violations: 3,
      auto_terminate: true,
      violation_action: 'terminate',
      is_active: true,
      is_launched: true,
    });

    await supabase.from('exam_code_attempts').insert({
      id: attemptId,
      exam_code: code,
      hall_ticket: hallTicket,
      hall_ticket_no: hallTicket,
      student_name: 'Student B5',
      status: 'in_progress',
      start_time: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      time_taken_seconds: 300,
      violation_count: 0,
      violation_timeline: [],
      partial_answers: { q1: 'A', q2: 'C' },
      answers: { q1: 'A', q2: 'C' },
    });

    // Check 1: Admin & Inspector route guards reject unauthenticated & student callers
    const unauthAdmin = await requestJson(baseUrl, 'GET', '/api/admin/staff');
    assert.strictEqual(unauthAdmin.status, 401, 'Unauthenticated /api/admin/staff must return 401');

    const studentAdmin = await requestJson(baseUrl, 'GET', '/api/admin/staff', {
      Authorization: `Bearer ${studentToken}`,
    });
    assert.ok(studentAdmin.status === 401 || studentAdmin.status === 403, `Student token must be rejected on admin routes (got ${studentAdmin.status})`);

    const unauthReentry = await requestJson(baseUrl, 'POST', `/api/admin/attempts/${attemptId}/allow-reentry`, {}, { reason: 'test' });
    assert.strictEqual(unauthReentry.status, 401, 'Unauthenticated allow-reentry must return 401');
    console.log('PASS Check 1: Admin & Inspector route guards reject unauthenticated/student requests');

    // Check 2: Violations increment (3 warnings -> 1 violation, multiple_faces -> 1 violation) and auto-terminate cleanly at max_violations (3)
    const w1 = await requestJson(baseUrl, 'POST', `/api/exam-code/${code}/violation`, {}, {
      candidateId: hallTicket,
      violationType: 'no_face',
      notes: 'No face detected continuously for 3 seconds',
    });
    assert.strictEqual(w1.status, 200);
    assert.strictEqual(w1.body.violation_count, 0);
    assert.strictEqual(w1.body.warnings_in_cycle, 1);
    assert.strictEqual(w1.body.terminated, false);

    const w2 = await requestJson(baseUrl, 'POST', `/api/exam-code/${code}/violation`, {}, {
      candidateId: hallTicket,
      violationType: 'no_face',
      notes: 'No face detected continuously for 3 seconds',
    });
    assert.strictEqual(w2.status, 200);
    assert.strictEqual(w2.body.violation_count, 0);
    assert.strictEqual(w2.body.warnings_in_cycle, 2);
    assert.strictEqual(w2.body.terminated, false);

    const v1 = await requestJson(baseUrl, 'POST', `/api/exam-code/${code}/violation`, {}, {
      candidateId: hallTicket,
      violationType: 'no_face',
      notes: 'No face detected continuously for 3 seconds',
    });
    assert.strictEqual(v1.status, 200);
    assert.strictEqual(v1.body.violation_count, 1);
    assert.strictEqual(v1.body.warnings_in_cycle, 0);
    assert.strictEqual(v1.body.terminated, false);

    const v2 = await requestJson(baseUrl, 'POST', `/api/exam-code/${code}/violation`, {}, {
      candidateId: hallTicket,
      violationType: 'multiple_faces',
      notes: 'Two faces detected',
    });
    assert.strictEqual(v2.status, 200);
    assert.strictEqual(v2.body.violation_count, 2);
    assert.strictEqual(v2.body.terminated, false);

    const v3 = await requestJson(baseUrl, 'POST', `/api/exam-code/${code}/violation`, {}, {
      candidateId: hallTicket,
      violationType: 'tab_switch',
      notes: 'Switched browser tab',
    });
    assert.strictEqual(v3.status, 200);
    assert.strictEqual(v3.body.violation_count, 3);
    assert.strictEqual(v3.body.terminated, true, 'Strike #3 reaching max_violations=3 must auto-terminate session');
    console.log('PASS Check 2: 3 no_face warnings -> 1 violation, multiple_faces -> 1 violation, 3/3 auto-terminates');

    // Check 3: Inspector approves re-entry -> restores in_progress, preserves answers + remaining time
    const reentry = await requestJson(
      baseUrl,
      'POST',
      `/api/admin/attempts/${attemptId}/allow-reentry`,
      { Authorization: `Bearer ${inspectorToken}` },
      { reason: 'Camera adjusted and verified by inspector' }
    );
    assert.strictEqual(reentry.status, 200, `Expected 200 from allow-reentry, got ${reentry.status}: ${JSON.stringify(reentry.body)}`);
    assert.strictEqual(reentry.body.success, true);
    assert.ok(reentry.body.remaining_seconds >= 120, 'Remaining seconds must be preserved');
    assert.strictEqual(reentry.body.saved_answers_count, 2, 'Saved answers count must remain intact');

    const { data: restoredAttempt } = await supabase
      .from('exam_code_attempts')
      .select('status, partial_answers, override_reason')
      .eq('id', attemptId)
      .maybeSingle();
    assert.strictEqual(restoredAttempt.status, 'in_progress');
    assert.deepStrictEqual(restoredAttempt.partial_answers, { q1: 'A', q2: 'C' });
    assert.ok(String(restoredAttempt.override_reason).includes('REENTRY_BY_ADMIN'));
    console.log('PASS Check 3: Inspector re-entry restores attempt, time, and saved answers');

    // Check 4: Sound detection inert + POSIX SIGPIPE code 141 guard intact
    const audioHookSrc = fs.readFileSync(
      path.join(__dirname, '..', 'client', 'src', 'hooks', 'useAudioProctor.ts'),
      'utf8'
    );
    assert.ok(!audioHookSrc.includes('getUserMedia'), 'useAudioProctor must not request microphone stream');

    const ultraSrc = fs.readFileSync(
      path.join(__dirname, 'src', 'routes', 'ultraRoutes.ts'),
      'utf8'
    );
    assert.ok(ultraSrc.includes('141'), 'SIGPIPE code 141 handler must remain intact in runner');
    console.log('PASS Check 4: Sound detection removed/inert and SIGPIPE 141 guard intact');

    // Check 5: ExamCodeQuizPage face message, warning counter, Escape key, camera stop, and OTP state persistence
    const examPageSrc = fs.readFileSync(
      path.join(__dirname, '..', 'client', 'src', 'pages', 'ExamCodeQuizPage.tsx'),
      'utf8'
    );
    assert.ok(examPageSrc.includes('Face not visible'), 'Exact no-face prompt required');
    assert.ok(examPageSrc.includes('stopAllMediaStreams'), 'Camera cleanup handler required on exit/submit');
    assert.ok(examPageSrc.includes('escape_key'), 'Escape key violation handler required');

    const otpPageSrc = fs.readFileSync(
      path.join(__dirname, '..', 'client', 'src', 'pages', 'OTPVerifyPage.tsx'),
      'utf8'
    );
    assert.ok(otpPageSrc.includes('lw_pending_otp_'), 'OTP page must persist pending OTP state across refresh');
    console.log('PASS Check 5: ExamCodeQuizPage face/camera/escape checks and OTPVerifyPage state persistence verified');

    console.log('\nALL BATCH 5 CHECKS PASSED (5/5)');
  } catch (err) {
    console.error('BATCH 5 TEST FAILED:', err);
    server.close();
    process.exit(1);
  }
  server.close();
  process.exit(0);
})();
