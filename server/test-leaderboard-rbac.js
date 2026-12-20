/**
 * Automated Verification — Phase 4: Strict Inspector-Only Leaderboard RBAC
 */
const assert = require('assert');
const jwt = require('jsonwebtoken');

process.env.NODE_ENV = 'test';
process.env.DEMO_MODE = 'true';
process.env.PORT = '0';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase4-rbac-test-jwt-secret-key-32-chars';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || process.env.JWT_SECRET;

async function main() {
  const mod = require('./dist/index');
  const httpServer = mod.server || mod.httpServer;
  const app = mod.app || mod.default;

  let baseUrl;
  let ownedServer = null;
  if (httpServer && httpServer.address && httpServer.address()) {
    baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  } else if (httpServer && typeof httpServer.listen === 'function') {
    await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  } else if (app) {
    ownedServer = app.listen(0, '127.0.0.1');
    await new Promise((r) => ownedServer.once('listening', r));
    baseUrl = `http://127.0.0.1:${ownedServer.address().port}`;
  } else {
    throw new Error('Could not obtain server/app from dist/index');
  }

  const { getAdminJwtSecret } = require('./dist/middleware/adminAuth');
  const signingSecret = getAdminJwtSecret();
  const makeToken = (role) =>
    jwt.sign({ sub: `user_${role}`, username: role, role }, signingSecret, { expiresIn: '1h' });

  const endpoints = [
    '/api/exam/DEMO123/leaderboard',
    '/api/exam-code/DEMO123/leaderboard',
    '/api/leaderboard/DEMO123',
    '/api/live-leaderboard',
  ];

  await new Promise((r) => setTimeout(r, 300));

  for (const ep of endpoints) {
    const rAnon = await fetch(`${baseUrl}${ep}`);
    assert.strictEqual(rAnon.status, 401, `Expected 401 unauth on ${ep}, got ${rAnon.status}`);

    // student -> 401/403 (rejected by verifyOptionalAdmin staff guard)
    const rStudent = await fetch(`${baseUrl}${ep}`, {
      headers: { Authorization: `Bearer ${makeToken('student')}` },
    });
    assert.ok(rStudent.status === 401 || rStudent.status === 403, `Expected 401/403 for student on ${ep}, got ${rStudent.status}`);

    // non-allowed staff roles -> 403 (faculty & college_admin blocked)
    for (const blockedRole of ['faculty', 'college_admin']) {
      const rBlocked = await fetch(`${baseUrl}${ep}`, {
        headers: { Authorization: `Bearer ${makeToken(blockedRole)}` },
      });
      assert.strictEqual(rBlocked.status, 403, `Expected 403 for ${blockedRole} on ${ep}, got ${rBlocked.status}`);
    }

    // Phase 7: Admin & Inspector logins -> allowed
    for (const allowedRole of ['inspector', 'admin', 'super_admin']) {
      const rAllowed = await fetch(`${baseUrl}${ep}`, {
        headers: { Authorization: `Bearer ${makeToken(allowedRole)}` },
      });
      assert.ok(rAllowed.status !== 401 && rAllowed.status !== 403, `${allowedRole} unexpectedly denied on ${ep}: ${rAllowed.status}`);
    }
  }

  console.log('✅ Phase 7 Leaderboard RBAC Test PASSED (4 endpoints × 7 auth states: Admin+Inspector allowed, Student/Faculty/CollegeAdmin/Anon blocked)');
  if (ownedServer) ownedServer.close();
  if (httpServer && httpServer.close) httpServer.close();
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ Phase 4 RBAC test failed:', err);
  process.exit(1);
});
