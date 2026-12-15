/**
 * Real Supabase E2E Verification Suite (NO MOCKS — hits configured Supabase project directly).
 * Uses strictly isolated temporary prefix `ZZRE` and cleans up ONLY those temporary records
 * in FK-safe reverse order inside finally {}, verifying pre/post table counts match cleanly.
 */
process.env.NODE_ENV = 'development';
process.env.DEMO_MODE = 'false';
process.env.TEST_MOCK_ONLY = 'false';

require('dotenv').config();
const assert = require('assert');
const http = require('http');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_URL.includes('mock.supabase.co')) {
  console.error('❌ Real Supabase credentials missing in server/.env');
  process.exit(1);
}

const authRoutes = require('./dist/routes/auth').default;
const adminRoutes = require('./dist/routes/admin').default;
const examCodeRoutes = require('./dist/routes/examCode').default;
const inspectorRoutes = require('./dist/routes/inspectorRoutes').default;
const ultraRoutes = require('./dist/routes/ultraRoutes').default;
const { supabase } = require('./dist/db/supabase');
const { getAdminJwtSecret } = require('./dist/middleware/adminAuth');
const { runScheduleAndCleanupPass } = require('./dist/jobs/sessionCron');

async function reqJson(baseUrl, method, path, body, token) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function countRows(table) {
  const { count, error } = await supabase.from(table).select('*', { count: 'exact', head: true });
  if (error) throw new Error(`Count failed on ${table}: ${error.message}`);
  return count || 0;
}

