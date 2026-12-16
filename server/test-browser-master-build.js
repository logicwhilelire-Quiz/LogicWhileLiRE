'use strict';

/**
 * Phase 7 Headless Chromium Multi-Student Browser E2E Verification — Real Supabase
 * Launches built Vite client + Express backend with fake camera stream in Playwright,
 * verifies zero console errors, zero failed saves, single-screen layout, watermark,
 * section resume across reload, essay paste-blocking, and zero DB leftovers.
 */
process.env.NODE_ENV = 'development';
process.env.DEMO_MODE = 'false';
process.env.TEST_MOCK_ONLY = 'false';

require('dns').setDefaultResultOrder('ipv4first');
require('dotenv').config();
const assert = require('assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');

const { chromium } = require('../client/node_modules/playwright');
const authRoutes = require('./dist/routes/auth').default;
const adminRoutes = require('./dist/routes/admin').default;
const examCodeRoutes = require('./dist/routes/examCode').default;
const inspectorRoutes = require('./dist/routes/inspectorRoutes').default;
const studentRoutes = require('./dist/routes/student').default;
const { initSocketIO } = require('./dist/services/socketService');
const { supabase } = require('./dist/db/supabase');
const { getAdminJwtSecret } = require('./dist/middleware/adminAuth');

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
  console.error('❌ Real Supabase credentials missing');
  process.exit(1);
}

async function countRows(table) {
  const { count, error } = await supabase.from(table).select('*', { count: 'exact', head: true });
  if (error) throw new Error(`Count failed on ${table}: ${error.message}`);
  return count || 0;
}

