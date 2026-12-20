/**
 * Automated Verification — Phase 6: Bulk Enrollment Parsing, Validation & Error Reporting
 */
const assert = require('assert');
const XLSX = require('xlsx');
const { parseAndValidateEnrollmentFile } = require('./dist/services/bulkEnrollmentService');

const rows = [];
for (let i = 1; i <= 600; i++) {
  rows.push({
    Name: `Student ${i}`,
    'Hall Ticket': `24HT${String(i).padStart(4, '0')}`,
    Mobile: `98765${String(i).padStart(5, '0')}`,
    Email: `student${i}@college${(i % 3) + 1}.edu`,
    College: `College ${(i % 3) + 1}`,
    Branch: i % 2 === 0 ? 'CSE' : 'ECE',
    Section: i % 3 === 0 ? 'A' : 'B',
    Batch: '2026',
  });
}
// Inject invalid rows + duplicate rows
rows.push({ Name: 'A', 'Hall Ticket': 'BAD!', Mobile: '123', Email: 'not-an-email', College: 'C1', Branch: 'CSE', Section: 'A', Batch: '2026' });
rows.push({ Name: 'Dup HT', 'Hall Ticket': '24HT0001', Mobile: '9876500999', Email: 'unique_dupht@college.edu', College: 'C1', Branch: 'CSE', Section: 'A', Batch: '2026' });
rows.push({ Name: 'Dup Email', 'Hall Ticket': '24HT9999', Mobile: '9876500998', Email: 'student1@college2.edu', College: 'C1', Branch: 'CSE', Section: 'A', Batch: '2026' });

const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Roster');
const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

const startMs = Date.now();
const result = parseAndValidateEnrollmentFile(buf);
const elapsed = Date.now() - startMs;

assert.strictEqual(result.validRows.length, 600, `Expected 600 valid rows, got ${result.validRows.length}`);
assert.strictEqual(result.validRows[0].college, 'College 2');
assert.strictEqual(result.validRows[0].branch, 'ECE');
assert.strictEqual(result.validRows[0].section, 'B');
assert.strictEqual(result.validRows[0].batch, '2026');
// Row 602 has 4 distinct field errors + dup HT + dup Email = 6 error entries
assert.ok(result.errors.length >= 6, `Expected >= 6 detailed field errors, got ${result.errors.length}`);
assert.ok(result.errors.some((e) => e.field === 'name' && e.row === 602));
assert.ok(result.errors.some((e) => e.field === 'hall_ticket' && e.row === 602));
assert.ok(result.errors.some((e) => e.field === 'mobile' && e.row === 602));
assert.ok(result.errors.some((e) => e.field === 'email' && e.row === 602));
assert.ok(elapsed < 1000, `600-row parse too slow: ${elapsed}ms`);

console.log(`✅ Phase 6 Bulk Enrollment Validation Test PASSED (600 valid + ${result.errors.length} per-field errors reported in ${elapsed}ms)`);
