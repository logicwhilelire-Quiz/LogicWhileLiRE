#!/usr/bin/env node
/**
 * LogicWhile LiRE — Staging 1,000-User End-to-End Load Test
 * Simulates 1,000 candidates performing:
 *   1. Entry verification (/api/verify-exam-entry)
 *   2. Lobby check (/api/exam-code/:code/lobby-stats)
 *   3. Exam start (/api/exam-code/:code/start)
 *   4. Batched answer autosave (/api/exam-code/:code/save-answer)
 *   5. Final submission (/api/exam-code/:code/submit)
 *
 * SAFETY GUARD: Refuses to run unless --url=<staging-url> and --confirm-staging are provided,
 * and rejects production domains unless explicitly overridden.
 *
 * Usage:
 *   node server/scripts/staging-load-1000.js --url=https://staging-api.example.com --exam-code=STG-LOAD-1000 --users=1000 --concurrency=50 --confirm-staging
 */

const args = process.argv.slice(2);
function getArg(name, fallback = '') {
  const pref = `--${name}=`;
  const hit = args.find((a) => a.startsWith(pref));
  return hit ? hit.slice(pref.length).trim() : fallback;
}
function hasFlag(name) {
  return args.includes(`--${name}`);
}

const TARGET_URL = getArg('url').replace(/\/+$/, '');
const EXAM_CODE = getArg('exam-code').toUpperCase();
const TOTAL_USERS = Math.max(1, parseInt(getArg('users', '1000'), 10) || 1000);
const CONCURRENCY = Math.max(1, Math.min(200, parseInt(getArg('concurrency', '50'), 10) || 50));
const CONFIRM_STAGING = hasFlag('confirm-staging');
const ALLOW_MAIL = hasFlag('allow-mail');

const BLOCKED_PROD_HOSTS = ['logicwhilelire.com', 'logicwhilequiz.com', 'logicwhilelire-api.onrender.com'];

if (!TARGET_URL || !EXAM_CODE || !CONFIRM_STAGING) {
  console.error(
    'Usage:\n  node server/scripts/staging-load-1000.js --url=https://<YOUR_STAGING_URL> --exam-code=<STG_CODE> --users=1000 --concurrency=50 --confirm-staging'
  );
  process.exit(1);
}

let parsedHost = '';
try {
  parsedHost = new URL(TARGET_URL).hostname.toLowerCase();
} catch {
  console.error(`Invalid --url provided: ${TARGET_URL}`);
  process.exit(1);
}

if (
  BLOCKED_PROD_HOSTS.some((h) => parsedHost === h || (parsedHost.endsWith(`.${h}`) && !parsedHost.includes('staging')))
) {
  console.error(`REFUSED: Target host "${parsedHost}" appears to be a production endpoint. Run this script ONLY against STAGING.`);
  process.exit(1);
}

async function runHealthPreflight() {
  const res = await fetch(`${TARGET_URL}/api/health`, { method: 'GET' });
  if (!res.ok) {
    throw new Error(`Staging health probe failed with HTTP ${res.status}`);
  }
  const health = await res.json();
  const appEnv = String(health?.app_env || '').toLowerCase();
  if (appEnv !== 'staging') {
    throw new Error(
      `REFUSED: Target /api/health reported app_env="${appEnv || 'unknown'}" (expected "staging"). Set APP_ENV=staging on your staging server before running the load test.`
    );
  }
  if (health?.outbound_mail_disabled !== true && !ALLOW_MAIL) {
    throw new Error(
      'REFUSED: Target /api/health has outbound email enabled (outbound_mail_disabled !== true). Set DISABLE_OUTBOUND_MAIL=true on staging so 1,000 test users do not burn email quota (or pass --allow-mail to override intentionally).'
    );
  }
  console.log(`Preflight OK: app_env=${health.app_env}, outbound_mail_disabled=${health.outbound_mail_disabled}, db=${health?.database?.mode || 'unknown'}`);
}

