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

const SEVEN_SECTIONS = [
  { name: '01 Reasoning Ability', count: 15, marksEach: 1, minutes: 25, type: 'mcq' },
  { name: '02 Technical Ability', count: 10, marksEach: 1, minutes: 35, type: 'mcq' },
  { name: '03 Verbal Ability', count: 20, marksEach: 1, minutes: 20, type: 'mcq' },
  { name: '04 Pseudocode', count: 5, marksEach: 2, minutes: 10, type: 'mcq' },
  { name: '05 Numerical Puzzle', count: 4, marksEach: 2.5, minutes: 10, type: 'mcq' },
  { name: '06 English Grammar', count: 5, marksEach: 2, minutes: 10, type: 'mcq' },
  { name: '07 English Writing', count: 1, marksEach: 0, minutes: 10, type: 'essay' },
];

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
  console.log('🧩 ALL 7 SECTIONS SEQUENCE, TIMERS, SHUFFLE & SCORECARD TESTS');
  console.log('================================================================\n');

  try {
    const examCode = 'ZZ-7SEC-SEQ';
    const colId = 98;
    const stu1 = '28SEC001';
    const stu2 = '28SEC002';

    await supabase.from('colleges').insert({ id: colId, college_name: '7-Sec Institute', college_code: 'CSK', is_active: true });
    await supabase.from('students').insert([
      { id: 'stu-7s-1', college_id: colId, name: 'Sec One', roll_number: stu1, hall_ticket: stu1, email: 's1@test.local', is_verified: true, is_active: true },
      { id: 'stu-7s-2', college_id: colId, name: 'Sec Two', roll_number: stu2, hall_ticket: stu2, email: 's2@test.local', is_verified: true, is_active: true },
    ]);

    await supabase.from('exam_codes').insert({
      id: 910,
      exam_code: examCode,
      exam_name: 'Infosys 7-Section Full Pattern',
      subject: 'Placement Assessment',
      college_id: colId,
      duration_minutes: 120,
      total_questions: 60,
      total_marks: 75,
      is_active: true,
      is_launched: true,
      started_at: new Date().toISOString(),
      start_time: new Date().toISOString(),
      end_time: new Date(Date.now() + 7200000).toISOString(),
      results_published: true,
      section_meta: SEVEN_SECTIONS.map((s) => ({
        name: s.name,
        title: s.name,
        type: s.type,
        marks: s.count * s.marksEach,
        duration_minutes: s.minutes,
      })),
    });

    // Deliberately insert questions OUT OF SECTION ORDER to verify sequence stabilization!
    const reversedSections = [...SEVEN_SECTIONS].reverse();
    const qInserts = [];
    for (const sec of reversedSections) {
      for (let i = 1; i <= sec.count; i++) {
        const isEssay = sec.type === 'essay';
        qInserts.push({
          id: `q-${sec.name.slice(0, 2)}-${i}`,
          exam_code: examCode,
          section: sec.name,
          question: isEssay
            ? 'Write a well-structured essay on Responsible AI in Engineering.'
            : `${sec.name} Question ${i}\nLine 2 of prompt`,
          option_a: isEssay ? 'Essay Response' : 'Alpha Option',
          option_b: isEssay ? '-' : 'Beta Option',
          option_c: isEssay ? '-' : 'Gamma Option',
          option_d: isEssay ? '-' : 'Delta Option',
          correct_answer: isEssay ? 'A' : 'B',
          marks: sec.marksEach,
          question_type: sec.type,
          topic: sec.name,
        });
      }
    }
    await supabase.from('questions_ec').insert(qInserts);

    const t1 = jwt.sign({ studentId: 'stu-7s-1', id: 'stu-7s-1', hallTicket: stu1, role: 'student' }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const t2 = jwt.sign({ studentId: 'stu-7s-2', id: 'stu-7s-2', hallTicket: stu2, role: 'student' }, process.env.JWT_SECRET, { expiresIn: '1h' });

    const v1 = await reqJson(baseUrl, 'POST', '/api/verify-exam-entry', { hallTicket: stu1, examCode, device_id: 'dev-7s-1' }, { Authorization: `Bearer ${t1}` });
    const v2 = await reqJson(baseUrl, 'POST', '/api/verify-exam-entry', { hallTicket: stu2, examCode, device_id: 'dev-7s-2' }, { Authorization: `Bearer ${t2}` });
    assert.strictEqual(v1.status, 200);
    assert.strictEqual(v2.status, 200);

    const s1 = await reqJson(baseUrl, 'GET', `/api/exam-code/${examCode}/start?hallTicket=${stu1}&session_token=${encodeURIComponent(v1.data.session_token)}&device_id=dev-7s-1`);
    const s2 = await reqJson(baseUrl, 'GET', `/api/exam-code/${examCode}/start?hallTicket=${stu2}&session_token=${encodeURIComponent(v2.data.session_token)}&device_id=dev-7s-2`);
    assert.strictEqual(s1.status, 200);
    assert.strictEqual(s2.status, 200);

    assert.strictEqual(s1.data.exam.total_questions, 60, '60 total questions across all 7 sections');
    assert.strictEqual(s1.data.questions.length, 15, 'SEC-2: /start returns ONLY active Section 01 questions (15)');
    assert.strictEqual(s1.data.exam.total_marks, 75, '75 total marks (Essay 0 marks excluded)');
    assert.strictEqual(s1.data.exam.duration_minutes, 120, '120 total minutes');
    assert.strictEqual(s1.data.section_timers?.__meta, undefined, 'SEC-1: Internal __meta must be stripped from client');

    // Verify contiguous section summary ordering in exact 01 -> 07 order
    const summaryNames = (s1.data.exam.section_summary || []).map((s) => s.name || s.title);
    assert.deepStrictEqual(
      summaryNames,
      SEVEN_SECTIONS.map((s) => s.name),
      `Sections must appear in strict 01->07 order even if DB rows were reversed, got: ${JSON.stringify(summaryNames)}`
    );
    assert.ok(s1.data.questions.every((q) => q.section === '01 Reasoning Ability'), 'No future section questions delivered at /start');

    // Verify questions shuffle between student 1 and student 2 within section 01 without crossing sections
    const s1Sec1Ids = s1.data.questions.map((q) => q.id);
    const s2Sec1Ids = s2.data.questions.map((q) => q.id);
    assert.notDeepStrictEqual(s1Sec1Ids, s2Sec1Ids, 'Questions shuffle per student inside section 01');
    console.log('  ✅ [1] All 7 sections (60Q, 75M, 120m) strictly ordered 01 -> 07 with per-section delivery & intra-section shuffle');

    // Verify refresh preserves exact question order & active section
    const s1Refresh = await reqJson(baseUrl, 'GET', `/api/exam-code/${examCode}/start?hallTicket=${stu1}&session_token=${encodeURIComponent(v1.data.session_token)}&device_id=dev-7s-1`);
    assert.strictEqual(s1Refresh.status, 200);
    assert.deepStrictEqual(s1Refresh.data.questions.map((q) => q.id), s1.data.questions.map((q) => q.id), 'Refresh preserves question order');
    assert.strictEqual(s1Refresh.data.active_section, '01 Reasoning Ability');
    console.log('  ✅ [2] Refresh preserves exact question order for active section');

    // Verify premature advance before section timer ends is strictly blocked (409 SECTION_TIMER_ACTIVE)
    const earlyAdv = await reqJson(baseUrl, 'POST', `/api/exam-code/${examCode}/section-advance`, {
      attemptId: v1.data.attempt_id,
      session_token: v1.data.session_token,
      fromSection: SEVEN_SECTIONS[0].name,
    });
    assert.strictEqual(earlyAdv.status, 409, `Premature advance must be blocked with 409, got ${earlyAdv.status}`);
    assert.strictEqual(earlyAdv.data.code, 'SECTION_TIMER_ACTIVE');

    // Expire each active section's timer and advance sequentially 01 -> 02 -> 03 -> 04 -> 05 -> 06 -> 07
    for (let i = 0; i < SEVEN_SECTIONS.length - 1; i++) {
      const { data: curAtt } = await supabase.from('exam_code_attempts').select('section_timers').eq('id', v1.data.attempt_id).maybeSingle();
      const curTimers = JSON.parse(JSON.stringify(curAtt.section_timers));
      curTimers.sections[SEVEN_SECTIONS[i].name].started_at_ms = Date.now() - (SEVEN_SECTIONS[i].minutes * 60 + 5) * 1000;
      curTimers.sections[SEVEN_SECTIONS[i].name].remaining_seconds = 0;
      await supabase.from('exam_code_attempts').update({ section_timers: curTimers }).eq('id', v1.data.attempt_id);

      const adv = await reqJson(baseUrl, 'POST', `/api/exam-code/${examCode}/section-advance`, {
        attemptId: v1.data.attempt_id,
        session_token: v1.data.session_token,
        fromSection: SEVEN_SECTIONS[i].name,
      });
      assert.strictEqual(adv.status, 200, `Advance from ${SEVEN_SECTIONS[i].name} failed with ${adv.status}: ${JSON.stringify(adv.data)}`);
      assert.strictEqual(adv.data.active_section, SEVEN_SECTIONS[i + 1].name, `Expected next active section ${SEVEN_SECTIONS[i + 1].name}`);
      assert.strictEqual(adv.data.section_timers.sections[SEVEN_SECTIONS[i].name].remaining_seconds, 0, 'Completed section time does not carry forward');
      assert.strictEqual(adv.data.questions.length, SEVEN_SECTIONS[i + 1].count, `SEC-2: Expected ${SEVEN_SECTIONS[i + 1].count} questions when unlocking ${SEVEN_SECTIONS[i + 1].name}`);
      assert.ok(adv.data.questions.every((q) => q.section === SEVEN_SECTIONS[i + 1].name));
    }
    console.log('  ✅ [3] Server section lock (409) & sequential 01 -> 07 transitions (0 carry-forward) verified cleanly');

    // Simulate scrambled Postgres JSONB key order in DB ("04, 03, 06, 07, 05, 01, 02") and verify /result re-orders strictly 01..07!
    const { data: attRow } = await supabase.from('exam_code_attempts').select('section_timers').eq('id', v1.data.attempt_id).maybeSingle();
    const rawSecs = attRow.section_timers.sections;
    const scrambledSecs = {
      '04 Pseudocode': rawSecs['04 Pseudocode'],
      '03 Verbal Ability': rawSecs['03 Verbal Ability'],
      '06 English Grammar': rawSecs['06 English Grammar'],
      '07 English Writing': rawSecs['07 English Writing'],
      '05 Numerical Puzzle': rawSecs['05 Numerical Puzzle'],
      '01 Reasoning Ability': rawSecs['01 Reasoning Ability'],
      '02 Technical Ability': rawSecs['02 Technical Ability'],
    };
    await supabase
      .from('exam_code_attempts')
      .update({
        status: 'submitted',
        submitted_at: new Date().toISOString(),
        end_time: new Date().toISOString(),
        section_timers: { ...attRow.section_timers, sections: scrambledSecs },
      })
      .eq('id', v1.data.attempt_id);

    const res1 = await reqJson(baseUrl, 'GET', `/api/exam-code/${examCode}/result?hallTicket=${stu1}`, null, { Authorization: `Bearer ${t1}` });
    assert.strictEqual(res1.status, 200);
    assert.deepStrictEqual(
      Object.keys(res1.data.data.section_times),
      SEVEN_SECTIONS.map((s) => s.name),
      `Result section_times must appear in 01..07 order, got: ${JSON.stringify(Object.keys(res1.data.data.section_times))}`
    );
    assert.deepStrictEqual(
      res1.data.data.highlights.sections.map((s) => s.section),
      SEVEN_SECTIONS.map((s) => s.name),
      'Result highlights.sections must appear in 01..07 order'
    );
    console.log('  ✅ [4] Result scorecard section_times & highlights appear in strict 01 -> 07 sequence');

    console.log('\n🎉 ALL 7-SECTION SEQUENCE, TIMER, SHUFFLE & APPEARANCE TESTS PASSED!\n');
    process.exitCode = 0;
  } finally {
    try { httpServer?.close(); } catch {}
    setTimeout(() => process.exit(process.exitCode || 0), 150);
  }
})().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
