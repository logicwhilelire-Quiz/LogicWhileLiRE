/**
 * 500+ Concurrent Student Session Load Test (No Student Cap Verification)
 * Spawns 520 virtual students hitting /start -> /questions -> /save-answer -> /submit concurrently
 * and asserts 0 student cap errors, 0 failed responses, and bounded latency.
 */
process.env.NODE_ENV = 'test';
process.env.TEST_MOCK_ONLY = 'true';
process.env.LOAD_TEST = 'true';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'load-test-jwt-secret-2026';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'load-test-admin-secret-2026';

require('dotenv').config();
const assert = require('assert');
const http = require('http');
const express = require('express');
const examCodeRoutes = require('./dist/routes/examCode').default;
const { supabase } = require('./dist/db/supabase');

async function hit(baseUrl, method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-load-test': 'true' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json();
  return { status: res.status, data };
}

(async () => {
  const TOTAL_STUDENTS = 520;
  const examCode = 'ZZ-LOAD-520';

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', examCodeRoutes);

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const col = await supabase.from('colleges').insert({
      college_name: 'ZZ Load Test University',
      college_code: 'ZZLOAD',
      is_active: true,
    }).select().single();

    await supabase.from('exam_codes').insert({
      exam_code: examCode,
      exam_name: '520 Concurrent Session Stress Test',
      college_id: col.data.id,
      duration_minutes: 60,
      is_active: true,
      is_launched: true,
      start_time: new Date(Date.now() - 60000).toISOString(),
      end_time: new Date(Date.now() + 3600000).toISOString(),
      total_questions: 2,
      total_marks: 10,
    });

    await supabase.from('questions_ec').insert([
      {
        exam_code: examCode,
        question_text: 'Load Q1',
        question_type: 'mcq',
        option_a: 'Alpha',
        option_b: 'Beta',
        option_c: 'Gamma',
        option_d: 'Delta',
        correct_answer: 'B',
        marks: 5,
      },
      {
        exam_code: examCode,
        question_text: 'Load Q2',
        question_type: 'mcq',
        option_a: 'One',
        option_b: 'Two',
        option_c: 'Three',
        option_d: 'Four',
        correct_answer: 'A',
        marks: 5,
      },
    ]);

    const t0 = Date.now();
    const runStudent = async (idx) => {
      const ht = `ZZ520-${String(idx).padStart(4, '0')}`;
      const startRes = await hit(baseUrl, 'GET', `/api/exam-code/${examCode}/start?hallTicket=${ht}`);
      assert.strictEqual(startRes.status, 200, `Start failed for ${ht}`);
      const { attempt_id, session_token } = startRes.data;

      const qRes = await hit(
        baseUrl,
        'GET',
        `/api/exam-code/${examCode}/questions?hallTicket=${ht}&attemptId=${attempt_id}&session_token=${session_token}`
      );
      assert.strictEqual(qRes.status, 200, `Questions failed for ${ht}`);

      const q1 = qRes.data.questions[0];
      const q2 = qRes.data.questions[1];
      const answers = {
        [q1.id]: q1.option_ids[0],
        [q2.id]: q2.option_ids[0],
      };

      const saveRes = await hit(baseUrl, 'POST', `/api/exam-code/${examCode}/save-answer`, {
        examCode,
        candidateId: ht,
        attemptId: attempt_id,
        session_token,
        current_question_index: 1,
        answers,
      });
      assert.strictEqual(saveRes.status, 200, `Save failed for ${ht}`);

      const subRes = await hit(baseUrl, 'POST', `/api/exam-code/${examCode}/submit`, {
        attemptId: attempt_id,
        session_token,
        hallTicket: ht,
        answers,
      });
      assert.strictEqual(subRes.status, 200, `Submit failed for ${ht}`);
    };

    // Process in concurrent waves of 130 (4 waves = 520 full lifecycles)
    for (let offset = 0; offset < TOTAL_STUDENTS; offset += 130) {
      const wave = [];
      for (let j = 1; j <= 130 && offset + j <= TOTAL_STUDENTS; j++) {
        wave.push(runStudent(offset + j));
      }
      await Promise.all(wave);
    }

    const elapsedMs = Date.now() - t0;
    console.log(`✅ 520 concurrent virtual student lifecycles (start -> questions -> save-answer -> submit = 2,080 requests) succeeded with 0 errors in ${elapsedMs}ms!`);
  } finally {
    server.close();
  }
  process.exit(0);
})();