async function httpJson(method, path, body = null) {
  const t0 = Date.now();
  const res = await fetch(`${TARGET_URL}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'x-load-test': 'staging-1000-check',
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const latencyMs = Date.now() - t0;
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, latencyMs, data };
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx];
}

async function simulateCandidate(index) {
  const hallTicket = `STGLOAD${String(index).padStart(4, '0')}`;
  const metrics = { errors: 0, fiveXx: 0, dataLost: 0, latencies: [] };

  // 1. Verify exam entry
  const v = await httpJson('POST', '/api/verify-exam-entry', { hallTicket, examCode: EXAM_CODE });
  metrics.latencies.push(v.latencyMs);
  if (!v.ok || !v.data?.success) {
    metrics.errors += 1;
    if (v.status >= 500) metrics.fiveXx += 1;
    return metrics;
  }

  // 2. Lobby check
  const l = await httpJson('GET', `/api/exam-code/${encodeURIComponent(EXAM_CODE)}/lobby-stats`);
  metrics.latencies.push(l.latencyMs);
  if (!l.ok) {
    metrics.errors += 1;
    if (l.status >= 500) metrics.fiveXx += 1;
  }

  // 3. Start attempt
  const st = await httpJson('POST', `/api/exam-code/${encodeURIComponent(EXAM_CODE)}/start`, {
    hallTicket,
    studentName: `Staging Load User ${index}`,
  });
  metrics.latencies.push(st.latencyMs);
  if (!st.ok || !st.data?.session_token || !Array.isArray(st.data?.questions) || st.data.questions.length === 0) {
    metrics.errors += 1;
    if (st.status >= 500) metrics.fiveXx += 1;
    return metrics;
  }

  const firstQ = st.data.questions[0];
  const attemptId = st.data.attempt_id || st.data.attemptId;
  const sessionToken = st.data.session_token;
  const chosenOpt = Array.isArray(firstQ.options) && firstQ.options[0]?.option_id ? firstQ.options[0].option_id : 'A';

  // 4. Batched autosave
  const sv = await httpJson('POST', `/api/exam-code/${encodeURIComponent(EXAM_CODE)}/save-answer`, {
    attemptId,
    candidateId: hallTicket,
    session_token: sessionToken,
    items: [{ question_id: firstQ.id, answer: chosenOpt, type: 'mcq' }],
  });
  metrics.latencies.push(sv.latencyMs);
  if (!sv.ok || !sv.data?.success) {
    metrics.errors += 1;
    if (sv.status >= 500) metrics.fiveXx += 1;
  }

  // 5. Submit & verify persisted answer count / payload
  const sub = await httpJson('POST', `/api/exam-code/${encodeURIComponent(EXAM_CODE)}/submit`, {
    attemptId,
    hallTicket,
    candidateId: hallTicket,
    session_token: sessionToken,
    answers: { [firstQ.id]: chosenOpt },
    timeTakenSeconds: 45,
  });
  metrics.latencies.push(sub.latencyMs);
  if (!sub.ok || !sub.data?.success) {
    metrics.errors += 1;
    if (sub.status >= 500) metrics.fiveXx += 1;
  } else if (Number(sub.data?.correct_count || 0) + Number(sub.data?.wrong_count || 0) === 0 && !sub.data?.alreadySubmitted) {
    metrics.dataLost += 1;
  }

  return metrics;
}

(async () => {
  await runHealthPreflight();
  console.log('================================================================');
  console.log(`LogicWhile LiRE — Staging Load Test (${TOTAL_USERS} users, concurrency=${CONCURRENCY})`);
  console.log(`Target Staging API : ${TARGET_URL}`);
  console.log(`Exam Code          : ${EXAM_CODE}`);
  console.log('================================================================');

  const tStart = Date.now();
  const allLatencies = [];
  let totalErrors = 0;
  let totalFiveXx = 0;
  let totalDataLoss = 0;
  let completedUsers = 0;

  for (let offset = 1; offset <= TOTAL_USERS; offset += CONCURRENCY) {
    const batch = [];
    for (let u = offset; u < offset + CONCURRENCY && u <= TOTAL_USERS; u++) {
      batch.push(simulateCandidate(u));
    }
    const results = await Promise.all(batch);
    for (const r of results) {
      completedUsers += 1;
      totalErrors += r.errors;
      totalFiveXx += r.fiveXx;
      totalDataLoss += r.dataLost;
      allLatencies.push(...r.latencies);
    }
  }

  const durationMs = Date.now() - tStart;
  allLatencies.sort((a, b) => a - b);
  const totalRequests = allLatencies.length;
  const errorRatePct = totalRequests > 0 ? (totalErrors / totalRequests) * 100 : 100;
  const p50 = percentile(allLatencies, 0.5);
  const p95 = percentile(allLatencies, 0.95);
  const p99 = percentile(allLatencies, 0.99);

  console.log('\n--- Staging Load Test Results ---');
  console.log(`Users Simulated    : ${completedUsers}`);
  console.log(`Total HTTP Calls   : ${totalRequests}`);
  console.log(`Total Wall Time    : ${(durationMs / 1000).toFixed(2)}s`);
  console.log(`Latency p50/p95/p99: ${p50}ms / ${p95}ms / ${p99}ms`);
  console.log(`Error Rate         : ${errorRatePct.toFixed(2)}% (errors=${totalErrors}, 5xx=${totalFiveXx})`);
  console.log(`Answer Loss Count  : ${totalDataLoss}`);

  const passed = errorRatePct < 1.0 && p95 <= 800 && totalFiveXx === 0 && totalDataLoss === 0;
  console.log(`\nPASS CRITERIA (<1% errors, p95<=800ms, 0 5xx, 0 data loss): ${passed ? 'PASS' : 'FAIL'}`);
  process.exit(passed ? 0 : 1);
})().catch((err) => {
  console.error('Staging load test crashed:', err);
  process.exit(1);
});
