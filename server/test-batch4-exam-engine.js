/**
 * test-batch4-exam-engine.js
 * Verifies Batch 4 Exam Engine Requirements:
 * 1. Guaranteed option shuffling (no unshuffled identity order for >=2 movable options)
 * 2. Early instructions-skip blocked cleanly before Admin/Inspector starts exam
 * 3. Upload/import automatically saves paper to Exam Paper Library + supports edit/clone
 * 4. Multi-section server timers lock completed sections and prevent going back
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
const { shuffleOptionsWithPinning } = require('./dist/utils/sectionShuffleAndTimers');
const adminRoutes = require('./dist/routes/admin').default;
const examCodeRoutes = require('./dist/routes/examCode').default;
const ultraRoutes = require('./dist/routes/ultraRoutes').default;

function makeAdminToken(role = 'super_admin') {
  return jwt.sign(
    { sub: `user-${role}`, role, staff_id: `staff-${role}`, username: role, college_id: 1, permissions: [] },
    process.env.ADMIN_JWT_SECRET,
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
          'x-load-test': 'true',
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data = text;
          try { data = JSON.parse(text); } catch {}
          resolve({ status: res.statusCode, data });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/admin', adminRoutes);
  app.use('/api', examCodeRoutes);
  app.use('/api', ultraRoutes);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const adminToken = makeAdminToken('super_admin');
    const inspectorToken = makeAdminToken('inspector');

    // [1] Option Shuffling Guarantees Non-Identity Permutation for Movable Options
    {
      const opts = [
        { key: 'A', text: 'Option Alpha' },
        { key: 'B', text: 'Option Beta' },
        { key: 'C', text: 'Option Gamma' },
        { key: 'D', text: 'Option Delta' },
      ];
      for (let s = 1; s <= 50; s++) {
        const shuffled = shuffleOptionsWithPinning(opts, [], `cand-${s}-q1`);
        const isIdentity = shuffled.every((o, i) => o.key === opts[i].key);
        assert.strictEqual(isIdentity, false, `Seed ${s} produced identity option order`);
      }
      console.log('  ✅ [1] Option shuffling verified across 50 seeds (never unshuffled identity)');
    }

    // [2] Early Skip from Instructions Strictly Blocked Until Inspector/Admin Starts Exam
    const examCode = 'GR-B4TEST-01';
    await supabase.from('exam_codes').insert({
      id: 'ec-b4-01',
      exam_code: examCode,
      exam_name: 'Infosys Section Engine Test',
      college_id: 1,
      duration_minutes: 30,
      is_active: true,
      is_launched: false,
      started_at: null,
      total_questions: 2,
      section_meta: [
        { name: 'Reasoning', type: 'mcq', marks: 2, duration_minutes: 10 },
        { name: 'Essay', type: 'essay', marks: 0, duration_minutes: 10 },
      ],
    });
    await supabase.from('questions_ec').insert([
      {
        id: 'q-b4-1',
        exam_code: examCode,
        section: 'Reasoning',
        question_type: 'mcq',
        question: 'First reasoning item?',
        question_text: 'First reasoning item?',
        option_a: 'Ans1',
        option_b: 'Ans2',
        option_c: 'Ans3',
        option_d: 'Ans4',
        correct_answer: 'A',
        marks: 2,
      },
      {
        id: 'q-b4-2',
        exam_code: examCode,
        section: 'Essay',
        question_type: 'essay',
        question: 'Write an essay on reliable systems.',
        question_text: 'Write an essay on reliable systems.',
        option_a: '',
        option_b: '',
        option_c: '',
        option_d: '',
        correct_answer: 'N/A',
        marks: 0,
      },
    ]);
    await supabase.from('exam_code_attempts').insert({
      id: 'att-b4-lobby',
      exam_code: examCode,
      hall_ticket_no: '26B4001',
      student_name: 'Lobby Candidate',
      status: 'waiting_verification',
      session_token: 'tok-b4-valid',
    });

    const earlyAttempt = await requestJson(baseUrl, 'POST', `/api/exam-code/${examCode}/start-attempt`, {
      attemptId: 'att-b4-lobby',
      hallTicket: '26B4001',
      session_token: 'tok-b4-valid',
    });
    assert.strictEqual(earlyAttempt.status, 403);
    assert.strictEqual(earlyAttempt.data.code, 'EXAM_NOT_STARTED_BY_INSPECTOR');

    // Inspector triggers unified exam start
    const launchRes = await requestJson(
      baseUrl,
      'POST',
      `/api/v1/exams/${examCode}/start`,
      { duration_seconds: 1800 },
      { Authorization: `Bearer ${inspectorToken}` }
    );
    assert.strictEqual(launchRes.status, 200);

    const allowedAttempt = await requestJson(baseUrl, 'POST', `/api/exam-code/${examCode}/start-attempt`, {
      attemptId: 'att-b4-lobby',
      hallTicket: '26B4001',
      session_token: 'tok-b4-valid',
    });
    assert.strictEqual(allowedAttempt.status, 200);
    assert.strictEqual(allowedAttempt.data.authorized, true);
    assert.ok(allowedAttempt.data.server_start_time);

    // Candidate starts session -> receives server_shuffled=true and shuffled options
    const startRes = await requestJson(
      baseUrl,
      'GET',
      `/api/exam-code/${examCode}/start?hallTicket=26B4001&session_token=tok-b4-valid`
    );
    assert.strictEqual(startRes.status, 200);
    assert.strictEqual(startRes.data.server_shuffled, true);
    assert.strictEqual(startRes.data.exam.total_questions, 2);
    assert.strictEqual(startRes.data.questions.length, 1, 'SEC-2: /start returns only active Reasoning section');
    const q1 = startRes.data.questions.find((q) => q.id === 'q-b4-1');
    assert.notDeepStrictEqual(q1.options, ['Ans1', 'Ans2', 'Ans3', 'Ans4'], 'Server /start must shuffle question options');
    console.log('  ✅ [2] Early instructions-skip blocked & unified Inspector start + shuffled options verified');

    // [3] Section Advance Enforces Timer Lock (409) & Advances Once Section Timer Hits 00:00
    const earlyAdv = await requestJson(baseUrl, 'POST', `/api/exam-code/${examCode}/section-advance`, {
      attemptId: 'att-b4-lobby',
      candidateId: '26B4001',
      session_token: 'tok-b4-valid',
      fromSection: 'Reasoning',
    });
    assert.strictEqual(earlyAdv.status, 409, 'Server must reject early section advance before timer reaches 00:00');

    // Simulate Reasoning section timer reaching 00:00
    const { data: attSnap } = await supabase.from('exam_code_attempts').select('section_timers').eq('id', 'att-b4-lobby').single();
    const expiredTimers = JSON.parse(JSON.stringify(attSnap.section_timers || {}));
    if (expiredTimers.sections?.Reasoning) {
      expiredTimers.sections.Reasoning.remaining_seconds = 0;
      expiredTimers.sections.Reasoning.started_at_ms = Date.now() - 12 * 60 * 1000;
    }
    await supabase.from('exam_code_attempts').update({ section_timers: expiredTimers }).eq('id', 'att-b4-lobby');

    const advRes = await requestJson(baseUrl, 'POST', `/api/exam-code/${examCode}/section-advance`, {
      attemptId: 'att-b4-lobby',
      candidateId: '26B4001',
      session_token: 'tok-b4-valid',
      fromSection: 'Reasoning',
    });
    assert.strictEqual(advRes.status, 200);
    assert.ok(['completed', 'locked'].includes(advRes.data.section_timers.sections.Reasoning.status));
    assert.strictEqual(advRes.data.section_timers.sections.Reasoning.remaining_seconds, 0);
    assert.strictEqual(advRes.data.active_section, 'Essay');
    assert.strictEqual(advRes.data.questions.length, 1);
    assert.strictEqual(advRes.data.questions[0].section, 'Essay');
    console.log('  ✅ [3] Server-side section lock (409) & sequential section transition (200) verified');

    // [4] Upload Confirm Auto-Saves Paper to Exam Paper Library + PATCH Edit Supported
    const importCode = 'GR-B4IMP-01';
    const impRes = await requestJson(
      baseUrl,
      'POST',
      '/api/admin/questions/confirm-import',
      {
        examCode: importCode,
        examTitle: 'Uploaded Infosys Sample Paper',
        questions: [
          {
            question: 'What is 2 + 3?',
            option_a: '4',
            option_b: '5',
            option_c: '6',
            option_d: '7',
            correct_answer: 'B',
            section: 'Numerical Puzzle',
            topic: 'Arithmetic',
            type: 'Aptitude',
            marks: 2,
          },
        ],
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(impRes.status, 200);
    assert.strictEqual(impRes.data.saved_count, 1);

    const papersRes = await requestJson(baseUrl, 'GET', '/api/admin/question-papers', undefined, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.strictEqual(papersRes.status, 200);
    const autoPaper = (papersRes.data.papers || []).find((p) => p.source_exam_code === importCode);
    assert.ok(autoPaper, 'Uploaded paper must automatically be saved in Exam Paper Library');

    const editPaperRes = await requestJson(
      baseUrl,
      'PATCH',
      `/api/admin/question-papers/${autoPaper.id}`,
      { title: 'Uploaded Infosys Sample Paper (Edited)' },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(editPaperRes.status, 200);
    assert.strictEqual(editPaperRes.data.paper.title, 'Uploaded Infosys Sample Paper (Edited)');
    console.log('  ✅ [4] Upload auto-saved to Exam Paper Library & paper editing verified');

    console.log('\n🎉 ALL BATCH 4 EXAM ENGINE TESTS PASSED!\n');
  } finally {
    server.close();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Batch 4 test failed:', err);
    process.exit(1);
  });
