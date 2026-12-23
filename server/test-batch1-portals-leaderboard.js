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

function makeStaffReq({ role = 'super_admin', college_id = 1, params = {}, body = {}, query = {} } = {}) {
  const token = jwt.sign(
    { sub: `user-${role}-${college_id}`, role, staff_id: `staff-${role}-${college_id}`, college_id, permissions: [] },
    process.env.ADMIN_JWT_SECRET,
    { expiresIn: '1h' }
  );
  return {
    headers: { authorization: `Bearer ${token}` },
    cookies: {},
    params,
    body,
    query,
    admin: { staff_id: `staff-${role}-${college_id}`, role, college_id, permissions: [] },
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

  // 1. Logged-out requests and non-staff (students) always return 401 on Admin/Inspector leaderboard; faculty returns 403
  {
    const unauthReq = { headers: {}, cookies: {}, params: { code }, body: {}, query: {} };
    const unauthRes = makeRes();
    await getExamCodeLeaderboard(unauthReq, unauthRes);
    assert.strictEqual(unauthRes.statusCode, 401, 'Logged-out request must return 401');

    const stuToken = jwt.sign({ studentId: 'stu-b1', hallTicket: '26CS001', role: 'student' }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const req = { headers: { authorization: `Bearer ${stuToken}` }, cookies: {}, params: { code }, body: {}, query: {} };
    const res = makeRes();
    await getExamCodeLeaderboard(req, res);
    assert.strictEqual(res.statusCode, 401, 'Non-staff student token must return 401 on Admin/Inspector-only leaderboard');
    assert.strictEqual(res.body.published, false);

    const facReq = makeStaffReq({ role: 'faculty', params: { code } });
    const facRes = makeRes();
    await getExamCodeLeaderboard(facReq, facRes);
    assert.strictEqual(facRes.statusCode, 403, 'Faculty token must return 403 on Admin/Inspector-only leaderboard');
    console.log('  ✅ [1] Logged-out/student (401) & faculty (403) blocked on Admin/Inspector-only leaderboard');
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

  // 5. Public/student remain blocked (401) even after publish (leaderboard is Admin/Inspector only)
  {
    const req = { headers: {}, cookies: {}, params: { code }, body: {}, query: {} };
    const res = makeRes();
    await getExamCodeLeaderboard(req, res);
    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.body.code, 'LEADERBOARD_ADMIN_INSPECTOR_ONLY');
    console.log('  ✅ [5] Non-staff/public remains blocked (HTTP 401) per Admin/Inspector-only leaderboard rule');
  }

  // 6. Admin unpublishes the leaderboard & super_admin continues viewing full standings
  {
    const req = makeStaffReq({ role: 'super_admin', params: { code }, body: { publish: false } });
    const res = makeRes();
    await toggleExamLeaderboardPublish(req, res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.is_leaderboard_public, false);

    const admViewReq = makeStaffReq({ role: 'super_admin', params: { code } });
    const admViewRes = makeRes();
    await getExamCodeLeaderboard(admViewReq, admViewRes);
    assert.strictEqual(admViewRes.statusCode, 200);
    assert.strictEqual(admViewRes.body.leaderboard.length, 1);
    console.log('  ✅ [6] Admin unpublish succeeds & Admin continues viewing full leaderboard');
  }

  // 7. Cross-role isolation for college_admin (rejected 403 on super_admin/admin/inspector-only route)
  {
    const colACode = 'LW-COL-A-LB';
    await supabase.from('exam_codes').insert([
      { exam_code: colACode, exam_name: 'College A Unpublished', college_id: 101, duration_minutes: 30, total_marks: 10, is_active: true, is_leaderboard_public: false },
    ]);
    await supabase.from('exam_code_attempts').insert([
      { exam_code: colACode, hall_ticket_no: '26CA001', student_name: 'Col A Student', score: 9, max_score: 10, correct_count: 9, wrong_count: 1, time_taken_seconds: 500, status: 'completed' },
    ]);

    const caReq = makeStaffReq({ role: 'college_admin', college_id: 101, params: { code: colACode } });
    const caRes = makeRes();
    await getExamCodeLeaderboard(caReq, caRes);
    assert.strictEqual(caRes.statusCode, 403);
    console.log('  ✅ [7] college_admin blocked (HTTP 403) per Admin/Inspector-only policy');
  }

  console.log('\n🎉 ALL BATCH 1 TESTS PASSED!\n');
  process.exit(0);
}

run().catch((err) => {
  console.error('❌ Batch 1 test failed:', err);
  process.exit(1);
});
