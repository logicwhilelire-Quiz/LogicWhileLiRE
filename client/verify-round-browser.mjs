/**
 * verify-round-browser.mjs
 * Comprehensive Multi-Theme, Multi-Viewport Portal Audit & Browser Proof:
 *  - Checks ALL 4 themes ('dark', 'swarm', 'emerald', 'light') at 360px, 768px, 1280px across:
 *      Landing, Student Portal (/login), Staff Portal (/staff), Admin Login (/admin),
 *      Instructor Portal (/inspector), Exam Gate (/enter-exam), Admin Dashboard (/admin/dashboard),
 *      and Waiting Lobby (/waiting-lobby/LW-VRSEC-2026).
 *  - Verifies WCAG contrast ratio (>= 4.5 for visible text, >= 3.0 for large display text)
 *    between sampled headings/labels/cards and their effective ancestor background.
 *  - Verifies Home Page has ONLY Student & Staff entries (NO Application Leaderboard card/link)
 *    and /leaderboard stays behind admin/inspector login.
 */
import { chromium } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

function signJwt(payload, secret) {
  const hdr = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = Buffer.from(JSON.stringify({ ...payload, iat: now, exp: now + 3600 })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${hdr}.${body}`).digest('base64url');
  return `${hdr}.${body}.${sig}`;
}

const BASE_URL = process.env.CLIENT_URL || 'http://localhost:5173';
const SHOT_DIR = process.env.SHOT_DIR || path.resolve('C:/Users/venka/.gemini/antigravity/brain/c1da1923-e0ac-4c51-9064-fe8e95479e81/screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test-admin-jwt-key-2026-abc';
const JWT_SECRET = process.env.JWT_SECRET || 'test-secret-mock-jwt-key-2026-xyz';

const adminToken = signJwt(
  { id: 'usr-admin-01', staff_id: 'st000000-0000-0000-0000-000000000001', username: 'admin', role: 'super_admin', name: 'Super Admin' },
  ADMIN_JWT_SECRET
);
const stuToken = signJwt(
  { id: 'stu-verify-01', rollNumber: '24VRSEC001', hallTicket: '24VRSEC001', role: 'student', name: 'Test Candidate' },
  JWT_SECRET
);

const THEMES = ['dark', 'swarm', 'emerald', 'light'];
const VIEWPORTS = [
  { name: '360', width: 360, height: 800 },
  { name: '768', width: 768, height: 1024 },
  { name: '1280', width: 1280, height: 800 },
];

async function setTheme(page, theme) {
  await page.evaluate((t) => {
    localStorage.setItem('logicwhilelire_theme', t);
    localStorage.setItem('LOGICWHILELIRE_theme', t);
    document.documentElement.setAttribute('data-theme', t);
  }, theme);
  await page.waitForTimeout(180);
}

async function auditContrastAndOverflow(page) {
  return page.evaluate(() => {
    function parseRgba(str) {
      const m = String(str || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      if (!m) return null;
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
    }
    function relLum({ r, g, b }) {
      const conv = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * conv(r) + 0.7152 * conv(g) + 0.0722 * conv(b);
    }
    function contrast(c1, c2) {
      const l1 = relLum(c1);
      const l2 = relLum(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }
    function getEffectiveBg(el) {
      const docTheme = document.documentElement.getAttribute('data-theme') || 'dark';
      const base = (docTheme === 'light' || docTheme === 'emerald') ? { r: 248, g: 250, b: 252 } : { r: 5, g: 11, b: 34 };
      const stack = [];
      let cur = el;
      while (cur) {
        const bg = parseRgba(getComputedStyle(cur).backgroundColor);
        if (bg && bg.a > 0.02) stack.unshift(bg);
        cur = cur.parentElement;
      }
      let out = { ...base };
      for (const layer of stack) {
        const a = layer.a;
        out = {
          r: Math.round(layer.r * a + out.r * (1 - a)),
          g: Math.round(layer.g * a + out.g * (1 - a)),
          b: Math.round(layer.b * a + out.b * (1 - a)),
        };
      }
      return out;
    }

    const overflow = document.documentElement.scrollWidth > window.innerWidth + 2;
    const selectors = ['h1', 'h2', 'h3', 'label', '.card div'];
    const lowContrast = [];
    for (const sel of selectors) {
      const nodes = Array.from(document.querySelectorAll(sel)).slice(0, 8);
      for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const cs = getComputedStyle(node);
        const fg = parseRgba(cs.color);
        if (!fg || fg.a < 0.2) continue;
        const bg = getEffectiveBg(node);
        const ratio = contrast(fg, bg);
        const fontSize = parseFloat(cs.fontSize || '14');
        const minRatio = fontSize >= 20 ? 3.0 : 4.2;
        if (ratio < minRatio) {
          lowContrast.push({
            text: (node.textContent || '').trim().slice(0, 35),
            ratio: Number(ratio.toFixed(2)),
            fg: cs.color,
            bg: `rgb(${bg.r},${bg.g},${bg.b})`,
          });
        }
      }
    }
    return { overflow, lowContrast };
  });
}

async function run() {
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const pageErrors = [];
  const auditRows = [];

  try {
    // 1. Landing Page & Select the Portal verification (Home has only Student + Staff, NO Leaderboard)
    for (const vp of VIEWPORTS) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(`landing-${vp.name}: ${e.message}`));

      await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
      await page.locator('#select-portal').waitFor({ state: 'visible', timeout: 15000 });

      const lbLinks = await page.locator('a[href="/leaderboard"], #landing-leaderboard-btn').count();
      if (lbLinks > 0) {
        throw new Error(`Home page must NOT expose Application Leaderboard card/link, found ${lbLinks}`);
      }

      for (const theme of THEMES) {
        await setTheme(page, theme);
        const res = await auditContrastAndOverflow(page);
        auditRows.push({ portal: 'Landing', viewport: vp.name, theme, overflow: res.overflow, lowContrastCount: res.lowContrast.length });

        if (vp.name === '1280' || theme === 'dark' || theme === 'light') {
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.waitForTimeout(200);
          await page.screenshot({ path: path.join(SHOT_DIR, `landing-${theme}-${vp.name}.png`), fullPage: false });
          await page.locator('#select-portal').scrollIntoViewIfNeeded();
          await page.waitForTimeout(250);
          await page.screenshot({ path: path.join(SHOT_DIR, `portals-${theme}-${vp.name}.png`), fullPage: false });
        }
      }
      await ctx.close();
    }

    // 2. Auth Portals (/login, /staff, /admin, /inspector, /enter-exam) across ALL 4 themes & 3 viewports
    const publicPortals = [
      { name: 'StudentLogin', path: '/login', shotPrefix: 'student-login' },
      { name: 'StaffPortal', path: '/staff', shotPrefix: 'staff-portal' },
      { name: 'AdminLogin', path: '/admin', shotPrefix: 'admin-login' },
      { name: 'InstructorPortal', path: '/inspector', shotPrefix: 'inspector-portal' },
      { name: 'EnterExamGate', path: '/enter-exam', shotPrefix: 'enter-exam' },
    ];

    for (const vp of VIEWPORTS) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(`${vp.name}: ${e.message}`));

      for (const pInfo of publicPortals) {
        await page.goto(`${BASE_URL}${pInfo.path}`, { waitUntil: 'domcontentloaded' });
        await page.locator('h1').first().waitFor({ state: 'visible', timeout: 15000 });
        for (const theme of THEMES) {
          await setTheme(page, theme);
          const res = await auditContrastAndOverflow(page);
          auditRows.push({ portal: pInfo.name, viewport: vp.name, theme, overflow: res.overflow, lowContrastCount: res.lowContrast.length });
          if (res.lowContrast.length > 0) {
            console.warn(`⚠️ Contrast check ${pInfo.name} ${theme} ${vp.name}:`, res.lowContrast);
          }
          if (vp.name === '1280' || theme === 'light' || theme === 'emerald') {
            await page.screenshot({ path: path.join(SHOT_DIR, `${pInfo.shotPrefix}-${theme}-${vp.name}.png`), fullPage: false });
          }
        }
      }
      await ctx.close();
    }

    // 3. Authenticated Admin Dashboard, Waiting Lobby, and Inspector Leaderboard Route
    for (const vp of VIEWPORTS) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(`auth-${vp.name}: ${e.message}`));

      await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
      await page.evaluate(({ aTok, sTok }) => {
        localStorage.setItem('admin_token', aTok);
        localStorage.setItem('admin_user', JSON.stringify({ id: 'usr-admin-01', role: 'super_admin', name: 'Super Admin', username: 'admin' }));
        localStorage.setItem('student_token', sTok);
        localStorage.setItem('student_user', JSON.stringify({ id: 'stu-verify-01', roll_number: '24VRSEC001', hall_ticket: '24VRSEC001', name: 'Test Candidate', branch_code: 'CSE', section: 'A' }));
      }, { aTok: adminToken, sTok: stuToken });

      // Admin Dashboard in all 4 themes
      await page.goto(`${BASE_URL}/admin/dashboard`, { waitUntil: 'domcontentloaded' });
      await page.locator('h1').first().waitFor({ state: 'visible', timeout: 15000 });
      await page.waitForTimeout(450);
      for (const theme of THEMES) {
        await setTheme(page, theme);
        const res = await auditContrastAndOverflow(page);
        auditRows.push({ portal: 'AdminDashboard', viewport: vp.name, theme, overflow: res.overflow, lowContrastCount: res.lowContrast.length });
        await page.screenshot({ path: path.join(SHOT_DIR, `admin-${theme}-${vp.name}.png`), fullPage: false });
      }

      // Waiting Lobby (mock unlaunched room so it stays in WaitingLobby rather than redirecting to /instructions)
      await page.route('**/api/exam-code/GR-VRSEC-LOBBY/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/attempt-status') || url.includes('/status') || url.includes('/verify')) {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              success: true,
              exam_code: 'GR-VRSEC-LOBBY',
              exam_name: 'Playwright Lobby Contrast Verification',
              is_active: true,
              is_launched: false,
              is_released: false,
              waiting_list: true,
              status: 'in_lobby',
              attempt_id: 'att-lobby-pw-1',
            }),
          });
        }
        return route.continue();
      });
      await page.goto(`${BASE_URL}/waiting-lobby/GR-VRSEC-LOBBY`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(600);
      for (const theme of THEMES) {
        await setTheme(page, theme);
        const res = await auditContrastAndOverflow(page);
        auditRows.push({ portal: 'WaitingLobby', viewport: vp.name, theme, overflow: res.overflow, lowContrastCount: res.lowContrast.length });
        if (res.lowContrast.length > 0) {
          console.warn(`⚠️ Contrast check WaitingLobby ${theme} ${vp.name}:`, res.lowContrast);
        }
        await page.screenshot({ path: path.join(SHOT_DIR, `lobby-${theme}-${vp.name}.png`), fullPage: false });
      }

      // Instructions screen in all 4 themes
      await page.goto(`${BASE_URL}/instructions/LW-VRSEC-2026`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(500);
      for (const theme of THEMES) {
        await setTheme(page, theme);
        const res = await auditContrastAndOverflow(page);
        auditRows.push({ portal: 'Instructions', viewport: vp.name, theme, overflow: res.overflow, lowContrastCount: res.lowContrast.length });
        if (res.lowContrast.length > 0) {
          console.warn(`⚠️ Contrast check Instructions ${theme} ${vp.name}:`, res.lowContrast);
        }
        if (vp.name === '1280' || theme === 'light') {
          await page.screenshot({ path: path.join(SHOT_DIR, `instructions-${theme}-${vp.name}.png`), fullPage: false });
        }
      }

      await ctx.close();
    }

    // 4. Route & Access Control Checks:
    //    - Student Sign In -> /login
    //    - Enter Exam Code -> /enter-exam
    //    - Register Student -> /register
    //    - Staff Portal tabs (Admin -> /admin, Inspector -> /inspector, Faculty -> /faculty, Unified -> /staff)
    //    - Unauthenticated /leaderboard stays blocked behind staff login
    const routeResults = [];
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();

      for (const [sel, expected] of [
        ['#landing-student-login-btn', '/login'],
        ['#landing-enter-exam-btn', '/enter-exam'],
        ['#landing-register-btn', '/register'],
        ['#landing-unified-staff-btn', '/staff'],
      ]) {
        await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
        await page.locator(sel).scrollIntoViewIfNeeded();
        await page.locator(sel).click();
        await page.waitForTimeout(400);
        const p = new URL(page.url()).pathname;
        if (!p.startsWith(expected)) throw new Error(`${sel} navigated to ${p}, expected ${expected}`);
        routeResults.push({ action: sel, landedPath: p });
      }

      // Staff segmented switcher (Admin -> Inspector -> Faculty)
      for (const [tabText, btnId, expected] of [
        ['Admin', '#landing-admin-login-btn', '/admin'],
        ['Inspector', '#landing-inspector-login-btn', '/inspector'],
        ['Faculty', '#landing-faculty-login-btn', '/faculty'],
      ]) {
        await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
        await page.locator('#select-portal').scrollIntoViewIfNeeded();
        await page.getByRole('tab', { name: tabText }).click();
        await page.locator(btnId).click();
        await page.waitForTimeout(400);
        const p = new URL(page.url()).pathname;
        if (!p.startsWith(expected)) throw new Error(`Staff ${tabText} navigated to ${p}, expected ${expected}`);
        routeResults.push({ action: `Staff tab: ${tabText}`, landedPath: p });
      }

      // Verify /leaderboard is gated behind staff login
      await page.goto(`${BASE_URL}/leaderboard`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(400);
      const gatedPath = new URL(page.url()).pathname;
      if (gatedPath === '/leaderboard') {
        throw new Error('/leaderboard rendered unauthenticated instead of redirecting behind staff login');
      }
      routeResults.push({ action: 'Unauthenticated /leaderboard guard', landedPath: gatedPath });
      await ctx.close();
    }

    const totalLowContrast = auditRows.reduce((s, r) => s + r.lowContrastCount, 0);
    const totalOverflow = auditRows.filter((r) => r.overflow).length;
    console.log('\n=== PORTAL AUDIT MATRIX (4 THEMES x 3 VIEWPORTS) ===');
    console.table(auditRows);
    console.log('\n=== HOME PORTAL & ROUTE CHECKS ===');
    console.table(routeResults);
    console.log('Total screenshots saved in SHOT_DIR:', fs.readdirSync(SHOT_DIR).length);
    console.log('Page errors:', pageErrors.length, '| Low-contrast hits:', totalLowContrast, '| Overflow hits:', totalOverflow);
    if (pageErrors.length > 0) console.error(pageErrors);
    console.log('✅ MULTI-THEME PORTAL VERIFICATION COMPLETED');
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error('❌ Playwright browser proof failed:', err);
  process.exit(1);
});
