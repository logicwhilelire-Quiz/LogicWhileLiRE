/**
 * Automated Chromium + API Verification — Remaining Portals, PDF Upload Parity & Staff CRUD
 * Uses strict TEST_MOCK_ONLY=true / in-memory mock DB (never touches production Supabase).
 */
const assert = require('assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');

process.env.NODE_ENV = 'test';
process.env.DEMO_MODE = 'true';
process.env.TEST_MOCK_ONLY = 'true';
process.env.PORT = '0';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'remaining-portals-jwt-secret-2026-32chars';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'remaining-portals-admin-jwt-2026-32ch';
process.env.TOTP_ENCRYPTION_KEY = process.env.TOTP_ENCRYPTION_KEY || 'c46153758e5927f0516f2eb1cf60e62fe006b19ee7ba35a1918ec66f37ceb9ff';

const { chromium } = require('../client/node_modules/playwright');
const { app, httpServer } = require('./dist/index.js');
const { initSocketIO } = require('./dist/services/socketService');
const { supabase } = require('./dist/db/supabase');
const { getAdminJwtSecret } = require('./dist/middleware/adminAuth');

function buildMinimalTextPdf(lines) {
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const streamLines = ['BT', '/F1 11 Tf', '50 760 Td', '14 TL'];
  for (const ln of lines) {
    streamLines.push(`(${esc(ln)}) Tj T*`);
  }
  streamLines.push('ET');
  const streamBody = streamLines.join('\n');

  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamBody, 'latin1')} >>\nstream\n${streamBody}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let out = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += obj;
  }
  const xrefOffset = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

