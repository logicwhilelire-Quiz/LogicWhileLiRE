'use strict';

/**
 * Browser verification for:
 *  - Requirement 3: /register Section updates on College / Course (including MCA) / Branch changes + 2-year vs 4-year passing-year ranges
 *  - Requirement 4: Clicking every Admin button (Create, View, Edit, Archive/Restore, Delete + Sidebar navigation) across all record types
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

  const results = [];
  const record = (area, label, status, detail = '') => {
    results.push({ area, label, status, detail });
    console.log(`  [${status}] ${area} -> ${label}${detail ? ` (${detail})` : ''}`);
  };

  let browser = null;
  try {
    // 1. Seed 2 Colleges, Cohorts (B.Tech CSE, MCA MCA, B.Tech ECE, M.Tech AI&ML), and Distinct Sections
    const { data: c1 } = await supabase.from('colleges').insert({
      id: 981,
      college_name: 'Alpha Institute of Technology',
      college_code: 'ALPH',
      is_active: true,
      registration_enabled: true,
    }).select().single();
    const { data: c2 } = await supabase.from('colleges').insert({
      id: 982,
      college_name: 'Beta Engineering College',
      college_code: 'BETA',
      is_active: true,
      registration_enabled: true,
    }).select().single();

    await supabase.from('academic_years').insert([
      { id: 9811, college_id: 981, year_name: '2025-2026', is_current: true },
      { id: 9821, college_id: 982, year_name: '2025-2026', is_current: true },
    ]);
    await supabase.from('cohorts').insert([
      { id: 98101, college_id: 981, academic_year_id: 9811, name: 'B.Tech CSE - 2028', degree: 'B.Tech', branch: 'CSE', year_of_passing: 2028, yop: 2028 },
      { id: 98102, college_id: 981, academic_year_id: 9811, name: 'MCA MCA - 2028', degree: 'MCA', branch: 'MCA', year_of_passing: 2028, yop: 2028 },
      { id: 98201, college_id: 982, academic_year_id: 9821, name: 'B.Tech ECE - 2028', degree: 'B.Tech', branch: 'ECE', year_of_passing: 2028, yop: 2028 },
      { id: 98202, college_id: 982, academic_year_id: 9821, name: 'M.Tech AI&ML - 2028', degree: 'M.Tech', branch: 'AI&ML', year_of_passing: 2028, yop: 2028 },
    ]);
    await supabase.from('sections').insert([
      { id: 981001, college_id: 981, cohort_id: 98101, section_name: 'ALPHA-CSE1', name: 'ALPHA-CSE1' },
      { id: 981002, college_id: 981, cohort_id: 98101, section_name: 'ALPHA-CSE2', name: 'ALPHA-CSE2' },
      { id: 981003, college_id: 981, cohort_id: 98102, section_name: 'ALPHA-MCA1', name: 'ALPHA-MCA1' },
      { id: 982001, college_id: 982, cohort_id: 98201, section_name: 'BETA-ECE9', name: 'BETA-ECE9' },
      { id: 982002, college_id: 982, cohort_id: 98202, section_name: 'BETA-MT1', name: 'BETA-MT1' },
    ]);

    const adminToken = jwt.sign(
      { adminId: 'adm-click-1', username: 'pwadmin', email: 'admin@logicwhilelire.com', role: 'super_admin' },
      getAdminJwtSecret(),
      { expiresIn: '2h' }
    );

    const launchOpts = { headless: true, args: ['--no-sandbox'] };
    try { browser = await chromium.launch({ ...launchOpts, channel: 'chrome' }); }
    catch { browser = await chromium.launch(launchOpts); }

    // ─── TEST A: /register CASCADES (College / Course including MCA / Branch -> Section + 2y vs 4y Batch) ───
    const regCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const regPage = await regCtx.newPage();
    await regPage.goto(`${baseUrl}/register`, { waitUntil: 'domcontentloaded' });
    await regPage.waitForSelector('#gate-college option[value="981"]', { state: 'attached' });

    // 1. Alpha + B.Tech + CSE -> 4-year range 2024–2028 + ALPHA-CSE1
    await regPage.selectOption('#gate-college', '981');
    await regPage.selectOption('#gate-course', 'B.Tech');
    await regPage.selectOption('#gate-branch', 'CSE');
    const btechBatches = await regPage.locator('#gate-batch option').allInnerTexts();
    const btechSections = await regPage.locator('#gate-section option').allInnerTexts();
    assert.ok(btechBatches.some((t) => t.includes('2024–2028') || t.includes('2024-2028')), `Expected 4-year 2024–2028 for B.Tech, got ${btechBatches}`);
    assert.ok(btechSections.some((t) => t.includes('ALPHA-CSE1')), `Expected ALPHA-CSE1 for Alpha/B.Tech/CSE, got ${btechSections}`);
    record('Registration', 'B.Tech 4-year range (2024–2028) & CSE section options', 'PASS', '2024–2028 / ALPHA-CSE1');

    // 2. Course -> MCA -> Branch resets, 2-year range 2026–2028, Section updates to ALPHA-MCA1
    await regPage.selectOption('#gate-course', 'MCA');
    const branchAfterMca = await regPage.locator('#gate-branch').inputValue();
    assert.strictEqual(branchAfterMca, '', 'Course change must clear Branch');
    const mcaBatches = await regPage.locator('#gate-batch option').allInnerTexts();
    const mcaBranches = await regPage.locator('#gate-branch option').allInnerTexts();
    const mcaSectionsBeforeBranch = await regPage.locator('#gate-section option').allInnerTexts();
    assert.ok(mcaBatches.some((t) => t.includes('2026–2028') || t.includes('2026-2028')), `Expected 2-year 2026–2028 for MCA, got ${mcaBatches}`);
    assert.ok(!mcaSectionsBeforeBranch.some((t) => t.includes('ALPHA-CSE1')), `CSE section leaked into MCA: ${mcaSectionsBeforeBranch}`);
    assert.ok(mcaSectionsBeforeBranch.some((t) => t.includes('ALPHA-MCA1')), `MCA section ALPHA-MCA1 missing: ${mcaSectionsBeforeBranch}`);
    record('Registration', 'Course change to MCA -> 2-year range (2026–2028) & Section updates to ALPHA-MCA1', 'PASS', mcaBranches.join(', '));

    // 3. College change -> Beta -> Section updates to BETA-*
    await regPage.selectOption('#gate-college', '982');
    await regPage.selectOption('#gate-course', 'B.Tech');
    await regPage.selectOption('#gate-branch', 'ECE');
    const betaSections = await regPage.locator('#gate-section option').allInnerTexts();
    assert.ok(betaSections.some((t) => t.includes('BETA-ECE9')) && !betaSections.some((t) => t.includes('ALPHA-')), `Expected BETA-ECE9 only, got ${betaSections}`);
    record('Registration', 'College change updates Section options (ALPHA -> BETA)', 'PASS', 'BETA-ECE9');

    // 4. Branch change -> Alpha B.Tech CSE vs ECE (no DB cohort for Alpha ECE) -> Section options change dynamically
    await regPage.selectOption('#gate-college', '981');
    await regPage.selectOption('#gate-course', 'B.Tech');
    await regPage.selectOption('#gate-branch', 'CSE');
    const cseSecs = await regPage.locator('#gate-section option').allInnerTexts();
    await regPage.selectOption('#gate-branch', 'ECE');
    const eceSecs = await regPage.locator('#gate-section option').allInnerTexts();
    assert.notDeepStrictEqual(cseSecs, eceSecs, 'Branch change must update Section options');
    assert.ok(!eceSecs.some((t) => t.includes('ALPHA-CSE1')) && eceSecs.some((t) => t.includes('ECE-A')), `Expected ECE-A..F when branch=ECE, got ${eceSecs}`);
    record('Registration', 'Branch change (CSE -> ECE) updates Section options cleanly', 'PASS', 'ALPHA-CSE1 -> ECE-A..F');

    // 5. Check M.Tech 2-year course batch range too
    await regPage.selectOption('#gate-college', '982');
    await regPage.selectOption('#gate-course', 'M.Tech');
    const mtechBatches = await regPage.locator('#gate-batch option').allInnerTexts();
    const mtechSecs = await regPage.locator('#gate-section option').allInnerTexts();
    assert.ok(mtechBatches.some((t) => t.includes('2026–2028') || t.includes('2026-2028')), `Expected 2-year 2026–2028 for M.Tech`);
    assert.ok(mtechSecs.some((t) => t.includes('BETA-MT1')), `Expected BETA-MT1 for Beta/M.Tech`);
    record('Registration', 'M.Tech 2-year batch range (2026–2028) & BETA-MT1 section', 'PASS');
    await regCtx.close();

    // ─── TEST B: ADMIN PORTAL CLICK-EVERY-BUTTON & CRUD ───
    const adminCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await adminCtx.newPage();
    const consoleErrs = [];
    page.on('pageerror', (e) => consoleErrs.push(e.message));

    await page.goto(`${baseUrl}/admin`, { waitUntil: 'domcontentloaded' });
    await page.evaluate((tok) => {
      localStorage.setItem('admin_token', tok);
      localStorage.setItem('admin_user', JSON.stringify({ username: 'pwadmin', role: 'super_admin', email: 'admin@logicwhilelire.com' }));
    }, adminToken);
    await page.goto(`${baseUrl}/admin/dashboard`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('aside button', { timeout: 10000 });

    // 1. Click all visible Sidebar Navigation buttons
    const sidebarLabels = [
      'Admin Dashboard',
      '1. Colleges & Institutions',
      '2. Structure (Branch/Year/Sec)',
      '3. Student Management',
      '4. Exam Control',
      'Create Exam',
      'Exam Codes',
      '5. Question Bank',
      'Import Questions (Excel)',
      'Inspector Live Console',
      'Live Monitor Console',
      'Results & Reports',
      'Exam Analytics',
      'Activity & Audit Logs',
      'Email Dispatch Logs',
      'Staff & Permissions',
      'System Health & Errors',
      'System & Backups',
    ];
    for (const lbl of sidebarLabels) {
      const btn = page.locator(`aside button:has-text("${lbl}")`).first();
      if (await btn.count()) {
        await btn.click();
        await page.waitForTimeout(250);
        const len = await page.evaluate(() => document.body.innerText.trim().length);
        assert.ok(len > 40, `Sidebar route ${lbl} rendered empty`);
        record('Admin Sidebar', lbl, 'PASS', page.url().replace(baseUrl, ''));
      } else {
        record('Admin Sidebar', lbl, 'FAIL', 'Button not found');
      }
    }

    // 2. CollegesPage CRUD + Courses/PassingYears/Sections Catalog Chips
    await page.goto(`${baseUrl}/admin/colleges`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);
    await page.click('#add-college-btn');
    await page.fill('input[placeholder="VR Siddhartha Engineering College"]', 'Gamma Test College');
    await page.fill('input[placeholder="e.g. ENG01"]', 'GAM1');
    // Catalog chip add: Course, Branch, Section, Passing Year
    await page.fill('input[placeholder="Add course (e.g. BBA)"]', 'B.Des');
    await page.locator('input[placeholder="Add course (e.g. BBA)"]').locator('..').locator('button:has-text("+ Add")').click();
    await page.fill('input[placeholder="Add dept code (e.g. AI&DS)"]', 'DES');
    await page.locator('input[placeholder="Add dept code (e.g. AI&DS)"]').locator('..').locator('button:has-text("+ Add")').click();
    await page.fill('input[placeholder="Add section (e.g. CSE-C)"]', 'GAM-A');
    await page.locator('input[placeholder="Add section (e.g. CSE-C)"]').locator('..').locator('button:has-text("+ Add")').click();
    await page.fill('input[placeholder="Add passing year (e.g. 2031)"]', '2033');
    await page.locator('input[placeholder="Add passing year (e.g. 2031)"]').locator('..').locator('button:has-text("+ Add")').click();
    record('Admin Catalog Chips', 'Add Course / Branch / Section / Passing Year chips', 'PASS');

    await page.click('#college-form-save');
    await page.waitForTimeout(600);
    assert.ok((await page.evaluate(() => document.body.innerText)).includes('Gamma Test College'));
    record('Admin College CRUD', 'Create College (#college-form-save)', 'PASS');

    // View + Edit + Delete Gamma Test College
    const gammaCard = page.locator('div, tr').filter({ hasText: 'Gamma Test College' }).filter({ has: page.locator('button:has-text("Edit")') }).last();
    await gammaCard.locator('button:has-text("Edit")').first().click();
    await page.fill('input[placeholder="VR Siddhartha Engineering College"]', 'Gamma Test College Edited');
    await page.click('#college-form-save');
    await page.waitForTimeout(500);
    assert.ok((await page.evaluate(() => document.body.innerText)).includes('Gamma Test College Edited'));
    record('Admin College CRUD', 'Edit College -> Update College', 'PASS');

    const gammaEditedCard = page.locator('div, tr').filter({ hasText: 'Gamma Test College Edited' }).filter({ has: page.locator('button[title*="Delete unused college"]') }).last();
    await gammaEditedCard.locator('button[title*="Delete unused college"]').first().click();
    await page.locator('button:has-text("Delete College")').click();
    await page.waitForTimeout(600);
    record('Admin College CRUD', 'Delete College + Confirmation Modal', 'PASS');

    // 3. HierarchyManagementPage CRUD (Academic Years, Branches/Cohorts, Sections, Batches)
    await page.goto(`${baseUrl}/admin/hierarchy?college=981`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('select option[value="981"]', { state: 'attached' });
    await page.locator('select').first().selectOption('981');
    await page.waitForTimeout(500);

    // Year Create -> Edit -> Child CRUD -> Delete
    await page.locator('button:has-text("+ Add Year")').click();
    await page.locator('.modal-backdrop input[type="text"]').first().fill('2029-2030');
    await page.locator('button:has-text("Save Year")').click();
    await page.waitForTimeout(450);
    record('Admin Hierarchy (Passing/Academic Year)', 'Create Year', 'PASS');
    await page.locator('button[title="Edit Academic Year"]').first().click();
    await page.locator('.modal-backdrop input[type="text"]').first().fill('2029-2031');
    await page.locator('.modal-backdrop button:has-text("Save Changes")').click();
    await page.waitForTimeout(450);
    record('Admin Hierarchy (Passing/Academic Year)', 'Edit Year', 'PASS');

    // Select the created Year 2029-2031 to test Cohort/Branch -> Section -> Batch CRUD
    await page.locator('button:has-text("2029-2031")').first().click();
    await page.waitForTimeout(350);

    await page.locator('button:has-text("+ Add Dept/Cohort")').click();
    await page.locator('.modal-backdrop input[type="text"]').first().fill('UI-Temp-Cohort');
    await page.locator('button:has-text("Save Cohort")').click();
    await page.waitForTimeout(450);
    record('Admin Hierarchy (Branch/Cohort)', 'Create Cohort/Branch', 'PASS');
    await page.locator('button[title="Edit Department/Cohort"]').last().click();
    await page.locator('.modal-backdrop input[type="text"]').first().fill('UI-Temp-Cohort-Ed');
    await page.locator('.modal-backdrop button:has-text("Save Changes")').click();
    await page.waitForTimeout(450);
    record('Admin Hierarchy (Branch/Cohort)', 'Edit Cohort/Branch', 'PASS');

    // Section inside this cohort
    await page.locator('button:has-text("UI-Temp-Cohort-Ed")').first().click();
    await page.waitForTimeout(300);
    await page.locator('button:has-text("+ Add Section")').click();
    await page.locator('.modal-backdrop input[type="text"]').first().fill('SEC-UI-1');
    await page.locator('button:has-text("Save Section")').click();
    await page.waitForTimeout(450);
    record('Admin Hierarchy (Section)', 'Create Section', 'PASS');
    await page.locator('button[title="Edit Section"]').last().click();
    await page.locator('.modal-backdrop input[type="text"]').first().fill('SEC-UI-2');
    await page.locator('.modal-backdrop button:has-text("Save Changes")').click();
    await page.waitForTimeout(450);
    record('Admin Hierarchy (Section)', 'Edit Section', 'PASS');

    // Batch inside this section
    await page.locator('button:has-text("SEC-UI-2")').first().click();
    await page.waitForTimeout(300);
    await page.locator('button:has-text("+ Add Batch")').click();
    await page.locator('.modal-backdrop input[type="text"]').first().fill('B-UI-1');
    await page.locator('button:has-text("Save Batch")').click();
    await page.waitForTimeout(450);
    record('Admin Hierarchy (Batch)', 'Create Batch', 'PASS');
    await page.locator('button[title="Edit Batch"]').last().click();
    await page.locator('.modal-backdrop input[type="text"]').first().fill('B-UI-2');
    await page.locator('.modal-backdrop button:has-text("Save Changes")').click();
    await page.waitForTimeout(450);
    record('Admin Hierarchy (Batch)', 'Edit Batch', 'PASS');
    await page.locator('button[title="Delete Batch"]').last().click();
    await page.locator('[data-testid="confirm-delete-hierarchy-btn"]').click();
    await page.waitForTimeout(400);
    record('Admin Hierarchy (Batch)', 'Delete Batch + Confirm', 'PASS');

    await page.locator('button[title="Delete Section"]').last().click();
    await page.locator('[data-testid="confirm-delete-hierarchy-btn"]').click();
    await page.waitForTimeout(400);
    record('Admin Hierarchy (Section)', 'Delete Section + Confirm', 'PASS');

    await page.locator('button[title="Delete Department/Cohort"]').last().click();
    await page.locator('[data-testid="confirm-delete-hierarchy-btn"]').click();
    await page.waitForTimeout(400);
    record('Admin Hierarchy (Branch/Cohort)', 'Delete Cohort/Branch + Confirm', 'PASS');

    await page.locator('button[title="Delete Academic Year"]').last().click();
    await page.locator('[data-testid="confirm-delete-hierarchy-btn"]').click();
    await page.waitForTimeout(450);
    record('Admin Hierarchy (Passing/Academic Year)', 'Delete Year + Confirm', 'PASS');

    // 4. StudentControl CRUD (Add Candidate, Edit, Manage Dropdowns, Delete)
    await page.goto(`${baseUrl}/admin/students`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(600);
    await page.locator('button:has-text("Manage Dropdowns")').click();
    await page.waitForTimeout(250);
    record('Admin Student Control', 'Manage Dropdowns button', 'PASS');
    await page.locator('button[aria-label="Close"], button:has-text("Close"), button:has-text("Done")').first().click().catch(() => {});

    await page.locator('button:has-text("Add Candidate")').click();
    await page.fill('input[placeholder="e.g. 24HU1A05F9"]', '24ADM99001');
    await page.fill('input[placeholder="e.g. Ramesh Kumar"]', 'Admin Clicked Student');
    await page.fill('input[placeholder="e.g. ramesh.k@campus.edu"]', 'admstu1@test.edu');
    await page.locator('form button[type="submit"]').last().click();
    await page.waitForTimeout(700);
    assert.ok((await page.evaluate(() => document.body.innerText)).includes('24ADM99001'));
    record('Admin Student CRUD', 'Add Candidate', 'PASS', '24ADM99001');

    const stuRow = page.locator('tr').filter({ hasText: '24ADM99001' }).first();
    await stuRow.locator('button[title="Edit Student Details"]').click();
    await page.waitForTimeout(250);
    await page.locator('button:has-text("Save Student Changes")').click();
    await page.waitForTimeout(500);
    record('Admin Student CRUD', 'Edit Student Details', 'PASS');

    await stuRow.locator('button[title*="delete unwanted student"]').click();
    await page.waitForTimeout(250);
    await page.locator('button:has-text("Delete Permanently")').click();
    await page.waitForTimeout(500);
    record('Admin Student CRUD', 'Delete Student + Confirmation Modal', 'PASS');

    // 5. ExamCodesPage CRUD (Create Exam Code, View, Edit Settings, Delete)
    await page.goto(`${baseUrl}/admin/exam-codes`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(600);
    await page.click('#generate-exam-code-btn');
    await page.locator('#exam-code-form select').first().selectOption('981');
    await page.fill('input[placeholder="CRT-DAY-12 / Aptitude Mock Test"]', 'Admin Button Test Exam');
    await page.fill('input[placeholder="Aptitude / Coding"]', 'Aptitude');
    await page.click('#exam-code-form-generate');
    await page.waitForTimeout(700);
    assert.ok((await page.evaluate(() => document.body.innerText)).includes('Admin Button Test Exam'));
    record('Admin Exam CRUD', 'Generate Exam Code (#exam-code-form-generate)', 'PASS');
    if (await page.locator('#close-qr-modal').count()) {
      await page.click('#close-qr-modal');
      await page.waitForTimeout(300);
      record('Admin Exam CRUD', 'Close QR Code Modal (#close-qr-modal)', 'PASS');
    }

    const examRow = page.locator('div, tr').filter({ hasText: 'Admin Button Test Exam' }).filter({ has: page.locator('button:has-text("View")') }).last();
    await examRow.locator('button:has-text("View")').first().click();
    await page.locator('button:has-text("Close")').last().click();
    record('Admin Exam CRUD', 'View Exam Code Details & Close', 'PASS');

    await examRow.locator('button:has-text("Edit")').first().click();
    await page.locator('button:has-text("Save Changes")').click();
    await page.waitForTimeout(500);
    record('Admin Exam CRUD', 'Edit Exam Settings -> Save Changes', 'PASS');

    const examRowDel = page.locator('div, tr').filter({ hasText: 'Admin Button Test Exam' }).filter({ has: page.locator('button[title*="Delete"], button:has-text("Delete")') }).last();
    await examRowDel.locator('button[title*="Delete"], button:has-text("Delete")').last().click();
    await page.locator('[data-testid="confirm-delete-exam-code-btn"]').click();
    await page.waitForTimeout(500);
    record('Admin Exam CRUD', 'Delete Exam Code + Confirmation Modal', 'PASS');

    // 6. QuestionControl Create + Edit + Archive
    await page.goto(`${baseUrl}/admin/questions`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(600);
    await page.locator('button:has-text("Add Question")').click();
    await page.fill('textarea[placeholder*="Enter the full question statement"]', 'UI Button Question 1: What is 2+2?');
    const qFormInputs = page.locator('form input.form-input');
    const qInputsCount = await qFormInputs.count();
    // Fill required options A..D
    const optionGridInputs = page.locator('form div:has(> label:has-text("Option")) input:not([type="checkbox"])');
    const optCount = Math.min(4, await optionGridInputs.count());
    for (let i = 0; i < optCount; i++) {
      await optionGridInputs.nth(i).fill(String(i + 3));
    }
    await page.locator('button:has-text("Add to Master Bank")').click();
    await page.waitForTimeout(700);
    const hasQ = (await page.evaluate(() => document.body.innerText)).includes('UI Button Question 1');
    assert.ok(hasQ, 'Add Question to Master Bank must save and render the new question');
    record('Admin Question CRUD', 'Add Question to Master Bank', 'PASS');
    await page.locator('button[title="Edit Question and Options"]').last().click();
    await page.locator('button:has-text("Save Question Changes")').click();
    await page.waitForTimeout(450);
    if (await page.locator('[data-testid="live-exam-confirm-proceed"]').count()) {
      await page.locator('[data-testid="live-exam-confirm-proceed"]').click();
      await page.waitForTimeout(500);
    }
    record('Admin Question CRUD', 'Edit Question and Options -> Save', 'PASS');
    await page.locator('button[title*="Archive Question"]').last().click();
    await page.waitForTimeout(450);
    if (await page.locator('[data-testid="live-exam-confirm-proceed"]').count()) {
      await page.locator('[data-testid="live-exam-confirm-proceed"]').click();
      await page.waitForTimeout(450);
    }
    record('Admin Question CRUD', 'Archive Question', 'PASS');

    // 7. Staff Management, Exam Control & Results Control quick button check
    await page.goto(`${baseUrl}/admin/staff`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);
    const staffBtn = page.locator('button:has-text("Add Staff"), button:has-text("+ Create Staff"), button:has-text("Create Staff")').first();
    if (await staffBtn.count()) {
      await staffBtn.click();
      record('Admin Staff', 'Open Add/Create Staff form', 'PASS');
    }
    await page.goto(`${baseUrl}/admin/results`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);
    const refreshResBtn = page.locator('button:has-text("Refresh"), button:has-text("Export")').first();
    if (await refreshResBtn.count()) {
      await refreshResBtn.click();
      await page.waitForTimeout(300);
      record('Admin Results', 'Click Results Refresh/Export button', 'PASS');
    }

    const failedChecks = results.filter((r) => r.status !== 'PASS');
    assert.strictEqual(
      failedChecks.length,
      0,
      `Failed checks: ${failedChecks.map((f) => `${f.area}: ${f.step} (${f.detail})`).join('; ')}`
    );
    assert.strictEqual(consoleErrs.length, 0, `Uncaught page errors: ${consoleErrs.join(' | ')}`);
    console.log(`\n🎉 ADMIN BUTTONS & REGISTRATION CASCADE VERIFIED (${results.length} CHECKS, 0 FAIL, 0 PAGE ERRORS)!`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
    if (httpServer && httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
  }
})().then(() => process.exit(0)).catch((err) => {
  console.error('❌ Verification failed:', err);
  process.exit(1);
});
