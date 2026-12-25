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

async function main() {
  console.log('================================================================');
  console.log('🛡️  PHASE 1–7 MASTER RULES VERIFICATION SUITE (MOCK DB)');
  console.log('================================================================');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const adminToken = jwt.sign(
    { adminId: 'admin-master-1', username: 'masteradmin', email: 'admin@logicwhilelire.com', role: 'super_admin' },
    getAdminJwtSecret(),
    { expiresIn: '2h' }
  );

  try {
    await supabase.from('colleges').insert({
      id: 995,
      college_name: 'Master Test College',
      college_code: 'MTC',
      is_active: true,
    });

    // CAM-1..3: Per-exam configurable proctoring settings saved via create-exam-wizard
    const wizRes = await requestJson(
      baseUrl,
      'POST',
      '/api/admin/create-exam-wizard',
      {
        college_id: 995,
        branch: 'CSE',
        passout_year: 2028,
        section_ids: ['A'],
        exam_name: 'Camera Rules Verification Exam',
        code: 'GR-CAM-RULES1',
        subject: 'Computer Science',
        duration_minutes: 30,
        total_marks: 2,
        passing_marks: 1,
        is_proctored: true,
        max_violations: 3,
        no_face_points: 1,
        multi_face_points: 2,
        look_away_warnings_per_violation: 3,
        look_away_points: 1,
        grace_period_seconds: 0,
        questions: [
          {
            question_text: '2 + 2 = ?',
            option_a: '3',
            option_b: '4',
            option_c: '5',
            option_d: '6',
            correct_answer: 'B',
            marks: 1,
            section: '01 Core',
            question_type: 'mcq',
          },
          {
            question_text: '3 + 3 = ?',
            option_a: '5',
            option_b: '6',
            option_c: '7',
            option_d: '8',
            correct_answer: 'B',
            marks: 1,
            section: '01 Core',
            question_type: 'mcq',
          },
        ],
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(wizRes.status, 200, `Wizard must succeed: ${JSON.stringify(wizRes.data)}`);

    const { data: qRows } = await supabase.from('questions_ec').select('id').eq('exam_code', 'GR-CAM-RULES1');
    const q1Id = qRows[0].id;

    // 1. Test Look-away: 1 warning -> 0 pt, 2 -> 0 pt, 3 -> 1 pt; then multi_face -> +2 pts (total 3 = auto-submit!)
    const attLookId = '00000000-0000-4000-8000-000000001001';
    await supabase.from('exam_code_attempts').insert({
      id: attLookId,
      exam_code: 'GR-CAM-RULES1',
      hall_ticket_no: '24MTC00001',
      student_name: 'Student One',
      status: 'in_progress',
      start_time: new Date().toISOString(),
    });

    const la1 = await requestJson(baseUrl, 'POST', '/api/exam-code/GR-CAM-RULES1/violation', {
      attemptId: attLookId,
      violationType: 'looking_away',
      notes: 'Looked away',
    });
    assert.strictEqual(la1.data.points_added, 0);
    assert.strictEqual(la1.data.warning_count, 1);
    assert.strictEqual(la1.data.violation_count, 0);

    const la2 = await requestJson(baseUrl, 'POST', '/api/exam-code/GR-CAM-RULES1/violation', {
      attemptId: attLookId,
      violationType: 'looking_away',
      notes: 'Looked away',
    });
    assert.strictEqual(la2.data.points_added, 0);
    assert.strictEqual(la2.data.warning_count, 2);

    const la3 = await requestJson(baseUrl, 'POST', '/api/exam-code/GR-CAM-RULES1/violation', {
      attemptId: attLookId,
      violationType: 'looking_away',
      notes: 'Looked away 3rd time',
    });
    assert.strictEqual(la3.data.points_added, 1, 'Every 3 look-away warnings must add 1 violation point');
    assert.strictEqual(la3.data.violation_count, 1);
    assert.strictEqual(la3.data.remaining_points, 2);
    assert.strictEqual(la3.data.auto_submitted, false);

    // Next multi-face adds 2 points -> 1 + 2 = 3 (max) -> exam closes and saved answers are submitted!
    const mf = await requestJson(baseUrl, 'POST', '/api/exam-code/GR-CAM-RULES1/violation', {
      attemptId: attLookId,
      violationType: 'multiple_faces',
      notes: 'Two faces detected',
      answers: { [q1Id]: 'B' },
    });
    assert.strictEqual(mf.data.points_added, 2);
    assert.strictEqual(mf.data.violation_count, 3);
    assert.strictEqual(mf.data.auto_submitted, true, 'Reaching max points must auto-submit and save answers');

    const { data: attClosed } = await supabase.from('exam_code_attempts').select('status, score, correct_count').eq('id', attLookId).maybeSingle();
    assert.strictEqual(attClosed.status, 'auto_submitted_violation');
    assert.strictEqual(attClosed.score, 1, 'Saved answer must be graded on max-violation close');
    assert.strictEqual(attClosed.correct_count, 1);
    console.log('  ✅ [CAM-2/3] Look-away (3 warnings = 1 pt), Multi-face (2 pts) & Max-points auto-submit grading verified');

    // 2. Test Camera Covered -> Immediate Suspend + Admin Restart restores answers cleanly
    const attSuspId = '00000000-0000-4000-8000-000000001002';
    await supabase.from('exam_code_attempts').insert({
      id: attSuspId,
      exam_code: 'GR-CAM-RULES1',
      hall_ticket_no: '24MTC00002',
      student_name: 'Student Two',
      status: 'in_progress',
      partial_answers: { [q1Id]: 'B' },
      start_time: new Date().toISOString(),
    });
    const covRes = await requestJson(baseUrl, 'POST', '/api/exam-code/GR-CAM-RULES1/violation', {
      attemptId: attSuspId,
      violationType: 'camera_covered',
      notes: 'Camera lens covered >3s',
    });
    assert.strictEqual(covRes.data.suspended, true, 'Covered/off camera must suspend exam immediately');
    const { data: attSusp } = await supabase.from('exam_code_attempts').select('status').eq('id', attSuspId).maybeSingle();
    assert.strictEqual(attSusp.status, 'suspended');

    const restartRes = await requestJson(
      baseUrl,
      'POST',
      '/api/admin/exam-codes/GR-CAM-RULES1/reset-attempt',
      { attemptId: attSuspId, preserveAnswers: true, reason: 'Camera cleared after review' },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(restartRes.status, 200, `Admin must restart suspended student: ${JSON.stringify(restartRes.data)}`);
    assert.strictEqual(restartRes.data.attempt.partial_answers[q1Id], 'B');
    console.log('  ✅ [CAM-8] Camera covered immediate suspend & Admin restart restoring answers verified');

    // 3. Test Grace Period (in_grace_period = true adds 0 points)
    const graceExam = await requestJson(
      baseUrl,
      'POST',
      '/api/admin/create-exam-wizard',
      {
        college_id: 995,
        branch: 'CSE',
        passout_year: 2028,
        section_ids: ['A'],
        exam_name: 'Grace Window Exam',
        code: 'GR-CAM-GRACE1',
        duration_minutes: 20,
        total_marks: 1,
        is_proctored: true,
        max_violations: 3,
        grace_period_seconds: 60,
        questions: [
          { question_text: '1+1=?', option_a: '1', option_b: '2', option_c: '3', option_d: '4', correct_answer: 'B', marks: 1, section: '01 Core', question_type: 'mcq' },
        ],
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(graceExam.status, 200);
    const attGraceId = '00000000-0000-4000-8000-000000001003';
    await supabase.from('exam_code_attempts').insert({
      id: attGraceId,
      exam_code: 'GR-CAM-GRACE1',
      hall_ticket_no: '24MTC00003',
      student_name: 'Student Three',
      status: 'in_progress',
      start_time: new Date().toISOString(),
    });
    const graceViol = await requestJson(baseUrl, 'POST', '/api/exam-code/GR-CAM-GRACE1/violation', {
      attemptId: attGraceId,
      violationType: 'no_face',
    });
    assert.strictEqual(graceViol.data.in_grace_period, true);
    assert.strictEqual(graceViol.data.points_added, 0);
    assert.strictEqual(graceViol.data.violation_count, 0);
    console.log('  ✅ [CAM-2] Per-exam grace_period_seconds prevents penalty inside grace window');

    console.log('\n🎉 ALL PHASE 1 MASTER RULES TESTS PASSED!\n');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (httpServer && httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Test failed:', err);
    process.exit(1);
  });
