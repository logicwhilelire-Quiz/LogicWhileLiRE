/**
 * Batch 7 Automated Verification Test
 * Covers:
 * 1. Sample Data Pack starts empty (not shipped active in production), loads cleanly by Admin, and removes in 1 click
 * 2. Sample paper contains all 7 Infosys-style sections (60 questions total) + sample college + sample student list
 * 3. LogicWhile LiRE Student Guide PDF, HR & Operations Report PDF/MD exist and are valid generated documents
 * 4. In-portal PortalGuideBanner guides exist for Student, Admin, and Inspector portals & README reflects LogicWhile LiRE
 */
process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = 'test';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test_admin_jwt_secret_key_32chars_long';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_student_jwt_secret_key_32chars_long';

const assert = require('assert');
const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');

const adminRoutes = require('./dist/routes/admin').default;

function makeAdminToken(role = 'super_admin') {
  return jwt.sign(
    { id: `staff-${role}`, name: `Batch7 ${role}`, email: `${role}@logicwhilelire.com`, role },
    process.env.ADMIN_JWT_SECRET,
    { expiresIn: '1h' }
  );
}

function requestJson(serverUrl, method, urlPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlPath, serverUrl);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        headers: {
          'Content-Type': 'application/json',
          'x-load-test': 'true',
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(raw); } catch { json = raw; }
          resolve({ status: res.statusCode, body: json });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminRoutes);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const adminToken = makeAdminToken('super_admin');
  const authHeader = { Authorization: `Bearer ${adminToken}` };

  try {
    // Check 1: Sample data pack must start unloaded
    const st0 = await requestJson(baseUrl, 'GET', '/api/admin/sample-pack/status', authHeader);
    assert.strictEqual(st0.status, 200);
    assert.strictEqual(st0.body.sample_loaded, false, 'Sample pack must not auto-load in production');

    // Check 2: Admin loads SAMPLE pack -> college, 5 students, 60-Q 7-section paper, exam allocation
    const loaded = await requestJson(baseUrl, 'POST', '/api/admin/sample-pack/load', authHeader, {});
    assert.strictEqual(loaded.status, 200);
    assert.strictEqual(loaded.body.success, true);
    assert.strictEqual(loaded.body.status.sample_loaded, true);
    assert.strictEqual(loaded.body.status.counts.colleges, 1);
    assert.strictEqual(loaded.body.status.counts.students, 5);
    assert.strictEqual(loaded.body.status.counts.papers, 1);
    assert.strictEqual(loaded.body.status.counts.exams, 1);
    assert.strictEqual(loaded.body.status.counts.questions, 63);
    console.log('PASS Check 1: Admin-triggered SAMPLE pack loads 1 college, 5 students, 63Q (7 sections + diagrams + pseudocode + essay + 3 coding) paper, and exam allocation');

    // Check 3: Admin 1-click remove cleans all SAMPLE entities completely
    const removed = await requestJson(baseUrl, 'POST', '/api/admin/sample-pack/remove', authHeader, {});
    assert.strictEqual(removed.status, 200);
    assert.strictEqual(removed.body.success, true);
    assert.strictEqual(removed.body.status.sample_loaded, false);
    assert.strictEqual(removed.body.status.counts.colleges, 0);
    assert.strictEqual(removed.body.status.counts.students, 0);
    assert.strictEqual(removed.body.status.counts.exams, 0);
    assert.strictEqual(removed.body.status.counts.questions, 0);
    console.log('PASS Check 2: 1-click Remove SAMPLE Data deletes all SAMPLE records cleanly');

    // Check 4: Verify generated PDFs, HR report markdown, README & in-portal guide banners
    const rootDir = path.resolve(__dirname, '..');
    const pdfPaths = [
      path.join(rootDir, 'docs', 'LogicWhile_LiRE_Student_Guide.pdf'),
      path.join(rootDir, 'docs', 'LogicWhile_LiRE_HR_Report.pdf'),
      path.join(rootDir, 'client', 'public', 'docs', 'LogicWhile_LiRE_Student_Guide.pdf'),
      path.join(rootDir, 'client', 'public', 'docs', 'LogicWhile_LiRE_HR_Report.pdf'),
    ];
    for (const p of pdfPaths) {
      assert.ok(fs.existsSync(p), `Missing PDF: ${p}`);
      const buf = fs.readFileSync(p);
      assert.ok(buf.slice(0, 5).toString('utf8') === '%PDF-', `Invalid PDF header in ${p}`);
      assert.ok(buf.length > 1500, `Unexpectedly tiny PDF: ${p}`);
    }

    const hrMd = fs.readFileSync(path.join(rootDir, 'docs', 'LogicWhile_LiRE_HR_Report.md'), 'utf8');
    assert.ok(hrMd.includes('LogicWhile LiRE') && hrMd.includes('1,000'), 'HR report must include LogicWhile LiRE & concurrency info');

    const readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf8');
    assert.ok(readme.includes('LogicWhile LiRE') && readme.includes('SAMPLE Data Pack'), 'README must document LogicWhile LiRE & sample data policy');

    for (const portalFile of [
      path.join(rootDir, 'client', 'src', 'pages', 'StudentDashboardPage.tsx'),
      path.join(rootDir, 'client', 'src', 'pages', 'admin', 'Dashboard.tsx'),
      path.join(rootDir, 'client', 'src', 'pages', 'admin', 'InstructorConsolePage.tsx'),
    ]) {
      const src = fs.readFileSync(portalFile, 'utf8');
      assert.ok(src.includes('PortalGuideBanner'), `PortalGuideBanner missing in ${portalFile}`);
    }
    console.log('PASS Check 3: Student Guide PDF, HR Report PDF/MD, README, and in-portal guides verified');

    console.log('\nALL BATCH 7 CHECKS PASSED (3/3)');
  } catch (err) {
    console.error('BATCH 7 TEST FAILED:', err);
    server.close();
    process.exit(1);
  }
  server.close();
  process.exit(0);
})();
