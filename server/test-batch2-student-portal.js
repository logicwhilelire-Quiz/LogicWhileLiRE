/**
 * test-batch2-student-portal.js
 * Verifies Batch 2 Student Portal requirements:
 * 1. Full student profile header (name, hall ticket, college, course, section, passing year)
 * 2. Real correct_count / wrong_count / unanswered (no hardcoded 0)
 * 3. Per-section times, question-wise review, and admin-controlled answer reveal
 * 4. Admin-editable 5 sector names + admin-uploaded sector questions & evaluation
 * 5. Private student issue box & Admin/Inspector replies (student sees only their own)
 */
const assert = require('assert');
const jwt = require('jsonwebtoken');
const express = require('express');
const http = require('http');

process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = 'test';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test_admin_jwt_secret_key_32chars_long';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_key_32chars_long';

const { supabase } = require('./dist/db/supabase');
const { getStudentDashboard, getStudentInstitutionalReport } = require('./dist/controllers/authController');
const { updateExamCodeSettings } = require('./dist/controllers/examCodeController');
const { createQuestion } = require('./dist/controllers/adminController');
const sectorRoutes = require('./dist/routes/sectorRoutes').default;
const inspectorRoutes = require('./dist/routes/inspectorRoutes').default;
const ultraRoutes = require('./dist/routes/ultraRoutes').default;

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    set(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
  };
}

function makeAdminToken(role = 'super_admin') {
  return jwt.sign(
    { sub: `user-${role}`, role, staff_id: `staff-${role}`, college_id: 1, permissions: [] },
    process.env.ADMIN_JWT_SECRET,
    { expiresIn: '1h' }
  );
}

