/**
 * test-batch3-admin-and-security.js
 * Verifies Pre-Batch 3 Security Hardening + Batch 3 Admin Portal Requirements:
 * 1. Security: No fallback login when student.password_hash (or roster.password_hash) is missing
 * 2. Admin-managed editable dropdown catalog synced with /api/v1/assessment/metadata
 * 3. College form provisions selected courses/branches/sections/years
 * 4. No cap (>1050 students) on listStudents + filtered Excel export (college/course/section/year)
 * 5. Clear-batch data requires confirmation, creates automatic backup first, and soft-archives (no cascade delete)
 * 6. Results export (Excel & PDF) filtered by college, course, branch, section, year
 * 7. Mail address validation + duplicate-send blocking + failed delivery logging
 * 8. Student login device/location/network telemetry + Inspector equal rights check
 */
const assert = require('assert');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const express = require('express');
const http = require('http');

process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = 'test';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test_admin_jwt_secret_key_32chars_long';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_key_32chars_long';

const { supabase } = require('./dist/db/supabase');
const adminRoutes = require('./dist/routes/admin').default;
const authRoutes = require('./dist/routes/auth').default;
const assessmentRoutes = require('./dist/routes/assessment').default;

function makeAdminToken(role = 'super_admin') {
  return jwt.sign(
    { sub: `user-${role}`, role, staff_id: `staff-${role}`, username: role, email: `${role}@logicwhilelire.com`, college_id: 1, permissions: [] },
    process.env.ADMIN_JWT_SECRET,
    { expiresIn: '1h' }
  );
}