(async () => {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());
  app.use('/api/auth', authRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api', examCodeRoutes);
  app.use('/api/v1/inspector', inspectorRoutes);
  app.use('/api', ultraRoutes);

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now().toString(36).toUpperCase().slice(-5);
  const examCode = `ZZ-RE-${suffix}`;
  const collegeCode = `ZZRE${suffix}`;
  let collegeId = null;
  const studentIds = [];
  const attemptIds = [];
  const questionIds = [];
  let issueId = null;

  const preCounts = {
    colleges: await countRows('colleges'),
    students: await countRows('students'),
    exam_codes: await countRows('exam_codes'),
    questions_ec: await countRows('questions_ec'),
    exam_code_attempts: await countRows('exam_code_attempts'),
  };
  console.log('📊 Pre-test real Supabase row counts:', preCounts);

  try {
    const adminToken = jwt.sign(
      { sub: 'admin@logicwhilelire.com', role: 'super_admin', staff_id: 'admin-real-e2e', name: 'Super Admin' },
      getAdminJwtSecret(),
      { expiresIn: '1h' }
    );
    const inspectorToken = jwt.sign(
      { sub: 'inspector@logicwhilelire.com', role: 'inspector', staff_id: 'insp-real-e2e', name: 'Chief Inspector', college_id: 1 },
      getAdminJwtSecret(),
      { expiresIn: '1h' }
    );
    const facultyToken = jwt.sign(
      { sub: 'faculty@logicwhilelire.com', role: 'faculty', staff_id: 'fac-real-e2e', name: 'Faculty', college_id: 1 },
      getAdminJwtSecret(),
      { expiresIn: '1h' }
    );

    // 1. Equal Admin & Inspector RBAC against live config/health
    const hInsp = await reqJson(baseUrl, 'GET', '/api/admin/health-telemetry', undefined, inspectorToken);
    assert.strictEqual(hInsp.status, 200, 'Inspector must reach health telemetry');
    assert.strictEqual(hInsp.data.database.connected, true, 'Real Supabase DB must report connected');
    const hFac = await reqJson(baseUrl, 'GET', '/api/admin/health-telemetry', undefined, facultyToken);
    assert.strictEqual(hFac.status, 403, 'Faculty must be blocked 403 from health telemetry');
    console.log(`✅ 1. Real Supabase DB connected (${hInsp.data.database.latencyMs}ms) & Inspector/Admin RBAC verified.`);

    // 2. Provision isolated temporary college + scheduled exam + 3 questions + 5 real students
    const colRes = await supabase.from('colleges').insert({
      college_name: `ZZ Real E2E Campus ${suffix}`,
      college_code: collegeCode,
      is_active: true,
      registration_enabled: true,
    }).select().single();
    if (colRes.error) throw new Error(`College insert failed: ${colRes.error.message}`);
    collegeId = colRes.data.id;

    // Create exam with is_active: false and start_time in the past so auto-lobby-open cron opens it!
    const ecRes = await supabase.from('exam_codes').insert({
      exam_code: examCode,
      exam_name: `ZZ Real E2E Exam ${suffix}`,
      subject: 'CSE Live DB Verification',
      college_id: collegeId,
      branch: 'CSE',
      passout_year: 2028,
      section_id: 'A',
      section_ids: ['A'],
      duration_minutes: 60,
      max_violations: 3,
      max_participants: 100000,
      is_active: false,
      is_launched: false,
      is_archived: false,
      start_time: new Date(Date.now() - 60000).toISOString(),
      end_time: new Date(Date.now() + 3600000).toISOString(),
      total_questions: 3,
      total_marks: 15,
    }).select().single();
    if (ecRes.error) throw new Error(`Exam code insert failed: ${ecRes.error.message}`);

    // Verify auto lobby open opens it without launching early
    const cronStats = await runScheduleAndCleanupPass();
    assert.ok(cronStats.openedCount >= 1, 'Schedule cron must auto-open due scheduled exam lobby');
    const { data: openedExam } = await supabase.from('exam_codes').select('is_active, is_launched').eq('exam_code', examCode).single();
    assert.strictEqual(openedExam.is_active, true);
    assert.strictEqual(openedExam.is_launched, false);

    const qResInsert = await supabase.from('questions_ec').insert([
      {
        exam_code: examCode,
        question_text: 'Real DB Q1: 5 + 5 = ?',
        question_type: 'mcq',
        section: 'Section A - Math',
        option_a: '8',
        option_b: '10',
        option_c: '12',
        option_d: '14',
        correct_answer: 'B',
        marks: 5,
      },
      {
        exam_code: examCode,
        question_text: 'Real DB Q2: Queue order?',
        question_type: 'mcq',
        section: 'Section B - DSA',
        option_a: 'LIFO',
        option_b: 'Random',
        option_c: 'FIFO',
        option_d: 'Sorted',
        correct_answer: 'C',
        marks: 5,
      },
      {
        exam_code: examCode,
        question_text: 'Real DB Q3: Print Hello Real DB',
        question_type: 'coding',
        section: 'Section C - Coding',
        option_a: 'Code Submission',
        option_b: '-',
        option_c: '-',
        option_d: '-',
        correct_answer: 'A',
        marks: 5,
      },
    ]).select('id');
    if (qResInsert.error) throw new Error(`Questions insert failed: ${qResInsert.error.message}`);
    qResInsert.data.forEach((row) => questionIds.push(row.id));

    const students = [];
    for (let i = 1; i <= 5; i++) {
      const ht = `ZZRE${suffix}${i}`;
      const sRes = await supabase.from('students').insert({
        name: `ZZ Real Student ${i}`,
        email: `zzre_${suffix.toLowerCase()}_${i}@example.com`,
        roll_number: ht,
        hall_ticket: ht,
        college_id: String(collegeId),
        college_name: `ZZ Real E2E Campus ${suffix}`,
        branch_code: 'CSE',
        section: 'A',
        year_of_passing: 2028,
        batch: 'Batch 2028',
        password_hash: '$2b$12$Y65kU/s0HBji1KPpvVjjh.fXc1.p4T.B35JH3xj82W7Udi6PDGPeu',
        is_verified: true,
        is_active: true,
      }).select().single();
      if (sRes.error) throw new Error(`Student insert failed: ${sRes.error.message}`);
      studentIds.push(sRes.data.id);
      students.push({ ...sRes.data, ht });
    }
    console.log('✅ 2. Provisioned temp campus, auto-opened lobby via schedule cron, 3 questions, and 5 real students.');

    // 3. Verify waiting-lobby hold until Inspector starts
    const holdRes = await reqJson(baseUrl, 'GET', `/api/exam-code/${examCode}/start?hallTicket=${students[0].ht}`);
    assert.strictEqual(holdRes.status, 403);
    assert.strictEqual(holdRes.data.code, 'EXAM_NOT_STARTED_BY_INSPECTOR');

    const launchRes = await reqJson(baseUrl, 'POST', `/api/v1/exams/${examCode}/start`, { duration_seconds: 3600 }, inspectorToken);
    assert.strictEqual(launchRes.status, 200);
    console.log('✅ 3. Waiting lobby hold -> Inspector live start verified on real Supabase.');

    // 4. All 5 students complete full flow, plus Student 1 tests re-entry, termination, Restart Exam, idempotent submit
    const optionOrders = new Set();
    for (let i = 0; i < students.length; i++) {
      const st = students[i];
      const sRes = await reqJson(baseUrl, 'GET', `/api/exam-code/${examCode}/start?hallTicket=${st.ht}`);
      assert.strictEqual(sRes.status, 200, `Start failed for ${st.ht}: ${JSON.stringify(sRes.data)}`);
      const { attempt_id, session_token } = sRes.data;
      attemptIds.push(attempt_id);

      const qRes = await reqJson(
        baseUrl,
        'GET',
        `/api/exam-code/${examCode}/questions?hallTicket=${st.ht}&attemptId=${attempt_id}&session_token=${session_token}`
      );
      assert.strictEqual(qRes.status, 200);
      assert.strictEqual(qRes.data.questions.length, 3);
      assert.strictEqual(qRes.data.questions[0].correct_answer, undefined, 'Answer key must never leak');

      const q1 = qRes.data.questions.find((q) => q.question_text.includes('5 + 5'));
      const q2 = qRes.data.questions.find((q) => q.question_text.includes('Queue order'));
      const q3 = qRes.data.questions.find((q) => q.question_text.includes('Hello Real DB'));
      optionOrders.add((q1.options || []).join('|'));

      const ansPayload = {
        [q1.id]: q1.option_ids[q1.options.indexOf('10')],
        [q2.id]: q2.option_ids[q2.options.indexOf('FIFO')],
      };

      const saveRes = await reqJson(baseUrl, 'POST', `/api/exam-code/${examCode}/save-answer`, {
        examCode,
        candidateId: st.ht,
        attemptId: attempt_id,
        session_token,
        current_question_index: 1,
        items: [
          { question_id: q1.id, answer: ansPayload[q1.id], type: 'mcq' },
          { question_id: q2.id, answer: ansPayload[q2.id], type: 'mcq' },
          { question_id: q3.id, answer: 'print("Hello Real DB")', type: 'code' },
        ],
      });
      assert.strictEqual(saveRes.status, 200);

      if (i === 0) {
        // Re-entry + session eviction
        const reconRes = await reqJson(baseUrl, 'GET', `/api/exam-code/${examCode}/start?hallTicket=${st.ht}`);
        assert.strictEqual(reconRes.status, 200);
        const newTok = reconRes.data.session_token;
        assert.notStrictEqual(newTok, session_token);

        const evicted = await reqJson(baseUrl, 'GET', `/api/exam-code/${examCode}/resume-state?candidateId=${st.ht}&attemptId=${attempt_id}&session_token=${session_token}`);
        assert.strictEqual(evicted.status, 409);

        const resumed = await reqJson(baseUrl, 'GET', `/api/exam-code/${examCode}/resume-state?candidateId=${st.ht}&attemptId=${attempt_id}&session_token=${newTok}`);
        assert.strictEqual(resumed.status, 200);
        assert.strictEqual(resumed.data.last_question_index, 1);

        // Terminate -> Admin Restart Exam -> Final submit -> Idempotent retry
        const termSub = await reqJson(baseUrl, 'POST', `/api/exam-code/${examCode}/submit`, {
          attemptId: attempt_id,
          session_token: newTok,
          hallTicket: st.ht,
          status: 'terminated',
          termination_reason: 'ZZ Real DB camera test',
          answers: ansPayload,
          codeAnswers: { [q3.id]: 'print("Hello Real DB")' },
        });
        assert.strictEqual(termSub.status, 200);

        const restartRes = await reqJson(baseUrl, 'POST', `/api/admin/attempts/${attempt_id}/allow-reentry`, {
          reason: 'ZZ Real DB restart verification',
        }, inspectorToken);
        assert.strictEqual(restartRes.status, 200, `allow-reentry failed (${restartRes.status}): ${JSON.stringify(restartRes.data)}`);
        assert.strictEqual(restartRes.data.success, true);

        const postRestart = await reqJson(baseUrl, 'GET', `/api/exam-code/${examCode}/start?hallTicket=${st.ht}`);
        assert.strictEqual(postRestart.status, 200);

        const sub1 = await reqJson(baseUrl, 'POST', `/api/exam-code/${examCode}/submit`, {
          attemptId: attempt_id,
          session_token: postRestart.data.session_token,
          hallTicket: st.ht,
          answers: ansPayload,
          codeAnswers: { [q3.id]: 'print("Hello Real DB")' },
        });
        assert.strictEqual(sub1.status, 200);
        assert.strictEqual(sub1.data.result.score, 10);

        const subRetry = await reqJson(baseUrl, 'POST', `/api/exam-code/${examCode}/submit`, {
          attemptId: attempt_id,
          session_token: postRestart.data.session_token,
          hallTicket: st.ht,
          answers: ansPayload,
        });
        assert.strictEqual(subRetry.status, 200);
        assert.strictEqual(subRetry.data.alreadySubmitted, true);
      } else {
        const sub = await reqJson(baseUrl, 'POST', `/api/exam-code/${examCode}/submit`, {
          attemptId: attempt_id,
          session_token,
          hallTicket: st.ht,
          answers: ansPayload,
          codeAnswers: { [q3.id]: 'print("Hello Real DB")' },
        });
        assert.strictEqual(sub.status, 200);
        assert.strictEqual(sub.data.result.score, 10);
      }
    }
    console.log(`✅ 4. Real Supabase 5-student flow passed (${optionOrders.size} shuffled variants, 10/10 real DB grading, re-entry & Restart Exam verified).`);

    // 5. Issue inbox, answer sheet & CSV export
    const issCreate = await reqJson(baseUrl, 'POST', '/api/v1/inspector/report-issue', {
      examCode,
      hallTicket: students[0].ht,
      studentName: students[0].name,
      issueType: 'technical',
      details: 'ZZ Real DB issue check',
      severity: 'info',
    });
    assert.strictEqual(issCreate.status, 200);

    const issList = await reqJson(baseUrl, 'GET', `/api/v1/inspector/issues?examCode=${examCode}`, undefined, inspectorToken);
    assert.strictEqual(issList.status, 200);
    assert.ok(issList.data.issues.length >= 1);
    issueId = issList.data.issues[0].id;

    const issResolve = await reqJson(baseUrl, 'PATCH', `/api/v1/inspector/issues/${issueId}/resolve`, { status: 'resolved' }, adminToken);
    assert.strictEqual(issResolve.status, 200);

    const sheetRes = await reqJson(baseUrl, 'GET', `/api/admin/results/${attemptIds[0]}/answer-sheet`, undefined, inspectorToken);
    assert.strictEqual(sheetRes.status, 200);
    assert.strictEqual(sheetRes.data.items.filter((x) => x.status === 'correct').length, 2);

    const csvRes = await reqJson(baseUrl, 'GET', `/api/admin/results/export?examCode=${examCode}&format=csv`, undefined, adminToken);
    assert.strictEqual(csvRes.status, 200);
    assert.ok(String(csvRes.data).includes(`ZZRE${suffix}1`));
    console.log('✅ 5. Live issue inbox, Answer Sheet & CSV export verified on real Supabase.');
  } finally {
    // Cleanup ONLY ZZRE temporary rows in FK-safe reverse order
    try { await supabase.from('proctor_logs').delete().eq('exam_id', examCode); } catch {}
    try { await supabase.from('results').delete().eq('exam_code', examCode); } catch {}
    try { await supabase.from('exam_code_attempts').delete().eq('exam_code', examCode); } catch {}
    try { await supabase.from('questions_ec').delete().eq('exam_code', examCode); } catch {}
    try { await supabase.from('exam_codes').delete().eq('exam_code', examCode); } catch {}
    if (studentIds.length > 0) {
      try { await supabase.from('students').delete().in('id', studentIds); } catch {}
    }
    try { await supabase.from('audit_log').delete().eq('target_id', issueId); } catch {}
    for (const aId of attemptIds) {
      try { await supabase.from('audit_log').delete().eq('target_id', aId); } catch {}
    }
    if (collegeId !== null) {
      try { await supabase.from('colleges').delete().eq('id', collegeId); } catch {}
    }
    server.close();
  }

  const postCounts = {
    colleges: await countRows('colleges'),
    students: await countRows('students'),
    exam_codes: await countRows('exam_codes'),
    questions_ec: await countRows('questions_ec'),
    exam_code_attempts: await countRows('exam_code_attempts'),
  };
  console.log('🧹 Post-cleanup real Supabase row counts:', postCounts);
  assert.deepStrictEqual(postCounts, preCounts, 'Real DB table counts must return identically to pre-test counts after temp cleanup');
  console.log('\n🎉 REAL SUPABASE E2E VERIFICATION PASSED WITH ZERO LEFTOVER DATA!');
  process.exit(0);
})().catch((err) => {
  console.error('❌ Real Supabase E2E failed:', err);
  process.exit(1);
});
