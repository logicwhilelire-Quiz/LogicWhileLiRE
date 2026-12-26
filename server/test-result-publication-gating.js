process.env.NODE_ENV = 'test';
process.env.TEST_MOCK_ONLY = 'true';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-mock-jwt-key-2026-xyz';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test-admin-jwt-key-2026-abc';

const assert = require('assert');
const http = require('http');
const jwt = require('jsonwebtoken');

const { app, httpServer } = require('./dist/index.js');
const { supabase } = require('./dist/db/supabase');
const { getAdminJwtSecret } = require('./dist/middleware/adminAuth');

function requestJson(baseUrl, method, pathUrl, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(`${baseUrl}${pathUrl}`);
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: urlObj.hostname,
        port: urlObj.port,
        path: `${urlObj.pathname}${urlObj.search}`,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let data = {};
          try { data = JSON.parse(raw); } catch { data = { raw }; }
          resolve({ status: res.statusCode, headers: res.headers, data });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

(async () => {
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const port = httpServer.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    console.log('================================================================');
    console.log('🔒 RESULT PUBLICATION GATING & ADMIN CONTROL REGRESSION TESTS');
    console.log('================================================================\n');

    const adminToken = jwt.sign(
      { staff_id: 'admin-pub-1', id: 'admin-pub-1', username: 'admin', role: 'super_admin' },
      getAdminJwtSecret(),
      { expiresIn: '1h' }
    );
    const hallTicket = 'ZZPUB2028A01';
    const stuToken = jwt.sign(
      { studentId: 'stu-pub-01', hallTicket, role: 'student' },
      process.env.JWT_SECRET,
      { expiresIn: '1h' }
    );

    const csrfRes = await requestJson(baseUrl, 'GET', '/api/csrf-token');
    const csrfCookie = String(csrfRes.headers['set-cookie'] || '').split(',').map((c) => c.split(';')[0]).join('; ');
    const adminHeaders = {
      Authorization: `Bearer ${adminToken}`,
      'x-csrf-token': csrfRes.data.csrfToken,
      Cookie: csrfCookie,
    };

    await supabase.from('colleges').insert({
      id: 901,
      college_name: 'Publication Guard College',
      college_code: 'PGC',
      is_active: true,
    });

    await supabase.from('students').insert({
      id: 'stu-pub-01',
      name: 'Publish Check Student',
      email: 'pubcheck@pgc.edu',
      roll_number: hallTicket,
      hall_ticket: hallTicket,
      college_id: 901,
      college_name: 'Publication Guard College',
      branch: 'CSE',
      branch_code: 'CSE',
      section: 'A',
      passout_year: 2028,
      year_of_passing: 2028,
      is_active: true,
      is_verified: true,
      active_session_id: 'sess-pub-1',
    });

    // 1. Created exam defaults to results_published: true (immediate direct student scoring without Admin publish step)
    const createRes = await requestJson(baseUrl, 'POST', '/api/admin/exam-codes', {
      college_id: 901,
      exam_name: 'ZZ-TEST Publish Gate Exam',
      subject: 'CSE',
      branch: 'CSE',
      passout_year: 2028,
      section_ids: ['A'],
      duration_minutes: 30,
      total_questions: 2,
      start_time: new Date(Date.now() - 60_000).toISOString(),
      end_time: new Date(Date.now() + 3600_000).toISOString(),
    }, adminHeaders);
    assert.strictEqual(createRes.status, 201, `Create exam failed: ${JSON.stringify(createRes.data)}`);
    const examCode = createRes.data.exam_code?.exam_code || createRes.data.examCode?.exam_code || (typeof createRes.data.exam_code === 'string' ? createRes.data.exam_code : '');
    assert.ok(examCode, 'exam_code returned');
    const { data: createdExamRow } = await supabase.from('exam_codes').select('*').eq('exam_code', examCode).maybeSingle();
    assert.strictEqual(createdExamRow.results_published, true, 'Newly created exam MUST default results_published to true for direct student scoring');
    console.log('  ✅ [1] New exam defaults to results_published: true (direct scoring enabled)');

    await supabase.from('exam_codes').update({ is_launched: true, strict_section_lock: false, results_published: false }).eq('exam_code', examCode);

    const qId = 'q-pub-1';
    await supabase.from('questions_ec').insert({
      id: qId,
      exam_code: examCode,
      section: '01 Reasoning',
      topic: 'Reasoning',
      question_text: '2 + 2 = ?',
      question_type: 'mcq',
      option_a: '3',
      option_b: '4',
      option_c: '5',
      option_d: '6',
      correct_answer: 'B',
      marks: 5,
    });

    const attemptId = 'att-pub-01';
    const sessionToken = 'tok-pub-01';
    await supabase.from('exam_code_attempts').insert({
      id: attemptId,
      exam_code: examCode,
      hall_ticket_no: hallTicket,
      hall_ticket: hallTicket,
      student_id: 'stu-pub-01',
      student_name: 'Publish Check Student',
      college_name: 'Publication Guard College',
      branch: 'CSE',
      section: 'A',
      status: 'in_progress',
      session_token: sessionToken,
      start_time: new Date(Date.now() - 120_000).toISOString(),
    });

    // 2. Submitting an exam while results_published=false hides scores from submit payload
    const submitRes = await requestJson(baseUrl, 'POST', `/api/exam-code/${examCode}/submit`, {
      examCode,
      attemptId,
      session_token: sessionToken,
      answers: { [qId]: 'B' },
      timeTakenSeconds: 45,
    });
    assert.strictEqual(submitRes.status, 200);
    assert.strictEqual(submitRes.data?.result?.results_published, false, 'Submit payload must report results_published=false');
    assert.strictEqual(submitRes.data?.result?.score, null, 'Submit payload must NOT expose raw score while unpublished');
    assert.strictEqual(submitRes.data?.result?.correct_count, null, 'Submit payload must NOT expose correct_count while unpublished');
    console.log('  ✅ [2] Submit hides scores and sets results_published=false when Admin has not published');

    // 3. Result endpoint redacts unpublished score for student, exposes for Admin
    const stuResultHidden = await requestJson(baseUrl, 'GET', `/api/exam-code/${examCode}/result?hallTicket=${hallTicket}`, null, {
      Authorization: `Bearer ${stuToken}`,
    });
    assert.strictEqual(stuResultHidden.status, 200);
    assert.strictEqual(stuResultHidden.data?.data?.results_published, false);
    assert.strictEqual(stuResultHidden.data?.data?.score, null, 'Student result JSON must redact score before publish');

    const adminResultView = await requestJson(baseUrl, 'GET', `/api/exam-code/${examCode}/result?hallTicket=${hallTicket}`, null, adminHeaders);
    assert.strictEqual(adminResultView.status, 200);
    assert.strictEqual(adminResultView.data?.data?.score, 5, 'Admin must always see scored marks (5)');
    console.log('  ✅ [3] /result redacts score for student before publish while Admin sees full score');

    // 4. Student dashboard past_results & institutional report hide scores before publish
    const dashHidden = await requestJson(baseUrl, 'GET', '/api/student/dashboard', null, { Authorization: `Bearer ${stuToken}` });
    assert.strictEqual(dashHidden.status, 200);
    const pastRowHidden = (dashHidden.data?.past_results || []).find((r) => r.exam_code === examCode);
    assert.ok(pastRowHidden, 'Submitted attempt appears in past_results history');
    assert.strictEqual(pastRowHidden.results_published, false);
    assert.strictEqual(pastRowHidden.total_score, null, 'Dashboard past_results must NOT expose score before publish');
    assert.strictEqual(dashHidden.data?.rank?.overall_rank, null, 'Dashboard rank must stay null before publish');

    const stuReportHidden = await requestJson(baseUrl, 'GET', `/api/student/report/${hallTicket}`, null, { Authorization: `Bearer ${stuToken}` });
    assert.strictEqual(stuReportHidden.status, 200);
    assert.strictEqual(stuReportHidden.data?.hasAttempts, false, 'Student report must withhold unpublished attempt metrics');
    assert.strictEqual(stuReportHidden.data?.pending_publish_count, 1);

    const adminReportView = await requestJson(baseUrl, 'GET', `/api/student/report/${hallTicket}`, null, adminHeaders);
    assert.strictEqual(adminReportView.status, 200);
    assert.strictEqual(adminReportView.data?.hasAttempts, true, 'Admin institutional report sees completed attempt immediately');
    assert.strictEqual(adminReportView.data?.summary?.totalScore, 5);
    console.log('  ✅ [4] Dashboard history & Institutional Report withhold scores until Admin publishes');

    // 5. Admin publishes results -> Student sees full scores, ranks, and report
    const pubRes = await requestJson(baseUrl, 'POST', '/api/admin/results/toggle-publish', { examCode, publish: true }, adminHeaders);
    assert.strictEqual(pubRes.status, 200, `Publish toggle failed: ${JSON.stringify(pubRes.data)}`);
    assert.strictEqual(pubRes.data?.results_published, true);

    const dashPublished = await requestJson(baseUrl, 'GET', '/api/student/dashboard', null, { Authorization: `Bearer ${stuToken}` });
    const pastRowPub = (dashPublished.data?.past_results || []).find((r) => r.exam_code === examCode);
    assert.strictEqual(pastRowPub.results_published, true);
    assert.strictEqual(pastRowPub.total_score, 5, 'Dashboard shows score=5 once Admin publishes');
    assert.strictEqual(pastRowPub.correct_count, 1);

    const stuResultPub = await requestJson(baseUrl, 'GET', `/api/exam-code/${examCode}/result?hallTicket=${hallTicket}`, null, {
      Authorization: `Bearer ${stuToken}`,
    });
    assert.strictEqual(stuResultPub.data?.data?.results_published, true);
    assert.strictEqual(stuResultPub.data?.data?.score, 5);

    const stuReportPub = await requestJson(baseUrl, 'GET', `/api/student/report/${hallTicket}`, null, { Authorization: `Bearer ${stuToken}` });
    assert.strictEqual(stuReportPub.data?.hasAttempts, true);
    assert.strictEqual(stuReportPub.data?.summary?.totalScore, 5);
    console.log('  ✅ [5] After Admin publishes, Dashboard, Result, and Report show full scores accurately');

    // 6. Admin hides results again -> Student sees Pending again
    const hideRes = await requestJson(baseUrl, 'POST', '/api/admin/results/toggle-publish', { examCode, publish: false }, adminHeaders);
    assert.strictEqual(hideRes.status, 200);
    assert.strictEqual(hideRes.data?.results_published, false);
    const dashRehidden = await requestJson(baseUrl, 'GET', '/api/student/dashboard', null, { Authorization: `Bearer ${stuToken}` });
    const pastRowRehidden = (dashRehidden.data?.past_results || []).find((r) => r.exam_code === examCode);
    assert.strictEqual(pastRowRehidden.results_published, false);
    assert.strictEqual(pastRowRehidden.total_score, null);
    console.log('  ✅ [6] Re-hiding results via Admin immediately locks student scores again\n');
  } finally {
    try { httpServer.close(); } catch {}
    process.exit(0);
  }
})().catch((err) => {
  console.error('❌ Result publication gating test failed:', err);
  process.exit(1);
});