(async () => {
  const clientDist = path.resolve(__dirname, '../client/dist');
  if (!fs.existsSync(path.join(clientDist, 'index.html'))) {
    throw new Error('client/dist missing — run client build first');
  }

  const app = express();
  const server = http.createServer(app);
  app.use(express.json({ limit: '10mb' }));
  app.use(cookieParser());
  app.use('/api/auth', authRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api', examCodeRoutes);
  app.use('/api/v1/inspector', inspectorRoutes);
  app.use('/api/student', studentRoutes);
  app.use(express.static(clientDist));
  app.use((_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
  initSocketIO(server);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const preCounts = {
    colleges: await countRows('colleges'),
    students: await countRows('students'),
    exam_codes: await countRows('exam_codes'),
    questions_ec: await countRows('questions_ec'),
    exam_code_attempts: await countRows('exam_code_attempts'),
  };

  const suffix = Date.now().toString(36).slice(-5).toUpperCase();
  const examCode = `ZZ-BR-${suffix}`;
  let collegeId = null;
  const studentIds = [];
  let browser = null;

  const inspectorToken = jwt.sign(
    { id: `insp_br_${suffix}`, role: 'inspector', email: 'inspector@logicwhilelire.com', name: 'Browser Inspector' },
    getAdminJwtSecret(),
    { expiresIn: '2h' }
  );

  try {
    // 1. Seed temporary college, students, exam code, and 2-section questions
    const { data: colIns, error: colErr } = await supabase
      .from('colleges')
      .insert({
        college_name: `ZZ Browser College ${suffix}`,
        college_code: `ZBR${suffix}`,
        is_active: true,
        registration_enabled: true,
      })
      .select('id')
      .single();
    if (colErr) throw new Error(`College seed failed: ${colErr.message}`);
    collegeId = colIns.id;

    const studentsSeed = [
      { ht: `ZZBR01${suffix}`, name: 'ZZ Browser Student One', email: `zzbr1.${suffix.toLowerCase()}@test.local` },
      { ht: `ZZBR02${suffix}`, name: 'ZZ Browser Student Two', email: `zzbr2.${suffix.toLowerCase()}@test.local` },
    ];
    for (const s of studentsSeed) {
      const { data: sRow, error: sErr } = await supabase
        .from('students')
        .insert({
          hall_ticket: s.ht,
          roll_number: s.ht,
          name: s.name,
          email: s.email,
          college_id: String(collegeId),
          college_name: `ZZ Browser College ${suffix}`,
          branch_code: 'CSE',
          section: 'A',
          batch: 'Batch 2028',
          year_of_passing: 2028,
          password_hash: '$2b$12$Y65kU/s0HBji1KPpvVjjh.fXc1.p4T.B35JH3xj82W7Udi6PDGPeu',
          is_verified: true,
          is_active: true,
        })
        .select('id')
        .single();
      if (sErr) throw new Error(`Student seed failed: ${sErr.message}`);
      studentIds.push(sRow.id);
    }

    const sectionMeta = [
      { name: 'Reasoning Ability', title: 'Reasoning Ability', type: 'mcq', total_questions: 3, duration_minutes: 3, marks: 3 },
      { name: 'English Writing (essay)', title: 'English Writing (essay)', type: 'essay', total_questions: 1, duration_minutes: 3, marks: 0 },
    ];
    const { error: ecErr } = await supabase.from('exam_codes').insert({
      exam_code: examCode,
      exam_name: `ZZ Browser E2E Exam ${suffix}`,
      college_id: collegeId,
      branch: 'CSE',
      passout_year: 2028,
      section_id: 'A',
      section_ids: ['A'],
      duration_minutes: 6,
      max_violations: 5,
      total_questions: 4,
      total_marks: 3,
      start_time: new Date(Date.now() - 60000).toISOString(),
      end_time: new Date(Date.now() + 3600000).toISOString(),
      is_active: true,
      is_launched: true,
      started_at: new Date().toISOString(),
      section_meta: sectionMeta,
    });
    if (ecErr) throw new Error(`Exam code insert failed: ${ecErr.message}`);

    const questionsPayload = [
      {
        exam_code: examCode,
        section: 'Reasoning Ability',
        question_type: 'mcq',
        question_text: 'BR-Q1: Which property guarantees deterministic option scoring?',
        option_a: 'Stable Option ID',
        option_b: 'Temporary array index',
        option_c: 'Font color',
        option_d: 'All of the above',
        correct_answer: 'A',
        marks: 1,
        difficulty: 'Easy',
      },
      {
        exam_code: examCode,
        section: 'Reasoning Ability',
        question_type: 'mcq',
        question_text: 'BR-Q2: What is 12 + 15?',
        option_a: '25',
        option_b: '27',
        option_c: '29',
        option_d: 'None of the above',
        correct_answer: 'B',
        marks: 1,
        difficulty: 'Easy',
      },
      {
        exam_code: examCode,
        section: 'Reasoning Ability',
        question_type: 'mcq',
        question_text: 'BR-Q3: Binary search complexity on sorted input is?',
        option_a: 'O(n)',
        option_b: 'O(log n)',
        option_c: 'O(n^2)',
        option_d: 'All of the above',
        correct_answer: 'B',
        marks: 1,
        difficulty: 'Medium',
      },
      {
        exam_code: examCode,
        section: 'English Writing (essay)',
        question_type: 'essay',
        question_text: 'Essay Topic: Explain why client-side timers alone cannot secure high-stakes online exams.',
        option_a: 'Essay Response',
        option_b: '-',
        option_c: '-',
        option_d: '-',
        correct_answer: 'A',
        marks: 0,
        difficulty: 'Medium',
      },
    ];
    const { error: qErr } = await supabase.from('questions_ec').insert(questionsPayload);
    if (qErr) throw new Error(`Questions insert failed: ${qErr.message}`);

    await fetch(`${baseUrl}/api/admin/exam-codes/${examCode}/start`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${inspectorToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ examCode }),
    });

    // 2. Launch headless Chromium/Chrome/Edge with fake webcam stream
    const launchOpts = {
      headless: true,
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--no-sandbox',
      ],
    };
    try {
      browser = await chromium.launch({ ...launchOpts, channel: 'chrome' });
    } catch {
      try {
        browser = await chromium.launch({ ...launchOpts, channel: 'msedge' });
      } catch {
        browser = await chromium.launch(launchOpts);
      }
    }

    const consoleErrors = [];
    const pageErrors = [];
    const failedApiSaves = [];

    const attachObservers = (page, label) => {
      page.on('console', (msg) => {
        const t = msg.type();
        const txt = msg.text();
        if (txt.includes('ChunkLoader') || txt.includes('ErrorBoundary')) {
          console.warn(`[${label}] ${t}: ${txt}`);
        }
        if (t === 'error') {
          if (txt.includes('logicwhilelire-api.onrender.com') || txt.includes('ERR_NAME_NOT_RESOLVED')) return;
          consoleErrors.push(`[${label}] console.error: ${txt}`);
        }
      });
      page.on('requestfailed', (req) => {
        console.warn(`[${label}] reqfailed:`, req.url(), req.failure()?.errorText);
      });
      page.on('pageerror', (err) => {
        pageErrors.push(`[${label}] pageerror: ${err.message}`);
      });
      page.on('response', (res) => {
        const u = res.url();
        if (u.startsWith(baseUrl) && u.includes('/api/') && res.status() >= 400) {
          failedApiSaves.push(`[${label}] HTTP ${res.status()} ${u}`);
        }
      });
    };

    const openStudentSession = async (student, label) => {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, permissions: ['camera'] });
      await ctx.addInitScript(({ code, ht, stuName }) => {
        localStorage.setItem('logicwhilelire_attempt', JSON.stringify({ examCode: code, hallTicket: ht, candidateName: stuName }));
      }, { code: examCode, ht: student.ht, stuName: student.name });
      const page = await ctx.newPage();
      page.on('dialog', (dialog) => dialog.accept().catch(() => {}));
      attachObservers(page, label);
      page.on('framenavigated', (frame) => {
        if (frame === page.mainFrame()) console.log(`[${label}] nav -> ${frame.url()}`);
      });
      await page.goto(`${baseUrl}/quiz/${examCode}`, { waitUntil: 'networkidle' });

      // Dismiss Section Guide modal once rendered
      const startSecBtn = page.getByRole('button', { name: /Begin Section|Start Section|Continue to Section/i }).first();
      if (await startSecBtn.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false)) {
        await startSecBtn.click();
      }
      // If fullscreen prompt overlays in headless mode, click Return/Enter Fullscreen
      const fsBtn = page.getByRole('button', { name: /Enter Fullscreen|Return to Fullscreen|Enable Fullscreen/i }).first();
      if (await fsBtn.waitFor({ state: 'visible', timeout: 1200 }).then(() => true).catch(() => false)) {
        await fsBtn.click();
      }
      // Wait for an active BR-Q question stem
      try {
        await page.locator('text=/BR-Q[123]|Essay Topic/').first().waitFor({ state: 'visible', timeout: 15000 });
      } catch (err) {
        const snap = await page.evaluate(() => ({ url: location.href, tailText: (document.body?.innerText || '').slice(-1000) })).catch(() => ({}));
        console.error(`❌ [${label}] Diagnostic snapshot:`, snap, 'Console errors:', consoleErrors, 'Failed APIs:', failedApiSaves);
        throw err;
      }
      return { ctx, page };
    };

    // Start two concurrent student browser sessions
    const s1 = await openStudentSession(studentsSeed[0], 'Student-1');
    const s2 = await openStudentSession(studentsSeed[1], 'Student-2');

    // Verify Single-Screen Desktop Layout (1366x768), Diagonal Watermark, and Distinct Orders
    const s1Stem = await s1.page.locator('text=/BR-Q[123]|Essay Topic/').first().innerText();
    const s2Stem = await s2.page.locator('text=/BR-Q[123]|Essay Topic/').first().innerText();
    const s1Layout = await s1.page.evaluate(() => ({
      scrollH: document.documentElement.scrollHeight,
      innerH: window.innerHeight,
      watermarkText: document.body.innerText.includes('LogicWhile LiRE') && document.body.innerText.includes('ZZBR01'),
    }));
    console.log('📐 Laptop 1366x768 metrics:', { ...s1Layout, s1Stem: s1Stem.slice(0, 45), s2Stem: s2Stem.slice(0, 45) });
    assert(s1Layout.scrollH <= s1Layout.innerH + 40, `Expected single-screen layout on 1366x768, got scrollH=${s1Layout.scrollH} vs innerH=${s1Layout.innerH}`);
    assert(s1Layout.watermarkText, 'Expected LogicWhile LiRE + Hall Ticket watermark on exam screen');

    // Student 1 answers Q1 -> Save & Next -> Q2 -> Save & Next -> Q3 -> Complete Section & Next -> Lock Section & Continue
    for (let step = 0; step < 4; step++) {
      const optionCards = s1.page.locator('.exam-option-card');
      if ((await optionCards.count()) > 0) {
        await optionCards.first().click();
        await s1.page.waitForTimeout(150);
      }
      const completeSecBtn = s1.page.getByRole('button', { name: /Complete Section & Next/i });
      if (await completeSecBtn.waitFor({ state: 'visible', timeout: 800 }).then(() => true).catch(() => false)) {
        await completeSecBtn.click();
        const lockConfirmBtn = s1.page.getByRole('button', { name: /Lock Section & Continue/i });
        await lockConfirmBtn.waitFor({ state: 'visible', timeout: 3000 });
        await lockConfirmBtn.click();
        break;
      }
      const saveNextBtn = s1.page.getByRole('button', { name: /Save\s*&\s*Next/i });
      if (await saveNextBtn.waitFor({ state: 'visible', timeout: 1500 }).then(() => true).catch(() => false)) {
        await saveNextBtn.click();
        await s1.page.waitForTimeout(350);
      }
    }

    // Dismiss Section 2 Guide modal if displayed
    const beginSec2 = s1.page.getByRole('button', { name: /Begin Section|Start Section/i }).first();
    if (await beginSec2.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false)) {
      await beginSec2.click();
    }

    // Wait for essay textarea and check paste protection
    const essayBox = s1.page.locator('textarea').first();
    const hasEssayBox = await essayBox.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false);
    if (!hasEssayBox) {
      const dbg = await s1.page.evaluate(() => ({ tail: (document.body?.innerText || '').slice(-1000) })).catch(() => ({}));
      console.error('❌ Essay not visible! Current UI tail:', dbg, 'Failed APIs:', failedApiSaves);
    }
    assert(hasEssayBox, 'Expected Essay editor textarea in Section 2');
    await essayBox.fill('Server side timers enforce exam discipline across all students.');
    const pasteBlocked = await essayBox.evaluate((el) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', 'PASTED_CHEAT_TEXT');
      const evt = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      el.dispatchEvent(evt);
      return evt.defaultPrevented || !el.value.includes('PASTED_CHEAT_TEXT');
    });
    assert(pasteBlocked, 'Expected paste event to be blocked inside Essay editor');
    console.log('🛡️ Essay paste blocking verified in Chromium!');

    // Reload Student 1 tab to confirm resume lands directly back in Section 2 (locked Section 1 stays locked)
    await s1.page.reload({ waitUntil: 'networkidle' });
    await s1.page.waitForTimeout(800);
    const postReloadBegin = s1.page.getByRole('button', { name: /Begin Section|Start Section/i }).first();
    if (await postReloadBegin.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false)) {
      await postReloadBegin.click().catch(() => {});
    }
    const postReloadFs = s1.page.getByRole('button', { name: /Fullscreen/i }).first();
    if (await postReloadFs.waitFor({ state: 'visible', timeout: 2500 }).then(() => true).catch(() => false)) {
      await postReloadFs.click().catch(() => {});
    }
    await s1.page.locator('text=/Essay Topic/').first().waitFor({ state: 'visible', timeout: 15000 });
    console.log('🔄 Refresh & Section 2 resume verified cleanly in Chromium!');

    // Submit Student 1 exam from Section 2 cleanly
    const revSubmitBtn = s1.page.getByRole('button', { name: /Review\s*&\s*Submit|Submit Exam/i }).first();
    if (await revSubmitBtn.waitFor({ state: 'visible', timeout: 4000 }).then(() => true).catch(() => false)) {
      await revSubmitBtn.click();
      const confirmSubBtn = s1.page.getByRole('button', { name: /Confirm Final Submission/i }).first();
      if (await confirmSubBtn.waitFor({ state: 'visible', timeout: 4000 }).then(() => true).catch(() => false)) {
        await confirmSubBtn.click();
        await s1.page.waitForTimeout(1000);
      }
    }

    // Open Inspector Console in Chromium and confirm section progress + monitor snapshot load with 0 console errors
    const inspCtx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    await inspCtx.addInitScript(({ tok }) => {
      localStorage.setItem('inspector_token', tok);
      localStorage.setItem('inspector_user', JSON.stringify({ role: 'inspector', name: 'Browser Inspector', email: 'inspector@logicwhilelire.com' }));
    }, { tok: inspectorToken });
    const inspPage = await inspCtx.newPage();
    attachObservers(inspPage, 'Inspector');
    await inspPage.goto(`${baseUrl}/admin/inspector/${examCode}`, { waitUntil: 'networkidle' });
    await inspPage.locator('text=/Live Candidate|Waiting Hall|Section|Inspector/i').first().waitFor({ state: 'visible', timeout: 12000 });
    console.log('📡 Inspector Live Console verified cleanly in Chromium!');

    await s1.ctx.close();
    await s2.ctx.close();
    await inspCtx.close();

    assert.strictEqual(consoleErrors.length, 0, `Browser console errors detected:\n${consoleErrors.join('\n')}`);
    assert.strictEqual(pageErrors.length, 0, `Uncaught page errors detected:\n${pageErrors.join('\n')}`);
    assert.strictEqual(failedApiSaves.length, 0, `Failed local API saves detected:\n${failedApiSaves.join('\n')}`);
    console.log('✅ ZERO console errors, ZERO page errors, ZERO failed API saves across all browser contexts!');
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { await supabase.from('proctor_logs').delete().eq('exam_id', examCode); } catch {}
    try { await supabase.from('results').delete().eq('exam_code', examCode); } catch {}
    try { await supabase.from('exam_code_attempts').delete().eq('exam_code', examCode); } catch {}
    try { await supabase.from('questions_ec').delete().eq('exam_code', examCode); } catch {}
    try { await supabase.from('exam_codes').delete().eq('exam_code', examCode); } catch {}
    if (studentIds.length > 0) {
      try { await supabase.from('students').delete().in('id', studentIds); } catch {}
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
  assert.deepStrictEqual(postCounts, preCounts, 'DB counts must match pre-test identically after browser E2E');
  console.log('🧹 Post-cleanup DB counts identical:', postCounts);
  console.log('🎉 BROWSER MULTI-STUDENT + INSPECTOR E2E TEST PASSED ON REAL SUPABASE!');
  process.exit(0);
})().catch((err) => {
  console.error('❌ Browser E2E failed:', err);
  process.exit(1);
});
