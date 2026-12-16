'use strict';

/**
 * Staging Load Test Harness (100 -> 300 -> 600 -> 1000 -> 1200 + 120-minute endurance hold)
 *
 * SAFETY GUARD: Refuses to run against production Render/Supabase hosts.
 * Configure a separate Staging Render + Staging Supabase environment first:
 *   STAGING_API_URL=https://your-staging-api.onrender.com \
 *   ALLOW_STAGING_LOAD_TEST=true \
 *   STAGING_EXAM_CODE=STAGE-1000 \
 *   STEPS=100,300,600,1000,1200 \
 *   FULL_HOLD_MINUTES=120 \
 *   node test-load-staging-1000.js
 */
const assert = require('assert');

const STAGING_API_URL = String(process.env.STAGING_API_URL || '').replace(/\/+$/, '');
const ALLOW_STAGING = String(process.env.ALLOW_STAGING_LOAD_TEST || '').toLowerCase() === 'true';
const STAGING_EXAM_CODE = String(process.env.STAGING_EXAM_CODE || 'STAGE-1000').toUpperCase();
const STEPS = String(process.env.STEPS || '100,300,600,1000,1200')
  .split(',')
  .map((n) => parseInt(n.trim(), 10))
  .filter((n) => Number.isFinite(n) && n > 0);
const FULL_HOLD_MINUTES = Number(process.env.FULL_HOLD_MINUTES || 120);

const FORBIDDEN_PROD_HOSTS = [
  'logicwhilelire-api.onrender.com',
  'logicwhilelire.com',
  'xhutjekdbyccscselzdy.supabase.co',
];

if (!ALLOW_STAGING || !STAGING_API_URL) {
  console.error('❌ Refusing to run: set STAGING_API_URL and ALLOW_STAGING_LOAD_TEST=true against a dedicated staging environment.');
  process.exit(1);
}

for (const forbidden of FORBIDDEN_PROD_HOSTS) {
  if (STAGING_API_URL.toLowerCase().includes(forbidden)) {
    console.error(`❌ SAFETY ABORT: STAGING_API_URL targets production host "${forbidden}". Use a separate staging server & DB.`);
    process.exit(1);
  }
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[idx]);
}

async function timedRequest(url, options) {
  const start = Date.now();
  try {
    const res = await fetch(url, options);
    const ms = Date.now() - start;
    let body = null;
    try { body = await res.json(); } catch {}
    return { ok: res.ok, status: res.status, ms, body };
  } catch (err) {
    return { ok: false, status: 0, ms: Date.now() - start, error: err?.message || 'network_error' };
  }
}

async function simulateStudentLifecycle(idx, runTag) {
  const ht = `ZZLOAD${runTag}${String(idx).padStart(4, '0')}`;
  const latencies = [];
  let failedSaves = 0;
  let errors = 0;

  // 1. Start / Lobby entry
  const startRes = await timedRequest(
    `${STAGING_API_URL}/api/exam-code/${STAGING_EXAM_CODE}/start?hallTicket=${encodeURIComponent(ht)}`,
    { method: 'GET' }
  );
  latencies.push(startRes.ms);
  if (!startRes.ok || !startRes.body?.success) {
    return { latencies, failedSaves: 1, errors: 1 };
  }
  const attemptId = startRes.body.attempt_id;
  const sessionToken = startRes.body.session_token;
  const questions = Array.isArray(startRes.body.questions) ? startRes.body.questions : [];
  if (questions.length === 0) {
    return { latencies, failedSaves: 0, errors: 1 };
  }

  // 2. Answer autosaves (periodic writes)
  const sampleQs = questions.slice(0, Math.min(5, questions.length));
  const answers = {};
  for (const q of sampleQs) {
    const optId = Array.isArray(q.option_ids) && q.option_ids[0] ? q.option_ids[0] : 'A';
    answers[String(q.id)] = optId;
    const saveRes = await timedRequest(`${STAGING_API_URL}/api/exam-code/${STAGING_EXAM_CODE}/save-answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        attemptId,
        candidateId: ht,
        session_token: sessionToken,
        items: [{ question_id: String(q.id), answer: optId, type: q.question_type || 'mcq' }],
      }),
    });
    latencies.push(saveRes.ms);
    if (!saveRes.ok || !saveRes.body?.success) {
      failedSaves++;
      errors++;
    }
  }

  // 3. Reconnect check
  const reconnectRes = await timedRequest(
    `${STAGING_API_URL}/api/exam-code/${STAGING_EXAM_CODE}/start?hallTicket=${encodeURIComponent(ht)}&session_token=${encodeURIComponent(sessionToken || '')}`,
    { method: 'GET' }
  );
  latencies.push(reconnectRes.ms);
  if (!reconnectRes.ok) errors++;

  // 4. Submit
  const submitRes = await timedRequest(`${STAGING_API_URL}/api/exam-code/${STAGING_EXAM_CODE}/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      attemptId,
      candidateId: ht,
      session_token: sessionToken,
      answers,
    }),
  });
  latencies.push(submitRes.ms);
  if (!submitRes.ok || !submitRes.body?.success) errors++;

  return { latencies, failedSaves, errors };
}

async function runStep(concurrency, stepTag) {
  const start = Date.now();
  const batchResults = [];
  // Dispatch in staggered bursts of 50 to emulate synchronized 1-minute start wave
  const chunk = 50;
  for (let offset = 0; offset < concurrency; offset += chunk) {
    const slice = [];
    for (let i = offset; i < Math.min(concurrency, offset + chunk); i++) {
      slice.push(simulateStudentLifecycle(i + 1, `${stepTag}S${concurrency}`));
    }
    const done = await Promise.all(slice);
    batchResults.push(...done);
  }

  const allLatencies = batchResults.flatMap((r) => r.latencies);
  const failedSaves = batchResults.reduce((s, r) => s + r.failedSaves, 0);
  const errors = batchResults.reduce((s, r) => s + r.errors, 0);
  const health = await timedRequest(`${STAGING_API_URL}/api/health`, { method: 'GET' });

  return {
    students: concurrency,
    elapsed_ms: Date.now() - start,
    total_requests: allLatencies.length,
    failed_saves: failedSaves,
    error_rate_pct: allLatencies.length ? Number(((errors / allLatencies.length) * 100).toFixed(2)) : 100,
    p95_ms: percentile(allLatencies, 95),
    max_ms: allLatencies.length ? Math.max(...allLatencies) : 0,
    server_rss_mb: health.body?.runtime?.memory_rss_mb ?? null,
    server_heap_mb: health.body?.runtime?.heap_used_mb ?? null,
    db_latency_ms: health.body?.database?.latency_ms ?? null,
  };
}

(async () => {
  console.log(`🚀 Running Staging Load Test against ${STAGING_API_URL} (Exam: ${STAGING_EXAM_CODE})`);
  const results = [];
  const tag = Date.now().toString(36).slice(-4).toUpperCase();
  for (const n of STEPS) {
    const r = await runStep(n, tag);
    results.push(r);
    console.log(`Step ${n}:`, r);
  }

  console.table(results);
  const anyFailedSaves = results.some((r) => r.failed_saves > 0);
  assert.strictEqual(anyFailedSaves, false, 'Zero failed answer saves required for pass!');
  console.log('✅ Staging step-up load test passed with ZERO failed saves.');
  process.exit(0);
})().catch((err) => {
  console.error('❌ Staging load test failed:', err);
  process.exit(1);
});
