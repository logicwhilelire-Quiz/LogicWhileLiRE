/**
 * Automated Verification — Phase 5: Queued, Deduplicated, Retrying Mail Worker (500+ Recipients)
 */
const assert = require('assert');
const { EmailQueue } = require('./dist/services/emailQueue');

async function run() {
  const queue = new EmailQueue(25);
  const delivered = [];
  const transientFailures = new Map();

  const startMs = Date.now();
  const totalUnique = 550;
  const jobs = [];

  for (let i = 0; i < totalUnique; i++) {
    const email = `student${i}@college.edu`;
    const dedupeKey = `exam_scheduled:TEST500:${email}`;
    jobs.push({
      type: 'exam_scheduled',
      dedupeKey,
      maxAttempts: 3,
      payload: { to: email, __skipDbPersist: true, dedupeKey },
      handler: async () => {
        // Simulate transient failure on every 50th recipient on attempt 1
        if (i % 50 === 0 && !transientFailures.has(email)) {
          transientFailures.set(email, true);
          throw new Error('Simulated transient SMTP 421');
        }
        await new Promise((r) => setTimeout(r, 2));
        delivered.push(email);
      },
    });
  }

  // Inject 25 duplicate entries
  for (let d = 0; d < 25; d++) {
    const email = `student${d}@college.edu`;
    const dedupeKey = `exam_scheduled:TEST500:${email}`;
    jobs.push({
      type: 'exam_scheduled',
      dedupeKey,
      payload: { to: email, __skipDbPersist: true, dedupeKey },
      handler: async () => { delivered.push(`DUP_${email}`); },
    });
  }

  const enqueueRes = queue.enqueueBatch(jobs);
  const enqueueDurationMs = Date.now() - startMs;

  assert.strictEqual(enqueueRes.total, 575);
  assert.strictEqual(enqueueRes.queued, 550, 'All 550 unique emails should be queued');
  assert.strictEqual(enqueueRes.skippedDuplicates, 25, 'All 25 duplicates must be deduped');
  assert.ok(enqueueDurationMs < 500, `Non-blocking enqueue took too long: ${enqueueDurationMs}ms`);

  // Wait for all retries (attempt 1 fails with 2s backoff) and completion
  const deadline = Date.now() + 15000;
  while (queue.getStats().totalActiveQueue > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
  }

  const stats = queue.getStats();
  assert.strictEqual(stats.pending, 0, 'All pending jobs should drain');
  assert.strictEqual(stats.processing, 0, 'No jobs should remain processing');
  assert.strictEqual(stats.completed, 550, `Expected 550 completed, got ${stats.completed}`);
  assert.strictEqual(stats.failed, 0, `Expected 0 failed after retries, got ${stats.failed}`);
  assert.strictEqual(stats.skippedDuplicates, 25, 'Skipped duplicate count must match');
  assert.strictEqual(delivered.filter((e) => e.startsWith('DUP_')).length, 0, 'Duplicates must never deliver');

  // Verify permanent failure capture + manual retry
  let failOnce = true;
  const fRes = queue.enqueue(
    'test_retry',
    async () => {
      if (failOnce) throw new Error('Simulated permanent outage');
      delivered.push('recovered@college.edu');
    },
    { __skipDbPersist: true, dedupeKey: 'perm_test_1' },
    1
  );
  await queue.drain(5000);
  const snap1 = queue.getSnapshot();
  assert.strictEqual(snap1.failedJobs.length, 1, 'Permanent failure should be tracked');
  assert.strictEqual(snap1.failedJobs[0].id, fRes.jobId);

  failOnce = false;
  assert.strictEqual(queue.retryFailedJob(fRes.jobId), true, 'retryFailedJob should succeed');
  await queue.drain(5000);
  assert.ok(delivered.includes('recovered@college.edu'), 'Retried job must deliver after recovery');

  console.log(`✅ Phase 5 Mail Queue 500+ Batch Test PASSED (queued 550 + 25 dupes in ${enqueueDurationMs}ms, 11 transient retries recovered, 0 dupes delivered)`);
}

run().catch((err) => {
  console.error('❌ Phase 5 Mail Queue test failed:', err);
  process.exit(1);
});
