'use strict';

process.env.PORT = '0';
process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test-admin-jwt-key-2026-abc';

const assert = require('assert');
const http = require('http');
const jwt = require('jsonwebtoken');
const { Readable } = require('stream');

const { supabase } = require('./dist/db/supabase');
const { formatUserDbError } = require('./dist/utils/questionNormalize');

let app;
let server;

async function request(method, reqPath, body = null, headers = {}) {
  return new Promise((resolve) => {
    const payload = body ? JSON.stringify(body) : '';
    const socket = new Readable({ read() {} });
    socket.remoteAddress = '127.0.0.1';
    socket.encrypted = false;
    socket.destroy = () => {};

    const req = new http.IncomingMessage(socket);
    req.method = method.toUpperCase();
    req.url = reqPath;
    const normalizedHeaders = {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(payload)),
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

  console.log('================================================================');
  console.log('🛡️ FOCUS 2 & 3 VERIFICATION: ID/CODE RESOLUTION, EDIT & ERRORS');
  console.log('================================================================\n');

  const adminToken = jwt.sign(
    { staff_id: 'ADM-F2', id: 'ADM-F2', username: 'superadmin', role: 'super_admin' },
    process.env.ADMIN_JWT_SECRET,
    { expiresIn: '1h' }
  );
  const authHdr = { Authorization: `Bearer ${adminToken}` };

  // Seed integer-ID exam_code row (reproducing "Exam not found" when ExamControl sends ec.id)
  const ecCode = 'ZZ-FOCUS2-215';
  await supabase.from('exam_codes').insert({
    id: 215,
    exam_code: ecCode,
    exam_name: 'Focus 2 Numeric ID Exam',
    subject: 'Aptitude',
    college_id: 98,
    duration_minutes: 60,
    is_active: false,
    is_launched: false,
    results_published: false,
    is_leaderboard_public: false,
  });

  // 1. Toggle option via numeric exam_codes.id (215) -> must succeed and update DB
  const optRes = await request(
    'PATCH',
    '/api/admin/exams/215/settings',
    { results_published: true, shuffle_options: true, leaderboard_enabled: true },
    authHdr
  );
  assert.strictEqual(optRes.status, 200, `Expected 200 on numeric id settings, got ${optRes.status}: ${JSON.stringify(optRes.data)}`);
  assert.strictEqual(optRes.data.exam.results_published, true);
  assert.strictEqual(optRes.data.exam.is_leaderboard_public, true);
  console.log('  ✅ [1] PATCH /api/admin/exams/215/settings works with numeric exam_codes.id (no 404 Exam not found)');

  // 2. Activate / deactivate via numeric exam_codes.id (215)
  const actRes = await request('PATCH', '/api/admin/exams/215/activate', { is_active: true }, authHdr);
  assert.strictEqual(actRes.status, 200, `Expected 200 on numeric id activate, got ${actRes.status}: ${JSON.stringify(actRes.data)}`);
  assert.strictEqual(actRes.data.exam.is_active, true);
  console.log('  ✅ [2] PATCH /api/admin/exams/215/activate works with numeric exam_codes.id');

  // 3. Static result publishing (/api/admin/results/toggle-publish) updates existing exam and returns clean 404 on unknown
  const pubRes = await request('POST', '/api/admin/results/toggle-publish', { examCode: ecCode, publish: false }, authHdr);
  assert.strictEqual(pubRes.status, 200);
  assert.strictEqual(pubRes.data.results_published, false);

  const missingPub = await request('POST', '/api/admin/results/toggle-publish', { examCode: 'NON-EXISTENT-999', publish: true }, authHdr);
  assert.strictEqual(missingPub.status, 404);
  assert.ok(!/undefined|\[code=/i.test(missingPub.data.error), 'Missing exam 404 must be friendly without raw DB codes');
  console.log('  ✅ [3] POST /api/admin/results/toggle-publish verifies exam presence & returns friendly 404 when missing');

  // 4. Question option edit works cleanly and returns 404 on missing question ID
  await supabase.from('questions_ec').insert({
    id: 'q-f2-edit-1',
    exam_code: ecCode,
    question: 'What is 2 + 2?',
    option_a: '3',
    option_b: '4',
    option_c: '5',
    option_d: '6',
    correct_answer: 'B',
    marks: 1,
    section: '01 Reasoning Ability',
    question_type: 'mcq',
  });
  const qUpdRes = await request(
    'PATCH',
    '/api/admin/questions/q-f2-edit-1',
    { option_b: '4 (corrected)', correct_answer: 'B', confirm_live_exam: true },
    authHdr
  );
  assert.strictEqual(qUpdRes.status, 200, `Question edit failed: ${JSON.stringify(qUpdRes.data)}`);
  assert.strictEqual(qUpdRes.data.question.option_b, '4 (corrected)');

  const qMissing = await request('PATCH', '/api/admin/questions/q-missing-999', { option_a: 'X' }, authHdr);
  assert.strictEqual(qMissing.status, 404);
  console.log('  ✅ [4] Question option edit updates option cleanly and reports 404 on missing ID');

  // 5. formatUserDbError hides raw SQL codes / details
  const friendlyDup = formatUserDbError({ code: '23505', message: 'duplicate key value violates unique constraint "uq_test"' });
  assert.ok(!friendlyDup.includes('23505') && !friendlyDup.includes('uq_test'));
  const friendlySyntax = formatUserDbError({ code: '22P02', message: 'invalid input syntax for type integer: ""' });
  assert.ok(!friendlySyntax.includes('22P02') && !friendlySyntax.includes('invalid input syntax'));
  console.log('  ✅ [5] formatUserDbError strips raw PostgreSQL codes, constraint names, and SQL fragments');

  console.log('\n🎉 ALL FOCUS 2 & 3 VERIFICATION CHECKS PASSED!');
  if (server && server.close) server.close();
  process.exit(0);
})().catch((err) => {
  console.error('❌ Test failed:', err);
  if (server && server.close) server.close();
  process.exit(1);
});
