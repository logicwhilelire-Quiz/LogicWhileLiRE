'use strict';

process.env.PORT = '0';
process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-mock-jwt-key-2026-xyz';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test-admin-jwt-key-2026-abc';

const assert = require('assert');
const jwt = require('jsonwebtoken');

const { supabase } = require('./dist/db/supabase');
const { httpServer } = require('./dist/index.js');

async function reqJson(baseUrl, method, reqPath, body = null, headers = {}) {
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

(async () => {
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  console.log('================================================================');
  console.log('📊 STUDENT HIGHLIGHTS, RANKING, SCHEDULE & ADMIN REPORTS TESTS');
  console.log('================================================================\n');

  try {
    const adminToken = jwt.sign(
      { staff_id: 'ADM-RPT', id: 'ADM-RPT', username: 'admin', role: 'super_admin' },
      process.env.ADMIN_JWT_SECRET,
      { expiresIn: '1h' }
    );

    const colId = 99;
    await supabase.from('colleges').insert({ id: colId, college_name: 'Rank Test Institute', college_code: 'RTI', is_active: true });

    const stu1 = {
      id: 'stu-hr-1',
      college_id: colId,
      college_name: 'Rank Test Institute',
      name: 'Alice Rank',
      roll_number: '28HR001',
      hall_ticket: '28HR001',
      email: 'hr1@test.local',
      is_verified: true,
      is_active: true,
    };
    const stu2 = {
      id: 'stu-hr-2',
      college_id: colId,
      college_name: 'Rank Test Institute',
      name: 'Bob Terminated',
      roll_number: '28HR002',
      hall_ticket: '28HR002',
      email: 'hr2@test.local',
      is_verified: true,
      is_active: true,
    };
    await supabase.from('students').insert([stu1, stu2]);

    const examCode = 'ZZ-RPT-101';
    const futureStart = new Date(Date.now() + 3600000 * 5).toISOString();
    const futureEnd = new Date(Date.now() + 3600000 * 24).toISOString();
    await supabase.from('exam_codes').insert({
      id: 909,
      exam_code: examCode,
      exam_name: 'Rank & Answer Sheet Qualifier',
      subject: 'Aptitude',
      college_id: colId,
      duration_minutes: 60,
      is_active: true,
      is_launched: true,
      started_at: new Date().toISOString(),
      start_time: futureStart,
      end_time: futureEnd,
      results_published: true,
      total_questions: 2,
      max_score: 2,
    });

    await supabase.from('questions_ec').insert([
      {
        id: 'q-hr-1',
        exam_code: examCode,
        question: 'Capital of France?',
        option_a: 'Berlin',
        option_b: 'Paris',
        option_c: 'Rome',
        option_d: 'Madrid',
        correct_answer: 'B',
        marks: 1,
        section: 'Reasoning Ability',
        question_type: 'mcq',
        explanation: 'Paris is the capital of France.',
      },
      {
        id: 'q-hr-2',
        exam_code: examCode,
        question: 'Binary of 5?',
        option_a: '101',
        option_b: '110',
        option_c: '111',
        option_d: '100',
        correct_answer: 'A',
        marks: 1,
        section: 'Technical Ability',
        question_type: 'mcq',
        explanation: '5 in base 2 is 101.',
      },
    ]);

    // 1. Schedule start_time is in future, but exam IS admin-launched -> student entry must succeed
    const stu1Tok = jwt.sign(
      { studentId: stu1.id, id: stu1.id, hallTicket: stu1.hall_ticket, role: 'student' },
      process.env.JWT_SECRET,
      { expiresIn: '1h' }
    );
    const stu2Tok = jwt.sign(
      { studentId: stu2.id, id: stu2.id, hallTicket: stu2.hall_ticket, role: 'student' },
      process.env.JWT_SECRET,
      { expiresIn: '1h' }
    );
    const entryRes = await reqJson(
      baseUrl,
      'POST',
      '/api/verify-exam-entry',
      { hallTicket: stu1.hall_ticket, examCode },
      { Authorization: `Bearer ${stu1Tok}` }
    );
    assert.strictEqual(entryRes.status, 200, `Admin-launched exam with future schedule must allow entry, got ${entryRes.status}: ${JSON.stringify(entryRes.data)}`);
    console.log('  ✅ [1] Future schedule start_time stays a formality when Admin started the exam');

    // Update Alice's existing attempt from Step 1 as submitted, and seed terminated_cheating attempt for Bob
    await supabase
      .from('exam_code_attempts')
      .update({
        status: 'submitted',
        score: 2,
        max_score: 2,
        correct_count: 2,
        wrong_count: 0,
        unanswered_count: 0,
        answers: { 'q-hr-1': 'B', 'q-hr-2': 'A' },
        violation_count: 0,
        submitted_at: new Date().toISOString(),
        end_time: new Date().toISOString(),
      })
      .eq('id', entryRes.data.attempt_id);

    await supabase.from('exam_code_attempts').insert([
      {
        id: 'att-hr-2',
        exam_code: examCode,
        hall_ticket_no: stu2.hall_ticket,
        student_id: stu2.id,
        student_name: stu2.name,
        status: 'terminated_cheating',
        score: 1,
        max_score: 2,
        correct_count: 1,
        wrong_count: 1,
        unanswered_count: 0,
        answers: { 'q-hr-1': 'B', 'q-hr-2': 'C' },
        violation_count: 3,
        submitted_at: new Date().toISOString(),
        end_time: new Date().toISOString(),
      },
    ]);

    // 2. Result endpoint returns full Answer Sheet + Official Exam Key + Highlights
    const rAlice = await reqJson(baseUrl, 'GET', `/api/exam-code/${examCode}/result?hallTicket=${stu1.hall_ticket}`, null, { Authorization: `Bearer ${stu1Tok}` });
    assert.strictEqual(rAlice.status, 200);
    assert.strictEqual(rAlice.data.data.answer_reveal_enabled, true);
    assert.strictEqual(rAlice.data.data.question_review.length, 2);
    assert.strictEqual(rAlice.data.data.question_review[0].correct_answer, 'B');
    assert.strictEqual(rAlice.data.data.question_review[0].student_answer, 'B');
    assert.strictEqual(rAlice.data.data.highlights.accuracy_pct, 100);
    assert.strictEqual(rAlice.data.data.highlights.strongest_section, 'Reasoning Ability');
    console.log('  ✅ [2] Result endpoint includes Complete Answer Sheet, Official Key & Highlights');

    // 3. Student Dashboard & Institutional Report show past terminated_cheating + completed attempts + Institutional Rank
    const dashBob = await reqJson(baseUrl, 'GET', '/api/student/dashboard', null, { Authorization: `Bearer ${stu2Tok}` });
    assert.strictEqual(dashBob.status, 200, `Dashboard failed: ${dashBob.status}`);
    assert.strictEqual(dashBob.data.past_results.length, 1, 'Terminated attempt must appear in Student Dashboard past_results');
    assert.strictEqual(dashBob.data.past_results[0].status, 'terminated_cheating');
    assert.ok(dashBob.data.rank.college_rank >= 1, 'Institutional college_rank populated');
    assert.ok(dashBob.data.rank.college_total_students >= 2, 'college_total_students reflects real cohort');

    const instRepAlice = await reqJson(baseUrl, 'GET', `/api/student/report/${stu1.hall_ticket}`, null, { Authorization: `Bearer ${stu1Tok}` });
    assert.strictEqual(instRepAlice.status, 200, `Institutional report failed: ${instRepAlice.status}`);
    assert.strictEqual(instRepAlice.data.hasAttempts, true, 'Institutional report must include attempts');

    // Previous attempt in another exam appears in Previous Exam History on ResultECPage
    await supabase.from('exam_code_attempts').insert({
      id: 'att-hr-prev',
      exam_code: 'ZZ-RPT-OLD',
      hall_ticket_no: stu1.hall_ticket,
      student_id: stu1.id,
      student_name: stu1.name,
      status: 'completed',
      score: 8,
      max_score: 10,
      correct_count: 8,
      wrong_count: 2,
      submitted_at: new Date(Date.now() - 86400000).toISOString(),
    });
    const rAliceWithHistory = await reqJson(baseUrl, 'GET', `/api/exam-code/${examCode}/result?hallTicket=${stu1.hall_ticket}`, null, { Authorization: `Bearer ${stu1Tok}` });
    assert.strictEqual(rAliceWithHistory.status, 200);
    assert.ok(
      Array.isArray(rAliceWithHistory.data.data.history) &&
        rAliceWithHistory.data.data.history.some((h) => h.exam_code === 'ZZ-RPT-OLD' && h.percentage === 80),
      'Previous exam history must include prior completed exams across exam codes'
    );
    console.log('  ✅ [3] Past results, Institutional Report, Rank & Previous Exam History verified across exams');

    // 4. Admin Excel, PDF & JSON reports work for numeric exam_codes.id (909) AND examCode
    const repJson = await reqJson(baseUrl, 'GET', `/api/admin/exam-codes/909/report`, null, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(repJson.status, 200);
    assert.strictEqual(repJson.data.summary.total_attempts, 2);

    const xlsxRes = await fetch(`${baseUrl}/api/admin/exams/909/report/excel`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(xlsxRes.status, 200, `Excel report returned ${xlsxRes.status}`);
    const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
    assert.strictEqual(xlsxBuf.slice(0, 2).toString('utf8'), 'PK', 'Valid XLSX zip header');

    const pdfRes = await fetch(`${baseUrl}/api/admin/exams/${examCode}/report/pdf`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(pdfRes.status, 200, `PDF report returned ${pdfRes.status}`);
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.strictEqual(pdfBuf.slice(0, 5).toString('utf8'), '%PDF-', 'Valid PDF header');
    console.log('  ✅ [4] Admin Reports (JSON summary, Excel .xlsx & PDF) succeed cleanly by numeric ID and code');

    console.log('\n🎉 ALL STUDENT HIGHLIGHTS, RANKING, SCHEDULE & REPORT TESTS PASSED!\n');
    process.exitCode = 0;
  } finally {
    try { httpServer?.close(); } catch {}
    setTimeout(() => process.exit(process.exitCode || 0), 150);
  }
})().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
