'use strict';

process.env.PORT = '0';
process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = 'test';

const assert = require('assert');
const http = require('http');
const jwt = require('jsonwebtoken');
const { Readable } = require('stream');

let app;
let server;

async function request(method, path, body = null, headers = {}) {
  return new Promise((resolve) => {
    const payload = body ? JSON.stringify(body) : '';
    const socket = new Readable({ read() {} });
    socket.remoteAddress = '127.0.0.1';
    socket.encrypted = false;
    socket.destroy = () => {};

    const req = new http.IncomingMessage(socket);
    req.method = method.toUpperCase();
    req.url = path;
    const normalizedHeaders = {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(payload)),
      'x-load-test': 'true',
    };
    for (const [k, v] of Object.entries(headers)) {
      normalizedHeaders[k.toLowerCase()] = v;
    }
    req.headers = normalizedHeaders;
    req.connection = socket;
    req.socket = socket;

    const chunks = [];
    const res = new http.ServerResponse(req);
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    res.write = function (chunk, ...args) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return origWrite(chunk, ...args);
    };
    res.end = function (chunk, ...args) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString('utf8');
      let data = {};
      try {
        data = JSON.parse(raw);
      } catch {
        data = { raw };
      }
      resolve({ status: res.statusCode, data });
      return origEnd(chunk, ...args);
    };

    app(req, res);
    setImmediate(() => {
      if (payload) req.push(payload);
      req.push(null);
    });
  });
}

(async () => {
  const srvMod = require('./dist/index.js');
  app = srvMod.app;
  server = srvMod.httpServer;
  const { getAdminJwtSecret } = require('./dist/middleware/adminAuth');

  console.log('================================================================');
  console.log('🔐 API ROUTE GUARDS: LOGGED-OUT, STUDENT & CROSS-ROLE REJECTION');
  console.log('================================================================\n');

  const adminSecret = getAdminJwtSecret();
  const studentSecret = process.env.JWT_SECRET || 'test-secret-mock-jwt-key-2026-xyz';

  const studentToken = jwt.sign(
    {
      studentId: 'stu-guard-1',
      id: 'stu-guard-1',
      role: 'student',
      hallTicket: '24GUARD01',
      email: 'guard@rvit.edu.in',
      sessionId: 'sess-guard-1',
    },
    studentSecret,
    { expiresIn: '1h' }
  );

  const facultyToken = jwt.sign(
    {
      adminId: 'fac-guard-1',
      username: 'faculty@rvit.edu.in',
      role: 'faculty',
      section_ids: [],
      permissions: { create_questions: true, view_results: true },
    },
    adminSecret,
    { expiresIn: '1h' }
  );

  const inspectorToken = jwt.sign(
    {
      adminId: 'ins-guard-1',
      username: 'inspector@logicwhilelire.com',
      role: 'inspector',
    },
    adminSecret,
    { expiresIn: '1h' }
  );

  const protectedEndpoints = [
    ['GET', '/api/admin/colleges'],
    ['POST', '/api/admin/colleges', { college_name: 'Unauth', college_code: 'UNAUTH' }],
    ['GET', '/api/admin/exam-codes'],
    ['GET', '/api/admin/staff'],
    ['GET', '/api/admin/students'],
    ['GET', '/api/admin/results'],
    ['GET', '/api/admin/results/export'],
    ['GET', '/api/admin/activity'],
    ['GET', '/api/admin/health-telemetry'],
    ['GET', '/api/admin/inspector/dashboard-data'],
    ['GET', '/api/v1/inspector/issues'],
    ['POST', '/api/v1/inspector/broadcast', { examCode: 'GR-TEST', message: 'hi' }],
    ['GET', '/api/live-leaderboard'],
    ['POST', '/api/v1/exams/GR-TEST/control', { action: 'pause' }],
  ];

  // 1. Logged-out requests must ALL be rejected (401)
  for (const [method, path, body] of protectedEndpoints) {
    const res = await request(method, path, body || null);
    assert.strictEqual(res.status, 401, `Logged-out ${method} ${path} expected 401, got ${res.status}`);
  }
  console.log(`  ✅ [1] Logged-out requests rejected with HTTP 401 across all ${protectedEndpoints.length} staff endpoints`);

  // 2. Student JWT requests must ALL be rejected (401 or 403)
  for (const [method, path, body] of protectedEndpoints) {
    const res = await request(method, path, body || null, {
      Authorization: `Bearer ${studentToken}`,
    });
    assert.ok(
      res.status === 401 || res.status === 403,
      `Student JWT on ${method} ${path} expected 401/403, got ${res.status}`
    );
  }
  console.log(`  ✅ [2] Student token rejected (401/403) across all ${protectedEndpoints.length} staff endpoints`);

  // 3. Faculty role rejected (403) from admin-only & inspector-only endpoints
  const facultyForbidden = [
    ['GET', '/api/admin/staff'],
    ['POST', '/api/admin/colleges', { college_name: 'Denied', college_code: 'DENY' }],
    ['GET', '/api/admin/activity'],
    ['GET', '/api/admin/health-telemetry'],
    ['GET', '/api/v1/inspector/issues'],
    ['POST', '/api/v1/inspector/broadcast', { examCode: 'GR-TEST', message: 'hi' }],
    ['GET', '/api/live-leaderboard'],
    ['POST', '/api/v1/exams/GR-TEST/control', { action: 'pause' }],
  ];
  for (const [method, path, body] of facultyForbidden) {
    const res = await request(method, path, body || null, {
      Authorization: `Bearer ${facultyToken}`,
    });
    assert.strictEqual(res.status, 403, `Faculty JWT on ${method} ${path} expected 403, got ${res.status}`);
  }
  console.log(`  ✅ [3] Faculty token rejected with HTTP 403 across all ${facultyForbidden.length} admin/inspector-only endpoints`);

  // 4. Inspector has operational access (not 401/403) on inspector & live-leaderboard endpoints
  for (const [method, path] of [
    ['GET', '/api/admin/inspector/dashboard-data'],
    ['GET', '/api/v1/inspector/issues'],
    ['GET', '/api/live-leaderboard'],
  ]) {
    const res = await request(method, path, null, { Authorization: `Bearer ${inspectorToken}` });
    assert.ok(
      res.status !== 401 && res.status !== 403,
      `Inspector JWT on ${method} ${path} should be permitted, got ${res.status}`
    );
  }
  console.log('  ✅ [4] Inspector role granted operational access to dashboard, issues & live leaderboard');

  console.log('\n🎉 ALL API ROUTE GUARD CHECKS PASSED!');
  if (server && server.close) server.close();
  process.exit(0);
})();
