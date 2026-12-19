/**
 * test-batch1-portals-leaderboard.js
 * Verifies Batch 1 backend leaderboard publish/unpublish permissions and public/student gating.
 */
const assert = require('assert');
const jwt = require('jsonwebtoken');

process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = 'test';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test_admin_jwt_secret_key_32chars_long';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_key_32chars_long';

const { supabase } = require('./dist/db/supabase');
const { requireRole } = require('./dist/middleware/adminAuth');
const {
  getExamCodeLeaderboard,
  toggleExamLeaderboardPublish,
} = require('./dist/controllers/examCodeController');

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    set(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; return this; },
  };
}

function makeStaffReq({ role = 'super_admin', params = {}, body = {}, query = {} } = {}) {
  const token = jwt.sign(
    { sub: `user-${role}`, role, staff_id: `staff-${role}`, college_id: 1, permissions: [] },
    process.env.ADMIN_JWT_SECRET,
    { expiresIn: '1h' }
  );
  return {
    headers: { authorization: `Bearer ${token}` },
    cookies: {},
    params,
    body,
    query,
    admin: { staff_id: `staff-${role}`, role, college_id: 1, permissions: [] },
  };
}

async function run() {
  console.log('================================================================');
  console.log('🧪 BATCH 1 TEST: LEADERBOARD PUBLISH / UNPUBLISH & ACCESS GUARD');
  console.log('================================================================');

  const code = 'LW-BATCH1-LB';
  await supabase.from('exam_codes').insert({
    exam_code: code,
    exam_name: 'Batch 1 Leaderboard Sync Test',
    duration_minutes: 30,
    total_marks: 10,
    is_active: true,
    is_leaderboard_public: false,
  });

  await supabase.from('exam_code_attempts').insert({
    exam_code: code,
    hall_ticket_no: '26CS001',
    student_name: 'Aarav Sharma',
    score: 9,
    max_score: 10,
    correct_count: 9,
    wrong_count: 1,
    time_taken_seconds: 420,
    status: 'submitted',
  });

  // 1. Non-staff / student request blocked with 403 when leaderboard is unpublished
  {
    const req = { headers: {}, cookies: {}, params: { code }, body: {}, query: {} };
    const res = makeRes();
    await getExamCodeLeaderboard(req, res);
    assert.strictEqual(res.statusCode, 403, 'Unpublished leaderboard must return 403 to public/students');
    assert.strictEqual(res.body.published, false);
    console.log('  ✅ [1] Student/public blocked (HTTP 403) while leaderboard is unpublished');
  }

  // 2. Inspector can still view unpublished leaderboard
  {
    const req = makeStaffReq({ role: 'inspector', params: { code } });
    const res = makeRes();
    await getExamCodeLeaderboard(req, res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.is_leaderboard_public, false);
    assert.strictEqual(res.body.leaderboard.length, 1);
    console.log('  ✅ [2] Inspector can view unpublished leaderboard with is_leaderboard_public=false');
  }

  // 3. Faculty is blocked from toggling leaderboard publish
  {
    const mw = requireRole('super_admin', 'admin', 'inspector');
    const req = makeStaffReq({ role: 'faculty', params: { code } });
    const res = makeRes();
    let calledNext = false;
    mw(req, res, () => { calledNext = true; });
    assert.strictEqual(calledNext, false);
    assert.strictEqual(res.statusCode, 403);
    console.log('  ✅ [3] Faculty blocked (HTTP 403) from publishing/unpublishing leaderboard');
  }

  // 4. Inspector publishes the leaderboard
  {
    const req = makeStaffReq({ role: 'inspector', params: { code }, body: { publish: true } });
    const res = makeRes();
    await toggleExamLeaderboardPublish(req, res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.is_leaderboard_public, true);
    console.log('  ✅ [4] Inspector published leaderboard successfully');
  }

  // 5. Public/student can now see live leaderboard
  {
    const req = { headers: {}, cookies: {}, params: { code }, body: {}, query: {} };
    const res = makeRes();
    await getExamCodeLeaderboard(req, res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.is_leaderboard_public, true);
    assert.strictEqual(res.body.leaderboard[0].hall_ticket, '26C**01');
    assert.strictEqual(res.body.leaderboard[0].hall_ticket_no, undefined);
    assert.strictEqual(res.body.leaderboard[0].correct_count, undefined);
    assert.strictEqual(res.body.leaderboard[0].wrong_count, undefined);
    assert.strictEqual(res.body.leaderboard[0].time_taken_seconds, undefined);
    assert.strictEqual(res.body.leaderboard[0].topic_breakdown, undefined);
    console.log('  ✅ [5] Student/public sees masked minimal live leaderboard after publish');
  }

  // 6. Admin unpublishes the leaderboard -> students blocked again
  {
    const req = makeStaffReq({ role: 'super_admin', params: { code }, body: { publish: false } });
    const res = makeRes();
    await toggleExamLeaderboardPublish(req, res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.is_leaderboard_public, false);

    const pubReq = { headers: {}, cookies: {}, params: { code }, body: {}, query: {} };
    const pubRes = makeRes();
    await getExamCodeLeaderboard(pubReq, pubRes);
    assert.strictEqual(pubRes.statusCode, 403);
    console.log('  ✅ [6] Admin unpublish immediately re-hides leaderboard from students');
  }

  console.log('\n🎉 ALL BATCH 1 TESTS PASSED!\n');
  process.exit(0);
}

run().catch((err) => {
  console.error('❌ Batch 1 test failed:', err);
  process.exit(1);
});
