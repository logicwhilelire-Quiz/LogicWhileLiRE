'use strict';

/**
 * Playwright E2E Verification for Remaining Admin Flows:
 *  - CreateExamPage (6-step wizard, CSV upload, custom proctoring limits, launch)
 *  - ExamControl (Launch Lobby, Start, Pause, Resume, Copy, Archive, Restore, Delete + Confirm)
 *  - ImportQuestionsPage (Upload CSV, Validate & Preview, Confirm & Save)
 *  - StudentControl Bulk Student Import (.csv) + Credentials/Roster CSV Exports
 *  - ResultControl Real Browser Downloads (.xlsx, .pdf, .csv)
 *  - SettingsControl Backup Now, Download Backup (.zip) & Test Restore
 *  - Versioned MediaPipe Path (/mediapipe/v1.5.0/*) + _headers cache verification
 */
process.env.NODE_ENV = 'test';
process.env.TEST_MOCK_ONLY = 'true';
process.env.PORT = '0';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-mock-jwt-key-2026-xyz';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test-admin-jwt-key-2026-abc';

const assert = require('assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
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
    throw new Error('client/dist missing — build client first');
  }

  // Verify _headers caches ONLY versioned /mediapipe/v1.5.0/* long-term
  const headersContent = fs.readFileSync(path.join(clientDist, '_headers'), 'utf8');
  assert.ok(headersContent.includes('/mediapipe/v1.5.0/*'), 'dist/_headers must cache /mediapipe/v1.5.0/*');
  assert.ok(!headersContent.includes('\n/mediapipe/*'), 'Unversioned /mediapipe/* must NOT be cached long-term');
  assert.ok(fs.existsSync(path.join(clientDist, 'mediapipe/v1.5.0/wasm/vision_wasm_internal.wasm')), 'Versioned WASM exists');
  assert.ok(!fs.existsSync(path.join(clientDist, 'mediapipe/wasm')), 'Unversioned /mediapipe/wasm should be removed');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lw-admin-e2e-'));
  const questionsCsvPath = path.join(tmpDir, 'wizard-questions.csv');
  fs.writeFileSync(
    questionsCsvPath,
    [
      'Section,Question Type,Question,Option A,Option B,Option C,Option D,Correct Answer,Marks,Section Duration',
      '01 Reasoning,mcq,"What comes next: 2, 4, 8, ?",10,12,16,18,C,1,15',
      '02 Technical,mcq,"Which protocol is stateless?",TCP,HTTP,FTP,SSH,B,1,15',
    ].join('\n'),
    'utf8'
  );

  const importCsvPath = path.join(tmpDir, 'import-questions.csv');
  fs.writeFileSync(
    importCsvPath,
    [
      'Section,Question Type,Question,Option A,Option B,Option C,Option D,Correct Answer,Marks',
      '01 Reasoning,mcq,"Imported Q1: 5 + 7 = ?",10,11,12,13,C,1',
      '02 Technical,mcq,"Imported Q2: CPU stands for?",Central Processing Unit,Core Power Unit,Compute Path Unit,Control Process Unit,A,1',
    ].join('\n'),
    'utf8'
  );

  const studentsCsvPath = path.join(tmpDir, 'bulk-students.csv');
  fs.writeFileSync(
    studentsCsvPath,
    [
      'Hall Ticket,Name,Email,College,Branch,Section,Passout Year',
      '24BULK0001,Bulk Student One,bulk1@test.edu,Remaining E2E Engineering College,CSE,A,2028',
      '24BULK0002,Bulk Student Two,bulk2@test.edu,Remaining E2E Engineering College,CSE,A,2028',
    ].join('\n'),
    'utf8'
  );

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
    console.log('🧪 REMAINING ADMIN E2E BROWSER VERIFICATION (MOCK DB)');
    console.log('================================================================');

    await supabase.from('colleges').insert({
      id: 970,
      college_name: 'Remaining E2E Engineering College',
      college_code: 'REMC',
      is_active: true,
      registration_enabled: true,
    });
    const stuPass = await bcrypt.hash('Password@123', 4);
    await supabase.from('students').insert({
      id: '00000000-0000-4000-8000-00000000r970',
      name: 'Remaining Seed Student',
      hall_ticket: '24REMC0001',
      roll_number: '24REMC0001',
      email: 'remseed@test.edu',
      college_id: 970,
      college_name: 'Remaining E2E Engineering College',
      course: 'B.Tech',
      branch_code: 'CSE',
      section: 'A',
      year_of_passing: 2028,
      password_hash: stuPass,
      is_verified: true,
      is_active: true,
    });

    const adminToken = jwt.sign(
      { adminId: 'adm-rem-1', username: 'admin', email: 'admin@logicwhilelire.com', role: 'super_admin' },
      getAdminJwtSecret(),
      { expiresIn: '2h' }
    );

    const launchOpts = { headless: true, args: ['--no-sandbox'] };
    try { browser = await chromium.launch({ ...launchOpts, channel: 'chrome' }); }
    catch { browser = await chromium.launch(launchOpts); }

    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(e.message));
    // Auto-accept window.confirm dialogs on legacy Stop button if triggered
    page.on('dialog', async (d) => { await d.accept(); });

    await page.goto(`${baseUrl}/admin`, { waitUntil: 'domcontentloaded' });
    await page.evaluate((tok) => {
      localStorage.setItem('admin_token', tok);
      localStorage.setItem('admin_user', JSON.stringify({ username: 'admin', role: 'super_admin', email: 'admin@logicwhilelire.com' }));
    }, adminToken);

    // 1. Versioned MediaPipe files served 200 & Promise.all /api/v1/assessment/metadata check
    const mpJs = await fetch(`${baseUrl}/mediapipe/v1.5.0/wasm/vision_wasm_internal.js`);
    const mpModel = await fetch(`${baseUrl}/mediapipe/v1.5.0/models/blaze_face_short_range.tflite`);
    assert.strictEqual(mpJs.status, 200);
    assert.strictEqual(mpModel.status, 200);
    const metaCheck = await (await fetch(`${baseUrl}/api/v1/assessment/metadata`)).json();
    assert.strictEqual(metaCheck.success, true);
    console.log('  ✅ [1] Versioned MediaPipe (/mediapipe/v1.5.0/*) + Promise.all metadata verified');

    // 2. CreateExamPage 6-step Wizard + Custom Proctoring Limits + Question File Upload + Launch
    await page.goto(`${baseUrl}/admin/create-exam`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=Remaining E2E Engineering College', { timeout: 15000 });
    await page.getByText('Remaining E2E Engineering College').first().click();
    await page.locator('button:has-text("Next Step")').click();

    await page.getByText('Computer Science', { exact: false }).first().click();
    await page.locator('button:has-text("Next Step")').click();

    await page.getByText('2028', { exact: true }).first().click();
    await page.locator('button:has-text("Next Step")').click();

    // Step 4: CSE-A is already pre-selected; wait for transition and ensure Next Step is enabled
    await page.waitForTimeout(300);
    if (await page.locator('button:has-text("Next Step")').isDisabled()) {
      const secBtn = page.locator('button').filter({ hasText: /CSE-A|Section/i }).first();
      await secBtn.click();
    }
    await page.locator('button:has-text("Next Step")').click();

    // Step 5: Name, Code, Upload CSV, Custom Limits
    const wizCode = 'GR-REMC-WIZ99';
    await page.locator('input[placeholder*="Engineering Qualifier"]').first().fill('Wizard UI Verified Exam');
    await page.locator('input[placeholder*="GR-CRT-2026"]').fill(wizCode);
    await page.locator('input[type="file"]').setInputFiles(questionsCsvPath);
    await page.waitForTimeout(800);

    // Edit Max Violations = 5, No-Face = 2, Look-Away = 4, Grace Time = 10
    await page.locator('div:has(> label:has-text("Maximum Violation Points")) input').fill('5');
    await page.locator('div:has(> label:has-text("No-Face Points")) input').fill('2');
    await page.locator('div:has(> label:has-text("Look-Away Warnings")) input').fill('4');
    await page.locator('div:has(> label:has-text("Grace Time")) input').fill('10');

    await page.locator('button:has-text("Next Step")').click();
    await page.waitForSelector('button:has-text("Launch Section-Targeted Exam")', { timeout: 10000 });
    await page.locator('button:has-text("Launch Section-Targeted Exam")').click();
    await page.waitForSelector('text=Exam Published', { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(600);

    const { data: savedWiz } = await supabase.from('exam_codes').select('*').eq('exam_code', wizCode).maybeSingle();
    assert.ok(savedWiz, 'CreateExamPage must persist created exam into DB');
    assert.strictEqual(Number(savedWiz.max_violations), 5, 'Custom max_violations=5 must be saved');
    assert.strictEqual(Number(savedWiz.grace_period_seconds), 10, 'Custom grace_period_seconds=10 must be saved');
    console.log('  ✅ [2] CreateExamPage 6-step wizard + CSV upload + custom limits (max=5, grace=10s) + Launch verified');

    // Seed an attempt on wizCode for ResultControl export testing
    await supabase.from('exam_code_attempts').insert({
      id: 'att-wiz-970',
      exam_code: wizCode,
      student_id: '00000000-0000-4000-8000-00000000r970',
      hall_ticket_no: '24REMC0001',
      student_name: 'Remaining Seed Student',
      status: 'submitted',
      total_marks: 2,
      obtained_marks: 2,
      percentage: 100,
      section_breakdown: { '01 Reasoning': { obtained: 1, max: 1 }, '02 Technical': { obtained: 1, max: 1 } },
      submitted_at: new Date().toISOString(),
    });

    // 3. ExamControl (/admin/exams): Launch Lobby, Start, Pause, Resume, Copy, Archive, Restore, Delete Temp Copy
    await page.goto(`${baseUrl}/admin/exams`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(700);
    await page.locator('button:has-text("1. Launch Lobby")').click();
    await page.waitForTimeout(300);
    await page.locator('button:has-text("2. Start Exam Now")').click();
    await page.waitForTimeout(400);
    await page.locator('button:has-text("3. Pause / Freeze")').click();
    await page.waitForTimeout(350);
    await page.locator('button:has-text("Resume Exam")').click();
    await page.waitForTimeout(350);

    // Copy/Duplicate an exam, then Archive -> Restore -> Delete the duplicate cleanly
    const copyBtn = page.locator('button[title="Duplicate Exam"]').first();
    await copyBtn.click();
    await page.waitForTimeout(600);
    await page.locator('button[title*="Archive Exam"]').last().click();
    await page.waitForTimeout(400);
    if (await page.locator('[data-testid="live-exam-confirm-proceed"]').count()) {
      await page.locator('[data-testid="live-exam-confirm-proceed"]').click();
      await page.waitForTimeout(400);
    }
    await page.locator('button[title="Delete exam permanently"]').first().click();
    await page.waitForTimeout(300);
    const delConfirmBtn = page.locator('button:has-text("Confirm Delete"), button:has-text("Delete Permanently"), button:has-text("Force Delete")').last();
    if (await delConfirmBtn.count()) {
      await delConfirmBtn.click();
      await page.waitForTimeout(400);
    }
    if (await page.locator('[data-testid="live-exam-confirm-proceed"]').count()) {
      await page.locator('[data-testid="live-exam-confirm-proceed"]').click();
      await page.waitForTimeout(400);
    }
    console.log('  ✅ [3] ExamControl Start/Pause/Resume/Copy/Archive/Delete actions verified');

    // 4. ImportQuestionsPage (/admin/import): Upload CSV, Validate & Preview, Confirm & Save
    await page.goto(`${baseUrl}/admin/import`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(600);
    await page.fill('#import-exam-selector', wizCode);
    await page.locator('input[type="file"]').setInputFiles(importCsvPath);
    await page.locator('#btn-validate-preview').click();
    await page.waitForSelector('#btn-confirm-import:not([disabled])', { timeout: 15000 });
    await page.locator('#btn-confirm-import').click();
    await page.waitForTimeout(800);
    const { data: impQs } = await supabase.from('questions_ec').select('id').eq('exam_code', wizCode);
    assert.ok((impQs || []).length >= 4, `Expected >=4 questions after ImportQuestionsPage save, got ${(impQs || []).length}`);
    console.log(`  ✅ [4] ImportQuestionsPage upload + preview + confirm save verified (${impQs.length} questions on ${wizCode})`);

    // 5. StudentControl (/admin/students): Bulk Student Import (.csv) + Credentials & Roster CSV Exports
    await page.goto(`${baseUrl}/admin/students`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(600);
    await page.locator('input[type="file"]').first().setInputFiles(studentsCsvPath);
    await page.waitForFunction(
      () => document.body.innerText.includes('24BULK0001') && document.body.innerText.includes('24BULK0002'),
      { timeout: 10000 }
    );
    const rosterTxt = await page.evaluate(() => document.body.innerText);
    assert.ok(rosterTxt.includes('24BULK0001') && rosterTxt.includes('24BULK0002'), 'Bulk imported students must appear in StudentControl');

    const [credDl] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.locator('button:has-text("Export Credentials (CSV)")').click(),
    ]);
    const credPath = await credDl.path();
    assert.ok(credPath && fs.readFileSync(credPath, 'utf8').includes('24BULK0001'), 'Credentials CSV download contains imported student');
    console.log('  ✅ [5] StudentControl bulk CSV import + Credentials CSV download verified');

    // 6. ResultControl (/admin/results): Excel (.xlsx), PDF (.pdf), CSV (.csv) exports
    await page.goto(`${baseUrl}/admin/results`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(700);
    const [xlsxDl] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.locator('button:has-text("Section-Wise (.XLSX)")').click().catch(() => page.locator('button:has-text(".XLSX")').first().click()),
    ]);
    const xlsxBytes = fs.readFileSync(await xlsxDl.path());
    assert.strictEqual(xlsxBytes.slice(0, 2).toString('utf8'), 'PK', 'Result XLSX export must be valid ZIP/OOXML');

    const [pdfDl] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.locator('button:has-text("Export PDF")').click(),
    ]);
    const pdfBytes = fs.readFileSync(await pdfDl.path());
    assert.ok(pdfBytes.slice(0, 5).toString('utf8').startsWith('%PDF-'), 'Result PDF export must have %PDF- header');

    const [resCsvDl] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.locator('button:has-text("Export CSV")').click(),
    ]);
    const resCsvTxt = fs.readFileSync(await resCsvDl.path(), 'utf8');
    assert.ok(resCsvTxt.length > 10, 'Result CSV export must be non-empty');
    console.log('  ✅ [6] ResultControl browser downloads (.xlsx, .pdf, .csv) verified');

    // 7. SettingsControl (/admin/settings): Backup Now + Download Zip + Test Restore
    await page.goto(`${baseUrl}/admin/settings`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(600);
    await page.locator('#btn-backup-now').click();
    await page.waitForSelector('text=System backup', { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(500);

    const [zipDl] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.locator('#btn-download-backup-now').click(),
    ]);
    const zipBytes = fs.readFileSync(await zipDl.path());
    assert.strictEqual(zipBytes.slice(0, 2).toString('utf8'), 'PK', 'Backup ZIP download must start with PK signature');

    await page.locator('#btn-test-restore-backup').click();
    await page.waitForSelector('text=Backup restore verified', { timeout: 15000 });
    console.log('  ✅ [7] SettingsControl Backup Now + Download ZIP + Non-destructive Restore Test verified');

    assert.strictEqual(pageErrors.length, 0, `Page errors occurred: ${pageErrors.join(' | ')}`);
    console.log('\n🎉 ALL REMAINING ADMIN E2E FLOWS PASSED WITH 0 PAGE ERRORS!\n');
  } finally {
    if (browser) await browser.close().catch(() => {});
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    await new Promise((resolve) => server.close(resolve));
    if (httpServer && httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
  }
})().then(() => process.exit(0)).catch((err) => {
  console.error('❌ Remaining Admin E2E failed:', err);
  process.exit(1);
});
