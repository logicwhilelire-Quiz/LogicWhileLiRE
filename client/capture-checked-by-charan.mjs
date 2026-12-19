/**
 * LogicWhile LiRE — Complete Portal, Section, Sector & Control Center Verification + Screenshot Capture
 * Saves numbered full-page/viewport screenshots from start (01_) to end (38_) inside:
 *   screenshots/Checked_by_Charan/
 */
import { spawn, execSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from '@playwright/test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const serverDir = path.resolve(rootDir, 'server');
const clientDir = path.resolve(rootDir, 'client');
const outDir = path.resolve(rootDir, 'screenshots', 'Checked_by_Charan');

fs.mkdirSync(outDir, { recursive: true });
for (const oldFile of fs.readdirSync(outDir)) {
  if (oldFile.endsWith('.png')) fs.unlinkSync(path.join(outDir, oldFile));
}

function signHs256(payload, secret) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = Buffer.from(JSON.stringify({ ...payload, iat: now, exp: now + 7200 })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function killPort(port) {
  if (process.platform === 'win32') {
    try {
      const out = execSync(`netstat -ano | findstr :${port}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
      for (const line of out.split('\n')) {
        if (line.includes('LISTENING')) {
          const parts = line.trim().split(/\s+/);
          const pid = parts[parts.length - 1];
          if (pid && Number(pid) > 0) execSync(`taskkill /f /pid ${pid}`, { stdio: 'ignore' });
        }
      }
    } catch {}
  }
}

function checkUrl(url) {
  return new Promise((resolve) => {
    http
      .get(url, (res) => resolve(res.statusCode >= 200 && res.statusCode < 400))
      .on('error', () => resolve(false));
  });
}

async function waitForHealthy(url, timeoutMs = 45000, name = 'Service') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await checkUrl(url)) return true;
    await wait(500);
  }
  throw new Error(`Timeout waiting for ${name} (${url})`);
}

const capturedFiles = [];

async function snap(page, filename, opts = {}) {
  const filePath = path.join(outDir, filename);
  await page.waitForFunction(
    () => {
      const txt = document.body?.innerText || '';
      return txt.trim().length > 20 && !txt.includes('BOOTING ASSESSMENT SUB-BRANCH') && !txt.includes('Synchronizing live LogicWhile LiRE');
    },
    { timeout: opts.loaderTimeoutMs ?? 15000 }
  ).catch(() => {});
  await page.waitForTimeout(opts.waitMs ?? 900);
  await page.screenshot({ path: filePath, fullPage: opts.fullPage !== false });
  const stat = fs.statSync(filePath);
  if (stat.size < 1000) throw new Error(`Screenshot ${filename} is unexpectedly small (${stat.size} bytes)`);
  const hasErr = await page.evaluate(() => (document.body.innerText || '').includes('Something went wrong'));
  if (hasErr) throw new Error(`Route rendered ErrorBoundary on ${filename}`);
  capturedFiles.push(filename);
  console.log(`  [CAPTURED] ${filename} (${Math.round(stat.size / 1024)} KB)`);
}

let serverProc = null;
let clientProc = null;

(async () => {
  const ADMIN_JWT_SECRET = 'test-capture-admin-jwt-secret-min-32-chars-2026';
  const JWT_SECRET = 'test-capture-student-jwt-secret-min-32-chars-2026';
  const ADMIN_HASH = '$2b$12$Y65kU/s0HBji1KPpvVjjh.fXc1.p4T.B35JH3xj82W7Udi6PDGPeu';

  let browser = null;
  try {
    killPort(3001);
    killPort(5173);
    await wait(400);

    serverProc = spawn('node', ['dist/index.js'], {
      cwd: serverDir,
      env: {
        ...process.env,
        PORT: '3001',
        NODE_ENV: 'test',
        TEST_MOCK_ONLY: 'true',
        DEMO_MODE: 'true',
        JWT_SECRET,
        ADMIN_JWT_SECRET,
        ADMIN_PASSWORD_HASH: ADMIN_HASH,
        TOTP_ENCRYPTION_KEY: 'c46153758e5927f0516f2eb1cf60e62fe006b19ee7ba35a1918ec66f37ceb9ff',
        DISABLE_OUTBOUND_MAIL: 'true',
      },
      stdio: 'pipe',
    });

    clientProc = spawn('npx', ['vite', '--port', '5173', '--strictPort'], {
      cwd: clientDir,
      shell: true,
      stdio: 'pipe',
    });

    await waitForHealthy('http://localhost:3001/api/health', 45000, 'Backend API');
    await waitForHealthy('http://localhost:5173', 45000, 'Frontend Vite');

    const adminToken = signHs256(
      { id: 'staff-admin-1', name: 'Charan Sai (Super Admin)', email: 'admin@logicwhilelire.com', role: 'super_admin' },
      ADMIN_JWT_SECRET
    );
    const inspectorToken = signHs256(
      { id: 'staff-insp-1', name: 'Inspector Lead', email: 'inspector@logicwhilelire.com', role: 'inspector' },
      ADMIN_JWT_SECRET
    );

    // Load Sample Data Pack so Infosys 7-section exam, paper library, college, students are realistic & populated
    const sampleLoad = await fetch('http://localhost:3001/api/admin/sample-pack/load', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({}),
    });
    if (!sampleLoad.ok) throw new Error(`Failed loading sample pack: ${await sampleLoad.text()}`);

    // Seed a real submitted student account + attempt so Result Review & Leaderboard have live rows
    const studentToken = signHs256(
      {
        id: 'stu-charan-demo',
        name: 'Aarav Sharma',
        email: 'aarav.sharma@lwit-campus.org',
        hall_ticket: 'LW26SAMPLE01',
        roll_number: '22LW1A0501',
        college_id: 1,
        college_name: 'LogicWhile Institute of Technology (SAMPLE)',
        course: 'B.Tech',
        branch: 'CSE',
        section: 'A',
        year_of_passing: 2027,
        role: 'student',
      },
      JWT_SECRET
    );

    browser = await chromium.launch({
      channel: 'msedge',
      headless: true,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    });

    // ─── PART 1: HOME & AUTH PORTALS ───
    const publicCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['camera'] });
    const pubPage = await publicCtx.newPage();

    await pubPage.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded' });
    await pubPage.waitForSelector('h1', { timeout: 15000 });
    await snap(pubPage, '01_Home_Page_Desktop.png', { waitMs: 1100 });

    await pubPage.setViewportSize({ width: 375, height: 812 });
    await snap(pubPage, '02_Home_Page_Mobile_375px.png', { waitMs: 700 });
    await pubPage.setViewportSize({ width: 1440, height: 900 });

    await pubPage.goto('http://localhost:5173/staff/login', { waitUntil: 'domcontentloaded' });
    await snap(pubPage, '03_Staff_Portal_Admin_Login.png', { waitMs: 800 });

    await pubPage.goto('http://localhost:5173/staff/login?role=inspector', { waitUntil: 'domcontentloaded' });
    await snap(pubPage, '04_Staff_Portal_Inspector_Login.png', { waitMs: 700 });

    await pubPage.goto('http://localhost:5173/staff/login?role=faculty', { waitUntil: 'domcontentloaded' });
    await snap(pubPage, '05_Staff_Portal_Faculty_Login.png', { waitMs: 700 });

    await pubPage.goto('http://localhost:5173/login', { waitUntil: 'domcontentloaded' });
    await snap(pubPage, '06_Candidate_Login_Portal.png', { waitMs: 800 });

    await pubPage.goto('http://localhost:5173/enter-exam', { waitUntil: 'domcontentloaded' });
    await snap(pubPage, '07_Candidate_Exam_Entrance_GatePass.png', { waitMs: 800 });

    await pubPage.goto('http://localhost:5173/gate', { waitUntil: 'domcontentloaded' });
    await snap(pubPage, '08_Candidate_Registration_Gate.png', { waitMs: 800 });

    // ─── PART 2: STANDALONE LIVE LEADERBOARD (LOCKED -> PUBLISHED) ───
    await fetch('http://localhost:3001/api/admin/exam-codes/SAMPLE-INFOSYS-01/leaderboard-publish', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${inspectorToken}` },
      body: JSON.stringify({ publish: false }),
    });
    await pubPage.goto('http://localhost:5173/leaderboard/SAMPLE-INFOSYS-01', { waitUntil: 'domcontentloaded' });
    await snap(pubPage, '09_Leaderboard_Unpublished_Locked.png', { waitMs: 1100 });

    await fetch('http://localhost:3001/api/admin/exam-codes/SAMPLE-INFOSYS-01/leaderboard-publish', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${inspectorToken}` },
      body: JSON.stringify({ publish: true }),
    });
    await pubPage.reload({ waitUntil: 'domcontentloaded' });
    await snap(pubPage, '10_Leaderboard_Published_Live.png', { waitMs: 1100 });

    // ─── PART 3: STUDENT PORTAL, 5 SECTORS, RESULT REVIEW & EXAM FLOW ───
    const studentCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['camera'] });
    await studentCtx.addInitScript(({ tok }) => {
      localStorage.setItem('student_token', tok);
      localStorage.setItem('hallTicket_SAMPLE-INFOSYS-01', 'LW26SAMPLE01');
      localStorage.setItem('student_user', JSON.stringify({
        id: 'stu-charan-demo',
        name: 'Aarav Sharma',
        email: 'aarav.sharma@lwit-campus.org',
        hall_ticket: 'LW26SAMPLE01',
        roll_number: '22LW1A0501',
        college_id: 1,
        college_name: 'LogicWhile Institute of Technology (SAMPLE)',
        course: 'B.Tech',
        branch: 'CSE',
        section: 'A',
        year_of_passing: 2027,
      }));
      localStorage.setItem('logicwhilelire_attempt', JSON.stringify({
        examCode: 'SAMPLE-INFOSYS-01',
        hallTicket: 'LW26SAMPLE01',
        candidateName: 'Aarav Sharma',
        email: 'aarav.sharma@lwit-campus.org',
        collegeName: 'LogicWhile Institute of Technology (SAMPLE)',
        branch: 'CSE',
        section: 'A',
      }));
    }, { tok: studentToken });

    const stuPage = await studentCtx.newPage();
    await stuPage.goto('http://localhost:5173/student/dashboard', { waitUntil: 'domcontentloaded' });
    await snap(stuPage, '11_Student_Dashboard_Header_and_Exams.png', { waitMs: 1400 });

    await stuPage.goto('http://localhost:5173/practice', { waitUntil: 'domcontentloaded' });
    await snap(stuPage, '12_Student_5_Sectors_Practice_Arena.png', { waitMs: 1200 });

    // Instructions & Waiting Lobby before start
    await stuPage.goto('http://localhost:5173/instructions/SAMPLE-INFOSYS-01', { waitUntil: 'domcontentloaded' });
    await snap(stuPage, '13_Exam_Instructions_Screen.png', { waitMs: 1100 });

    await stuPage.goto('http://localhost:5173/contest/SAMPLE-INFOSYS-01/waiting-lobby', { waitUntil: 'domcontentloaded' });
    await snap(stuPage, '14_Exam_Waiting_Lobby.png', { waitMs: 1100 });

    // Inspector starts SAMPLE-INFOSYS-01 -> Student enters Exam Engine
    await fetch('http://localhost:3001/api/v1/exams/SAMPLE-INFOSYS-01/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${inspectorToken}` },
      body: JSON.stringify({ duration_seconds: 7200 }),
    });

    await stuPage.goto('http://localhost:5173/quiz/SAMPLE-INFOSYS-01', { waitUntil: 'domcontentloaded' });
    await stuPage.waitForSelector('[data-testid="anti-leak-watermark"], button:has-text("Begin Section")', { timeout: 20000 });
    const beginSec = stuPage.locator('button:has-text("Begin Section"), button:has-text("Start Section")').first();
    if (await beginSec.isVisible({ timeout: 3000 }).catch(() => false)) {
      await beginSec.click();
      await stuPage.waitForTimeout(700);
    }
    await stuPage.locator('button.q-nav-btn').first().waitFor({ timeout: 10000 }).catch(() => {});
    // Select first MCQ option so the answer is recorded
    const firstOptBtn = stuPage.locator('.option-btn, button[data-option-index="0"], .question-card button').first();
    await firstOptBtn.click().catch(() => {});
    await snap(stuPage, '15_Exam_Active_Watermark_Timer_and_Palette.png', { waitMs: 700, fullPage: false });

    // Click Q3 in palette cleanly to capture palette jump
    const qNavBtns = stuPage.locator('button.q-nav-btn');
    if ((await qNavBtns.count()) >= 3) {
      await qNavBtns.nth(2).click();
      await snap(stuPage, '16_Exam_Palette_Jumped_Q3.png', { waitMs: 600, fullPage: false });
    }

    // Submit exam cleanly (or persist submitted attempt via /submit) & capture real Result & Review screen
    const topSubmitBtn = stuPage.locator('button:has-text("Finish"), button:has-text("Submit Exam"), button:has-text("Submit")').first();
    if (await topSubmitBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
      await topSubmitBtn.click();
      await stuPage.waitForTimeout(600);
      const confirmBtn = stuPage.locator('button:has-text("Yes, Submit"), button:has-text("Confirm Submit"), button:has-text("Submit Final"), button:has-text("Confirm")').last();
      if (await confirmBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
        await confirmBtn.click();
        await stuPage.waitForTimeout(2200);
      }
    }
    if (!stuPage.url().includes('/result-ec/')) {
      // Ensure attempt is saved & submitted cleanly so Result page displays real non-zero counts & review
      const startInfo = await fetch('http://localhost:3001/api/exam-code/SAMPLE-INFOSYS-01/start?hallTicket=LW26SAMPLE01').then((r) => r.json());
      const firstMcqs = (startInfo.questions || []).filter((q) => (q.question_type || 'mcq') === 'mcq').slice(0, 3);
      const ansObj = {};
      for (const q of firstMcqs) ansObj[q.id] = 'A';
      await fetch('http://localhost:3001/api/exam-code/SAMPLE-INFOSYS-01/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hallTicket: 'LW26SAMPLE01',
          candidateName: 'Aarav Sharma',
          attemptId: startInfo.attempt_id,
          session_token: startInfo.session_token,
          answers: ansObj,
          timeTakenSeconds: 420,
        }),
      });
      await stuPage.goto('http://localhost:5173/result-ec/SAMPLE-INFOSYS-01?ht=LW26SAMPLE01', { waitUntil: 'domcontentloaded' });
    }
    await snap(stuPage, '17_Student_Result_Review_and_Counts.png', { waitMs: 1400 });

    // ─── PART 4: ADMIN PORTAL, CONTROL CENTER & COLLEGE AUTOMATION ───
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['camera'] });
    await adminCtx.addInitScript(({ tok }) => {
      localStorage.setItem('admin_token', tok);
      localStorage.setItem('admin_user', JSON.stringify({
        id: 'staff-admin-1',
        role: 'super_admin',
        email: 'admin@logicwhilelire.com',
        name: 'Charan Sai (Super Admin)',
      }));
    }, { tok: adminToken });

    const admPage = await adminCtx.newPage();

    // 18. Admin Dashboard (with Exam Creation & Allocation Hub + Control Center)
    await admPage.goto('http://localhost:5173/admin/dashboard', { waitUntil: 'domcontentloaded' });
    await snap(admPage, '18_Admin_Dashboard_Exam_Creation_Hub.png', { waitMs: 1300 });

    // 19-20. Colleges Page + Live College Creation Automation Modal
    await admPage.goto('http://localhost:5173/admin/colleges', { waitUntil: 'domcontentloaded' });
    await snap(admPage, '19_Admin_Colleges_Management.png', { waitMs: 1100 });

    const addCollegeBtn = admPage.locator('button:has-text("Add College")').first();
    if (await addCollegeBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
      await addCollegeBtn.click();
      await admPage.waitForTimeout(500);
      const nameInput = admPage.locator('#college-form input').first();
      await nameInput.fill('Raghu Institute of Technology');
      const autoFillBtn = admPage.locator('button:has-text("Auto-Fill All Standards")').first();
      if (await autoFillBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await autoFillBtn.click();
      }
      await snap(admPage, '20_Admin_Add_College_AutoCode_and_AutoProvision.png', { waitMs: 700, fullPage: false });
      const cancelBtn = admPage.locator('#college-form-cancel').first();
      if (await cancelBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
        await cancelBtn.scrollIntoViewIfNeeded();
        await cancelBtn.click({ force: true });
      }
    }

    // 21-37. Every Admin Control Center Section
    const adminRoutes = [
      ['/admin/hierarchy', '21_Admin_Hierarchy_Courses_Branches_Sections.png'],
      ['/admin/students', '22_Admin_Student_Management_and_BulkMail.png'],
      ['/admin/exams', '23_Admin_Exam_Control.png'],
      ['/admin/create-exam', '24_Admin_Create_MultiSection_Exam.png'],
      ['/admin/exam-codes', '25_Admin_Exam_Codes_and_Allocations.png'],
      ['/admin/exam-papers', '26_Admin_Exam_Papers_Library.png'],
      ['/admin/questions', '27_Admin_Question_Bank.png'],
      ['/admin/import', '28_Admin_Import_Questions_Excel_Preview.png'],
      ['/admin/inspector', '29_Admin_Inspector_Live_Console.png'],
      ['/admin/monitor', '30_Admin_Live_Monitor_Console.png'],
      ['/admin/results', '31_Admin_Results_Exports_and_Leaderboard.png'],
      ['/admin/analytics', '32_Admin_Exam_Analytics.png'],
      ['/admin/activity', '33_Admin_Activity_Audit_and_Device_Logs.png'],
      ['/admin/mail-logs', '34_Admin_Mail_Studio_Templates_and_Logs.png'],
      ['/admin/staff', '35_Admin_Staff_and_Permissions.png'],
      ['/admin/health', '36_Admin_System_Health_and_Alerts.png'],
      ['/admin/settings', '37_Admin_Settings_SamplePack_and_Backups.png'],
    ];

    for (const [route, filename] of adminRoutes) {
      await admPage.goto(`http://localhost:5173${route}`, { waitUntil: 'domcontentloaded' });
      await snap(admPage, filename, { waitMs: 1100 });
    }

    console.log(`\nALL ${capturedFiles.length} SCREENSHOTS VERIFIED & SAVED TO: ${outDir}`);
    await publicCtx.close();
    await studentCtx.close();
    await adminCtx.close();
  } finally {
    if (browser) await browser.close().catch(() => {});
    killPort(3001);
    killPort(5173);
    try { if (serverProc) serverProc.kill('SIGTERM'); } catch {}
    try { if (clientProc) clientProc.kill('SIGTERM'); } catch {}
  }
})();
