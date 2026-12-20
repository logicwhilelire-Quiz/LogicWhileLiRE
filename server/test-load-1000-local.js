/**
 * Automated Load Test — Phase 7 + Phase 1 End-to-End Verification:
 * Simulates 1,000 concurrent students on an isolated in-memory Mock Supabase:
 *  - /start (verifies deterministic question & option shuffling + refresh stability)
 *  - /save-answer (1,000 concurrent autosaves)
 *  - /submit (100 concurrent submissions with Option-ID scoring check)
 */
process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = 'test';
require('./test-helper');
process.env.PORT = '0';

const assert = require('assert');
const appModule = require('./dist/index');
const server = appModule.httpServer;
const { supabase } = require('./dist/db/supabase');

async function batchRun(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (idx < items.length) {
      const cur = idx++;
      results[cur] = await fn(items[cur], cur);
    }
  });
  await Promise.all(workers);
  return results;
}

async function main() {
  await new Promise((resolve) => (server.listening ? resolve() : server.listen(0, '127.0.0.1', resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const EXAM_CODE = 'GR-LOAD-1000TEST';
  await supabase.from('exam_codes').insert({
    exam_code: EXAM_CODE,
    exam_name: '1000-Student Load & Shuffle Verification',
    duration_minutes: 60,
    total_questions: 3,
    total_marks: 3,
    passing_percentage: 40,
    shuffle_questions: true,
    shuffle_options: true,
    is_active: true,
    is_launched: true,
    started_at: new Date().toISOString(),
  });
  const qRows = [
    { exam_code: EXAM_CODE, question: '2 + 2 = ?', option_a: '3', option_b: '4', option_c: '5', option_d: '6', correct_answer: 'B', marks: 1, topic: 'Quant', section: 'Section A', question_type: 'mcq' },
    { exam_code: EXAM_CODE, question: 'FIFO structure?', option_a: 'Stack', option_b: 'Queue', option_c: 'Heap', option_d: 'Tree', correct_answer: 'B', marks: 1, topic: 'DSA', section: 'Section A', question_type: 'mcq' },
    { exam_code: EXAM_CODE, question: 'HTTP 200?', option_a: 'OK', option_b: 'Not Found', option_c: 'Forbidden', option_d: 'Conflict', correct_answer: 'A', marks: 1, topic: 'CS', section: 'Section B', question_type: 'mcq' },
  ];
  await supabase.from('questions_ec').insert(qRows);

  const TOTAL_STUDENTS = 1000;
  const students = Array.from({ length: TOTAL_STUDENTS }, (_, i) => `24LT${String(i + 1).padStart(4, '0')}`);

  // 1. 1,000 concurrent /start
  const tStart0 = Date.now();
  const startRes = await batchRun(students, 100, async (ht) => {
    const r = await fetch(`${baseUrl}/api/exam-code/${EXAM_CODE}/start?hallTicket=${ht}`);
    const body = await r.json().catch(() => ({}));
    return {
      ok: r.status === 200 && body.success,
      status: r.status,
      token: body.session_token,
      attemptId: body.attempt_id,
      questions: body.questions || [],
    };
  });
  const startMs = Date.now() - tStart0;
  const startOk = startRes.filter((x) => x.ok).length;
  console.log(`[LoadTest] 1,000 /start: ${startOk}/${TOTAL_STUDENTS} OK in ${startMs}ms`);
  assert.strictEqual(startOk, TOTAL_STUDENTS, `Expected 1000/1000 starts OK, got ${startOk}`);

  // Verify per-student option shuffling + refresh stability
  const stu1First = startRes[0].questions.find((q) => q.question === '2 + 2 = ?');
  const stu2First = startRes[1].questions.find((q) => q.question === '2 + 2 = ?');
  assert.ok(stu1First && stu2First, 'Both students must receive question');
  const distinctOptOrders = new Set(
    startRes.map((s) => (s.questions.find((q) => q.question === '2 + 2 = ?')?.options || []).join('|'))
  );
  assert.ok(distinctOptOrders.size >= 4, `Expected multiple distinct option orders, got ${distinctOptOrders.size}`);
  // Refresh stability check for student 1
  const rRefresh = await fetch(`${baseUrl}/api/exam-code/${EXAM_CODE}/start?hallTicket=${students[0]}&session_token=${startRes[0].token}`);
  const bRefresh = await rRefresh.json();
  const stu1After = bRefresh.questions.find((q) => q.question === '2 + 2 = ?');
  assert.deepStrictEqual(stu1After.options, stu1First.options, 'Refresh must keep exact same option order');

  // 2. 1,000 concurrent /save-answer autosaves
  const tSave0 = Date.now();
  const saveRes = await batchRun(students, 100, async (ht, i) => {
    const s = startRes[i];
    const q = s.questions.find((qq) => qq.question === '2 + 2 = ?');
    const correctIdx = q.options.indexOf('4');
    const optId = q.option_ids[correctIdx];
    const r = await fetch(`${baseUrl}/api/exam-code/${EXAM_CODE}/save-answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        candidateId: ht,
        attemptId: s.attemptId,
        session_token: s.token,
        current_question_index: 0,
        items: [{ question_id: q.id, answer: optId, type: 'mcq' }],
      }),
    });
    return { ok: r.status === 200, status: r.status };
  });
  const saveMs = Date.now() - tSave0;
  const saveOk = saveRes.filter((x) => x.ok).length;
  console.log(`[LoadTest] 1,000 /save-answer: ${saveOk}/${TOTAL_STUDENTS} OK in ${saveMs}ms`);
  assert.ok(saveOk >= 980, `Expected >= 980/1000 autosaves OK, got ${saveOk}`);

  // 3. 100 concurrent /submit verifying accurate Option-ID grading (all 3 right = score 3)
  const submitSubset = students.slice(0, 100);
  const tSub0 = Date.now();
  const subRes = await batchRun(submitSubset, 50, async (ht, i) => {
    const s = startRes[i];
    const ans = {};
    for (const q of s.questions) {
      const targetText = q.question === '2 + 2 = ?' ? '4' : q.question === 'FIFO structure?' ? 'Queue' : 'OK';
      const idx = q.options.indexOf(targetText);
      ans[q.id] = q.option_ids[idx];
    }
    const r = await fetch(`${baseUrl}/api/exam-code/${EXAM_CODE}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        candidateId: ht,
        hallTicket: ht,
        attemptId: s.attemptId,
        session_token: s.token,
        answers: ans,
      }),
    });
    const b = await r.json().catch(() => ({}));
    return { ok: r.status === 200 && b.success, score: b?.result?.score ?? b?.score };
  });
  const subMs = Date.now() - tSub0;
  const subOk = subRes.filter((x) => x.ok).length;
  const exactScoreOk = subRes.filter((x) => x.score === 3).length;
  console.log(`[LoadTest] 100 /submit: ${subOk}/100 OK (${exactScoreOk}/100 exact Option-ID score 3/3) in ${subMs}ms`);
  assert.strictEqual(exactScoreOk, 100, `Expected all 100 students to score 3/3 via Option-ID mapping, got ${exactScoreOk}`);

  const rssMb = Math.round(process.memoryUsage().rss / 1048576);
  console.log(`✅ Phase 7 1,000-Student Load Test PASSED (start=1000/1000 in ${startMs}ms, ${distinctOptOrders.size} distinct option orders, autosave=${saveOk}/1000 in ${saveMs}ms, submit=100/100 exact 3/3 in ${subMs}ms, RSS=${rssMb}MB)`);
  server.close();
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ Load test failed:', err);
  process.exit(1);
});
