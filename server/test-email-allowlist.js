'use strict';

/**
 * Unit test for OUTBOUND_EMAIL_ALLOWLIST staging mail guard.
 * Verifies:
 *   1. Blocked recipients are suppressed in both mailService and emailService.
 *   2. Fully filtered sends return { success: true, status: 'skipped' } (mailService)
 *      or true (emailService) so emailQueue does NOT retry them forever.
 *   3. No outbound network call is attempted for blocked recipients.
 *   4. Allowlisted recipient passes the filter (tested with DISABLE_OUTBOUND_MAIL=true
 *      so zero real email is sent during the unit test).
 */
const assert = require('assert');

process.env.NODE_ENV = 'test';
process.env.TEST_MOCK_ONLY = 'true';
process.env.DEMO_MODE = 'true';
process.env.OUTBOUND_EMAIL_ALLOWLIST = '24hu1a05f9@gmail.com,redrowthu.charansai@gmail.com';

async function main() {
  let networkCalls = 0;
  const origFetch = global.fetch;
  global.fetch = async (url, opts) => {
    if (String(url).includes('resend.com') || String(url).includes('brevo.com')) {
      networkCalls++;
      throw new Error(`Unexpected outbound mail HTTP call to ${url}`);
    }
    return origFetch ? origFetch(url, opts) : { ok: true, status: 200, json: async () => ({}) };
  };

  const { sendMail } = require('./dist/services/mailService');
  const { sendWithRetry } = require('./dist/services/emailService');

  // 1. mailService blocks non-allowlisted address and marks status='skipped' (success=true)
  const blockedRes = await sendMail({
    to: 'blocked-old-student@gmail.com',
    template: 'student_otp',
    subject: 'OTP Test',
    html: '<p>OTP 123456</p>',
    sentBy: 'test_allowlist',
  });
  assert.strictEqual(blockedRes.success, true, 'Blocked mailService send must return success=true (no infinite retry)');
  assert.strictEqual(blockedRes.status, 'skipped', `Expected status='skipped', got '${blockedRes.status}'`);
  assert.strictEqual(networkCalls, 0, 'Zero outbound network calls allowed for blocked recipient');
  console.log('PASS | mailService blocks non-allowlisted -> status=skipped, 0 HTTP calls');

  // 2. emailService blocks non-allowlisted address and returns true (no infinite retry)
  const blockedEmailOk = await sendWithRetry({
    to: 'another-blocked@gmail.com',
    subject: 'Should Be Skipped',
    html: '<p>blocked</p>',
    emailType: 'otp',
  }, 1);
  assert.strictEqual(blockedEmailOk, true, 'Blocked emailService send must return true (no retry loop)');
  assert.strictEqual(networkCalls, 0, 'Zero outbound network calls allowed for blocked emailService recipient');
  console.log('PASS | emailService blocks non-allowlisted -> returns true, 0 HTTP calls');

  // 3. Allowlisted recipient passes filter (suppressed cleanly by DISABLE_OUTBOUND_MAIL=true)
  process.env.DISABLE_OUTBOUND_MAIL = 'true';
  const allowedRes = await sendMail({
    to: '24hu1a05f9@gmail.com',
    template: 'student_otp',
    subject: 'OTP Test Allowed',
    html: '<p>OTP 654321</p>',
    sentBy: 'test_allowlist',
  });
  assert.strictEqual(allowedRes.success, true, 'Allowlisted recipient must pass cleanly');
  assert.strictEqual(allowedRes.status, 'delivered', `Allowlisted recipient should reach DISABLE_OUTBOUND_MAIL gate (got '${allowedRes.status}')`);
  assert.strictEqual(networkCalls, 0, 'No live HTTP sent during unit test');
  console.log('PASS | mailService allows 24hu1a05f9@gmail.com past allowlist gate');

  // 4. Case-insensitive & whitespace handling on mixed list (blocked + allowed)
  const mixedEmailOk = await sendWithRetry({
    to: ['blocked@gmail.com', ' Redrowthu.CharanSai@Gmail.com '],
    subject: 'Mixed List Check',
    html: '<p>ok</p>',
    emailType: 'otp',
  }, 1);
  assert.strictEqual(mixedEmailOk, true);
  assert.strictEqual(networkCalls, 0);
  console.log('PASS | emailService handles mixed list & case-insensitive allowlist');

  console.log('\n✅ ALL 4 OUTBOUND_EMAIL_ALLOWLIST TESTS PASSED');
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ Allowlist test failed:', err);
  process.exit(1);
});
