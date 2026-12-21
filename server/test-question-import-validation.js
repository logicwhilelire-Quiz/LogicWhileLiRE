/**
 * Automated Verification — Phase 7: Question Import Validation & Word-to-Excel Integrity
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const { parseAndValidateXlsx } = require('./dist/services/questionImportService');

// 1. Generated Infosys template imports cleanly with 0 errors
const tplPath = path.resolve(__dirname, '../Infosys_Question_Import_Template.xlsx');
assert.ok(fs.existsSync(tplPath), 'Infosys_Question_Import_Template.xlsx must exist');
const okRes = parseAndValidateXlsx(fs.readFileSync(tplPath));
assert.strictEqual(okRes.valid, true, 'Generated Infosys template must pass validation');
assert.strictEqual(okRes.rows.length, 60, 'Expected 60 questions from Infosys paper');
const infosysTotalMarks = okRes.rows.reduce((sum, r) => sum + Number(r.marks || 0), 0);
assert.strictEqual(infosysTotalMarks, 75, `Expected 75 total marks from Infosys paper, got ${infosysTotalMarks}`);
assert.strictEqual(okRes.rows.filter((r) => r.question_type === 'essay' && Number(r.marks) === 0).length, 1, 'Expected 1 essay row with 0 marks');
assert.strictEqual(okRes.rows.filter((r) => r.diagram_url).length, 5, 'Expected 5 image-linked questions');

// Confirm every referenced image exists on disk in both /question-images and /client/public/question-images
for (const row of okRes.rows) {
  if (!row.diagram_url) continue;
  const imgFile = path.basename(row.diagram_url);
  assert.ok(fs.existsSync(path.resolve(__dirname, '../question-images', imgFile)), `Missing /question-images/${imgFile}`);
  assert.ok(fs.existsSync(path.resolve(__dirname, '../client/public/question-images', imgFile)), `Missing client/public/question-images/${imgFile}`);
}

// 2. Bad rows must emit clear per-row errors (NO silent coercion!)
const badRows = [
  { Question: 'Valid Q', 'Option A': '1', 'Option B': '2', 'Option C': '3', 'Option D': '4', 'Correct Answer': 'B', Marks: 1, Section: 'Math' },
  { Question: 'Bad Answer Q', 'Option A': '1', 'Option B': '2', 'Option C': '3', 'Option D': '4', 'Correct Answer': 'Z', Marks: 1, Section: 'Math' },
  { Question: 'Missing Opt Q', 'Option A': '1', 'Option B': '', 'Option C': '', 'Option D': '4', 'Correct Answer': 'A', Marks: 1, Section: 'Math' },
  { Question: 'Bad Marks Q', 'Option A': '1', 'Option B': '2', 'Option C': '3', 'Option D': '4', 'Correct Answer': 'A', Marks: -5, Section: 'Math' },
  { Question: 'Zero Marks MCQ Q', 'Option A': '1', 'Option B': '2', 'Option C': '3', 'Option D': '4', 'Correct Answer': 'A', Marks: 0, Type: 'mcq', Section: 'Math' },
  { Question: 'Zero Marks Essay Q', Type: 'essay', 'Option A': '', 'Option B': '', 'Option C': '', 'Option D': '', 'Correct Answer': '', Marks: 0, Section: 'Writing' },
];
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(badRows), 'Questions');
const badRes = parseAndValidateXlsx(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
assert.strictEqual(badRes.valid, false, 'Bad rows must fail validation');
assert.strictEqual(badRes.errors.length, 4, `Expected 4 invalid rows reported, got ${badRes.errors.length}`);
assert.ok(badRes.errors.some((e) => e.row === 3 && e.errors.some((m) => m.includes('correct_option'))));
assert.ok(badRes.errors.some((e) => e.row === 4 && e.errors.some((m) => m.includes('option_b'))));
assert.ok(badRes.errors.some((e) => e.row === 5 && e.errors.some((m) => m.includes('marks'))));
assert.ok(badRes.errors.some((e) => e.row === 6 && e.errors.some((m) => m.includes('marks must be a positive number'))));

console.log('✅ Phase 7 Question Import & Image Template Test PASSED (60 valid / 75 marks, 5 images linked, essay=0 allowed, non-essay=0 rejected)');
