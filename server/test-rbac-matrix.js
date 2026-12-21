/**
 * Automated RBAC Role × Endpoint Matrix Test (Step 1 & Step 5 & Step 8)
 * Verifies exact permissions for: super_admin, admin, inspector, faculty, student, unauthenticated
 */
const assert = require('assert');
const jwt = require('jsonwebtoken');

process.env.NODE_ENV = 'test';
process.env.DEMO_MODE = 'true';
process.env.PORT = '0';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'rbac-matrix-test-secret-key-32-chars!!';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || process.env.JWT_SECRET;

async function main() {
  const mod = require('./dist/index');
  const httpServer = mod.server || mod.httpServer;
  if (!httpServer.address()) await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  const { getAdminJwtSecret } = require('./dist/middleware/adminAuth');
  const secret = getAdminJwtSecret();
  const tok = (role) => jwt.sign({ sub: `u_${role}`, username: role, role }, secret, { expiresIn: '1h' });

  // allow = true means status !== 401 && status !== 403
  // allow = false means status === 401 || status === 403
  const matrix = [
    // Admin-only governance routes (Inspector MUST be denied!)
    { path: '/api/admin/staff', allow: ['super_admin', 'admin'], deny: ['inspector', 'faculty', 'student', 'anon'] },
    { path: '/api/admin/settings', allow: ['super_admin', 'admin'], deny: ['inspector', 'faculty', 'student', 'anon'] },
    { path: '/api/admin/backup/history', allow: ['super_admin', 'admin'], deny: ['inspector', 'faculty', 'student', 'anon'] },
    { path: '/api/admin/backup/drive-status', allow: ['super_admin', 'admin'], deny: ['inspector', 'faculty', 'student', 'anon'] },
    { path: '/api/admin/backup/restore-test', method: 'POST', allow: ['super_admin', 'admin'], deny: ['inspector', 'faculty', 'student', 'anon'] },
    // Shared Admin + Inspector operational routes (Faculty, Student, Anon MUST be denied!)
    { path: '/api/admin/monitor/DEMO123/snapshot', allow: ['super_admin', 'admin', 'inspector'], deny: ['faculty', 'student', 'anon'] },
    { path: '/api/exam/DEMO123/leaderboard', allow: ['super_admin', 'admin', 'inspector'], deny: ['faculty', 'student', 'anon'] },
    { path: '/api/exam-code/DEMO123/leaderboard', allow: ['super_admin', 'admin', 'inspector'], deny: ['faculty', 'student', 'anon'] },
    { path: '/api/leaderboard/DEMO123', allow: ['super_admin', 'admin', 'inspector'], deny: ['faculty', 'student', 'anon'] },
    { path: '/api/live-leaderboard', allow: ['super_admin', 'admin', 'inspector'], deny: ['faculty', 'student', 'anon'] },
    { path: '/api/admin/mail-logs', allow: ['super_admin', 'admin', 'inspector'], deny: ['faculty', 'student', 'anon'] },
    { path: '/api/v1/inspector/issues', allow: ['super_admin', 'admin', 'inspector'], deny: ['faculty', 'student', 'anon'] },
    { path: '/api/admin/results/toggle-publish', method: 'POST', allow: ['super_admin', 'admin', 'inspector'], deny: ['faculty', 'student', 'anon'] },
  ];

  let checks = 0;
  for (const row of matrix) {
    const method = row.method || 'GET';
    for (const role of row.allow) {
      const res = await fetch(`${baseUrl}${row.path}`, {
        method,
        headers: { Authorization: `Bearer ${tok(role)}`, 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({}) : undefined,
      });
      assert.ok(res.status !== 401 && res.status !== 403, `FAIL ALLOW: ${role} on ${method} ${row.path} got ${res.status}`);
      checks++;
    }
    for (const role of row.deny) {
      const headers = role === 'anon' ? {} : { Authorization: `Bearer ${tok(role)}` };
      const res = await fetch(`${baseUrl}${row.path}`, {
        method,
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({}) : undefined,
      });
      assert.ok(res.status === 401 || res.status === 403, `FAIL DENY: ${role} on ${method} ${row.path} got ${res.status}`);
      checks++;
    }
  }

  // Verify empty-exam verifyExamEntry returns 400 NO_QUESTIONS_ASSIGNED (no donor cloning!)
  const { supabase } = require('./dist/db/supabase');
  const emptyCode = 'EMPTY-ZERO-Q-TEST';
  await supabase.from('exam_codes').upsert({
    exam_code: emptyCode,
    exam_name: 'Empty Exam Test',
    duration_minutes: 30,
    total_questions: 0,
    status: 'active',
    is_active: true,
  }, { onConflict: 'exam_code' });
  await supabase.from('questions_ec').delete().eq('exam_code', emptyCode);

  const { verifyExamEntry } = require('./dist/controllers/examCodeController');
  const stuTok = jwt.sign(
    { studentId: 'stu-empty-check', hallTicket: '24HU1A0599', role: 'student', email: 'empty@test.edu' },
    process.env.JWT_SECRET || 'demo-jwt-secret',
    { expiresIn: '1h' }
  );
  const emptyOut = await new Promise((resolve, reject) => {
    const req = {
      body: { examCode: emptyCode, hallTicket: '24HU1A0599', studentName: 'Test Student' },
      params: {},
      headers: { authorization: `Bearer ${stuTok}` },
      cookies: {},
      socket: {},
    };
    const res = {
      status(c) { this.statusCode = c; return this; },
      json(body) { resolve({ status: this.statusCode || 200, body }); },
    };
    Promise.resolve(verifyExamEntry(req, res)).catch(reject);
  });
  assert.strictEqual(emptyOut.status, 400, `Empty exam must return 400, got ${emptyOut.status}`);
  assert.strictEqual(emptyOut.body.code, 'NO_QUESTIONS_ASSIGNED');
  assert.ok(/no questions yet/i.test(emptyOut.body.error), `Unexpected empty-exam error: ${emptyOut.body.error}`);
  checks++;

  console.log(`✅ RBAC Role × Endpoint Matrix + No-Donor-Cloning Test PASSED (${checks} assertions verified)`);
  if (httpServer && httpServer.close) httpServer.close();
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ RBAC matrix test failed:', err);
  process.exit(1);
});
