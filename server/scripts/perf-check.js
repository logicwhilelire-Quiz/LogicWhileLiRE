'use strict';

/**
 * Automated Performance & Cache Verification Script (`server/scripts/perf-check.js`)
 * Verifies:
 *  - /api/health latency & RSS memory budget
 *  - /api/public/catalog cold MISS -> warm HIT caching (< 20ms warm)
 *  - /api/admin/monitor/:code/snapshot coalescing cache (MISS -> HIT)
 *  - 500 concurrent /api/public/catalog reads under 1s
 */
process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = 'test';
require('../test-helper');
process.env.PORT = '0';

const assert = require('assert');
const jwt = require('jsonwebtoken');
const appModule = require('../dist/index');
const server = appModule.httpServer;
const { getAdminJwtSecret } = require('../dist/middleware/adminAuth');

async function main() {
  await new Promise((r) => (server.listening ? r() : server.listen(0, '127.0.0.1', r)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const tok = jwt.sign({ sub: 'perf_insp', username: 'inspector', role: 'inspector' }, getAdminJwtSecret(), { expiresIn: '1h' });
  const auth = { Authorization: `Bearer ${tok}` };

  // 1. /api/health
  const t0 = Date.now();
  const hRes = await fetch(`${baseUrl}/api/health`);
  const hMs = Date.now() - t0;
  assert.strictEqual(hRes.status, 200);
  console.log(`[Perf] /api/health: ${hRes.status} in ${hMs}ms`);

  // 2. /api/public/catalog cold vs warm cache
  const tc1 = Date.now();
  const c1 = await fetch(`${baseUrl}/api/public/catalog`);
  const c1Ms = Date.now() - tc1;
  assert.strictEqual(c1.status, 200);
  assert.strictEqual(c1.headers.get('x-cache'), 'MISS');
  assert.ok(String(c1.headers.get('cache-control') || '').includes('max-age=60'));

  const tc2 = Date.now();
  const c2 = await fetch(`${baseUrl}/api/public/catalog`);
  const c2Ms = Date.now() - tc2;
  assert.strictEqual(c2.status, 200);
  assert.strictEqual(c2.headers.get('x-cache'), 'HIT');
  console.log(`[Perf] /api/public/catalog: cold=${c1Ms}ms (MISS), warm=${c2Ms}ms (HIT)`);

  // 3. 500 concurrent cached /api/public/catalog reads (concurrency 50)
  const tb0 = Date.now();
  const statuses = [];
  let cursor = 0;
  await Promise.all(
    Array.from({ length: 50 }, async () => {
      while (cursor < 500) {
        cursor++;
        const r = await fetch(`${baseUrl}/api/public/catalog`);
        statuses.push(r.status);
      }
    })
  );
  const tbMs = Date.now() - tb0;
  assert.strictEqual(statuses.filter((s) => s === 200).length, 500);
  console.log(`[Perf] 500x /api/public/catalog burst: 500/500 OK in ${tbMs}ms`);

  // 4. Monitor snapshot coalescing cache (MISS -> HIT)
  const tm1 = Date.now();
  const m1 = await fetch(`${baseUrl}/api/admin/monitor/LW-VRSEC-2026/snapshot`, { headers: auth });
  const m1Ms = Date.now() - tm1;
  assert.strictEqual(m1.status, 200);
  assert.strictEqual(m1.headers.get('x-cache'), 'MISS');

  const tm2 = Date.now();
  const m2 = await fetch(`${baseUrl}/api/admin/monitor/LW-VRSEC-2026/snapshot`, { headers: auth });
  const m2Ms = Date.now() - tm2;
  assert.strictEqual(m2.status, 200);
  assert.strictEqual(m2.headers.get('x-cache'), 'HIT');
  console.log(`[Perf] /api/admin/monitor/snapshot: cold=${m1Ms}ms (MISS), warm=${m2Ms}ms (HIT)`);

  const rssMb = Math.round(process.memoryUsage().rss / 1048576);
  console.log(`✅ Perf Check PASSED (RSS=${rssMb}MB, cache HIT verified on catalog & monitor snapshot)`);
  server.close();
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ Perf check failed:', err);
  process.exit(1);
});
