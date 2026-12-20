'use strict';

/**
 * Automated Safety Guard Test Suite (`server/test-staging-guards.js`)
 * Verifies hard refusals across:
 *   1. productionBootGuard refuses APP_ENV=staging + production Supabase host (even if NODE_ENV !== 'production')
 *   2. productionBootGuard refuses APP_ENV=staging + NODE_ENV=production + prod Supabase host
 *   3. test-load-staging-1000.js exits non-zero if STAGING_API_URL targets production API
 *   4. seed-staging.js exits non-zero if STAGING_SUPABASE_URL targets production Supabase
 *   5. Standalone Resend scripts refuse to run without OUTBOUND_EMAIL_ALLOWLIST
 */
const assert = require('assert');
const { spawnSync } = require('child_process');
const path = require('path');

const { validateProductionEnvironment } = require('./dist/middleware/productionBootGuard');

function runScript(relPath, extraEnv = {}, args = []) {
  const env = { ...process.env, ...extraEnv };
  // Ensure clean test isolation
  if (!('OUTBOUND_EMAIL_ALLOWLIST' in extraEnv)) delete env.OUTBOUND_EMAIL_ALLOWLIST;
  return spawnSync(process.execPath, [path.join(__dirname, relPath), ...args], {
    env,
    encoding: 'utf8',
    timeout: 10000,
  });
}

// 1. Boot guard: APP_ENV=staging + prod Supabase host MUST fail even when NODE_ENV=staging
const e1 = validateProductionEnvironment({
  NODE_ENV: 'staging',
  APP_ENV: 'staging',
  SUPABASE_URL: 'https://xhutjekdbyccscselzdy.supabase.co',
});
assert(
  e1.some((m) => m.includes('SAFETY ABORT') && m.includes('xhutjekdbyccscselzdy')),
  `Expected SAFETY ABORT for staging+prod DB, got: ${JSON.stringify(e1)}`
);
console.log('PASS | bootGuard refuses APP_ENV=staging + prod Supabase (NODE_ENV=staging)');

// 2. Boot guard: APP_ENV=staging + NODE_ENV=production + prod Supabase host MUST fail
const e2 = validateProductionEnvironment({
  NODE_ENV: 'production',
  APP_ENV: 'staging',
  DEMO_MODE: 'false',
  SUPABASE_URL: 'https://xhutjekdbyccscselzdy.supabase.co',
});
assert(
  e2.some((m) => m.includes('SAFETY ABORT') && m.includes('xhutjekdbyccscselzdy')),
  `Expected SAFETY ABORT for NODE_ENV=production + APP_ENV=staging + prod DB, got: ${JSON.stringify(e2)}`
);
console.log('PASS | bootGuard refuses NODE_ENV=production + APP_ENV=staging + prod Supabase');

// 3. Boot guard: staging pointing at a DIFFERENT staging Supabase host does NOT trigger the staging-prod abort
const e3 = validateProductionEnvironment({
  NODE_ENV: 'staging',
  APP_ENV: 'staging',
  SUPABASE_URL: 'https://nfgwnxvrtgjvraxaveln.supabase.co',
});
assert.strictEqual(
  e3.some((m) => m.includes('xhutjekdbyccscselzdy')),
  false,
  'Legitimate staging Supabase host must not be rejected'
);
console.log('PASS | bootGuard allows legitimate staging Supabase host');

// 4. test-load-staging-1000.js refuses production API URL
const rLoad = runScript('test-load-staging-1000.js', {
  ALLOW_STAGING_LOAD_TEST: 'true',
  STAGING_API_URL: 'https://logicwhilelire-api.onrender.com',
});
assert.notStrictEqual(rLoad.status, 0, 'test-load-staging-1000.js must exit non-zero on prod API');
assert(rLoad.stderr.includes('SAFETY ABORT'), `Expected SAFETY ABORT stderr, got: ${rLoad.stderr}`);
console.log('PASS | test-load-staging-1000.js refuses production API URL');

// 5. seed-staging.js refuses production Supabase URL
const rSeed = runScript('scripts/seed-staging.js', {
  ALLOW_STAGING_SEED: 'true',
  STAGING_SUPABASE_URL: 'https://xhutjekdbyccscselzdy.supabase.co',
  STAGING_SUPABASE_SERVICE_ROLE_KEY: 'dummy-not-used',
});
assert.notStrictEqual(rSeed.status, 0, 'seed-staging.js must exit non-zero on prod Supabase');
assert(rSeed.stderr.includes('SAFETY ABORT'), `Expected SAFETY ABORT stderr, got: ${rSeed.stderr}`);
console.log('PASS | seed-staging.js refuses production Supabase URL');

// 6. test-real-mail-log.js refuses without OUTBOUND_EMAIL_ALLOWLIST
const rMailLog = runScript('test-real-mail-log.js', {
  SUPABASE_URL: 'https://nfgwnxvrtgjvraxaveln.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'dummy-not-used',
});
assert.notStrictEqual(rMailLog.status, 0, 'test-real-mail-log.js must exit non-zero without allowlist');
assert(rMailLog.stderr.includes('OUTBOUND_EMAIL_ALLOWLIST'), `Expected allowlist error, got: ${rMailLog.stderr}`);
console.log('PASS | test-real-mail-log.js refuses without OUTBOUND_EMAIL_ALLOWLIST');

// 7. test-single-otp-gmail.mjs refuses without OUTBOUND_EMAIL_ALLOWLIST
const rSingleOtp = runScript('scripts/test-single-otp-gmail.mjs', {}, ['someone@gmail.com']);
assert.notStrictEqual(rSingleOtp.status, 0, 'test-single-otp-gmail.mjs must exit non-zero without allowlist');
assert(rSingleOtp.stderr.includes('OUTBOUND_EMAIL_ALLOWLIST'), `Expected allowlist error, got: ${rSingleOtp.stderr}`);
console.log('PASS | test-single-otp-gmail.mjs refuses without OUTBOUND_EMAIL_ALLOWLIST');

console.log('\n✅ ALL 7 STAGING SAFETY GUARD TESTS PASSED');
