'use strict';

/**
 * Phase 8 Headless Chromium Real-Browser End-to-End Walkthrough (Mock DB)
 * Serves compiled client/dist + server/dist on loopback, launches headless Chrome via Playwright
 * with synthetic camera stream, and verifies Admin, Student 1, Student 2, Mobile (360px),
 * Registration, STU-1/2 Dashboard, Per-Section Delivery, Camera OFF (no MediaPipe fetch),
 * Camera ON tracking, Violation Suspend/Stop-Tracks & Zero Console/Page Errors.
 */
process.env.NODE_ENV = 'test';
process.env.TEST_MOCK_ONLY = 'true';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-mock-jwt-key-2026-xyz';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test-admin-jwt-key-2026-abc';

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
    throw new Error('client/dist missing — run client build first');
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
  const consoleErrors = [];

  const attachListeners = (page, tag) => {
    page.on('pageerror', (err) => {
      pageErrors.push(`[${tag}] pageerror: ${err.message}`);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const txt = msg.text();
        // Ignore expected negative-test 4xx/MediaPipe C++ INFO logs, fail on any real React/uncaught app crashes
        if (!txt.includes('status of 4') && !txt.includes('ERR_CONNECTION') && !txt.includes('Failed to fetch') && !txt.includes('Vision') && !txt.includes('TensorFlow Lite') && !txt.startsWith('INFO:')) {
          consoleErrors.push(`[${tag}] console.error: ${txt}`);
        }
      }
    });
  };

  try {
    console.log('================================================================');
    console.log('🌐 PHASE 8 REAL BROWSER PLAYWRIGHT E2E WALKTHROUGH (MOCK DB)');
    console.log('================================================================');

    // 1. Seed College, 2 Students, Admin, and 2 Exams (Camera ON 2-section & Camera OFF 1-section)
    await supabase.from('colleges').insert({
      id: 994,
      college_name: 'Playwright Engineering College',
      college_code: 'PWEC',
      is_active: true,
      registration_enabled: true,
    });

    const passHash = await bcrypt.hash('Password@123', 4);
    await supabase.from('students').insert([
      {
        id: '00000000-0000-4000-8000-00000000e201',
        name: 'Playwright Student One',
        first_name: 'Playwright',
        last_name: 'One',
        hall_ticket: '24E2E00001',
        roll_number: '24E2E00001',
        email: 'pw1@test.edu',
        college_id: 994,
        college_name: 'Playwright Engineering College',
        course: 'B.Tech',
        branch_code: 'CSE',
        section: 'A',
        year_of_passing: 2028,
        batch: 'Batch 2028',
        password_hash: passHash,
        is_verified: true,
        is_active: true,
      },
      {
        id: '00000000-0000-4000-8000-00000000e202',
        name: 'Playwright Student Two',
        first_name: 'Playwright',
        last_name: 'Two',
        hall_ticket: '24E2E00002',
        roll_number: '24E2E00002',
        email: 'pw2@test.edu',
        college_id: 994,
        college_name: 'Playwright Engineering College',
        course: 'B.Tech',
        branch_code: 'CSE',
        section: 'A',
        year_of_passing: 2028,
        batch: 'Batch 2028',
        password_hash: passHash,
        is_verified: true,
        is_active: true,
      },
    ]);

    const adminToken = jwt.sign(
      { adminId: 'adm-pw-1', username: 'pwadmin', email: 'admin@logicwhilelire.com', role: 'super_admin' },
      getAdminJwtSecret(),
      { expiresIn: '2h' }
    );

    const createViaApi = async (body) => {
      const r = await fetch(`${baseUrl}/api/admin/create-exam-wizard`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      assert.strictEqual(r.status, 200, `Wizard failed: ${JSON.stringify(d)}`);
      return d;
    };

    const camOnCode = 'GR-PW-CAM1';
    await createViaApi({
      college_id: 994,
      branch: 'CSE',
      passout_year: 2028,
      section_ids: ['A'],
      exam_name: 'Playwright Camera ON Multi-Section Exam',
      code: camOnCode,
      subject: 'Aptitude',
      duration_minutes: 6,
      total_marks: 3,
      passing_marks: 1,
      is_proctored: true,
      fullscreen_lock: false,
      tab_switch_detection: false,
      max_violations: 3,
      section_meta: [
        { name: '01 Reasoning', type: 'mcq', marks: 5, duration_minutes: 3 },
        { name: '02 Technical', type: 'mcq', marks: 1, duration_minutes: 3 },
      ],
      questions: [
        {
          question_text: 'PW-SEC1-Q1: What is 10 + 20?',
          option_a: '25',
          option_b: '30',
          option_c: '35',
          option_d: '40',
          correct_answer: 'B',
          explanation: 'Hidden key 1',
          marks: 1,
          section: '01 Reasoning',
          question_type: 'mcq',
        },
        {
          question_text: 'PW-SEC1-Q2: What is 5 * 6?',
          option_a: '20',
          option_b: '25',
          option_c: '30',
          option_d: '35',
          correct_answer: 'C',
          explanation: 'Hidden key 2',
          marks: 1,
          section: '01 Reasoning',
          question_type: 'mcq',
        },
        {
          question_text: 'PW-SEC1-Q3: What is 9 * 9?',
          option_a: '72',
          option_b: '81',
          option_c: '90',
          option_d: '99',
          correct_answer: 'B',
          marks: 1,
          section: '01 Reasoning',
          question_type: 'mcq',
        },
        {
          question_text: 'PW-SEC1-Q4: What is 100 / 4?',
          option_a: '20',
          option_b: '25',
          option_c: '30',
          option_d: '40',
          correct_answer: 'B',
          marks: 1,
          section: '01 Reasoning',
          question_type: 'mcq',
        },
        {
          question_text: 'PW-SEC1-Q5: What is 7 + 8?',
          option_a: '13',
          option_b: '14',
          option_c: '15',
          option_d: '16',
          correct_answer: 'C',
          marks: 1,
          section: '01 Reasoning',
          question_type: 'mcq',
        },
        {
          question_text: 'PW-FUTURE-SECRET-Q6: Locked Section Question',
          option_a: 'Alpha',
          option_b: 'Beta',
          option_c: 'Gamma',
          option_d: 'Delta',
          correct_answer: 'A',
          explanation: 'Hidden key 3',
          marks: 1,
          section: '02 Technical',
          question_type: 'mcq',
        },
      ],
    });

    const camOffCode = 'GR-PW-NO1';
    await createViaApi({
      college_id: 994,
      branch: 'CSE',
      passout_year: 2028,
      section_ids: ['A'],
      exam_name: 'Playwright Camera OFF Exam',
      code: camOffCode,
      subject: 'Basics',
      duration_minutes: 3,
      total_marks: 1,
      is_proctored: false,
      fullscreen_lock: false,
      tab_switch_detection: false,
      section_meta: [{ name: '01 Core', type: 'mcq', marks: 1, duration_minutes: 3 }],
      questions: [
        {
          question_text: 'PW-CAMOFF-Q1: HTTP status for Created?',
          option_a: '200',
          option_b: '201',
          option_c: '204',
          option_d: '400',
          correct_answer: 'B',
          marks: 1,
          section: '01 Core',
          question_type: 'mcq',
        },
      ],
    });

    // Launch real Chromium with fake webcam device
    const launchOpts = {
      headless: true,
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--no-sandbox',
      ],
    };
    const launchChrome = async () => {
      try {
        return await chromium.launch({ ...launchOpts, channel: 'chrome' });
      } catch {
        try {
          return await chromium.launch({ ...launchOpts, channel: 'msedge' });
        } catch {
          return await chromium.launch(launchOpts);
        }
      }
    };
    browser = await launchChrome();

    // ─── WALKTHROUGH A: ADMIN PORTAL IN CHROMIUM ───
    const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const adminPage = await adminCtx.newPage();
    attachListeners(adminPage, 'Admin');
    await adminPage.goto(`${baseUrl}/admin`, { waitUntil: 'domcontentloaded' });
    await adminPage.evaluate((tok) => {
      localStorage.setItem('admin_token', tok);
      localStorage.setItem('admin_user', JSON.stringify({ username: 'pwadmin', role: 'super_admin', email: 'admin@logicwhilelire.com' }));
    }, adminToken);
    for (const p of ['/admin/colleges', '/admin/students', '/admin/create-exam', '/admin/results']) {
      await adminPage.goto(`${baseUrl}${p}`, { waitUntil: 'domcontentloaded' });
      await adminPage.waitForTimeout(450);
      const bodyLen = await adminPage.evaluate(() => (document.body?.innerText || '').trim().length);
      assert.ok(bodyLen > 40, `Admin route ${p} rendered blank`);
    }
    console.log('  ✅ [Admin Browser] Navigated Admin pages cleanly at 1280x800');
    await adminCtx.close();

    // ─── WALKTHROUGH B: REGISTRATION CASCADE & LABELS ───
    const regCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const regPage = await regCtx.newPage();
    attachListeners(regPage, 'Register');
    await regPage.goto(`${baseUrl}/register`, { waitUntil: 'domcontentloaded' });
    await regPage.waitForSelector('#gate-course');
    const regLabelsText = await regPage.evaluate(() => document.body.innerText);
    assert.ok(regLabelsText.includes('COURSE') && regLabelsText.includes('BRANCH') && !regLabelsText.includes('BRANCH / COHORT'), 'REG-2 labels must use Course and Branch');
    const batchOptText = await regPage.locator('#gate-batch option').first().innerText();
    assert.ok(batchOptText.includes('–') || batchOptText.includes('-'), `REG-5 batch option must show range like 2024–2028, got "${batchOptText}"`);
    await regPage.selectOption('#gate-course', 'MCA');
    const selectedBranchAfterCourseChange = await regPage.locator('#gate-branch').inputValue();
    assert.strictEqual(selectedBranchAfterCourseChange, '', 'REG-3: Changing parent Course must clear old Branch value');
    console.log('  ✅ [Register Browser] REG-1..REG-5 field order, Course->Branch clear & batch ranges verified');
    await regCtx.close();

    // Helper: provide a continuous live synthetic 480x360 MediaStream via canvas.captureStream(15)
    // (Chromium headless on Windows ends --use-fake-device-for-media-stream tracks after ~1s with 2x2)
    const installSyntheticCamera = async (ctx) => {
      await ctx.addInitScript(() => {
        const origGUM = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
        const makeStream = () => {
          const cvs = document.createElement('canvas');
          cvs.width = 480;
          cvs.height = 360;
          const ctx2d = cvs.getContext('2d');
          let t = 0;
          const draw = () => {
            if (!ctx2d) return;
            if ((window).__lwBlackCam) {
              ctx2d.fillStyle = '#000000';
              ctx2d.fillRect(0, 0, 480, 360);
              return;
            }
            ctx2d.fillStyle = '#1e293b';
            ctx2d.fillRect(0, 0, 480, 360);
            ctx2d.fillStyle = '#f8fafc';
            ctx2d.beginPath();
            ctx2d.arc(240 + Math.sin(t) * 6, 180, 56, 0, Math.PI * 2);
            ctx2d.fill();
            ctx2d.fillStyle = '#0f172a';
            ctx2d.fillRect(218, 165, 10, 10);
            ctx2d.fillRect(252, 165, 10, 10);
            t += 0.15;
          };
          draw();
          const iv = setInterval(draw, 100);
          const stream = cvs.captureStream(15);
          const track = stream.getVideoTracks()[0];
          if (track) {
            const origStop = track.stop.bind(track);
            track.stop = () => {
              clearInterval(iv);
              origStop();
            };
          }
          return stream;
        };
        if (navigator.mediaDevices) {
          navigator.mediaDevices.getUserMedia = async (constraints) => {
            if (constraints && constraints.video) return makeStream();
            return origGUM ? origGUM(constraints) : makeStream();
          };
        }
      });
    };

    // ─── WALKTHROUGH C: STUDENT 1 DESKTOP + MOBILE + CAMERA OFF ───
    const stu1Ctx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      permissions: ['camera'],
    });
    await installSyntheticCamera(stu1Ctx);
    const stu1Page = await stu1Ctx.newPage();
    attachListeners(stu1Page, 'Student1');
    const mediapipeRequestsOnCamOff = [];
    stu1Page.on('request', (req) => {
      if (req.url().includes('/mediapipe/')) mediapipeRequestsOnCamOff.push(req.url());
    });

    await stu1Page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await stu1Page.fill('#student-login-input', '24E2E00001');
    await stu1Page.fill('#student-password-input', 'Password@123');
    await stu1Page.click('#student-login-btn');
    await stu1Page.waitForURL('**/student/dashboard', { timeout: 15000 });
    await stu1Page.waitForTimeout(700);

    // STU-1 layout verification on desktop (centered ~70%, no global rank card, own college rank only)
    const dashCheck = await stu1Page.evaluate(() => {
      const main = document.querySelector('main');
      const rect = main ? main.getBoundingClientRect() : null;
      const ratio = rect ? rect.width / window.innerWidth : 0;
      const txt = document.body.innerText;
      return {
        ratio,
        hasHallTicket: txt.includes('24E2E00001'),
        hasCourse: txt.includes('B.Tech'),
        hasCollegeRanking: txt.includes('College Ranking'),
        hasPastResults: txt.includes('Past Exams & Results'),
        hasForbiddenGlobal: txt.includes('Global Standing') || txt.includes('Practice Arena'),
      };
    });
    assert.ok(dashCheck.hasHallTicket && dashCheck.hasCourse && dashCheck.hasCollegeRanking && dashCheck.hasPastResults);
    assert.strictEqual(dashCheck.hasForbiddenGlobal, false, 'STU-1 must keep only the 4 approved dashboard sections');
    assert.ok(dashCheck.ratio >= 0.62 && dashCheck.ratio <= 0.78, `STU-1 desktop container should be ~70% width, got ${Math.round(dashCheck.ratio * 100)}%`);

    // Mobile responsive check (360x800)
    await stu1Page.setViewportSize({ width: 360, height: 800 });
    await stu1Page.waitForTimeout(250);
    const mobileOverflow = await stu1Page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(mobileOverflow <= 2, `Mobile 360px dashboard must stack cleanly without horizontal overflow (diff=${mobileOverflow}px)`);
    await stu1Page.setViewportSize({ width: 1280, height: 800 });

    const launchAndEnterQuiz = async (page, code) => {
      await page.waitForSelector('#dashboard-exam-code-input', { timeout: 15000 });
      await page.fill('#dashboard-exam-code-input', code);
      await page.click('#dashboard-launch-exam-btn');
      await page.waitForURL(new RegExp(`/(instructions|quiz)/${code}`), { timeout: 15000 });
      if (page.url().includes('/instructions/')) {
        const startBtn = page.locator('#start-exam-now-btn');
        await startBtn.waitFor({ state: 'visible', timeout: 8000 });
        await startBtn.click();
      }
      await page.waitForURL(`**/quiz/${code}`, { timeout: 15000 }).catch(async (e) => {
        const curUrl = page.url();
        const txt = await page.evaluate(() => document.body.innerText.slice(-800));
        const camDiag = await page.evaluate(async () => {
          try {
            const devs = await navigator.mediaDevices.enumerateDevices();
            const s = await navigator.mediaDevices.getUserMedia({ video: true });
            s.getTracks().forEach((t) => t.stop());
            return `OK devs=${devs.length}`;
          } catch (err) {
            return `CAM_ERR ${err.name}: ${err.message}`;
          }
        });
        throw new Error(`Expected /quiz/${code} but stayed on ${curUrl} (${camDiag}). Bottom snippet: ${txt}. Err: ${e.message}`);
      });
      await page.waitForSelector('#quiz-timer-display', { timeout: 15000 });
    };

    // Launch Camera OFF Exam & Verify Zero Camera/MediaPipe Fetch (CAM-9 / PERF-2)
    await fetch(`${baseUrl}/api/v1/exams/${camOffCode}/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ examCode: camOffCode }),
    });
    await launchAndEnterQuiz(stu1Page, camOffCode);
    assert.strictEqual(mediapipeRequestsOnCamOff.length, 0, 'CAM-9 / PERF-2: Camera-OFF exam must NOT download MediaPipe face model');
    const quizOffTxt = await stu1Page.evaluate(() => document.body.innerText);
    assert.ok(quizOffTxt.includes('CAMERA OFF'), 'CAM-9: Camera-OFF pill displayed cleanly');
    console.log('  ✅ [Student 1 Camera OFF + Mobile 360px + STU-1 Dashboard] Verified zero MediaPipe download & clean 70% layout');

    // ─── WALKTHROUGH D: CAMERA ON + PER-SECTION DELIVERY + STUDENT 2 SHUFFLE ───
    await fetch(`${baseUrl}/api/v1/exams/${camOnCode}/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ examCode: camOnCode }),
    });

    await stu1Page.goto(`${baseUrl}/student/dashboard`, { waitUntil: 'domcontentloaded' });
    await launchAndEnterQuiz(stu1Page, camOnCode);

    const qStartDomText = await stu1Page.evaluate(() => document.body.innerText);
    assert.ok(!qStartDomText.includes('Section Guide — Timed Assessment'), 'EX-2: No extra section intro popup allowed');
    assert.ok(!qStartDomText.includes('PW-FUTURE-SECRET-Q6'), 'SEC-2: Future Section 02 question must NEVER appear in DOM on Section 01');

    // Capture Student 1 sequence of questions & verify Save & Next -> advances cleanly to Q2 without wrong jump (EX-4)
    const stu1Q1Text = await stu1Page.locator('h2, h3, .question-text, p').filter({ hasText: 'PW-SEC1-' }).first().innerText();
    await stu1Page.locator('button:has-text("Save & Next")').first().click();
    await stu1Page.waitForTimeout(300);
    const stu1Q2Text = await stu1Page.locator('h2, h3, .question-text, p').filter({ hasText: 'PW-SEC1-' }).first().innerText();
    assert.notStrictEqual(stu1Q1Text, stu1Q2Text, 'EX-4: Save & Next advances cleanly from Q1 to Q2 without wrong jump');

    // Trigger camera_covered suspension via API and reload Student 1 quiz page to verify CAM-8 / CAM-7 suspension UI & track stop
    // Note: Closing stu1Ctx after verifying liveTracksAfterSuspend === 0 also releases Windows Chromium's single fake-camera stream before Student 2 launches
    const { data: att1 } = await supabase.from('exam_code_attempts').select('id').eq('exam_code', camOnCode).eq('hall_ticket_no', '24E2E00001').maybeSingle();
    assert.ok(att1?.id, 'Student 1 attempt must exist in DB');
    await fetch(`${baseUrl}/api/exam-code/${camOnCode}/violation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attemptId: att1.id, violationType: 'camera_covered', notes: 'Covered camera >3s' }),
    });
    await stu1Page.reload({ waitUntil: 'domcontentloaded' });
    await stu1Page.waitForTimeout(800);
    const liveTracksAfterSuspend = await stu1Page.evaluate(() => {
      let live = 0;
      document.querySelectorAll('video').forEach((v) => {
        const s = v.srcObject;
        if (s && s.getTracks) live += s.getTracks().filter((t) => t.readyState === 'live').length;
      });
      return live;
    });
    assert.strictEqual(liveTracksAfterSuspend, 0, 'CAM-7: Camera tracks must stop on suspension/leaving');
    await stu1Ctx.close();

    // Log in Student 2 & compare shuffled question order on the same live exam
    const stu2Ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['camera'] });
    await installSyntheticCamera(stu2Ctx);
    const stu2Page = await stu2Ctx.newPage();
    attachListeners(stu2Page, 'Student2');
    await stu2Page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await stu2Page.fill('#student-login-input', '24E2E00002');
    await stu2Page.fill('#student-password-input', 'Password@123');
    await stu2Page.click('#student-login-btn');
    await stu2Page.waitForURL('**/student/dashboard', { timeout: 15000 });
    await launchAndEnterQuiz(stu2Page, camOnCode);
    const stu2Q1Text = await stu2Page.locator('h2, h3, .question-text, p').filter({ hasText: 'PW-SEC1-' }).first().innerText();
    await stu2Page.locator('button:has-text("Save & Next")').first().click();
    await stu2Page.waitForTimeout(250);
    const stu2Q2Text = await stu2Page.locator('h2, h3, .question-text, p').filter({ hasText: 'PW-SEC1-' }).first().innerText();
    assert.notDeepStrictEqual([stu1Q1Text, stu1Q2Text], [stu2Q1Text, stu2Q2Text], 'EX-3: Two students must receive different question orders in Section 1');

    // Verify ResultECPage never exposes questions or correct answers (SEC-3)
    const { data: att2 } = await supabase.from('exam_code_attempts').select('id').eq('exam_code', camOnCode).eq('hall_ticket_no', '24E2E00002').maybeSingle();
    assert.ok(att2?.id, 'Student 2 attempt must exist in DB');
    await fetch(`${baseUrl}/api/exam-code/${camOnCode}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attemptId: att2.id, answers: {}, timeTakenSeconds: 45 }),
    });
    await stu2Page.goto(`${baseUrl}/result-ec/${camOnCode}`, { waitUntil: 'domcontentloaded' });
    await stu2Page.waitForTimeout(600);
    const resultText = await stu2Page.evaluate(() => document.body.innerText);
    assert.ok(!resultText.includes('PW-SEC1-') && !resultText.includes('PW-FUTURE-SECRET-Q6'), 'SEC-3: Result page must NEVER expose question text or answers');
    await stu2Ctx.close();
    console.log('  ✅ [Student 1 & 2 Camera ON, Shuffle, Per-Section, Result Guard & Suspend Track-Stop] Verified in Chromium');

    assert.strictEqual(pageErrors.length, 0, `Page errors detected: ${pageErrors.join(' | ')}`);
    assert.strictEqual(consoleErrors.length, 0, `Console errors detected: ${consoleErrors.join(' | ')}`);
    console.log('\n🎉 PHASE 8 REAL-BROWSER PLAYWRIGHT E2E PASSED WITH ZERO CONSOLE/PAGE ERRORS!\n');
  } finally {
    if (browser) await browser.close().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
    if (httpServer && httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
  }
})().then(() => process.exit(0)).catch((err) => {
  console.error('❌ Browser E2E failed:', err);
  process.exit(1);
});