function makeStudentToken(student) {
  return jwt.sign(
    {
      studentId: student.id,
      email: student.email,
      hallTicket: student.hall_ticket || student.roll_number,
      role: 'student',
      sessionId: 'sess-b2',
    },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

function requestJson(baseUrl, method, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(baseUrl + urlPath);
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, data: JSON.parse(raw || '{}') });
          } catch {
            resolve({ status: res.statusCode, data: raw });
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  console.log('================================================================');
  console.log('🧪 BATCH 2 TEST: STUDENT PORTAL, SECTORS, REVIEW & PRIVATE ISSUES');
  console.log('================================================================');

  const app = express();
  app.use(express.json());
  app.use('/api/sectors', sectorRoutes);
  app.use('/api/v1/sectors', sectorRoutes);
  app.use('/api/v1/inspector', inspectorRoutes);
  app.use('/api', ultraRoutes);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // Seed student, exam, questions, and attempt (with 0 stored counts to prove real computation from answers!)
    const student = {
      id: 'stu-b2-001',
      name: 'Priya Nair',
      email: 'priya.b2@campus.edu',
      roll_number: '26CS101',
      hall_ticket: '26CS101',
      college_id: 1,
      college_name: 'Siddhartha Engineering College',
      course: 'B.Tech',
      branch: 'CSE',
      section: 'CSE-A',
      batch: '2026',
      year_of_passing: 2026,
      is_active: true,
    };
    await supabase.from('students').insert(student);

    const examCode = 'LW-B2-REVIEW';
    await supabase.from('exam_codes').insert({
      exam_code: examCode,
      exam_name: 'Batch 2 Full Review Test',
      duration_minutes: 45,
      total_marks: 6,
      is_active: true,
      show_answers_in_review: false,
    });

    await supabase.from('questions_ec').insert([
      {
        id: 'q-b2-1',
        exam_code: examCode,
        section: 'Reasoning',
        question_type: 'mcq',
        question: '2 + 2 = ?',
        question_text: '2 + 2 = ?',
        option_a: '3',
        option_b: '4',
        option_c: '5',
        option_d: '6',
        correct_answer: 'B',
        marks: 2,
        explanation: '2 plus 2 equals 4.',
      },
      {
        id: 'q-b2-2',
        exam_code: examCode,
        section: 'Technical',
        question_type: 'mcq',
        question: 'FIFO stands for?',
        question_text: 'FIFO stands for?',
        option_a: 'First In First Out',
        option_b: 'Fast In Fast Out',
        option_c: 'First Index Out',
        option_d: 'None',
        correct_answer: 'A',
        marks: 2,
        explanation: 'Queue uses First In First Out.',
      },
      {
        id: 'q-b2-3',
        exam_code: examCode,
        section: 'Technical',
        question_type: 'mcq',
        question: 'HTTP 404 means?',
        question_text: 'HTTP 404 means?',
        option_a: 'OK',
        option_b: 'Not Found',
        option_c: 'Server Error',
        option_d: 'Unauthorized',
        correct_answer: 'B',
        marks: 2,
        explanation: '404 indicates resource not found.',
      },
    ]);

    await supabase.from('exam_code_attempts').insert({
      id: 'att-b2-001',
      exam_code: examCode,
      student_id: student.id,
      hall_ticket_no: student.hall_ticket,
      student_name: student.name,
      score: 2,
      max_score: 6,
      // Intentionally 0 to verify real computation from answers!
      correct_count: 0,
      wrong_count: 0,
      answers: { 'q-b2-1': 'B', 'q-b2-2': 'B' }, // 1 correct, 1 wrong, 1 unanswered
      section_timers: {
        sections: {
          Reasoning: { total_seconds: 1500, remaining_seconds: 1200, status: 'completed' },
          Technical: { total_seconds: 1200, remaining_seconds: 900, status: 'completed' },
        },
      },
      time_taken_seconds: 600,
      status: 'completed',
      submitted_at: new Date().toISOString(),
    });

    // 1. Profile Header & Real Counts in getStudentDashboard + getStudentInstitutionalReport
    {
      const req = { student: { studentId: student.id, hallTicket: student.hall_ticket, email: student.email } };
      const res = makeRes();
      await getStudentDashboard(req, res);
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.body.student.name, 'Priya Nair');
      assert.strictEqual(res.body.student.hall_ticket, '26CS101');
      assert.strictEqual(res.body.student.college_name, 'Siddhartha Engineering College');
      assert.strictEqual(res.body.student.course, 'B.Tech');
      assert.strictEqual(res.body.student.section, 'CSE-A');
      assert.strictEqual(res.body.student.passing_year, 2026);
      assert.strictEqual(res.body.past_results[0].correct_count, 1, 'Dashboard must compute real correct_count=1');
      assert.strictEqual(res.body.past_results[0].wrong_count, 1, 'Dashboard must compute real wrong_count=1');
      assert.strictEqual(res.body.past_results[0].unanswered, 1, 'Dashboard must compute real unanswered=1');
      console.log('  ✅ [1] Student header (name, hall ticket, college, course, section, passing year) & real counts verified');
    }

    const studentToken = makeStudentToken(student);
    const adminToken = makeAdminToken('super_admin');
    {
      const repReq = {
        params: { hallTicket: student.hall_ticket },
        headers: { authorization: `Bearer ${studentToken}` },
        cookies: {},
        query: {},
      };
      const repRes = makeRes();
      await getStudentInstitutionalReport(repReq, repRes);
      assert.strictEqual(repRes.statusCode, 200);
      assert.strictEqual(repRes.body.summary.correctCount, 1);
      assert.strictEqual(repRes.body.summary.wrongCount, 1);
      console.log('  ✅ [2] Institutional student report also computes real correct/wrong counts');
    }

    // 2. Result Page API: per-section time, real counts, and admin-controlled answer reveal
    {
      const hiddenRes = await requestJson(
        baseUrl,
        'GET',
        `/api/exam-code/${examCode}/result?hallTicket=${student.hall_ticket}`,
        undefined,
        { Authorization: `Bearer ${studentToken}` }
      );
      assert.strictEqual(hiddenRes.status, 200);
      assert.strictEqual(hiddenRes.data.data.correctAnswers, 1);
      assert.strictEqual(hiddenRes.data.data.wrongAnswers, 1);
      assert.strictEqual(hiddenRes.data.data.unanswered, 1);
      assert.strictEqual(hiddenRes.data.data.section_times.Reasoning.elapsed_seconds, 300);
      assert.strictEqual(hiddenRes.data.data.section_times.Technical.elapsed_seconds, 300);
      assert.strictEqual(hiddenRes.data.data.answer_reveal_enabled, false);
      assert.strictEqual(hiddenRes.data.data.question_review.length, 3);
      assert.strictEqual(hiddenRes.data.data.question_review[0].status, 'correct');
      assert.strictEqual(hiddenRes.data.data.question_review[1].status, 'wrong');
      assert.strictEqual(hiddenRes.data.data.question_review[2].status, 'unanswered');
      assert.strictEqual(hiddenRes.data.data.question_review[1].correct_answer, undefined, 'Must NOT reveal correct answer when admin disabled it');
      console.log('  ✅ [3] Result API hides correct answers when admin reveal is OFF & returns per-section times');

      // Admin enables answer reveal
      const updReq = {
        params: { code: examCode },
        body: { show_answers_in_review: true },
        admin: { staff_id: 'staff-super_admin', role: 'super_admin' },
      };
      const updRes = makeRes();
      await updateExamCodeSettings(updReq, updRes);
      assert.strictEqual(updRes.statusCode, 200);

      const revealRes = await requestJson(
        baseUrl,
        'GET',
        `/api/exam-code/${examCode}/result?hallTicket=${student.hall_ticket}`,
        undefined,
        { Authorization: `Bearer ${studentToken}` }
      );
      assert.strictEqual(revealRes.status, 200);
      assert.strictEqual(revealRes.data.data.answer_reveal_enabled, true);
      assert.ok(String(revealRes.data.data.question_review[1].correct_answer || '').startsWith('A'));
      assert.ok(revealRes.data.data.question_review[1].explanation);
      console.log('  ✅ [4] Result API reveals correct answers & explanations once Admin enables answer reveal');
    }

    // 3. Admin-editable 5 sectors + Admin-uploaded sector questions
    {
      const facToken = makeAdminToken('faculty');
      const facPut = await requestJson(
        baseUrl,
        'PUT',
        '/api/v1/sectors',
        { sectors: [{ id: 'sector-quant', name: 'Pre-Exam Readiness' }] },
        { Authorization: `Bearer ${facToken}` }
      );
      assert.strictEqual(facPut.status, 403, 'Faculty must be blocked from editing sector names');

      const admPut = await requestJson(
        baseUrl,
        'PUT',
        '/api/v1/sectors',
        {
          sectors: [
            { id: 'sector-quant', sectorNumber: 1, name: 'Pre-Exam Readiness', shortName: 'Pre-Exam' },
            { id: 'sector-logic', sectorNumber: 2, name: 'Practice Arena', shortName: 'Practice' },
          ],
        },
        { Authorization: `Bearer ${adminToken}` }
      );
      assert.strictEqual(admPut.status, 200);
      assert.strictEqual(admPut.data.sectors[0].name, 'Pre-Exam Readiness');
      assert.strictEqual(admPut.data.sectors[1].name, 'Practice Arena');

      // Upload a question into Sector 1
      const qReq = {
        body: {
          exam_code: examCode,
          question: 'What is 15% of 200?',
          question_type: 'mcq',
          option_a: '20',
          option_b: '30',
          option_c: '40',
          option_d: '50',
          correct_option: 'B',
          sector: 'sector-quant',
          topic: 'Pre-Exam Readiness',
          marks: 2,
        },
        admin: { staff_id: 'staff-super_admin', role: 'super_admin' },
      };
      const qRes = makeRes();
      await createQuestion(qReq, qRes);
      assert.strictEqual(qRes.statusCode, 201);

      const secQRes = await requestJson(baseUrl, 'GET', '/api/v1/sectors/sector-quant/questions');
      assert.strictEqual(secQRes.status, 200);
      const uploaded = secQRes.data.questions.find((q) => q.question === 'What is 15% of 200?');
      assert.ok(uploaded, 'Admin-uploaded question must appear under sector-quant');

      const evalRes = await requestJson(
        baseUrl,
        'POST',
        '/api/v1/sectors/sector-quant/evaluate',
        { answers: { [uploaded.id]: 'B' } }
      );
      assert.strictEqual(evalRes.status, 200);
      assert.strictEqual(evalRes.data.correct_count, 1);
      assert.strictEqual(evalRes.data.percentage, 100);
      console.log('  ✅ [5] Admin-editable 5 sector names & sector question upload/evaluation verified');
    }

    // 4. Private Student Issue Box & Admin/Inspector Replies
    {
      const createIss = await requestJson(
        baseUrl,
        'POST',
        '/api/v1/inspector/report-issue',
        {
          examCode,
          hallTicket: student.hall_ticket,
          studentName: student.name,
          issueType: 'question_clarification',
          details: 'Question 2 wording needs clarification.',
        }
      );
      assert.strictEqual(createIss.status, 200);
      const issueId = createIss.data.issueId;

      // Another student's issue
      await requestJson(
        baseUrl,
        'POST',
        '/api/v1/inspector/report-issue',
        {
          examCode,
          hallTicket: '26CS999',
          studentName: 'Other Student',
          issueType: 'network_lag',
          details: 'Private message from another student',
        }
      );

      // Inspector replies to Priya's issue
      const inspToken = makeAdminToken('inspector');
      const repRes = await requestJson(
        baseUrl,
        'POST',
        `/api/v1/inspector/issues/${encodeURIComponent(issueId)}/reply`,
        { message: 'Clarified: FIFO stands for First In First Out.', status: 'resolved' },
        { Authorization: `Bearer ${inspToken}` }
      );
      assert.strictEqual(repRes.status, 200);
      assert.strictEqual(repRes.data.status, 'resolved');

      // Re-open and resolve via PATCH /issues/:id/resolve
      const reopenRes = await requestJson(
        baseUrl,
        'PATCH',
        `/api/v1/inspector/issues/${encodeURIComponent(issueId)}/resolve`,
        { status: 'open' },
        { Authorization: `Bearer ${inspToken}` }
      );
      assert.strictEqual(reopenRes.status, 200);
      assert.strictEqual(reopenRes.data.status, 'open');

      const resolveRes = await requestJson(
        baseUrl,
        'PATCH',
        `/api/v1/inspector/issues/${encodeURIComponent(issueId)}/resolve`,
        { status: 'resolved' },
        { Authorization: `Bearer ${inspToken}` }
      );
      assert.strictEqual(resolveRes.status, 200);
      assert.strictEqual(resolveRes.data.status, 'resolved');

      // Priya fetches her own issues -> must see ONLY hers and the Inspector reply
      const myIssRes = await requestJson(
        baseUrl,
        'GET',
        '/api/v1/inspector/my-issues',
        undefined,
        { Authorization: `Bearer ${studentToken}` }
      );
      assert.strictEqual(myIssRes.status, 200);
      assert.strictEqual(myIssRes.data.issues.length, 1);
      assert.strictEqual(myIssRes.data.issues[0].hall_ticket, '26CS101');
      assert.strictEqual(myIssRes.data.issues[0].replies.length, 1);
      assert.ok(myIssRes.data.issues[0].replies[0].message.includes('Clarified'));
      console.log('  ✅ [6] Private student issue box & Admin/Inspector replies verified (isolated per student)');
    }

    console.log('\n🎉 ALL BATCH 2 STUDENT PORTAL TESTS PASSED!\n');
  } finally {
    server.close();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Batch 2 test failed:', err);
    process.exit(1);
  });