async function run() {
  const clientDist = path.resolve(__dirname, '../client/dist');
  if (!fs.existsSync(path.join(clientDist, 'index.html'))) {
    throw new Error('client/dist missing — build client first');
  }

  const unifiedApp = express();
  unifiedApp.use((req, res, next) => {
    if (req.url.startsWith('/api/') || req.url === '/api' || req.url.startsWith('/socket.io')) {
      return app(req, res);
    }
    return next();
  });
  unifiedApp.use(express.static(clientDist));
  unifiedApp.use((_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });

  const server = http.createServer(unifiedApp);
  initSocketIO(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  console.log('\n================================================================');
  console.log('🌐 REMAINING PORTALS, PDF PARITY & STAFF CRUD VERIFICATION');
  console.log('================================================================');

  let browser;
  const pageErrors = [];

  try {
    // 1. Seed College 970, Student, Staff, Exam & Completed Attempt
    await supabase.from('colleges').insert({
      id: 970,
      college_name: 'Remaining Portals College',
      college_code: 'REMP',
      city: 'Vijayawada',
      state: 'AP',
      registration_enabled: true,
    });

    const staffHash = await bcrypt.hash('PortalPass@123', 4);
    await supabase.from('staff').insert([
      {
        id: 'adm-rem-970',
        name: 'Remaining Audit Admin',
        username: 'rem_admin',
        email: 'rem_admin@test.edu',
        password_hash: staffHash,
        role: 'super_admin',
        is_active: true,
        must_change_password: false,
        two_factor_enabled: false,
      },
      {
        id: 'insp-rem-970',
        name: 'Remaining Audit Inspector',
        username: 'rem_inspector',
        email: 'rem_inspector@test.edu',
        password_hash: staffHash,
        role: 'inspector',
        college_id: 970,
        is_active: true,
        must_change_password: false,
        permissions: ['start_exam', 'end_exam', 'view_live_telemetry', 'view_dashboard', 'readmit_student'],
      },
    ]);

    const stuHash = await bcrypt.hash('Password@123', 4);
    await supabase.from('students').insert({
      id: '00000000-0000-4000-8000-00000000r970',
      name: 'Remaining Portal Candidate',
      first_name: 'Remaining',
      last_name: 'Candidate',
      hall_ticket: '24REM0001',
      roll_number: '24REM0001',
      email: 'stu970@test.edu',
      college_id: 970,
      college_name: 'Remaining Portals College',
      course: 'B.Tech',
      branch_code: 'CSE',
      section: 'A',
      year_of_passing: 2028,
      password_hash: stuHash,
      is_verified: true,
      is_active: true,
    });

    const adminToken = jwt.sign(
      { adminId: 'adm-rem-970', username: 'rem_admin', email: 'rem_admin@test.edu', role: 'super_admin' },
      getAdminJwtSecret(),
      { expiresIn: '2h' }
    );

    const examCode = 'GR-REM-PRT1';
    const wizRes = await fetch(`${baseUrl}/api/admin/create-exam-wizard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        college_id: 970,
        branch: 'CSE',
        passout_year: 2028,
        section_ids: ['A'],
        exam_name: 'Remaining Portal Security Exam',
        code: examCode,
        subject: 'Mixed Aptitude',
        duration_minutes: 30,
        total_marks: 10,
        passing_marks: 4,
        is_proctored: false,
        results_published: true,
        is_leaderboard_public: false,
        section_meta: [{ name: '01 Core', type: 'mcq', marks: 10, duration_minutes: 30 }],
        questions: [
          {
            question_text: 'SECRET_ONLY_ADMIN_KEY: What is 10 + 15?',
            option_a: '20',
            option_b: '25',
            option_c: '30',
            option_d: '35',
            correct_answer: 'B',
            marks: 10,
            section: '01 Core',
            question_type: 'mcq',
          },
        ],
      }),
    });
    assert.strictEqual(wizRes.status, 200, 'Exam creation must succeed');

    // Dual-Timer Verification: overall_timer with upper duration_minutes=3 overrides uploaded 10m section timing cleanly
    const timerWizRes = await fetch(`${baseUrl}/api/admin/create-exam-wizard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        college_id: 970,
        branch: 'CSE',
        passout_year: 2028,
        section_ids: ['A'],
        exam_name: 'Dual Timer Reconciliation Test',
        code: 'GR-REM-TIME3',
        subject: 'Technical Ability',
        duration_type: 'overall_timer',
        duration_minutes: 3,
        total_marks: 10,
        passing_marks: 4,
        section_meta: [{ name: '02 Technical Ability', type: 'mcq', marks: 10, duration_minutes: 10 }],
        questions: [
          { question_text: 'Timer Test Q1?', option_a: '1', option_b: '2', option_c: '3', option_d: '4', correct_answer: 'B', marks: 10, section: '02 Technical Ability', question_type: 'mcq' },
        ],
      }),
    });
    assert.strictEqual(timerWizRes.status, 200, 'Dual-timer exam creation must succeed');
    const { data: timerRow } = await supabase.from('exam_codes').select('duration_minutes, section_meta').eq('exam_code', 'GR-REM-TIME3').maybeSingle();
    assert.strictEqual(Number(timerRow?.duration_minutes), 3, 'overall_timer duration_minutes=3 must win over 10m section default');
    const sec0 = Array.isArray(timerRow?.section_meta) ? timerRow.section_meta.find((m) => m.name === '02 Technical Ability') : null;
    assert.strictEqual(Number(sec0?.duration_minutes), 3, 'Single section duration must scale to match overall_timer=3');

    // Per-detector Camera Options Verification: detect_no_face=false & detect_camera_off=false must ignore those triggers while detect_multiple_faces=true still counts
    const camWizRes = await fetch(`${baseUrl}/api/admin/create-exam-wizard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        college_id: 970,
        branch: 'CSE',
        passout_year: 2028,
        section_ids: ['A'],
        exam_name: 'Camera Toggles Scope Test',
        code: 'GR-CAMOPT-TEST',
        subject: 'Core',
        duration_minutes: 10,
        total_marks: 10,
        passing_marks: 4,
        is_proctored: true,
        detect_no_face: false,
        detect_multiple_faces: true,
        detect_camera_off: false,
        multi_face_points: 2,
        section_meta: [{ name: '01 Core', type: 'mcq', marks: 10, duration_minutes: 10 }],
        questions: [
          { question_text: 'Cam Opt Q1?', option_a: '1', option_b: '2', option_c: '3', option_d: '4', correct_answer: 'B', marks: 10, section: '01 Core', question_type: 'mcq' },
        ],
      }),
    });
    assert.strictEqual(camWizRes.status, 200, 'Camera toggles exam creation must succeed');
    const camAttToken = 'camopt-tok-970';
    const camAttUuid = '00000000-0000-4000-8000-00000000c970';
    await supabase.from('exam_code_attempts').insert({
      id: camAttUuid,
      exam_code: 'GR-CAMOPT-TEST',
      student_id: '00000000-0000-4000-8000-00000000r970',
      hall_ticket_no: '24REM0001',
      student_name: 'Remaining Portal Candidate',
      status: 'in_progress',
      session_token: camAttToken,
      violation_count: 0,
      violation_timeline: [],
      start_time: new Date().toISOString(),
    });
    const noFaceIgn = await fetch(`${baseUrl}/api/exam-code/GR-CAMOPT-TEST/violation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidateId: '24REM0001', attemptId: camAttUuid, session_token: camAttToken, violationType: 'no_face' }),
    });
    const noFaceJson = await noFaceIgn.json();
    assert.strictEqual(noFaceJson.ignored_camera_off, true, 'detect_no_face=false must ignore no_face');
    const camCovIgn = await fetch(`${baseUrl}/api/exam-code/GR-CAMOPT-TEST/violation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidateId: '24REM0001', attemptId: camAttUuid, session_token: camAttToken, violationType: 'camera_covered' }),
    });
    const camCovJson = await camCovIgn.json();
    assert.strictEqual(camCovJson.ignored_camera_off, true, 'detect_camera_off=false must ignore camera_covered');
    const multiFaceHit = await fetch(`${baseUrl}/api/exam-code/GR-CAMOPT-TEST/violation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidateId: '24REM0001', attemptId: camAttUuid, session_token: camAttToken, violationType: 'multiple_faces' }),
    });
    const multiJson = await multiFaceHit.json();
    assert.strictEqual(Number(multiJson.violation_count), 2, 'detect_multiple_faces=true must count multi_face_points=2');
    console.log('  ✅ [Per-Detector Camera Toggles] detect_no_face, detect_camera_off, detect_multiple_faces enforced cleanly');

    await supabase.from('exam_code_attempts').insert({
      id: 'att-rem-sub1',
      exam_code: examCode,
      student_id: '00000000-0000-4000-8000-00000000r970',
      hall_ticket_no: '24REM0001',
      student_name: 'Remaining Portal Candidate',
      college_id: 970,
      status: 'submitted',
      score: 10,
      max_score: 10,
      obtained_marks: 10,
      total_marks: 10,
      percentage: 100,
      correct_count: 1,
      wrong_count: 0,
      unanswered_count: 0,
      time_taken_seconds: 95,
      topic_breakdown: { '01 Core': { total: 1, correct: 1, score: 10, maxScore: 10 } },
      submitted_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    });

    // ─── 2. PDF Upload Parity Check via /api/admin/questions/validate-preview ───
    const pdfBuf = buildMinimalTextPdf([
      '01 Reasoning Ability (1 Qs • 1 Marks • 25 min)',
      'Q1. [MCQ] • 1 Mark • Easy Complete the series: 2, 4, 8, ?',
      'A. 12',
      'B. 16',
      'C. 14',
      'D. 10',
      'Answer: B',
      '04 Pseudocode (1 Qs • 2 Marks • 10 min)',
      'Q2. [PSEUDOCODE] • 2 Marks • Medium Trace the output of function f:',
      'Function f(Integer a)',
      'Return a + 5',
      'A. 5',
      'B. 10',
      'C. 15',
      'D. 20',
      'Answer: B',
      '07 Essay (1 Qs • 0 Marks • 10 min)',
      'Q3. [ESSAY] • 0 Marks • Medium Write an essay on clean code practices.',
    ]);

    const fd = new FormData();
    fd.append('file', new Blob([pdfBuf], { type: 'application/pdf' }), 'sample-paper.pdf');
    const pdfRes = await fetch(`${baseUrl}/api/admin/questions/validate-preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: fd,
    });
    assert.strictEqual(pdfRes.status, 200, 'PDF validate-preview endpoint must return 200');
    const pdfJson = await pdfRes.json();
    const previewRows = pdfJson.preview || pdfJson.questions || [];
    assert.strictEqual(previewRows.length, 3, `Expected 3 parsed PDF questions, got ${previewRows.length}`);
    assert.ok(String(previewRows[0].section || previewRows[0].Section).includes('Reasoning'), 'Section 1 parsed from PDF');
    assert.strictEqual(String(previewRows[0].correct_answer || previewRows[0]['Correct Answer']).toUpperCase(), 'B', 'MCQ answer B parsed');
    assert.ok(String(previewRows[1].starter_code || previewRows[1]['Starter Code'] || '').includes('Function f'), 'Pseudocode starter code extracted from PDF');
    assert.strictEqual(String(previewRows[2].type || previewRows[2].question_type || previewRows[2]['Question Type']).toLowerCase(), 'essay', 'Essay type preserved in PDF upload');
    assert.strictEqual(Number(previewRows[2].marks ?? previewRows[2].Marks), 0, 'Essay 0-mark weight preserved in PDF upload');
    console.log('  ✅ [PDF Upload Parity] /api/admin/questions/validate-preview parsed 3 sections (MCQ + Pseudocode starter code + 0-mark Essay)');

    // ─── 3. Launch Chromium ───
    const launchOpts = { headless: true, args: ['--no-sandbox'] };
    try { browser = await chromium.launch({ ...launchOpts, channel: 'chrome' }); }
    catch { browser = await chromium.launch(launchOpts); }

    // ─── 4. Public / Auth / Recovery / 404 Portals ───
    const pubCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pubPage = await pubCtx.newPage();
    pubPage.on('pageerror', (e) => pageErrors.push(`Public:${e.message}`));

    for (const r of ['/about', '/staff', '/enroll/970', '/verify-email', '/reset-password?token=demo-tok', '/unknown-portal-route-404']) {
      await pubPage.goto(`${baseUrl}${r}`, { waitUntil: 'domcontentloaded' });
      await pubPage.waitForTimeout(350);
      const bodyLen = await pubPage.evaluate(() => document.body.innerText.trim().length);
      assert.ok(bodyLen > 10, `Route ${r} rendered blank body`);
    }

    // Check /staff clearly shows separate staff portals (Admin, Inspector, Faculty)
    await pubPage.goto(`${baseUrl}/staff`, { waitUntil: 'domcontentloaded' });
    await pubPage.waitForTimeout(350);
    const staffTxt = await pubPage.evaluate(() => document.body.innerText);
    assert.ok(/Admin|Inspector|Faculty/i.test(staffTxt), '/staff must display Admin/Inspector/Faculty entry points');

    // Check /forgot-password clear messages (too short + unknown/mock submission)
    await pubPage.goto(`${baseUrl}/forgot-password`, { waitUntil: 'domcontentloaded' });
    await pubPage.waitForTimeout(350);
    const idInput = pubPage.locator('input').first();
    await idInput.fill('a');
    await pubPage.locator('button[type="submit"]').click();
    await pubPage.waitForTimeout(250);
    const errTxt = await pubPage.evaluate(() => document.body.innerText);
    assert.ok(/Please enter your registered/i.test(errTxt), 'Forgot password short input shows clear validation message');

    await idInput.fill('stu970@test.edu');
    await pubPage.locator('button[type="submit"]').click();
    await pubPage.waitForTimeout(500);
    const okTxt = await pubPage.evaluate(() => document.body.innerText);
    assert.ok(/reset|dispatch|sent|check your/i.test(okTxt), 'Forgot password submit shows clear confirmation');
    console.log('  ✅ [Public & Recovery Portals] /about, /staff, /forgot-password, /reset-password, /enroll, /verify-email, 404 verified');
    await pubCtx.close();

    // ─── 5. Student Portal Dashboard Security & Institutional Report ───
    const stuCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const stuPage = await stuCtx.newPage();
    stuPage.on('pageerror', (e) => pageErrors.push(`Student:${e.message}`));

    await stuPage.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await stuPage.fill('#student-login-input', '24REM0001');
    await stuPage.fill('#student-password-input', 'Password@123');
    await stuPage.click('#student-login-btn');
    await stuPage.waitForURL('**/student/dashboard**', { timeout: 15000, waitUntil: 'domcontentloaded' });
    await stuPage.waitForTimeout(900);

    const dashTxt = await stuPage.evaluate(() => document.body.innerText);
    const hasBrandAria = await stuPage.locator('[aria-label*="LogicWhile LiRE"]').count();
    assert.ok(/LogicWhile\s*LiRE/i.test(dashTxt) || hasBrandAria > 0, 'Student dashboard must show LogicWhile LiRE branding');
    assert.ok(dashTxt.includes('24REM0001'), 'Student dashboard must show hall ticket');
    assert.ok(/Upcoming/i.test(dashTxt), 'Student dashboard must show Upcoming exams section');
    assert.ok(/Average Score/i.test(dashTxt) && /Assessments Taken/i.test(dashTxt), 'Student dashboard must display Average Score and Assessments Taken');
    assert.ok(!dashTxt.includes('SECRET_ONLY_ADMIN_KEY'), 'SEC-1: Question text must NEVER appear on Student Dashboard');
    assert.ok(!/Download Question Paper/i.test(dashTxt), 'SEC-3: Download Question Paper must NEVER appear');

    await stuPage.goto(`${baseUrl}/reports/student/24REM0001?examCode=${examCode}`, { waitUntil: 'domcontentloaded' });
    await stuPage.waitForTimeout(900);
    const repTxt = await stuPage.evaluate(() => document.body.innerText);
    assert.ok(repTxt.includes('24REM0001'), 'Institutional student report renders candidate details');
    assert.ok(!repTxt.includes('SECRET_ONLY_ADMIN_KEY'), 'SEC-1: Institutional report must never expose raw question text/answers');
    assert.ok(!/Time Analysis|Per-Section Time Taken/i.test(repTxt), 'Institutional student report must not display Time Taken tabs');

    // Direct-publish default: Student immediately sees Score, Correct, Wrong & Skipped after finishing exam (no Admin publish step required)
    await stuPage.goto(`${baseUrl}/result-ec/${examCode}`, { waitUntil: 'domcontentloaded' });
    await stuPage.waitForTimeout(800);
    const directResTxt = await stuPage.evaluate(() => document.body.innerText);
    assert.ok(directResTxt.includes(examCode), 'ResultECPage must show exam code immediately');
    assert.ok(/Score/i.test(directResTxt) && /Correct/i.test(directResTxt) && /Wrong/i.test(directResTxt) && /Skipped/i.test(directResTxt), 'Direct ResultECPage must show Score, Correct, Wrong, and Skipped without Admin publish step');
    assert.ok(!/Complete Answer Sheet|Official Exam Key|Time Taken|Per-Section Time Taken|Integrity Index/i.test(directResTxt), 'ResultECPage must NEVER display Complete Answer Sheet, Official Key, Time Taken, or Integrity Index');

    // If Admin explicitly hides results -> reload ResultECPage and verify pending gate & zero Time Taken / Answers
    await supabase.from('exam_codes').update({ results_published: false }).eq('exam_code', examCode);
    await stuPage.reload({ waitUntil: 'domcontentloaded' });
    await stuPage.waitForTimeout(800);
    const pendingTxt = await stuPage.evaluate(() => document.body.innerText);
    assert.ok(pendingTxt.includes(examCode) && /pending|recorded safely/i.test(pendingTxt), 'Explicitly unpublished ResultECPage must show pending gate');
    assert.ok(!/Time Taken|Complete Answer Sheet|Official Exam Key/i.test(pendingTxt), 'Unpublished ResultECPage must not show Time Taken or Answer Sheet');

    // Now simulate Admin releasing results again -> reload ResultECPage and verify Score returns
    await supabase.from('exam_codes').update({ results_published: true }).eq('exam_code', examCode);
    await stuPage.reload({ waitUntil: 'domcontentloaded' });
    await stuPage.waitForTimeout(900);
    const resTxt = await stuPage.evaluate(() => document.body.innerText);
    assert.ok(resTxt.includes(examCode), 'ResultECPage must show exam code');
    assert.ok(/Score/i.test(resTxt) && /Correct/i.test(resTxt) && /Wrong/i.test(resTxt) && /Skipped/i.test(resTxt), 'ResultECPage must show Score, Correct, Wrong, and Skipped');
    assert.ok(!/Complete Answer Sheet|Official Exam Key|Time Taken|Per-Section Time Taken|Integrity Index/i.test(resTxt), 'ResultECPage must NEVER display Complete Answer Sheet, Official Key, Time Taken, or Integrity Index');
    console.log('  ✅ [Student Portal & Report] Direct auto-published scoring + Admin Hide/Release toggle + Report security verified');
    await stuCtx.close();

    // ─── 6. Admin Portal: Staff Management CRUD + Sessions/Reports/Leaderboard/ExamPapers ───
    const admCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const admPage = await admCtx.newPage();
    admPage.on('pageerror', (e) => pageErrors.push(`Admin:${e.message}`));
    admPage.on('dialog', async (d) => { await d.accept(); });

    await admPage.goto(`${baseUrl}/admin`, { waitUntil: 'domcontentloaded' });
    await admPage.fill('#admin-username-input', 'rem_admin');
    await admPage.fill('#admin-password-input', 'PortalPass@123');
    await admPage.locator('button[type="submit"]').click();
    await admPage.waitForURL('**/admin/dashboard**', { timeout: 15000 });
    await admPage.waitForTimeout(500);

    await admPage.goto(`${baseUrl}/admin/staff`, { waitUntil: 'domcontentloaded' });
    await admPage.waitForTimeout(700);
    await admPage.locator('#add-faculty-btn').click();
    await admPage.fill('#staff-name', 'Dr. Portal Audit Faculty');
    await admPage.fill('#staff-email', 'portal_audit_fac@test.edu');
    await admPage.fill('#staff-password', 'FacPass@123');
    await admPage.selectOption('#staff-role', 'faculty');
    await admPage.locator('#submit-create-staff-btn').click();
    await admPage.waitForTimeout(800);

    const staffRowTxt = await admPage.evaluate(() => document.body.innerText);
    assert.ok(staffRowTxt.includes('Dr. Portal Audit Faculty'), 'New Faculty staff account must appear in Staff Management table');

    const { data: createdFac } = await supabase.from('staff').select('id').eq('email', 'portal_audit_fac@test.edu').maybeSingle();
    assert.ok(createdFac?.id, 'Created faculty must persist in DB');

    // Issue JWT for newly created faculty, deactivate via UI, and confirm immediate session revocation (401)
    const facLiveTok = jwt.sign(
      { adminId: createdFac.id, staff_id: createdFac.id, username: 'portal_audit_fac@test.edu', email: 'portal_audit_fac@test.edu', role: 'faculty' },
      getAdminJwtSecret(),
      { expiresIn: '1h' }
    );
    const facPre = await fetch(`${baseUrl}/api/admin/questions`, { headers: { Authorization: `Bearer ${facLiveTok}` } });
    assert.notStrictEqual(facPre.status, 401, 'Active faculty token must be accepted before deactivation');

    await admPage.locator(`#toggle-staff-${createdFac.id}`).click();
    await admPage.waitForTimeout(500);
    const facRevoked = await fetch(`${baseUrl}/api/admin/questions`, { headers: { Authorization: `Bearer ${facLiveTok}` } });
    assert.strictEqual(facRevoked.status, 401, 'Deactivated staff token must immediately return 401 STAFF_SESSION_REVOKED');
    await admPage.locator(`#delete-staff-${createdFac.id}`).click();
    await admPage.waitForTimeout(500);
    const { data: deletedFac } = await supabase.from('staff').select('id').eq('email', 'portal_audit_fac@test.edu').maybeSingle();
    assert.strictEqual(deletedFac, null, 'Deleted staff row must be removed');

    for (const r of ['/admin/sessions', '/admin/reports', '/admin/leaderboard', '/admin/exam-papers']) {
      await admPage.goto(`${baseUrl}${r}`, { waitUntil: 'domcontentloaded' });
      await admPage.waitForTimeout(500);
      const t = await admPage.evaluate(() => document.body.innerText.trim().length);
      assert.ok(t > 20, `Admin route ${r} rendered blank`);
    }
    console.log('  ✅ [Admin Remaining Pages & Staff CRUD] /admin/staff CRUD, /sessions, /reports, /leaderboard, /exam-papers verified');
    await admCtx.close();

    // ─── 7. Inspector Remaining Portal Routes & Governance Boundary ───
    const inspCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const inspPage = await inspCtx.newPage();
    inspPage.on('pageerror', (e) => pageErrors.push(`Inspector:${e.message}`));

    await inspPage.goto(`${baseUrl}/inspector`, { waitUntil: 'domcontentloaded' });
    await inspPage.fill('#inspector-username-input', 'rem_inspector');
    await inspPage.fill('#inspector-password-input', 'PortalPass@123');
    await inspPage.locator('button[type="submit"]').click();
    await inspPage.waitForURL('**/admin/inspector**', { timeout: 15000 });

    for (const r of ['/inspector/leaderboard', '/inspector/monitor', '/inspector/results', '/inspector/health']) {
      await inspPage.goto(`${baseUrl}${r}`, { waitUntil: 'domcontentloaded' });
      await inspPage.waitForTimeout(500);
      const t = await inspPage.evaluate(() => document.body.innerText.trim().length);
      assert.ok(t > 20, `Inspector route ${r} rendered blank`);
    }

    // Governance boundary: Inspector visiting /admin/staff sees Access Restricted or redirect
    await inspPage.goto(`${baseUrl}/admin/staff`, { waitUntil: 'domcontentloaded' });
    await inspPage.waitForTimeout(500);
    const inspStaffTxt = await inspPage.evaluate(() => document.body.innerText);
    assert.ok(!inspStaffTxt.includes('Enroll & Dispatch Welcome Email'), 'Inspector must not get SuperAdmin Staff Management controls');
    console.log('  ✅ [Inspector Remaining Routes] /inspector/leaderboard, /monitor, /results, /health & boundary verified');
    await inspCtx.close();

    assert.strictEqual(pageErrors.length, 0, `Unexpected browser pageErrors: ${pageErrors.join(' | ')}`);
    console.log('\n🎉 ALL REMAINING PORTALS, PDF UPLOAD PARITY & STAFF CRUD CHECKS PASSED (0 PAGE ERRORS)!\n');
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.close();
    if (httpServer && httpServer.close) httpServer.close();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Remaining portals test failed:', err);
    process.exit(1);
  });