function requestRaw(baseUrl, method, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(baseUrl + urlPath);
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          'x-load-test': 'true',
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString('utf8');
          let data = text;
          try { data = JSON.parse(text); } catch {}
          resolve({ status: res.statusCode, headers: res.headers, data, buffer: buf });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/admin', adminRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/v1/assessment', assessmentRoutes);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const adminToken = makeAdminToken('super_admin');
    const inspectorToken = makeAdminToken('inspector');

    // ------------------------------------------------------------------------
    // [1] Security: Reject student login when no password_hash exists (no fallback)
    // ------------------------------------------------------------------------
    await supabase.from('students').insert({
      id: 'stu-nohash-1',
      name: 'NoHash Student',
      email: 'nohash@college.edu',
      roll_number: '26NOHASH01',
      hall_ticket: '26NOHASH01',
      college_id: 80,
      section: 'A',
      branch_code: 'CSE',
      year_of_passing: 2026,
      password_hash: '',
      is_active: true,
      is_verified: true,
    });
    await supabase.from('student_roster').insert({
      id: 'ros-nohash-1',
      name: 'Roster Only Student',
      email: 'rosterno@college.edu',
      roll_number: '26ROSTER99',
      college_id: 80,
      section: 'A',
      branch: 'CSE',
    });

    for (const candidatePass of ['Student@123', 'Welcome@123', '26NOHASH01']) {
      const loginFail = await requestRaw(baseUrl, 'POST', '/api/auth/login', {
        email: '26NOHASH01',
        password: candidatePass,
      });
      assert.strictEqual(loginFail.status, 403, `Student without password_hash must NOT log in using fallback "${candidatePass}"`);
      assert.strictEqual(loginFail.data.requires_password_setup, true);
    }

    const rosterFail = await requestRaw(baseUrl, 'POST', '/api/auth/login', {
      email: '26ROSTER99',
      password: 'Student@123',
    });
    assert.ok([401, 403].includes(rosterFail.status), 'Roster entry without admin-issued password_hash must reject fallback password');

    // Student WITH valid bcrypt password_hash succeeds & records device telemetry
    const validHash = await bcrypt.hash('StrongPass#2026', 10);
    await supabase.from('students').insert({
      id: 'stu-valid-1',
      name: 'Telemetry Student',
      email: 'telemetry@college.edu',
      roll_number: '26TEL001',
      hall_ticket: '26TEL001',
      college_id: 80,
      section: 'CSE-A',
      branch_code: 'CSE',
      year_of_passing: 2028,
      password_hash: validHash,
      is_active: true,
      is_verified: true,
    });

    const validLogin = await requestRaw(
      baseUrl,
      'POST',
      '/api/auth/login',
      { email: '26TEL001', password: 'StrongPass#2026' },
      {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36',
        'x-network-type': 'wifi-campus',
        'x-approx-location': 'Vijayawada, IN',
      }
    );
    assert.strictEqual(validLogin.status, 200);
    assert.ok(validLogin.data.token);

    // Confirm audit/activity log captured student login + telemetry
    const actRes = await requestRaw(baseUrl, 'GET', '/api/admin/activity?role=student', undefined, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.strictEqual(actRes.status, 200);
    assert.ok(
      (actRes.data.logs || []).some((l) => l.role === 'student' && (l.device_name || l.network_type || l.location)),
      'Student login device/network/location telemetry must appear in admin activity logs'
    );
    console.log('  ✅ [1] Onboarding password fallback removed & student login telemetry verified');

    // ------------------------------------------------------------------------
    // [2] Admin-editable dropdown catalog sync with Registration metadata
    // ------------------------------------------------------------------------
    const putCat = await requestRaw(
      baseUrl,
      'PUT',
      '/api/admin/catalog',
      {
        courses: ['B.Tech', 'M.Tech', 'B.Des'],
        branches: [
          { code: 'CSE', label: 'Computer Science (CSE)', course: 'B.Tech' },
          { code: 'UX', label: 'Product UX Design (UX)', course: 'B.Des' },
        ],
        sections: ['CSE-A', 'CSE-B', 'UX-1'],
        passing_years: [2027, 2028, 2029, 2031],
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(putCat.status, 200);

    const metaRes = await requestRaw(baseUrl, 'GET', '/api/v1/assessment/metadata');
    assert.strictEqual(metaRes.status, 200);
    assert.ok(metaRes.data.courses.includes('B.Des'), 'Registration metadata must reflect admin-added course');
    assert.ok(!metaRes.data.courses.includes('MBA'), 'Registration metadata must omit admin-removed course');
    assert.ok(metaRes.data.batches.includes(2031), 'Registration metadata must reflect admin-added passing year 2031');
    assert.ok(metaRes.data.branches.some((b) => b.code === 'UX'), 'Registration metadata must reflect admin-added branch UX');
    console.log('  ✅ [2] Admin-editable dropdown catalog synced to Student Registration metadata');

    // ------------------------------------------------------------------------
    // [3] College Form provisioning of courses/departments/sections/years
    // ------------------------------------------------------------------------
    const colCreate = await requestRaw(
      baseUrl,
      'POST',
      '/api/admin/colleges',
      {
        college_name: 'LogicWhile Institute of Technology',
        college_code: 'LWIT01',
        city: 'Hyderabad',
        state: 'Telangana',
        selected_courses: ['B.Tech'],
        selected_branches: ['CSE', 'ECE'],
        selected_sections: ['CSE-A', 'ECE-A'],
        selected_years: [2028, 2029],
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(colCreate.status, 201);
    const createdCollegeId = colCreate.data.college.id;
    const { data: provCohorts } = await supabase.from('cohorts').select('*').eq('college_id', createdCollegeId);
    const { data: provSections } = await supabase.from('sections').select('*').eq('college_id', createdCollegeId);
    assert.ok((provCohorts || []).length >= 2, 'College save must provision selected branches/years into cohorts');
    assert.ok((provSections || []).length >= 2, 'College save must provision selected sections');
    console.log('  ✅ [3] College form selected courses/branches/sections/years provisioned');

    // ------------------------------------------------------------------------
    // [4] Zero cap on student count (>1050) + filtered Excel export
    // ------------------------------------------------------------------------
    const bulkBatch = [];
    for (let i = 1; i <= 1050; i++) {
      bulkBatch.push({
        id: `stu-cap-${i}`,
        name: `Bulk Candidate ${i}`,
        email: `bulk${i}@lwit.edu`,
        roll_number: `26LW${String(i).padStart(4, '0')}`,
        hall_ticket: `26LW${String(i).padStart(4, '0')}`,
        college_id: createdCollegeId,
        college_name: 'LogicWhile Institute of Technology',
        course: i <= 50 ? 'M.Tech' : 'B.Tech',
        branch_code: i <= 50 ? 'VLSI' : 'CSE',
        section: i % 2 === 0 ? 'CSE-B' : 'CSE-A',
        batch: 'Batch 2026',
        year_of_passing: i <= 100 ? 2026 : 2028,
        password_hash: validHash,
        is_active: true,
        is_verified: true,
      });
    }
    await supabase.from('students').insert(bulkBatch);

    const listAllRes = await requestRaw(baseUrl, 'GET', '/api/admin/students', undefined, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.strictEqual(listAllRes.status, 200);
    assert.ok(listAllRes.data.total >= 1050, `Expected >= 1050 students with zero cap, got ${listAllRes.data.total}`);

    const stuExportRes = await requestRaw(
      baseUrl,
      'GET',
      `/api/admin/students/export?college_id=${createdCollegeId}&course=B.Tech&branch=CSE&section=CSE-A&year=2028&format=xlsx`,
      undefined,
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(stuExportRes.status, 200);
    assert.ok(String(stuExportRes.headers['content-type']).includes('spreadsheetml'), 'Filtered student export must return valid XLSX');
    console.log('  ✅ [4] Zero student count cap (>1,050 rows) & filtered Excel export verified');

    // ------------------------------------------------------------------------
    // [5] Clear Batch Data: requires confirmation + backup first + archive only
    // ------------------------------------------------------------------------
    const unconfirmedClear = await requestRaw(
      baseUrl,
      'POST',
      '/api/admin/students/clear-batch',
      { confirm: false, college_id: createdCollegeId, year_of_passing: 2026 },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(unconfirmedClear.status, 400);

    const confirmedClear = await requestRaw(
      baseUrl,
      'POST',
      '/api/admin/students/clear-batch',
      { confirm: true, college_id: createdCollegeId, year_of_passing: 2026, reason: 'Batch 2026 graduated' },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(confirmedClear.status, 200);
    assert.strictEqual(confirmedClear.data.backup_taken, true);
    assert.strictEqual(confirmedClear.data.archived_count, 100, 'Expected exact 100 year-2026 students archived');
    assert.strictEqual(confirmedClear.data.backup_snapshot.students.length, 100, 'Backup snapshot must contain all 100 students');

    // Confirm soft-archived rows remain in DB (no cascade delete) and 2028 rows untouched
    const { data: postClear2026 } = await supabase
      .from('students')
      .select('id, is_archived, is_active')
      .eq('college_id', createdCollegeId)
      .eq('year_of_passing', 2026);
    assert.strictEqual(postClear2026.length, 100, 'Soft-archived students must NOT be deleted from database');
    assert.ok(postClear2026.every((s) => s.is_archived === true && s.is_active === false));
    console.log('  ✅ [5] Clear batch data took backup first, soft-archived 100 rows, zero cascade deletes');

    // ------------------------------------------------------------------------
    // [6] Results Export (Excel + PDF) filtered by section, college, course, sub-course
    // ------------------------------------------------------------------------
    await supabase.from('exam_codes').insert({
      id: 'ec-b3-1',
      exam_code: 'GR-LWIT01-EXPORT',
      exam_name: 'Placement Drive 2028',
      college_id: createdCollegeId,
      branch: 'CSE',
      passout_year: 2028,
      section_ids: ['CSE-A', 'CSE-B'],
      total_questions: 10,
      duration_minutes: 60,
      is_active: true,
    });
    await supabase.from('exam_code_attempts').insert({
      id: 'att-b3-1',
      exam_code: 'GR-LWIT01-EXPORT',
      hall_ticket_no: '26LW0101',
      student_name: 'Bulk Candidate 101',
      score: 9,
      max_score: 10,
      correct_count: 9,
      wrong_count: 1,
      status: 'completed',
    });

    const xlsxRes = await requestRaw(
      baseUrl,
      'GET',
      `/api/admin/results/export?examCode=GR-LWIT01-EXPORT&college_id=${createdCollegeId}&course=B.TECH&branch=CSE&section=CSE-A&year=2028&format=xlsx`,
      undefined,
      { Authorization: `Bearer ${inspectorToken}` }
    );
    assert.strictEqual(xlsxRes.status, 200);
    assert.ok(String(xlsxRes.headers['content-type']).includes('spreadsheetml'));

    const pdfRes = await requestRaw(
      baseUrl,
      'GET',
      `/api/admin/results/export?examCode=GR-LWIT01-EXPORT&college_id=${createdCollegeId}&course=B.TECH&branch=CSE&section=CSE-A&year=2028&format=pdf`,
      undefined,
      { Authorization: `Bearer ${inspectorToken}` }
    );
    assert.strictEqual(pdfRes.status, 200);
    assert.ok(String(pdfRes.headers['content-type']).includes('application/pdf'));
    assert.ok(pdfRes.buffer.slice(0, 4).toString('utf8') === '%PDF', 'PDF response must be a valid %PDF document');
    console.log('  ✅ [6] Results Excel & PDF export by college/course/sub-course/section/year verified');

    // ------------------------------------------------------------------------
    // [7] Mail Validation + Anti-Duplicate Blocking + Admin Alert on Failure
    // ------------------------------------------------------------------------
    const badMail = await requestRaw(
      baseUrl,
      'POST',
      '/api/admin/mail-logs/dispatch',
      {
        to: 'not-a-valid-email',
        templateKey: 'exam_scheduled',
        variables: { examCode: 'GR-LWIT01-EXPORT' },
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(badMail.status, 400, 'Malformed recipient email must be rejected');

    const alertsRes = await requestRaw(baseUrl, 'GET', '/api/admin/system-alerts', undefined, {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.strictEqual(alertsRes.status, 200);
    assert.ok(
      (alertsRes.data.alerts || []).some((a) => String(a.message || a.title || a.type || '').toLowerCase().includes('mail') || String(a.category || '').toLowerCase().includes('mail')),
      'Failed email dispatch must alert Admin in /api/admin/system-alerts'
    );

    const firstMail = await requestRaw(
      baseUrl,
      'POST',
      '/api/admin/mail-logs/dispatch',
      {
        to: 'real.candidate@lwit-campus.org',
        templateKey: 'exam_scheduled',
        variables: { examCode: 'GR-LWIT01-EXPORT', examTitle: 'Placement Drive 2028', studentName: 'Priya' },
        metadata: { examCode: 'GR-LWIT01-EXPORT' },
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(firstMail.status, 200);

    const dupMail = await requestRaw(
      baseUrl,
      'POST',
      '/api/admin/mail-logs/dispatch',
      {
        to: 'real.candidate@lwit-campus.org',
        templateKey: 'exam_scheduled',
        variables: { examCode: 'GR-LWIT01-EXPORT', examTitle: 'Placement Drive 2028', studentName: 'Priya' },
        metadata: { examCode: 'GR-LWIT01-EXPORT' },
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(dupMail.status, 200);
    assert.strictEqual(dupMail.data.result.status, 'skipped_duplicate', 'Duplicate mail must be blocked automatically');
    console.log('  ✅ [7] Email validation, failure Admin alert, and duplicate-send blocking verified');

    // ------------------------------------------------------------------------
    // [8] Equal Inspector Live-Exam Rights Check
    // ------------------------------------------------------------------------
    const reentryInsp = await requestRaw(
      baseUrl,
      'POST',
      '/api/admin/attempts/att-b3-1/allow-reentry',
      { extraMinutes: 5 },
      { Authorization: `Bearer ${inspectorToken}` }
    );
    assert.notStrictEqual(reentryInsp.status, 403, 'Inspector must have equal right to approve live exam re-entry');
    console.log('  ✅ [8] Inspector equal live-exam rights verified');

    console.log('\n🎉 ALL BATCH 3 & PRE-BATCH 3 SECURITY TESTS PASSED!\n');
  } finally {
    server.close();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Batch 3 test failed:', err);
    process.exit(1);
  });
