'use strict';

process.env.PORT = '0';
process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-mock-jwt-key-2026-xyz';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test-admin-jwt-key-2026-abc';

const assert = require('assert');
const jwt = require('jsonwebtoken');
const { io: socketClient } = require('socket.io-client');

const { supabase } = require('./dist/db/supabase');
const { httpServer } = require('./dist/index.js');

async function jsonReq(baseUrl, method, reqPath, body = null, headers = {}) {
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

(async () => {
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  console.log('================================================================');
  console.log('🔒 SINGLE-DEVICE EXAM LOCK & LIVE CAMERA INSPECTION TESTS');
  console.log('================================================================\n');

  let sock1 = null;
  let staffSock = null;

  try {
    const examCode = 'ZZ-LOCK-CAM-01';
    const ht = '28LOCK001';
    const adminToken = jwt.sign(
      { staff_id: 'ADM-LOCK', id: 'ADM-LOCK', username: 'admin', role: 'super_admin' },
      process.env.ADMIN_JWT_SECRET,
      { expiresIn: '1h' }
    );
    const stuToken = jwt.sign(
      { id: 'stu-lock-1', roll_number: ht, hall_ticket: ht, role: 'student' },
      process.env.JWT_SECRET,
      { expiresIn: '1h' }
    );

    await supabase.from('exam_codes').insert({
      id: 901,
      exam_code: examCode,
      exam_name: 'Single Device & Camera Lock Exam',
      subject: 'Reasoning',
      college_id: 98,
      duration_minutes: 60,
      is_active: true,
      is_launched: true,
      started_at: new Date().toISOString(),
      start_time: new Date(Date.now() - 60000).toISOString(),
      end_time: new Date(Date.now() + 3600000).toISOString(),
      total_questions: 1,
    });

    await supabase.from('questions_ec').insert({
      id: 'q-lock-1',
      exam_code: examCode,
      question: 'What is 2 + 2?',
      option_a: '3',
      option_b: '4',
      option_c: '5',
      option_d: '6',
      correct_answer: 'B',
      marks: 1,
      section: 'Reasoning Ability',
      question_type: 'mcq',
    });

    await supabase.from('students').insert({
      id: 'stu-lock-1',
      college_id: 98,
      name: 'Lock Test Student',
      roll_number: ht,
      hall_ticket: ht,
      email: 'lock001@test.local',
      is_verified: true,
    });

    // 1. Laptop 1 enters exam and connects socket
    const v1 = await jsonReq(
      baseUrl,
      'POST',
      '/api/verify-exam-entry',
      { hallTicket: ht, examCode, device_id: 'dev-laptop-1', tab_id: 'tab-1' },
      { Authorization: `Bearer ${stuToken}` }
    );
    assert.strictEqual(v1.status, 200, `Expected 200 for Laptop 1 entry, got ${v1.status}: ${JSON.stringify(v1.data)}`);
    assert.ok(v1.data.session_token, 'session_token returned');
    const tok1 = v1.data.session_token;
    const attId = v1.data.attempt_id;

    const s1 = await jsonReq(
      baseUrl,
      'GET',
      `/api/exam-code/${examCode}/start?hallTicket=${ht}&session_token=${encodeURIComponent(tok1)}&device_id=dev-laptop-1&tab_id=tab-1`
    );
    assert.strictEqual(s1.status, 200, `Expected 200 on Laptop 1 /start, got ${s1.status}: ${JSON.stringify(s1.data)}`);

    sock1 = socketClient(baseUrl, { transports: ['websocket'], forceNew: true });
    await new Promise((res, rej) => {
      sock1.on('connect', res);
      sock1.on('connect_error', rej);
      setTimeout(() => rej(new Error('sock1 timeout')), 5000);
    });
    let sock1Evicted = null;
    sock1.on('SESSION_EVICTED', (evt) => {
      sock1Evicted = evt;
    });
    sock1.emit('exam:join', {
      attemptId: attId,
      examCode,
      hallTicket: ht,
      sessionToken: tok1,
      deviceId: 'dev-laptop-1',
      tabId: 'tab-1',
    });
    await new Promise((r) => setTimeout(r, 250));
    console.log('  ✅ [1] Laptop 1 verified, started & bound to Socket.io');

    // 2. Laptop 2 blocked from verify-exam-entry AND /start while Laptop 1 is active
    const v2Blocked = await jsonReq(
      baseUrl,
      'POST',
      '/api/verify-exam-entry',
      { hallTicket: ht, examCode, device_id: 'dev-laptop-2', tab_id: 'tab-2' },
      { Authorization: `Bearer ${stuToken}` }
    );
    assert.strictEqual(v2Blocked.status, 409, `Expected 409 on 2nd laptop entry, got ${v2Blocked.status}`);
    assert.strictEqual(v2Blocked.data.code, 'CONCURRENT_DEVICE_ACTIVE');

    const s2Blocked = await jsonReq(
      baseUrl,
      'GET',
      `/api/exam-code/${examCode}/start?hallTicket=${ht}&device_id=dev-laptop-2&tab_id=tab-2`
    );
    assert.strictEqual(s2Blocked.status, 409, `Expected 409 on 2nd laptop /start, got ${s2Blocked.status}`);
    assert.strictEqual(s2Blocked.data.code, 'CONCURRENT_DEVICE_ACTIVE');
    console.log('  ✅ [2] Second laptop blocked with 409 CONCURRENT_DEVICE_ACTIVE on entry and /start');

    // 3. Same device refresh (Laptop 1) succeeds
    const s1Refresh = await jsonReq(
      baseUrl,
      'GET',
      `/api/exam-code/${examCode}/start?hallTicket=${ht}&session_token=${encodeURIComponent(tok1)}&device_id=dev-laptop-1&tab_id=tab-1`
    );
    assert.strictEqual(s1Refresh.status, 200, `Same-device refresh must succeed, got ${s1Refresh.status}`);
    console.log('  ✅ [3] Same-device refresh preserves access (200 OK)');

    // 4. Ephemeral Camera Snapshot (HTTP fallback + RAM cache + instant Socket replay to Admin/Inspector)
    const sampleJpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
    const camPost = await jsonReq(
      baseUrl,
      'POST',
      `/api/exam-code/${examCode}/cam-snapshot`,
      {
        examCode,
        hallTicket: ht,
        studentName: 'Lock Test Student',
        attemptId: attId,
        session_token: tok1,
        device_id: 'dev-laptop-1',
        currentSection: 'Reasoning Ability',
        faceStatus: 'ok',
        hasCamera: true,
        violationCount: 0,
        dataUrl: sampleJpeg,
      }
    );
    assert.strictEqual(camPost.status, 200);
    assert.strictEqual(camPost.data.stored_in_db, false);
    assert.strictEqual(camPost.data.accepted, true);

    const unauthCamGet = await jsonReq(baseUrl, 'GET', `/api/admin/exam-codes/${examCode}/cam-snapshots`);
    assert.strictEqual(unauthCamGet.status, 401, 'Unauthenticated access to live cameras must fail 401');

    const camGet = await jsonReq(
      baseUrl,
      'GET',
      `/api/admin/exam-codes/${examCode}/cam-snapshots`,
      null,
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(camGet.status, 200);
    assert.strictEqual(camGet.data.stored_in_db, false);
    assert.strictEqual(camGet.data.snapshots.length, 1);
    assert.strictEqual(camGet.data.snapshots[0].hallTicket, ht);
    assert.strictEqual(camGet.data.snapshots[0].hasCamera, true);

    // Staff joining monitor:join receives immediate cached cam:snapshot replay
    staffSock = socketClient(baseUrl, { transports: ['websocket'], forceNew: true });
    const replayedSnap = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('monitor:join did not replay cached cam:snapshot')), 5000);
      staffSock.on('cam:snapshot', (snap) => {
        if (snap && snap.hallTicket === ht && snap.hasCamera) {
          clearTimeout(t);
          resolve(snap);
        }
      });
      staffSock.on('connect', () => {
        staffSock.emit('monitor:join', { examCode, token: adminToken });
      });
    });
    assert.strictEqual(replayedSnap.hallTicket, ht);
    assert.strictEqual(replayedSnap.dataUrl, sampleJpeg);
    console.log('  ✅ [4] Ephemeral RAM camera snapshot works over HTTP & Socket monitor:join (stored_in_db: false)');

    // 5. Admin clears device lock -> Laptop 2 takes over -> Laptop 1 receives Socket SESSION_EVICTED & timer-state eviction
    const relRes = await jsonReq(
      baseUrl,
      'POST',
      `/api/admin/exam-codes/${examCode}/release-device`,
      { hallTicket: ht },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(relRes.status, 200);

    const v2 = await jsonReq(
      baseUrl,
      'POST',
      '/api/verify-exam-entry',
      { hallTicket: ht, examCode, device_id: 'dev-laptop-2', tab_id: 'tab-2' },
      { Authorization: `Bearer ${stuToken}` }
    );
    assert.strictEqual(v2.status, 200, `Expected 200 after release-device, got ${v2.status}`);
    const tok2 = v2.data.session_token;
    assert.notStrictEqual(tok2, tok1);

    await new Promise((r) => setTimeout(r, 250));
    assert.ok(sock1Evicted && sock1Evicted.code === 'SESSION_EVICTED', 'Laptop 1 socket received immediate SESSION_EVICTED push');

    const tsOld = await jsonReq(
      baseUrl,
      'GET',
      `/api/exam-code/${examCode}/timer-state?attemptId=${encodeURIComponent(attId)}&session_token=${encodeURIComponent(tok1)}`
    );
    assert.strictEqual(tsOld.data.evicted, true);
    assert.strictEqual(tsOld.data.code, 'SESSION_EVICTED');

    const saveOld = await jsonReq(
      baseUrl,
      'POST',
      `/api/exam-code/${examCode}/save-answer`,
      { attemptId: attId, question_id: 'q-lock-1', answer: 'B', session_token: tok1 }
    );
    assert.strictEqual(saveOld.status, 409);
    assert.strictEqual(saveOld.data.code, 'SESSION_EVICTED');
    console.log('  ✅ [5] Device transfer evicts Laptop 1 immediately via Socket, /timer-state, and /save-answer (409 SESSION_EVICTED)');

    console.log('\n🎉 ALL SINGLE-DEVICE LOCK & LIVE CAMERA INSPECTION TESTS PASSED!\n');
    process.exitCode = 0;
  } finally {
    try { sock1?.disconnect(); } catch {}
    try { staffSock?.disconnect(); } catch {}
    try { httpServer?.close(); } catch {}
    setTimeout(() => process.exit(process.exitCode || 0), 150);
  }
})().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
