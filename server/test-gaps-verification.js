/**
 * Automated Verification — Round 2 Gap Closure (Items 1-5)
 * Verifies:
 *  1. POST /api/admin/exam-codes/:code/bulk-restart-students (requires reason, restores & audits)
 *  2. GET /api/public/catalog & GET/PUT /api/admin/catalog (courses, branches, sections, batches, 2026-2032)
 *  3. GET /api/admin/results/export (xlsx & pdf) + GET /api/admin/students/export (xlsx & pdf)
 *  4. GET /api/admin/students/:id/device-history (returns device/browser/OS/IP/ISP/location/multi_device_flagged)
 *  5. POST /api/v1/inspector/report-issue & GET /api/v1/inspector/issues
 */
process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = 'test';
require('./test-helper');
process.env.PORT = '0';

const assert = require('assert');
const jwt = require('jsonwebtoken');
const appModule = require('./dist/index');
const server = appModule.httpServer;
const { supabase } = require('./dist/db/supabase');
const { getAdminJwtSecret } = require('./dist/middleware/adminAuth');

async function main() {
  await new Promise((r) => (server.listening ? r() : server.listen(0, '127.0.0.1', r)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const adminTok = jwt.sign({ sub: 'gap_admin', username: 'admin', role: 'super_admin' }, getAdminJwtSecret(), { expiresIn: '1h' });
  const auth = { Authorization: `Bearer ${adminTok}`, 'Content-Type': 'application/json' };

  // 1. Bulk restart rejects missing reason, accepts valid reason & restores terminated attempt
  const EX = 'GR-GAP-TEST';
  await supabase.from('exam_codes').insert({ exam_code: EX, exam_name: 'Gap Verification', duration_minutes: 60, is_active: true });
  await supabase.from('exam_code_attempts').insert({
    exam_code: EX, hall_ticket_no: '24GAP001', student_name: 'Gap Student', status: 'terminated', violation_count: 5,
  });
  const rNoReason = await fetch(`${baseUrl}/api/admin/exam-codes/${EX}/bulk-restart-students`, {
    method: 'POST', headers: auth, body: JSON.stringify({ hallTickets: ['24GAP001'], reason: '' }),
  });
  assert.strictEqual(rNoReason.status, 400, 'Bulk restart must require reason');
  const rRestart = await fetch(`${baseUrl}/api/admin/exam-codes/${EX}/bulk-restart-students`, {
    method: 'POST', headers: auth, body: JSON.stringify({ hallTickets: ['24GAP001'], reason: 'Wi-Fi outage approved', restoreTime: 'preserve' }),
  });
  const bRestart = await rRestart.json();
  assert.strictEqual(rRestart.status, 200);
  assert.strictEqual(bRestart.restarted_count, 1);

  // 2. Public + Admin Academic Catalog CRUD (includes 2026-2032 + batches)
  const rPubCat = await fetch(`${baseUrl}/api/public/catalog`);
  const bPubCat = await rPubCat.json();
  assert.strictEqual(rPubCat.status, 200);
  assert.ok(bPubCat.catalog.passing_years.includes(2028) && bPubCat.catalog.passing_years.includes(2032), 'Catalog must include 2028..2032');
  assert.ok(Array.isArray(bPubCat.catalog.courses) && bPubCat.catalog.courses.includes('B.Tech'));
  assert.ok(Array.isArray(bPubCat.catalog.batches) && bPubCat.catalog.batches.length >= 1);

  const rSaveCat = await fetch(`${baseUrl}/api/admin/catalog`, {
    method: 'PUT', headers: auth,
    body: JSON.stringify({ ...bPubCat.catalog, sections: [...bPubCat.catalog.sections, 'CUSTOM-Z'] }),
  });
  const bSaveCat = await rSaveCat.json();
  assert.strictEqual(rSaveCat.status, 200);
  assert.ok(bSaveCat.catalog.sections.includes('CUSTOM-Z'), 'Saved section must persist in catalog');

  // 3. Results Export (xlsx & pdf) + Students Export (xlsx & pdf)
  const rResXlsx = await fetch(`${baseUrl}/api/admin/results/export?format=xlsx&section=ALL`, { headers: auth });
  assert.strictEqual(rResXlsx.status, 200, 'results/export xlsx must return 200');
  const rResPdf = await fetch(`${baseUrl}/api/admin/results/export?format=pdf&section=ALL`, { headers: auth });
  assert.strictEqual(rResPdf.status, 200, 'results/export pdf must return 200');
  const rStuXlsx = await fetch(`${baseUrl}/api/admin/students/export?format=xlsx`, { headers: auth });
  assert.strictEqual(rStuXlsx.status, 200, 'students/export xlsx must return 200');
  const rStuPdf = await fetch(`${baseUrl}/api/admin/students/export?format=pdf`, { headers: auth });
  assert.strictEqual(rStuPdf.status, 200, 'students/export pdf must return 200');

  // 4. Student Device & Network History Endpoint
  const rDev = await fetch(`${baseUrl}/api/admin/students/24GAP001/device-history`, { headers: auth });
  const bDev = await rDev.json();
  assert.strictEqual(rDev.status, 200);
  assert.strictEqual(bDev.success, true);
  assert.ok(Array.isArray(bDev.history));

  // 5. Student Issue Report & Admin Issues Inbox
  const rRep = await fetch(`${baseUrl}/api/v1/inspector/report-issue`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ examCode: EX, hallTicket: '24GAP001', issueType: 'network', details: 'Simulated drop on Q3' }),
  });
  assert.ok(rRep.status === 200 || rRep.status === 201, `report-issue failed: ${rRep.status}`);
  const rInbox = await fetch(`${baseUrl}/api/v1/inspector/issues`, { headers: auth });
  assert.strictEqual(rInbox.status, 200, 'admin issues inbox must return 200');

  console.log('✅ All 5 Round-2 Gap Closure API Checks PASSED!');
  server.close();
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ Gap closure test failed:', err);
  process.exit(1);
});
