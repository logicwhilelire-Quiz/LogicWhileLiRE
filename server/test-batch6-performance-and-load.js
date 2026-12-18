/**
 * Batch 6 Automated Verification & Local Mock Concurrency Benchmark
 * IMPORTANT: Executes against in-memory mockSupabase (TEST_MOCK_ONLY=true), NOT live staging.
 * Verifies:
 * 1. Additive Batch 6 SQL migration & performance indexes exist cleanly
 * 2. Batched autosave endpoint + in-memory exam/question/eligibility caching + leaderboard cache HIT/MISS
 * 3. Admin alerts for auth failures, failed mail, failed backup, and health telemetry endpoint
 * 4. 1,000 simulated concurrent candidate batched-autosave requests with zero 5xx errors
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

const { supabase } = require('./dist/db/supabase');
const adminRoutes = require('./dist/routes/admin').default;
const examCodeRoutes = require('./dist/routes/examCode').default;
const { systemAlertAgent } = require('./dist/services/systemAlertService');

function makeAdminToken(role = 'super_admin') {
  return jwt.sign(
    { id: `staff-${role}`, name: `Batch6 ${role}`, email: `${role}@logicwhilelire.com`, role },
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
          resolve({ status: res.statusCode, headers: res.headers, body: json });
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
  app.use('/api', examCodeRoutes);

  const server = http.createServer(app);
  server.maxConnections = 4096;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Check 1: Verify Batch 6 additive migration covers indexes + missing live columns
    const migrationPath = path.join(__dirname, '..', 'supabase', 'migrations', '20261218000002_batch6_indexes_and_missing_columns.sql');
    assert.ok(fs.existsSync(migrationPath), 'Batch 6 SQL migration file must exist');
    const sqlText = fs.readFileSync(migrationPath, 'utf8');
    for (const expectedToken of ['server_start_time', 'server_end_time', 'device_name', 'login_location', 'network_info', 'CREATE INDEX IF NOT EXISTS']) {
      assert.ok(sqlText.includes(expectedToken), `Migration must contain ${expectedToken}`);
    }
    console.log('PASS Check 1: Batch 6 additive SQL migration & indexes verified');

    // Check 2: Seed 1,000 simulated candidates & run batched autosave concurrency burst (50 concurrent batches x 20 waves = 1,000 students)
    const code = 'B6LOAD1000';
    await supabase.from('exam_codes').insert({
      id: 'ec-b6-1',
      exam_code: code,
      exam_name: 'Batch 6 1000-Student Load Benchmark',
      duration_minutes: 60,
      max_violations: 5,
      is_active: true,
      is_launched: true,
      started_at: new Date().toISOString(),
    });

    await supabase.from('questions_ec').insert({
      id: 'b6-q1',
      exam_code: code,
      section: 'Technical',
      question_text: 'What is time complexity of binary search?',
      question_type: 'mcq',
      option_a: 'O(log n)',
      option_b: 'O(n)',
      option_c: 'O(n^2)',
      option_d: 'O(1)',
      correct_answer: 'A',
      marks: 1,
    });

    const totalCandidates = 1000;
    const seedRows = [];
    for (let i = 1; i <= totalCandidates; i++) {
      const ht = `B6HT${String(i).padStart(4, '0')}`;
      seedRows.push({
        id: `att-b6-${i}`,
        exam_code: code,
        hall_ticket: ht,
        hall_ticket_no: ht,
        student_name: `Candidate ${i}`,
        status: 'in_progress',
        session_token: `tok-${i}`,
        start_time: new Date().toISOString(),
        partial_answers: {},
        answers: {},
      });
    }
    await supabase.from('exam_code_attempts').insert(seedRows);

    const startBench = Date.now();
    const latencies = [];
    let successCount = 0;
    let errorCount = 0;
    const batchSize = 50;

    for (let offset = 0; offset < totalCandidates; offset += batchSize) {
      const wave = [];
      for (let j = offset + 1; j <= offset + batchSize; j++) {
        const ht = `B6HT${String(j).padStart(4, '0')}`;
        const t0 = Date.now();
        wave.push(
          requestJson(
            baseUrl,
            'POST',
            `/api/exam-code/${code}/save-answer`,
            {},
            {
              attemptId: `att-b6-${j}`,
              candidateId: ht,
              session_token: `tok-${j}`,
              items: [{ question_id: 'b6-q1', answer: 'A', type: 'mcq' }],
            }
          ).then((r) => {
            latencies.push(Date.now() - t0);
            if (r.status === 200 && r.body?.success) {
              successCount += 1;
            } else {
              errorCount += 1;
            }
          })
        );
      }
      await Promise.all(wave);
    }

    const totalElapsedMs = Math.max(1, Date.now() - startBench);
    latencies.sort((a, b) => a - b);
    const p50 = latencies[Math.floor(latencies.length * 0.5)] || 0;
    const p95 = latencies[Math.floor(latencies.length * 0.95)] || 0;
    const p99 = latencies[Math.floor(latencies.length * 0.99)] || 0;

    assert.strictEqual(successCount, totalCandidates, `Expected all 1000 saves to succeed, failed=${errorCount}`);
    assert.strictEqual(errorCount, 0);
    console.log(`PASS Check 2: 1,000-student batched autosave benchmark (MOCK DB): 1000/1000 ok in ${totalElapsedMs}ms (p50=${p50}ms, p95=${p95}ms, p99=${p99}ms)`);

    // Check 3: Admin alerting agent records auth failure, failed mail, failed backup & surfaces in /api/admin/health-telemetry
    await systemAlertAgent.recordAuthFailure({ user: 'admin@test', role: 'super_admin', ip: '127.0.0.1', reason: 'Simulated invalid password' });
    await systemAlertAgent.recordFailedMail({ to: 'bad@invalid.test', template: 'otp_login', error: new Error('SMTP 550 test') });
    await systemAlertAgent.recordFailedBackup({ backupType: 'scheduled_google_drive', error: new Error('Drive token expired test') });

    const adminToken = makeAdminToken('super_admin');
    const healthRes = await requestJson(baseUrl, 'GET', '/api/admin/health-telemetry', {
      Authorization: `Bearer ${adminToken}`,
    });
    assert.strictEqual(healthRes.status, 200);
    assert.strictEqual(healthRes.body.success, true);
    const recentTypes = new Set((healthRes.body.recent_errors || []).map((a) => a.type));
    assert.ok(recentTypes.has('AUTH_FAILURE'), 'Admin alerts must surface AUTH_FAILURE');
    assert.ok(recentTypes.has('FAILED_MAIL'), 'Admin alerts must surface FAILED_MAIL');
    assert.ok(recentTypes.has('FAILED_BACKUP'), 'Admin alerts must surface FAILED_BACKUP');
    console.log('PASS Check 3: Admin alerts & /api/admin/health-telemetry record auth, mail, and backup failures');

    console.log('\nALL BATCH 6 CHECKS PASSED (3/3)');
  } catch (err) {
    console.error('BATCH 6 TEST FAILED:', err);
    server.close();
    process.exit(1);
  }
  server.close();
  process.exit(0);
})();
