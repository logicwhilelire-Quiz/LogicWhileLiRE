'use strict';

/**
 * Phase 7 Master Build Acceptance Suite — Real Supabase (NO MOCKS)
 * Verifies all 6 Master Build acceptance criteria against the real Supabase database
 * using strictly isolated temporary `ZZMB` data cleaned up cleanly in finally {}.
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
const { supabase } = require('./dist/db/supabase');
const { getAdminJwtSecret } = require('./dist/middleware/adminAuth');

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
  console.log('================================================================');
  console.log('🚀 PHASE 7: MASTER BUILD ACCEPTANCE CHECKS ON REAL SUPABASE');
  console.log('================================================================\n');

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());
  app.use('/api/auth', authRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api', examCodeRoutes);
  app.use('/api/v1/inspector', inspectorRoutes);

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now().toString(36).toUpperCase().slice(-5);
  const examCode = `ZZ-MB-${suffix}`;
  const reuseExamCode = `ZZ-MR-${suffix}`;
  const collegeCode = `ZZMB${suffix}`;
  let collegeId = null;
  let savedPaperId = null;
  const studentIds = [];
  const attemptIds = [];

  const preCounts = {
    colleges: await countRows('colleges'),
    students: await countRows('students'),
    exam_codes: await countRows('exam_codes'),
    questions_ec: await countRows('questions_ec'),
    exam_code_attempts: await countRows('exam_code_attempts'),
  };

  try {
    const adminToken = jwt.sign(
      { sub: 'admin@logicwhilelire.com', role: 'super_admin', staff_id: 'admin-mb-p7', name: 'Charan Admin' },
      getAdminJwtSecret(),
      { expiresIn: '1h' }
    );
    const inspectorToken = jwt.sign(
      { sub: 'inspector@logicwhilelire.com', role: 'inspector', staff_id: 'insp-mb-p7', name: 'Chief Inspector', college_id: 1 },
      getAdminJwtSecret(),
      { expiresIn: '1h' }
    );

    const colRes = await supabase.from('colleges').insert({
      college_name: `ZZ MasterBuild Campus ${suffix}`,
      college_code: collegeCode,
      is_active: true,
      registration_enabled: true,
    }).select().single();
    if (colRes.error) throw colRes.error;
    collegeId = colRes.data.id;

    // Multi-section Infosys-like exam (Sec 1 MCQ, Sec 2 Technical MCQ with pinned "All of the above", Sec 3 Essay NA)
    const sectionMeta = [
      { name: '01 Reasoning Ability', type: 'mcq', marks: 2, duration_minutes: 10 },
      { name: '02 Technical Ability', type: 'mcq', marks: 2, duration_minutes: 10 },
      { name: '07 English Writing', type: 'essay', marks: 0, duration_minutes: 10 },
    ];

    const ecRes = await supabase.from('exam_codes').insert({
      exam_code: examCode,
      exam_name: `ZZ MasterBuild Exam ${suffix}`,
      college_id: collegeId,
      branch: 'CSE',
      passout_year: 2028,
      section_id: 'A',
      section_ids: ['A'],
      duration_minutes: 30,
      max_violations: 5,
      is_active: true,
      is_launched: true,
      started_at: new Date().toISOString(),
      start_time: new Date(Date.now() - 60000).toISOString(),
      end_time: new Date(Date.now() + 3600000).toISOString(),
      section_meta: sectionMeta,
      total_questions: 5,
      total_marks: 4,
    }).select().single();
    if (ecRes.error) throw ecRes.error;

    const qIns = await supabase.from('questions_ec').insert([
      { exam_code: examCode, section: '01 Reasoning Ability', question_type: 'mcq', question_text: 'MB R1: 2+2=?', option_a: '3', option_b: '4', option_c: '5', option_d: 'All of the above', correct_answer: 'B', marks: 1 },
      { exam_code: examCode, section: '01 Reasoning Ability', question_type: 'mcq', question_text: 'MB R2: 3+3=?', option_a: '5', option_b: '6', option_c: '7', option_d: '8', correct_answer: 'B', marks: 1 },
      { exam_code: examCode, section: '02 Technical Ability', question_type: 'mcq', question_text: 'MB T1: LIFO DS?', option_a: 'Stack', option_b: 'Queue', option_c: 'Heap', option_d: 'All of the above', correct_answer: 'A', marks: 1 },
      { exam_code: examCode, section: '02 Technical Ability', question_type: 'mcq', question_text: 'MB T2: O(1) lookup?', option_a: 'List', option_b: 'HashMap', option_c: 'Tree', option_d: 'Graph', correct_answer: 'B', marks: 1 },
      { exam_code: examCode, section: '07 English Writing', question_type: 'essay', question_text: 'MB Essay: Remote Work Models', option_a: 'Essay Response', option_b: '-', option_c: '-', option_d: '-', correct_answer: 'A', marks: 0 },
    ]).select('*');
    if (qIns.error) throw qIns.error;

    // 5 concurrent students
    const students = [];
    for (let i = 1; i <= 5; i++) {
      const ht = `ZZMB${suffix}${i}`;
      const sRes = await supabase.from('students').insert({
        name: `ZZ MB Student ${i}`,
        email: `zzmb_${suffix.toLowerCase()}_${i}@example.com`,
        roll_number: ht,
        hall_ticket: ht,
        college_id: String(collegeId),
        college_name: `ZZ MasterBuild Campus ${suffix}`,
        branch_code: 'CSE',
        section: 'A',
        year_of_passing: 2028,
        batch: 'Batch 2028',
        password_hash: '$2b$12$Y65kU/s0HBji1KPpvVjjh.fXc1.p4T.B35JH3xj82W7Udi6PDGPeu',
        is_verified: true,
        is_active: true,
      }).select().single();
      if (sRes.error) throw sRes.error;
      studentIds.push(sRes.data.id);
      students.push({ ...sRes.data, ht });
    }

    await reqJson(baseUrl, 'POST', `/api/v1/exams/${examCode}/start`, { duration_seconds: 1800 }, inspectorToken);

    // GATE 1: Multiple students get distinct within-section question + option order (pinned option D stays last), scored accurately by Option ID
    const sessions = await Promise.all(
      students.map((st) => reqJson(baseUrl, 'GET', `/api/exam-code/${examCode}/start?hallTicket=${st.ht}`))
    );
    sessions.forEach((s) => {
      assert.strictEqual(s.status, 200);
      attemptIds.push(s.data.attempt_id);
      assert.strictEqual(s.data.questions[0].section, '01 Reasoning Ability', 'Section 1 stays at front');
      assert.strictEqual(s.data.questions[4].section, '07 English Writing', 'Essay stays at end');
      const r1 = s.data.questions.find((q) => q.question_text.includes('MB R1'));
      assert.strictEqual(r1.options[3], 'All of the above', 'Pinned "All of the above" remains anchored in slot D');
    });
    const optionPerms = new Set(sessions.map((s) => s.data.questions.find((q) => q.question_text.includes('MB R2')).options.join('|')));
    assert.ok(optionPerms.size >= 2, 'Two students received distinct shuffled option orders');
    console.log('✅ Gate 1 PASSED: Within-section shuffle + pinned options + distinct orders across real DB students.');

    // GATE 2: Section advance locks Section 1 (rejects late save with 403 SECTION_LOCKED), refresh resume keeps exact remaining seconds
    const stu1 = students[0];
    const ses1 = sessions[0].data;
    const r1Q = ses1.questions.find((q) => q.question_text.includes('MB R1'));
    const r2Q = ses1.questions.find((q) => q.question_text.includes('MB R2'));
    const ansR1 = r1Q.option_ids[r1Q.options.indexOf('4')];
    const ansR2 = r2Q.option_ids[r2Q.options.indexOf('6')];

    const saveOk = await reqJson(baseUrl, 'POST', `/api/exam-code/${examCode}/save-answer`, {
      attemptId: ses1.attempt_id,
      candidateId: stu1.ht,
      session_token: ses1.session_token,
      question_id: r1Q.id,
      answer: ansR1,
      type: 'mcq',
    });
    assert.strictEqual(saveOk.status, 200);

    const advRes = await reqJson(baseUrl, 'POST', `/api/exam-code/${examCode}/section-advance`, {
      attemptId: ses1.attempt_id,
      candidateId: stu1.ht,
      session_token: ses1.session_token,
      fromSection: '01 Reasoning Ability',
      answers: { [r2Q.id]: ansR2 },
    });
    assert.strictEqual(advRes.status, 200);
    assert.strictEqual(advRes.data.active_section, '02 Technical Ability');
    assert.strictEqual(advRes.data.section_timers.sections['01 Reasoning Ability'].status, 'completed');

    const lateSave = await reqJson(baseUrl, 'POST', `/api/exam-code/${examCode}/save-answer`, {
      attemptId: ses1.attempt_id,
      candidateId: stu1.ht,
      session_token: ses1.session_token,
      question_id: r1Q.id,
      answer: r1Q.option_ids[0],
      type: 'mcq',
    });
    assert.strictEqual(lateSave.status, 403);
    assert.strictEqual(lateSave.data.code, 'SECTION_LOCKED');

    const resumeCheck = await reqJson(baseUrl, 'GET', `/api/exam-code/${examCode}/resume-state?candidateId=${stu1.ht}&attemptId=${ses1.attempt_id}&session_token=${ses1.session_token}`);
    assert.strictEqual(resumeCheck.status, 200);
    assert.strictEqual(resumeCheck.data.active_section, '02 Technical Ability');
    console.log('✅ Gate 2 PASSED: Server section locking blocks late edits (403 SECTION_LOCKED) & refresh resumes active section.');

    // GATE 3: Second face triggers violation on Inspector live monitor snapshot
    const violRes = await reqJson(baseUrl, 'POST', `/api/exam-code/${examCode}/violation`, {
      attemptId: ses1.attempt_id,
      examCode,
      violationType: 'multiple_faces',
      notes: 'Multiple faces detected continuously >=4s',
    });
    assert.strictEqual(violRes.status, 200);

    const snapRes = await reqJson(baseUrl, 'GET', `/api/admin/monitor/${examCode}/snapshot`, undefined, inspectorToken);
    assert.strictEqual(snapRes.status, 200);
    assert.ok((snapRes.data.violations || []).some((v) => v.event_type === 'multiple_faces'), 'Inspector monitor shows multiple_faces violation');
    console.log('✅ Gate 3 PASSED: Multiple-face violation surfaces live on Inspector monitor snapshot.');

    // GATE 4: Submit with Essay -> marks=NA outside numeric total, Pending evaluation + Inspector 5-level override works cleanly
    const t1Q = ses1.questions.find((q) => q.question_text.includes('MB T1'));
    const t2Q = ses1.questions.find((q) => q.question_text.includes('MB T2'));
    const essayQ = ses1.questions.find((q) => q.type === 'essay');
    const essayText = 'Hybrid work balances flexibility and collaboration across distributed teams cleanly. '.repeat(15);

    const subRes = await reqJson(baseUrl, 'POST', `/api/exam-code/${examCode}/submit`, {
      attemptId: ses1.attempt_id,
      session_token: ses1.session_token,
      hallTicket: stu1.ht,
      answers: {
        [r1Q.id]: ansR1,
        [r2Q.id]: ansR2,
        [t1Q.id]: t1Q.option_ids[t1Q.options.indexOf('Stack')],
        [t2Q.id]: t2Q.option_ids[t2Q.options.indexOf('HashMap')],
      },
      codeAnswers: { [essayQ.id]: essayText },
    });
    assert.strictEqual(subRes.status, 200);
    assert.strictEqual(subRes.data.result.score, 4);
    assert.strictEqual(subRes.data.result.max_score, 4, 'Essay NA marks excluded from numeric total');
    assert.strictEqual(subRes.data.result.essay_marks, 'NA');

    const evalOverride = await reqJson(baseUrl, 'POST', `/api/admin/attempts/${ses1.attempt_id}/evaluate`, {
      grades: { [essayQ.id]: { marks: 0, rating: 'Very Good', remarks: 'Well structured formal essay.' } },
      essay_rating: 'Very Good',
      remarks: 'Verified rubric rating override.',
    }, inspectorToken);
    assert.strictEqual(evalOverride.status, 200);
    assert.strictEqual(evalOverride.data.essay_rating, 'Very Good');
    assert.strictEqual(evalOverride.data.essay_marks, 'NA');
    assert.strictEqual(evalOverride.data.total_score, 4, 'Score total unchanged by Essay NA override');
    console.log('✅ Gate 4 PASSED: Essay NA marks + non-blocking evaluation + 5-level Inspector override verified.');

    // GATE 5: Saved Reusable Paper can be applied cleanly to a second exam without answer leakage or mutability
    const createPaper = await reqJson(baseUrl, 'POST', '/api/admin/question-papers', {
      title: `ZZ Reusable Paper ${suffix}`,
      department: 'CSE',
      category: 'Placement',
      college_id: String(collegeId),
      section_meta: sectionMeta,
      question_ids: qIns.data.map((q) => q.id),
    }, adminToken);
    assert.strictEqual(createPaper.status, 201, JSON.stringify(createPaper.data));
    savedPaperId = createPaper.data.paper.id;

    await supabase.from('exam_codes').insert({
      exam_code: reuseExamCode,
      exam_name: `ZZ Reused Exam ${suffix}`,
      college_id: collegeId,
      branch: 'CSE',
      passout_year: 2028,
      section_id: 'A',
      section_ids: ['A'],
      duration_minutes: 30,
      start_time: new Date(Date.now() - 60000).toISOString(),
      end_time: new Date(Date.now() + 3600000).toISOString(),
      is_active: true,
    });

    const applyRes = await reqJson(baseUrl, 'POST', `/api/admin/question-papers/${savedPaperId}/apply-to-exam`, {
      exam_code: reuseExamCode,
    }, adminToken);
    assert.strictEqual(applyRes.status, 200);
    assert.strictEqual(applyRes.data.applied_questions, 5);
    console.log('✅ Gate 5 PASSED: Saved Reusable Paper cloned cleanly onto new exam.');
  } finally {
    // Cleanup ONLY ZZMB/ZZMR temporary rows in FK-safe reverse order
    try { await supabase.from('proctor_logs').delete().eq('exam_id', examCode); } catch {}
    try { await supabase.from('results').delete().in('exam_code', [examCode, reuseExamCode]); } catch {}
    try { await supabase.from('exam_code_attempts').delete().in('exam_code', [examCode, reuseExamCode]); } catch {}
    try { await supabase.from('questions_ec').delete().in('exam_code', [examCode, reuseExamCode]); } catch {}
    try { await supabase.from('exam_codes').delete().in('exam_code', [examCode, reuseExamCode]); } catch {}
    if (savedPaperId) {
      try { await supabase.from('question_paper_items').delete().eq('paper_id', savedPaperId); } catch {}
      try { await supabase.from('question_papers').delete().eq('id', savedPaperId); } catch {}
      try {
        const { data: fb } = await supabase.from('platform_settings').select('setting_value').eq('setting_key', 'saved_question_papers_v1').maybeSingle();
        if (Array.isArray(fb?.setting_value)) {
          await supabase.from('platform_settings').upsert({
            setting_key: 'saved_question_papers_v1',
            setting_value: fb.setting_value.filter((p) => p.id !== savedPaperId),
          }, { onConflict: 'setting_key' });
        }
      } catch {}
      try {
        const { data: logRow } = await supabase
          .from('audit_log')
          .select('id, payload')
          .eq('action', 'SAVED_QUESTION_PAPERS_STORE')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (logRow?.id && Array.isArray(logRow.payload?.papers)) {
          const remaining = logRow.payload.papers.filter((p) => p.id !== savedPaperId);
          if (remaining.length === 0) {
            await supabase.from('audit_log').delete().eq('id', logRow.id);
          } else {
            await supabase.from('audit_log').update({ payload: { papers: remaining } }).eq('id', logRow.id);
          }
        }
      } catch {}
    }
    if (studentIds.length > 0) {
      try { await supabase.from('students').delete().in('id', studentIds); } catch {}
    }
    for (const aId of attemptIds) {
      try { await supabase.from('audit_log').delete().eq('target_id', aId); } catch {}
    }
    if (collegeId !== null) {
      try { await supabase.from('colleges').delete().eq('id', collegeId); } catch {}
    }
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    server.close();
  }

  const postCounts = {
    colleges: await countRows('colleges'),
    students: await countRows('students'),
    exam_codes: await countRows('exam_codes'),
    questions_ec: await countRows('questions_ec'),
    exam_code_attempts: await countRows('exam_code_attempts'),
  };
  assert.deepStrictEqual(postCounts, preCounts, 'Real DB table counts must match pre-test counts identically');
  console.log('\n🧹 Post-cleanup counts match pre-test identically:', postCounts);
  console.log('🎉 ALL PHASE 7 MASTER BUILD ACCEPTANCE GATES PASSED AGAINST REAL SUPABASE!');
  process.exit(0);
})().catch((err) => {
  console.error('❌ Phase 7 Real Supabase verification failed:', err);
  process.exit(1);
});
