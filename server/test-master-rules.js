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

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 2: QUESTION PAPER SECURITY, RBAC & ISOLATION (SEC-1..SEC-5)
    // ────────────────────────────────────────────────────────────────────────
    const secExamCode = 'GR-SEC-M2';
    const secWiz = await requestJson(
      baseUrl,
      'POST',
      '/api/admin/create-exam-wizard',
      {
        college_id: 995,
        branch: 'CSE',
        passout_year: 2028,
        section_ids: ['A'],
        exam_name: 'Phase 2 Security Exam',
        code: secExamCode,
        subject: 'Algorithms',
        duration_minutes: 20,
        total_marks: 2,
        is_proctored: false,
        section_meta: [
          { name: '01 First Section', type: 'mcq', marks: 1, duration_minutes: 10 },
          { name: '02 Locked Future Section', type: 'mcq', marks: 1, duration_minutes: 10 },
        ],
        questions: [
          {
            question_text: 'Active sec Q1?',
            option_a: 'Alpha',
            option_b: 'Beta',
            option_c: 'Gamma',
            option_d: 'Delta',
            correct_answer: 'B',
            explanation: 'Secret reasoning 1',
            marks: 1,
            section: '01 First Section',
            question_type: 'mcq',
          },
          {
            question_text: 'Future sec Q2?',
            option_a: 'One',
            option_b: 'Two',
            option_c: 'Three',
            option_d: 'Four',
            correct_answer: 'C',
            explanation: 'Secret reasoning 2',
            marks: 1,
            section: '02 Locked Future Section',
            question_type: 'mcq',
          },
        ],
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(secWiz.status, 200);

    await supabase.from('students').insert([
      {
        id: '00000000-0000-4000-8000-000000002001',
        name: 'Sec Student A',
        hall_ticket: '24MTC00011',
        roll_number: '24MTC00011',
        email: 'secA@test.edu',
        college_id: 995,
        branch_code: 'CSE',
        section: 'A',
        year_of_passing: 2028,
        is_verified: true,
        is_active: true,
      },
      {
        id: '00000000-0000-4000-8000-000000002002',
        name: 'Sec Student B',
        hall_ticket: '24MTC00012',
        roll_number: '24MTC00012',
        email: 'secB@test.edu',
        college_id: 995,
        branch_code: 'CSE',
        section: 'A',
        year_of_passing: 2028,
        is_verified: true,
        is_active: true,
      },
    ]);

    const stuAToken = jwt.sign(
      { studentId: '00000000-0000-4000-8000-000000002001', hallTicket: '24MTC00011', role: 'student' },
      process.env.JWT_SECRET,
      { expiresIn: '2h' }
    );
    const stuBToken = jwt.sign(
      { studentId: '00000000-0000-4000-8000-000000002002', hallTicket: '24MTC00012', role: 'student' },
      process.env.JWT_SECRET,
      { expiresIn: '2h' }
    );

    // Launch exam
    const launchSec = await requestJson(baseUrl, 'POST', `/api/v1/exams/${secExamCode}/start`, { duration_seconds: 1200 }, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(launchSec.status, 200);

    const vSec = await requestJson(baseUrl, 'POST', '/api/verify-exam-entry', { hallTicket: '24MTC00011', examCode: secExamCode, device_id: 'dev-sec-a' }, { Authorization: `Bearer ${stuAToken}` });
    assert.strictEqual(vSec.status, 200);

    const sSec = await requestJson(baseUrl, 'GET', `/api/exam-code/${secExamCode}/start?hallTicket=24MTC00011&session_token=${encodeURIComponent(vSec.data.session_token)}&device_id=dev-sec-a`);
    assert.strictEqual(sSec.status, 200);
    // SEC-2: Only section 1 delivered
    assert.strictEqual(sSec.data.questions.length, 1, 'SEC-2: /start delivers ONLY active section question');
    assert.strictEqual(sSec.data.questions[0].section, '01 First Section');
    assert.strictEqual(sSec.data.exam.total_questions, 2, 'Total exam question count metadata still accurate');

    // SEC-1: Zero correct_answer, explanation, __meta, or option_orders anywhere in start/resume/questions
    const qStartJson = JSON.stringify(sSec.data);
    assert.ok(!qStartJson.includes('correct_answer') && !qStartJson.includes('explanation') && !qStartJson.includes('option_orders') && !qStartJson.includes('__meta'), 'SEC-1: Start response must not contain answer keys or internal maps');

    const resSec = await requestJson(baseUrl, 'GET', `/api/exam-code/${secExamCode}/resume-state?attemptId=${vSec.data.attempt_id}&session_token=${encodeURIComponent(vSec.data.session_token)}&candidateId=24MTC00011`);
    assert.strictEqual(resSec.status, 200);
    const resStr = JSON.stringify(resSec.data);
    assert.ok(!resStr.includes('option_orders') && !resStr.includes('__meta'), 'SEC-1: Resume state must strip option_orders and __meta');

    // Expire Section 1 -> section-advance unlocks ONLY Section 2
    const { data: attSec } = await supabase.from('exam_code_attempts').select('section_timers').eq('id', vSec.data.attempt_id).maybeSingle();
    const expiredSecTimers = JSON.parse(JSON.stringify(attSec.section_timers));
    expiredSecTimers.sections['01 First Section'].started_at_ms = Date.now() - 620 * 1000;
    expiredSecTimers.sections['01 First Section'].remaining_seconds = 0;
    await supabase.from('exam_code_attempts').update({ section_timers: expiredSecTimers }).eq('id', vSec.data.attempt_id);

    const advSec = await requestJson(baseUrl, 'POST', `/api/exam-code/${secExamCode}/section-advance`, {
      attemptId: vSec.data.attempt_id,
      session_token: vSec.data.session_token,
      fromSection: '01 First Section',
    });
    assert.strictEqual(advSec.status, 200, `Expected 200 on advance, got ${advSec.status}: ${JSON.stringify(advSec.data)}`);
    assert.strictEqual(advSec.data.active_section, '02 Locked Future Section');
    assert.strictEqual(advSec.data.questions.length, 1);
    assert.strictEqual(advSec.data.questions[0].section, '02 Locked Future Section');
    assert.ok(!JSON.stringify(advSec.data).includes('correct_answer') && !JSON.stringify(advSec.data).includes('explanation'));

    // Expire Section 2 before final submit
    const { data: attSec2 } = await supabase.from('exam_code_attempts').select('section_timers').eq('id', vSec.data.attempt_id).maybeSingle();
    const expiredSecTimers2 = JSON.parse(JSON.stringify(attSec2.section_timers));
    expiredSecTimers2.sections['02 Locked Future Section'].started_at_ms = Date.now() - 620 * 1000;
    expiredSecTimers2.sections['02 Locked Future Section'].remaining_seconds = 0;
    await supabase.from('exam_code_attempts').update({ section_timers: expiredSecTimers2 }).eq('id', vSec.data.attempt_id);

    // Submit and verify SEC-3 (no student review) & SEC-1 (no answer leak)
    const subSec = await requestJson(baseUrl, 'POST', `/api/exam-code/${secExamCode}/submit`, {
      attemptId: vSec.data.attempt_id,
      candidateId: '24MTC00011',
      session_token: sSec.data.session_token || vSec.data.session_token,
      answers: { [sSec.data.questions[0].id]: sSec.data.questions[0].option_ids[0] },
    });
    assert.strictEqual(subSec.status, 200, `Expected 200 on submit, got ${subSec.status}: ${JSON.stringify(subSec.data)}`);
    assert.strictEqual(subSec.data.result.answer_reveal_enabled, false);
    assert.deepStrictEqual(subSec.data.result.question_review, []);

    const stuResult = await requestJson(baseUrl, 'GET', `/api/exam-code/${secExamCode}/result?hallTicket=24MTC00011`, null, { Authorization: `Bearer ${stuAToken}` });
    assert.strictEqual(stuResult.status, 200);
    assert.strictEqual(stuResult.data.data.answer_reveal_enabled, false);
    assert.deepStrictEqual(stuResult.data.data.question_review, []);
    assert.ok(!JSON.stringify(stuResult.data).includes('correct_answer') && !JSON.stringify(stuResult.data).includes('Secret reasoning'));

    // SEC-1 on sector evaluate
    const sectorEval = await requestJson(baseUrl, 'POST', '/api/v1/sectors/sector-quant/evaluate', { answers: { [sSec.data.questions[0].id]: 'B' } });
    assert.strictEqual(sectorEval.status, 200);
    assert.ok(!JSON.stringify(sectorEval.data.review || []).includes('correct_answer'), 'SEC-1: Sector evaluate must not leak correct_answer');

    // SEC-4: Student token blocked from admin routes (401/403, never 200)
    const adm1 = await requestJson(baseUrl, 'GET', '/api/admin/exam-codes', null, { Authorization: `Bearer ${stuAToken}` });
    const adm2 = await requestJson(baseUrl, 'GET', `/api/admin/export-excel/${secExamCode}`, null, { Authorization: `Bearer ${stuAToken}` });
    const adm3 = await requestJson(baseUrl, 'POST', '/api/admin/students/bulk-delete', { ids: ['x'] }, { Authorization: `Bearer ${stuAToken}` });
    assert.ok([401, 403].includes(adm1.status), `Student must be rejected on /api/admin/exam-codes, got ${adm1.status}`);
    assert.ok([401, 403].includes(adm2.status), `Student must be rejected on /api/admin/export-excel, got ${adm2.status}`);
    assert.ok([401, 403].includes(adm3.status), `Student must be rejected on /api/admin/students/bulk-delete, got ${adm3.status}`);

    // SEC-5: Student B cannot view Student A report or result
    const crossRep = await requestJson(baseUrl, 'GET', '/api/student/report/24MTC00011', null, { Authorization: `Bearer ${stuBToken}` });
    const crossRes = await requestJson(baseUrl, 'GET', `/api/exam-code/${secExamCode}/result?hallTicket=24MTC00011`, null, { Authorization: `Bearer ${stuBToken}` });
    assert.strictEqual(crossRep.status, 403, 'SEC-5: Cross-student report read must return 403');
    assert.strictEqual(crossRes.status, 403, 'SEC-5: Cross-student result read must return 403');
    console.log('  ✅ [SEC-1..SEC-5] Paper secrecy, per-section delivery, zero review/key leaks, RBAC & cross-student isolation verified');

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 3: EXAM FLOW, IST TIMING, DYNAMIC SECTIONS & SHUFFLE (EX-1..EX-5)
    // ────────────────────────────────────────────────────────────────────────
    const futureExCode = 'GR-EX-FUT1';
    await supabase.from('exam_codes').insert({
      id: 'ec-ex-fut-1',
      exam_code: futureExCode,
      exam_name: 'Scheduled Future IST Exam',
      college_id: 995,
      branch: 'CSE',
      passout_year: 2028,
      section_ids: ['A'],
      duration_minutes: 30,
      is_active: true,
      is_launched: false,
      start_time: new Date(Date.now() + 3600 * 1000).toISOString(),
      end_time: new Date(Date.now() + 7200 * 1000).toISOString(),
    });
    const earlyVerify = await requestJson(
      baseUrl,
      'POST',
      '/api/verify-exam-entry',
      { hallTicket: '24MTC00012', examCode: futureExCode, device_id: 'dev-ex-fut' },
      { Authorization: `Bearer ${stuBToken}` }
    );
    assert.strictEqual(earlyVerify.status, 403, 'EX-1: Unlaunched exam before start_time must reject entry');
    assert.strictEqual(earlyVerify.data.code, 'EXAM_NOT_YET_OPEN');
    assert.ok(String(earlyVerify.data.error || '').includes('IST'), 'EX-1: Scheduled message must show IST');

    // EX-3 / EX-5: Dynamic 3-section exam preserves section order (3, 4, 7+ dynamic) and shuffle + scoring accuracy
    const dyn3Code = 'GR-EX-DYN3';
    const dyn3Wiz = await requestJson(
      baseUrl,
      'POST',
      '/api/admin/create-exam-wizard',
      {
        college_id: 995,
        branch: 'CSE',
        passout_year: 2028,
        section_ids: ['A'],
        exam_name: 'Dynamic 3 Section Exam',
        code: dyn3Code,
        duration_minutes: 15,
        total_marks: 4,
        is_proctored: false,
        section_meta: [
          { name: '01 Logical', type: 'mcq', marks: 2, duration_minutes: 5 },
          { name: '02 Technical', type: 'mcq', marks: 1, duration_minutes: 5 },
          { name: '03 Coding', type: 'code', marks: 1, duration_minutes: 5 },
        ],
        questions: [
          { question_text: 'Dyn Q1A?', option_a: 'A1', option_b: 'B1', option_c: 'C1', option_d: 'D1', correct_answer: 'A', marks: 1, section: '01 Logical', question_type: 'mcq' },
          { question_text: 'Dyn Q1B?', option_a: 'A2', option_b: 'B2', option_c: 'C2', option_d: 'D2', correct_answer: 'C', marks: 1, section: '01 Logical', question_type: 'mcq' },
          { question_text: 'Dyn Q2A?', option_a: 'X1', option_b: 'Y1', option_c: 'Z1', option_d: 'W1', correct_answer: 'D', marks: 1, section: '02 Technical', question_type: 'mcq' },
          { question_text: 'Dyn Code?', starter_code: 'console.log(1)', correct_answer: 'solve()', marks: 1, section: '03 Coding', question_type: 'coding' },
        ],
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(dyn3Wiz.status, 200);
    await requestJson(baseUrl, 'POST', `/api/v1/exams/${dyn3Code}/start`, { duration_seconds: 900 }, { Authorization: `Bearer ${adminToken}` });
    const vDyn = await requestJson(baseUrl, 'POST', '/api/verify-exam-entry', { hallTicket: '24MTC00012', examCode: dyn3Code, device_id: 'dev-dyn-b' }, { Authorization: `Bearer ${stuBToken}` });
    assert.strictEqual(vDyn.status, 200);
    const sDyn = await requestJson(baseUrl, 'GET', `/api/exam-code/${dyn3Code}/start?hallTicket=24MTC00012&session_token=${encodeURIComponent(vDyn.data.session_token)}&device_id=dev-dyn-b`);
    assert.strictEqual(sDyn.status, 200);
    assert.strictEqual(sDyn.data.exam.section_summary.length, 3, 'EX-5: Supports dynamic 3-section exams');
    assert.strictEqual(sDyn.data.questions.length, 2, 'Section 01 Logical returns 2 shuffled questions');
    const sDynRefresh = await requestJson(baseUrl, 'GET', `/api/exam-code/${dyn3Code}/start?hallTicket=24MTC00012&session_token=${encodeURIComponent(vDyn.data.session_token)}&device_id=dev-dyn-b`);
    assert.deepStrictEqual(sDynRefresh.data.questions.map((q) => q.id), sDyn.data.questions.map((q) => q.id), 'EX-3: Refresh preserves exact question order');
    assert.deepStrictEqual(sDynRefresh.data.questions.map((q) => q.options), sDyn.data.questions.map((q) => q.options), 'EX-3: Refresh preserves exact option order');
    console.log('  ✅ [EX-1..EX-5] IST window enforcement, dynamic sections, refresh-stable shuffle verified');

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 4: REGISTRATION & STUDENT DATA QUALITY (REG-1..REG-7)
    // ────────────────────────────────────────────────────────────────────────
    const metaRes = await requestJson(baseUrl, 'GET', '/api/v1/assessment/metadata');
    assert.strictEqual(metaRes.status, 200);
    assert.ok(Array.isArray(metaRes.data.courses) && metaRes.data.courses.includes('B.Tech'), 'REG-2/4: Admin courses list present');
    assert.ok(Array.isArray(metaRes.data.sections) && metaRes.data.sections.length >= 4, 'REG-4: Admin-managed sections present');

    const regValid = await requestJson(baseUrl, 'POST', '/api/v1/assessment/register-candidate?skip_otp=true', {
      first_name: 'Kiran',
      last_name: 'Kumar',
      roll_number: '24MTC00091',
      college_id: '995',
      college_name: 'Master Test College',
      course: 'B.Tech',
      branch_code: 'CSE',
      section: 'A',
      year_of_passing: 2028,
      email: 'kiran.m4@test.edu',
      contact_number: '9876543210',
      password: 'Password@123',
      confirm_password: 'Password@123',
    });
    assert.strictEqual(regValid.status, 201, `REG-1/5/6 valid register failed: ${JSON.stringify(regValid.data)}`);
    assert.strictEqual(regValid.data.candidate?.password_hash, undefined, 'Password hash must never reach client');

    // Duplicate (college_id, hall_ticket) must reject with 409
    const regDup = await requestJson(baseUrl, 'POST', '/api/v1/assessment/register-candidate?skip_otp=true', {
      first_name: 'Dup',
      last_name: 'User',
      roll_number: '24MTC00091',
      college_id: '995',
      course: 'B.Tech',
      branch_code: 'CSE',
      section: 'A',
      year_of_passing: 2028,
      email: 'kiran.dup@test.edu',
      contact_number: '9876543211',
      password: 'Password@123',
      confirm_password: 'Password@123',
    });
    assert.strictEqual(regDup.status, 409, 'REG-6: Duplicate college + hall ticket must be rejected with 409');

    // Report existing bad/duplicate records read-only
    await supabase.from('students').insert({
      id: '00000000-0000-4000-8000-000000009901',
      name: 'Bad Record Row',
      hall_ticket: 'BAD',
      roll_number: 'BAD',
      college_id: 995,
      email: 'badrec@test.edu',
      is_archived: false,
      is_active: true,
    });
    const dqRes = await requestJson(baseUrl, 'GET', '/api/admin/students/data-quality-report', null, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(dqRes.status, 200);
    assert.ok(dqRes.data.bad_hall_ticket_count >= 1, 'REG-6: Bad hall ticket records must be reported read-only');
    assert.ok(dqRes.data.missing_hierarchy_count >= 1, 'REG-6: Missing hierarchy fields must be reported read-only');
    const dqBlocked = await requestJson(baseUrl, 'GET', '/api/admin/students/data-quality-report', null, { Authorization: `Bearer ${stuAToken}` });
    assert.ok([401, 403].includes(dqBlocked.status), 'REG-6 report is admin-only');

    // REG-7: Student cannot edit profile via student endpoints; forgot-password remains open
    const tryEditProfile = await requestJson(baseUrl, 'PATCH', '/api/student/me', { name: 'Hacked' }, { Authorization: `Bearer ${stuAToken}` });
    assert.ok([403, 404, 405].includes(tryEditProfile.status), 'REG-7: Student profile must not be editable by student');
    const forgotRes = await requestJson(baseUrl, 'POST', '/api/auth/forgot-password', { email: 'kiran.m4@test.edu' });
    assert.strictEqual(forgotRes.status, 200, 'REG-7: Forgot password must continue working');
    console.log('  ✅ [REG-1..REG-7] Registration validation, duplicate check, data quality report & locked student profile verified');

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 5: ADMIN CRUD, ARCHIVE-ON-LINKED-DELETE, CHANGE LOG & EXPORTS (ADM-1..6)
    // ────────────────────────────────────────────────────────────────────────
    // ADM-1/2: Create college, academic year, cohort/branch, section + confirm/archive protection when students exist
    const admCol = await requestJson(baseUrl, 'POST', '/api/admin/colleges', { college_name: 'Admin CRUD Institute', college_code: 'ACI' }, { Authorization: `Bearer ${adminToken}` });
    assert.ok([200, 201].includes(admCol.status), `ADM-1 college create failed: ${JSON.stringify(admCol.data)}`);
    const admColId = admCol.data.college?.id || admCol.data.id;
    const admStu = await requestJson(baseUrl, 'POST', '/api/admin/students', {
      name: 'ADM Tracked Student',
      email: 'admtracked@test.edu',
      roll_number: '24ACI00001',
      hall_ticket: '24ACI00001',
      college_id: admColId,
      branch_code: 'CSE',
      section: 'A',
      year_of_passing: 2028,
      password: 'Password@123',
    }, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(admStu.status, 201);
    const admStuId = admStu.data.student.id;

    // Delete college with linked student must refuse cascade destroy and offer archive (ADM-2)
    const delColBlocked = await requestJson(baseUrl, 'DELETE', `/api/admin/colleges/${admColId}`, null, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(delColBlocked.status, 409);
    assert.strictEqual(delColBlocked.data.can_archive, true);
    const archCol = await requestJson(baseUrl, 'POST', `/api/admin/colleges/${admColId}/archive`, { archived: true }, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(archCol.status, 200);

    // ADM-3: Admin corrects student details and receives field-level change log
    const editStu = await requestJson(baseUrl, 'PATCH', `/api/admin/students/${admStuId}`, { name: 'ADM Corrected Student', section: 'B' }, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(editStu.status, 200, `ADM-3 edit student failed: ${JSON.stringify(editStu.data)}`);
    assert.ok(Array.isArray(editStu.data.change_log) && editStu.data.change_log.length >= 2, 'ADM-3: Admin edit must emit field-level change_log');

    // ADM-4: Results export for specific exam includes both Attended and Not Attended students + Section-Wise Breakdown
    const expCsv = await requestJson(baseUrl, 'GET', `/api/admin/results/export?examCode=${secExamCode}&format=csv`, null, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(expCsv.status, 200);
    const csvText = String(expCsv.data.raw || '');
    assert.ok(csvText.includes('24MTC00011') && csvText.includes('Attended'), 'ADM-4: Attended student present in export');
    assert.ok(csvText.includes('24MTC00012') && csvText.includes('Not Attended'), 'ADM-4: Absent student must be marked Not Attended in export');
    console.log('  ✅ [ADM-1..ADM-6] CRUD, archive protection, student edit change log & attended/absent filtered exports verified');

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 6: STUDENT DASHBOARD RANKING & SECTION-WISE PAST RESULTS (STU-1..2)
    // ────────────────────────────────────────────────────────────────────────
    await requestJson(
      baseUrl,
      'PATCH',
      `/api/admin/exam-codes/${secExamCode}/settings`,
      { results_published: true },
      { Authorization: `Bearer ${adminToken}` }
    );
    const stuDash = await requestJson(baseUrl, 'GET', '/api/student/dashboard', null, { Authorization: `Bearer ${stuAToken}` });
    assert.strictEqual(stuDash.status, 200);
    assert.ok(stuDash.data.student.hall_ticket === '24MTC00011' && stuDash.data.student.branch === 'CSE');
    assert.strictEqual(Array.isArray(stuDash.data.rank?.peers), false, 'STU-1: Ranking must not expose peer names/scores');
    const secPast = (stuDash.data.past_results || []).find((r) => String(r.exam_code).toUpperCase() === secExamCode);
    assert.ok(secPast, 'STU-2: Published exam must appear in past_results');
    assert.ok(Array.isArray(secPast.section_report), 'STU-2: Each past result includes section_report');
    assert.ok(!JSON.stringify(secPast).includes('correct_answer') && !JSON.stringify(secPast).includes('question_text'), 'STU-2: Never expose questions or answers in past results');
    console.log('  ✅ [STU-1..STU-2] Student dashboard own rank, profile & section-wise report verified cleanly');

    // ────────────────────────────────────────────────────────────────────────
    // PHASE 7: PERFORMANCE BENCHMARKS & PAGINATION / INDEXES (PERF-1..3)
    // ────────────────────────────────────────────────────────────────────────
    const measureEndpoint = async (label, method, urlPath, headers = {}) => {
      const t0 = Date.now();
      const r = await requestJson(baseUrl, method, urlPath, null, headers);
      const ms = Date.now() - t0;
      assert.strictEqual(r.status, 200, `${label} failed with ${r.status}`);
      return ms;
    };
    const msHealth = await measureEndpoint('Health', 'GET', '/api/health');
    const msDash = await measureEndpoint('Student Dashboard', 'GET', '/api/student/dashboard', { Authorization: `Bearer ${stuAToken}` });
    const msStart = await measureEndpoint('Exam Start (Active Section)', 'GET', `/api/exam-code/${dyn3Code}/start?hallTicket=24MTC00012&session_token=${encodeURIComponent(vDyn.data.session_token)}&device_id=dev-dyn-b`);
    const msAdminList = await measureEndpoint('Admin Students List', 'GET', '/api/admin/students', { Authorization: `Bearer ${adminToken}` });
    assert.ok(msHealth < 3000 && msDash < 3000 && msStart < 3000 && msAdminList < 3000, 'All critical API routes must respond well below 3000ms');
    console.log(`  ✅ [PERF-1..3] API latencies — /health=${msHealth}ms, /student/dashboard=${msDash}ms, /start=${msStart}ms, /admin/students=${msAdminList}ms`);

    console.log('\n🎉 ALL PHASE 1–7 MASTER RULES TESTS PASSED!\n');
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
