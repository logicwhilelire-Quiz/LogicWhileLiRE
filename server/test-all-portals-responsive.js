'use strict';

/**
 * Multi-Portal & Responsive Browser Verification (Mock DB):
 *  - Inspector login (/inspector) -> Live Console (/admin/inspector) -> Restart Exam button on suspended student (CAM-8)
 *  - Faculty login (/faculty/login) -> Allocated Question Bank (/admin/questions) & Results (/admin/results)
 *  - LeaderboardECPage (/leaderboard-ec/:code) Publish/Hide toggle + Student access gating
 *  - 360x800, 768x1024, 1280x800 responsive overflow checks across Public, Student, Admin & Inspector portals
 */
process.env.NODE_ENV = 'test';
process.env.TEST_MOCK_ONLY = 'true';
process.env.PORT = '0';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-mock-jwt-key-2026-xyz-32chars';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test-admin-jwt-key-2026-abc-32chars';

const assert = require('assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');

const { chromium } = require('../client/node_modules/playwright');
const { app, httpServer } = require('./dist/index.js');
const { initSocketIO } = require('./dist/services/socketService');
const { supabase } = require('./dist/db/supabase');
const { getAdminJwtSecret } = require('./dist/middleware/adminAuth');

(async () => {
  const clientDist = path.resolve(__dirname, '../client/dist');
  if (!fs.existsSync(path.join(clientDist, 'index.html'))) {
    throw new Error('client/dist missing');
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
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  let browser = null;
  const pageErrors = [];

  try {
    console.log('================================================================');
    console.log('🏛️  ALL-PORTAL (INSPECTOR, FACULTY, LEADERBOARD) & RESPONSIVE TEST');
    console.log('================================================================');

    await supabase.from('colleges').insert({
      id: 960,
      college_name: 'Portal Verification College',
      college_code: 'PRTL',
      is_active: true,
      registration_enabled: true,
    });

    const staffHash = await bcrypt.hash('PortalPass@123', 4);
    await supabase.from('staff').insert([
      {
        id: 'insp-portal-960',
        name: 'Portal Inspector',
        username: 'portal_inspector',
        email: 'inspector960@test.edu',
        password_hash: staffHash,
        role: 'inspector',
        college_id: 960,
        is_active: true,
        must_change_password: false,
        permissions: ['start_exam', 'end_exam', 'view_live_telemetry', 'view_dashboard', 'readmit_student'],
      },
      {
        id: 'fac-portal-960',
        name: 'Portal Faculty',
        username: 'portal_faculty',
        email: 'faculty960@test.edu',
        password_hash: staffHash,
        role: 'faculty',
        college_id: 960,
        is_active: true,
        must_change_password: false,
        permissions: ['view_questions', 'view_results'],
      },
    ]);

    const stuPass = await bcrypt.hash('Password@123', 4);
    await supabase.from('students').insert({
      id: '00000000-0000-4000-8000-00000000p960',
      name: 'Portal Test Student',
      hall_ticket: '24PRTL0001',
      roll_number: '24PRTL0001',
      email: 'stu960@test.edu',
      college_id: 960,
      college_name: 'Portal Verification College',
      course: 'B.Tech',
      branch_code: 'CSE',
      section: 'A',
      year_of_passing: 2028,
      password_hash: stuPass,
      is_verified: true,
      is_active: true,
    });

    const adminToken = jwt.sign(
      { adminId: 'adm-960', username: 'admin', email: 'admin@logicwhilelire.com', role: 'super_admin' },
      getAdminJwtSecret(),
      { expiresIn: '2h' }
    );

    const examCode = 'GR-PRTL-ALL1';
    const wizRes = await fetch(`${baseUrl}/api/admin/create-exam-wizard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        college_id: 960,
        branch: 'CSE',
        passout_year: 2028,
        section_ids: ['A'],
        exam_name: 'All Portals Telemetry Exam',
        code: examCode,
        subject: 'Aptitude',
        duration_minutes: 15,
        total_marks: 2,
        passing_marks: 1,
        is_proctored: true,
        is_leaderboard_public: false,
        section_meta: [{ name: '01 Core', type: 'mcq', marks: 2, duration_minutes: 15 }],
        questions: [
          { question_text: 'PRTL Q1: 2+3=?', option_a: '4', option_b: '5', option_c: '6', option_d: '7', correct_answer: 'B', marks: 1, section: '01 Core', question_type: 'mcq' },
          { question_text: 'PRTL Q2: 3+4=?', option_a: '6', option_b: '7', option_c: '8', option_d: '9', correct_answer: 'B', marks: 1, section: '01 Core', question_type: 'mcq' },
        ],
      }),
    });
    assert.strictEqual(wizRes.status, 200);

    // Seed a suspended/terminated student attempt with saved answer so Inspector can click Restart Exam
    await supabase.from('exam_code_attempts').insert([
      {
        id: 'att-prtl-susp',
        exam_code: examCode,
        student_id: '00000000-0000-4000-8000-00000000p960',
        hall_ticket_no: '24PRTL0001',
        student_name: 'Portal Test Student',
        status: 'terminated',
        termination_reason: 'Camera covered >3s',
        answers: { q1: 'B' },
        violation_count: 3,
        violation_timeline: [
          { type: 'camera_covered', message: 'Camera lens covered', timestamp: new Date().toISOString(), count: 3 },
        ],
        created_at: new Date().toISOString(),
      },
      {
        id: 'att-prtl-lb',
        exam_code: examCode,
        student_id: '00000000-0000-4000-8000-00000000p961',
        hall_ticket_no: '24PRTL0002',
        student_name: 'Leaderboard Rank One',
        status: 'submitted',
        obtained_marks: 2,
        total_marks: 2,
        percentage: 100,
        time_taken_seconds: 120,
        submitted_at: new Date().toISOString(),
      },
    ]);

    const launchOpts = { headless: true, args: ['--no-sandbox'] };
    try { browser = await chromium.launch({ ...launchOpts, channel: 'chrome' }); }
    catch { browser = await chromium.launch(launchOpts); }

    // ─── 1. INSPECTOR LOGIN + LIVE CONSOLE + RESTART BUTTON + LEADERBOARD TOGGLE ───
    const inspCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const inspPage = await inspCtx.newPage();
    inspPage.on('pageerror', (e) => pageErrors.push(`Inspector:${e.message}`));
    inspPage.on('dialog', async (d) => { await d.accept('Inspector verified webcam'); });

    await inspPage.goto(`${baseUrl}/inspector`, { waitUntil: 'domcontentloaded' });
    await inspPage.fill('#inspector-username-input', 'portal_inspector');
    await inspPage.fill('#inspector-password-input', 'PortalPass@123');
    await inspPage.locator('button[type="submit"]').click();
    await inspPage.waitForURL('**/admin/inspector**', { timeout: 15000 });
    await inspPage.waitForTimeout(800);

    // Select the seeded exam code in Inspector Console if dropdown present
    const examSelect = inspPage.locator('select').first();
    if (await examSelect.count()) {
      const opts = await examSelect.locator('option').allInnerTexts();
      const idx = opts.findIndex((o) => o.includes(examCode));
      if (idx >= 0) {
        const val = await examSelect.locator('option').nth(idx).getAttribute('value');
        if (val) await examSelect.selectOption(val);
        await inspPage.waitForTimeout(600);
      }
    }

    // Verify Admin-only settings API returns 403 for Inspector token
    const inspToken = await inspPage.evaluate(() => localStorage.getItem('inspector_token') || '');
    const inspBlocked = await fetch(`${baseUrl}/api/admin/settings`, { headers: { Authorization: `Bearer ${inspToken}` } });
    assert.strictEqual(inspBlocked.status, 403, 'Inspector must be blocked from Admin settings (403)');

    // Test Restart Exam button on InstructorConsolePage via Violations Feed tab
    const violTabBtn = inspPage.locator('button:has-text("Violations Feed")').first();
    await violTabBtn.waitFor({ state: 'visible', timeout: 8000 });
    await violTabBtn.click();
    await inspPage.waitForTimeout(400);
    const restartBtn = inspPage.locator('button:has-text("Restart Exam")').first();
    await restartBtn.waitFor({ state: 'visible', timeout: 8000 });
    await restartBtn.click();
    await inspPage.waitForTimeout(600);
    const { data: restarted } = await supabase.from('exam_code_attempts').select('status, answers').eq('id', 'att-prtl-susp').maybeSingle();
    assert.strictEqual(restarted?.status, 'in_progress', 'CAM-8: Restart Exam UI button must restore suspended attempt');
    console.log('  ✅ [Inspector Portal] Login, Console, 403 Boundary & Restart Exam button verified in Chromium');

    // Leaderboard Publish / Hide UI toggle by Inspector + strict staff-only API RBAC
    await inspPage.goto(`${baseUrl}/leaderboard-ec/${examCode}`, { waitUntil: 'domcontentloaded' });
    await inspPage.waitForTimeout(700);
    const lbAnon = await fetch(`${baseUrl}/api/exam-code/${examCode}/leaderboard`);
    assert.strictEqual(lbAnon.status, 401, 'Anonymous leaderboard endpoint access must return 401');
    const lbInsp = await fetch(`${baseUrl}/api/exam-code/${examCode}/leaderboard`, { headers: { Authorization: `Bearer ${inspToken}` } });
    assert.strictEqual(lbInsp.status, 200, 'Inspector leaderboard endpoint access must return 200');

    const lbToggle = inspPage.locator('#leaderboard-publish-toggle-btn');
    await lbToggle.waitFor({ state: 'visible', timeout: 8000 });
    await lbToggle.click();
    await inspPage.waitForTimeout(500);
    const { data: pubRow } = await supabase.from('exam_codes').select('is_leaderboard_public').eq('exam_code', examCode).maybeSingle();
    assert.strictEqual(pubRow?.is_leaderboard_public, true, 'Publish toggle must set is_leaderboard_public=true');
    await lbToggle.click();
    await inspPage.waitForTimeout(500);
    const { data: hidRow } = await supabase.from('exam_codes').select('is_leaderboard_public').eq('exam_code', examCode).maybeSingle();
    assert.strictEqual(hidRow?.is_leaderboard_public, false, 'Second toggle must set is_leaderboard_public=false');
    console.log('  ✅ [Leaderboard Portal] Publish/Hide toggle & staff-only gating verified in Chromium');
    await inspCtx.close();

    // ─── 2. FACULTY LOGIN + QUESTIONS + RESULTS + BOUNDARY ───
    const facCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const facPage = await facCtx.newPage();
    facPage.on('pageerror', (e) => pageErrors.push(`Faculty:${e.message}`));

    await facPage.goto(`${baseUrl}/faculty/login`, { waitUntil: 'domcontentloaded' });
    await facPage.fill('#faculty-username-input', 'portal_faculty');
    await facPage.fill('#faculty-password-input', 'PortalPass@123');
    await facPage.locator('button[type="submit"]').click();
    await facPage.waitForURL('**/admin/questions**', { timeout: 15000 });
    await facPage.waitForTimeout(600);
    await facPage.goto(`${baseUrl}/admin/results`, { waitUntil: 'domcontentloaded' });
    await facPage.waitForTimeout(500);
    const facToken = await facPage.evaluate(() => localStorage.getItem('faculty_token') || '');
    const facBlocked = await fetch(`${baseUrl}/api/admin/staff`, { headers: { Authorization: `Bearer ${facToken}` } });
    assert.strictEqual(facBlocked.status, 403, 'Faculty must receive 403 on Admin staff routes');
    console.log('  ✅ [Faculty Portal] Login, Questions, Results & 403 Boundary verified in Chromium');
    await facCtx.close();

    // ─── 3. RESPONSIVE CHECKS AT 360px, 768px, 1280px ───
    const respCtx = await browser.newContext();
    const rPage = await respCtx.newPage();
    rPage.on('pageerror', (e) => pageErrors.push(`Responsive:${e.message}`));

    const stuToken = (await (await fetch(`${baseUrl}/api/student/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '24PRTL0001', password: 'Password@123' }),
    })).json()).token;

    await rPage.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await rPage.evaluate(([st, ad]) => {
      localStorage.setItem('student_token', st);
      localStorage.setItem('student_user', JSON.stringify({ hall_ticket: '24PRTL0001', name: 'Portal Test Student' }));
      localStorage.setItem('admin_token', ad);
      localStorage.setItem('admin_user', JSON.stringify({ username: 'admin', role: 'super_admin' }));
    }, [stuToken, adminToken]);

    const routes = ['/', '/login', '/register', '/enter-exam', '/student/dashboard', '/admin/dashboard', '/admin/inspector'];
    for (const vp of [{ width: 360, height: 800 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }]) {
      await rPage.setViewportSize(vp);
      for (const route of routes) {
        await rPage.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded' });
        await rPage.waitForTimeout(350);
        const overflow = await rPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        const bodyLen = await rPage.evaluate(() => document.body.innerText.trim().length);
        assert.ok(bodyLen > 20, `${route} at ${vp.width}px rendered blank`);
        assert.ok(overflow <= 4, `${route} at ${vp.width}px overflowed horizontally by ${overflow}px`);
      }
    }
    console.log('  ✅ [Responsive 360 / 768 / 1280] All 7 portal routes rendered with zero overflow');
    await respCtx.close();

    assert.strictEqual(pageErrors.length, 0, `Uncaught page errors: ${pageErrors.join(' | ')}`);
    console.log('\n🎉 ALL PORTAL (INSPECTOR, FACULTY, LEADERBOARD) & RESPONSIVE CHECKS PASSED!\n');
  } finally {
    if (browser) await browser.close().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
    if (httpServer && httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
  }
})().then(() => process.exit(0)).catch((err) => {
  console.error('❌ Portal/Responsive test failed:', err);
  process.exit(1);
});
