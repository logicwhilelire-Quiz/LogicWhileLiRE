'use strict';

if (!process.env.ADMIN_JWT_SECRET && process.env.TEST_MOCK_ONLY === 'true') {
  process.env.ADMIN_JWT_SECRET = 'test-admin-jwt-key-2026-abc';
}
if (!process.env.JWT_SECRET && process.env.TEST_MOCK_ONLY === 'true') {
  process.env.JWT_SECRET = 'test-secret-mock-jwt-key-2026-xyz';
}

const assert = require('assert');
const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');
const adminRoutes = require('./dist/routes/admin').default;
const { extractLoginTelemetry } = require('./dist/utils/loginTelemetry');
const { getAdminJwtSecret } = require('./dist/middleware/adminAuth');

(async () => {
  console.log('================================================================');
  console.log('📦 PHASE 6 TEST: OPT-IN GEOLOCATION, PDF/XLSX EXPORTS & BACKUP RESTORE TEST');
  console.log('================================================================\n');

  // 1. Verify opt-in geolocation policy: default omits GPS coords, explicit consent includes them
  const noConsent = extractLoginTelemetry({
    headers: { 'user-agent': 'Chrome/122' },
    ip: '127.0.0.1',
    body: { client_telemetry: { timezone: 'Asia/Kolkata', location_consent: false } },
  });
  assert.ok(!noConsent.location.includes('Consented'), 'Location coordinates must not appear without consent');

  const withConsent = extractLoginTelemetry({
    headers: { 'user-agent': 'Chrome/122' },
    ip: '127.0.0.1',
    body: {
      client_telemetry: {
        timezone: 'Asia/Kolkata',
        location_consent: true,
        client_location: { latitude: 16.3067, longitude: 80.4365, accuracy_m: 18 },
      },
    },
  });
  assert.ok(withConsent.location.includes('Consented (16.307, 80.436)'), 'Consented location recorded accurately');
  console.log('  ✅ [1] Explicit opt-in location policy verified');

  // 2. Verify filtered PDF & XLSX results export + Backup Restore Test endpoint on ephemeral HTTP port
  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminRoutes);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/admin`;

  try {
    const adminToken = jwt.sign(
      { sub: 'test-super', staff_id: 'ADM-P6', role: 'super_admin', username: 'admin', name: 'Charan Admin' },
      getAdminJwtSecret(),
      { expiresIn: '1h' }
    );

    const pdfResp = await fetch(`${baseUrl}/results/export?format=pdf&course=B.TECH&year=2028&section=A`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(pdfResp.status, 200);
    const pdfBuf = Buffer.from(await pdfResp.arrayBuffer());
    assert.strictEqual(pdfBuf.slice(0, 5).toString('utf8'), '%PDF-', 'Filtered PDF results export returns valid PDF header');

    const xlsxResp = await fetch(`${baseUrl}/results/export?format=xlsx&year=2028`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(xlsxResp.status, 200);
    console.log('  ✅ [2] Filtered PDF & Excel results exports verified');

    const restoreResp = await fetch(`${baseUrl}/backup/restore-test`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const restoreJson = await restoreResp.json();
    assert.strictEqual(restoreResp.status, 200, JSON.stringify(restoreJson));
    assert.strictEqual(restoreJson.success, true);
    assert.strictEqual(restoreJson.restore_test.integrity_status, 'VERIFIED_RESTORABLE');
    assert.strictEqual(restoreJson.restore_test.non_destructive, true);
    console.log('  ✅ [3] Non-destructive backup archive restore verification passed');
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    server.close();
  }

  console.log('\n🎉 ALL PHASE 6 PORTAL, EXPORT & RESTORE CHECKS PASSED CLEANLY!');
  process.exit(0);
})().catch((err) => {
  console.error('❌ Phase 6 test failed:', err);
  process.exit(1);
});
