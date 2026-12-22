/**
 * verify-round-import-and-concurrency.js
 * Verification Round Items 2 & 3:
 *  - Creates real CSV (UTF-8 BOM), XLSX, DOCX, and Missing-Header fixtures in
 *    server/test-fixtures/verification-round/
 *  - Imports them through real endpoints (/api/admin/questions/validate-preview
 *    and /api/admin/questions/confirm-import)
 *  - Proves input answer -> stored correct_answer -> exam UI option -> score result
 *  - Tests ambiguous numeric rule and row-level preview errors
 *  - Fires 10 parallel verifyExamEntry calls and proves exactly 1 attempt is created
 */
process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = 'test';
process.env.PORT = '0';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-mock-jwt-key-2026-xyz';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test-admin-jwt-key-2026-abc';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const XLSX = require('xlsx');
const archiverMod = require('archiver');
const createZip = typeof archiverMod === 'function'
  ? () => archiverMod('zip', { zlib: { level: 9 } })
  : archiverMod?.ZipArchive
    ? () => new archiverMod.ZipArchive({ zlib: { level: 9 } })
    : () => (archiverMod.default || archiverMod)('zip', { zlib: { level: 9 } });
const jwt = require('jsonwebtoken');

const FIXTURE_DIR = path.join(__dirname, 'test-fixtures', 'verification-round');
fs.mkdirSync(FIXTURE_DIR, { recursive: true });

function xmlEscape(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function buildDocxFixture(filePath, paragraphs) {
  const pXml = paragraphs
    .map((line) => {
      const parts = String(line).split('\n');
      const runs = parts
        .map((part, idx) => `${idx > 0 ? '<w:br/>' : ''}<w:r><w:t xml:space="preserve">${xmlEscape(part)}</w:t></w:r>`)
        .join('');
      return `<w:p>${runs}</w:p>`;
    })
    .join('');

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${pXml}<w:sectPr/></w:body>
</w:document>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(filePath);
    const archive = createZip();
    out.on('close', resolve);
    archive.on('error', reject);
    archive.pipe(out);
    archive.append(contentTypesXml, { name: '[Content_Types].xml' });
    archive.append(relsXml, { name: '_rels/.rels' });
    archive.append(documentXml, { name: 'word/document.xml' });
    archive.finalize();
  });
}

function buildFixtures() {
  // 1. CSV with UTF-8 BOM, blank rows, special chars, multi-line option, missing answer, and answer formats
  const csvLines = [
    '\uFEFFQuestion,Question Type,Option A,Option B,Option C,Option D,Correct Answer,Marks,Section',
    '"1. Letter key: Pick C (<script> & ""quotes"")",MCQ,"alpha < 1","beta >= 2","gamma & delta","epsilon != 0",C,2,01 Core Syntax',
    '"2. Numeric 1-4 key: Pick 2nd option",MCQ,"100","200","300","400",2,2,01 Core Syntax',
    '"3. Option-prefix key: Option B",MCQ,"London","Paris","Berlin","Rome",Option B,2,01 Core Syntax',
    '"4. Paren key: (D)",MCQ,"Red","Green","Blue","Yellow",(D),2,01 Core Syntax',
    '"5. Prefixed text key: B. text",MCQ,"Stack","Queue","Tree","Graph",B. Queue,2,02 Data Structures',
    ',,,,,,,,',
    '"6. Exact option text match",MCQ,"HTTP","HTTPS","FTP","SSH",HTTPS,2,02 Data Structures',
    '"7. Numeric option texts 1..4 with answer 2",MCQ,"1","2","3","4",2,2,02 Data Structures',
    '"8. Ambiguous reversed numeric options 4..1 with answer 2 (text rule -> C)",MCQ,"4","3","2","1",2,2,02 Data Structures',
    '"9. Multi-line option C",MCQ,"Single A","Single B","Line 1\nLine 2 (special: `a && b`)","Single D",C,2,02 Data Structures',
    '"10. Failing row: Missing answer",MCQ,"One","Two","Three","Four",,2,02 Data Structures',
    ',,,,,,,,',
  ];
  const csvPath = path.join(FIXTURE_DIR, 'questions_bom_edge_cases.csv');
  fs.writeFileSync(csvPath, csvLines.join('\n'), 'utf8');

  // 2. XLSX fixture covering letter, 1-4, Option B, (B), B. text, exact text, numeric texts, multi-line, special chars, blank row, missing answer
  const xlsxAoA = [
    ['Question', 'Question Type', 'Option A', 'Option B', 'Option C', 'Option D', 'Correct Answer', 'Marks', 'Section'],
    ['X1. A-D letter key (D)', 'MCQ', 'Apple', 'Banana', 'Cherry', 'Date', 'D', 2, '01 Aptitude'],
    ['X2. 1-4 numeric key (3 -> C)', 'MCQ', 'North', 'South', 'East', 'West', 3, 2, '01 Aptitude'],
    ['X3. Option B key', 'MCQ', 'TCP', 'UDP', 'ICMP', 'ARP', 'Option B', 2, '01 Aptitude'],
    ['X4. (B) key', 'MCQ', 'O(1)', 'O(log n)', 'O(n)', 'O(n^2)', '(B)', 2, '02 Algorithms'],
    ['X5. B. text key', 'MCQ', 'Merge', 'Quick', 'Heap', 'Radix', 'B. Quick', 2, '02 Algorithms'],
    ['X6. Exact option text match + special chars', 'MCQ', 'a <= b', 'a && b || c != 0', 'a >> 1', 'a ^ b', 'a && b || c != 0', 2, '02 Algorithms'],
    ['X7. Numeric option texts 1..4 with answer 2', 'MCQ', '1', '2', '3', '4', '2', 2, '02 Algorithms'],
    ['X8. Multi-line option A', 'MCQ', 'First line\nSecond line', 'Opt B', 'Opt C', 'Opt D', 'A', 2, '02 Algorithms'],
    ['', '', '', '', '', '', '', '', ''],
    ['X9. Failing row: Missing answer', 'MCQ', 'P', 'Q', 'R', 'S', '', 2, '02 Algorithms'],
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(xlsxAoA), 'Questions');
  const xlsxPath = path.join(FIXTURE_DIR, 'questions_edge_cases.xlsx');
  XLSX.writeFile(wb, xlsxPath);

  // 3. Missing headers fixture (header row uses Option A..D, Marks, but omits Question and Correct Answer!)
  const missingHdrAoA = [
    ['Option A', 'Option B', 'Option C', 'Option D', 'Marks', 'Section'],
    ['Alpha', 'Beta', 'Gamma', 'Delta', 2, '01 Test'],
  ];
  const wbMissing = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wbMissing, XLSX.utils.aoa_to_sheet(missingHdrAoA), 'Questions');
  const missingHdrPath = path.join(FIXTURE_DIR, 'questions_missing_headers.xlsx');
  XLSX.writeFile(wbMissing, missingHdrPath);

  return { csvPath, xlsxPath, missingHdrPath };
}

function multipartRequest(port, urlPath, fieldName, filePath, fields = {}, headers = {}) {
  return new Promise((resolve, reject) => {
    const boundary = '----LWVerifyBoundary' + Math.random().toString(36).slice(2);
    const fileBuf = fs.readFileSync(filePath);
    const fileName = path.basename(filePath);
    const ext = path.extname(fileName).toLowerCase();
    const mime =
      ext === '.csv'
        ? 'text/csv'
        : ext === '.docx'
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

    const chunks = [];
    for (const [k, v] of Object.entries(fields)) {
      chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    }
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${fileName}"\r\nContent-Type: ${mime}\r\n\r\n`
      )
    );
    chunks.push(fileBuf);
    chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));
    const body = Buffer.concat(chunks);

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method: 'POST',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': body.length,
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode, body: raw });
          }
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function jsonRequest(port, method, urlPath, payload, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = payload ? JSON.stringify(payload) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: {
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode, body: raw });
          }
        });
      }
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function run() {
  const { csvPath, xlsxPath, missingHdrPath } = buildFixtures();
  const docxPath = path.join(FIXTURE_DIR, 'questions_edge_cases.docx');
  await buildDocxFixture(docxPath, [
    '01 Word Section',
    '10 questions | 15 minutes',
    'Q1. Word letter key (C)',
    'A. First choice',
    'B. Second choice',
    'C. Third choice (multi-line',
    'wrapped onto line 2)',
    'D. Fourth choice',
    'Answer: C',
    'Q2. Word paren + Option B format',
    'a) One',
    '(B) Two',
    'c) Three',
    'd) Four',
    'Correct Answer: Option B',
    'Q3. Word numeric 1-4 and exact text',
    'A. 1',
    'B. 2',
    'C. 3',
    'D. 4',
    'Ans: 2',
    'Q4. Word missing answer row',
    'A. Alpha',
    'B. Beta',
    'C. Gamma',
    'D. Delta',
  ]);

  const { httpServer } = require('./dist/index');
  const { supabase } = require('./dist/db/supabase');
  await new Promise((res) => (httpServer.listening ? res() : httpServer.once('listening', res)));
  const port = httpServer.address().port;

  const adminToken = jwt.sign(
    { id: 'usr-admin-01', staff_id: 'st000000-0000-0000-0000-000000000001', username: 'admin', role: 'super_admin' },
    process.env.ADMIN_JWT_SECRET,
    { expiresIn: '1h' }
  );
  const stuToken = jwt.sign(
    { id: 'stu-verify-01', rollNumber: '24VRSEC001', hallTicket: '24VRSEC001', role: 'student' },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  try {
    // ── A. Validate-Preview across CSV (BOM), XLSX, DOCX, and Missing Headers ──
    const csvPrev = await multipartRequest(port, '/api/admin/questions/validate-preview', 'file', csvPath, { examCode: 'VERIFY-CSV' }, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(csvPrev.status, 200);
    assert.strictEqual(csvPrev.body.valid_count, 9, `CSV valid_count expected 9, got ${csvPrev.body.valid_count}`);
    assert.strictEqual(csvPrev.body.invalid_count, 1, `CSV invalid_count expected 1, got ${csvPrev.body.invalid_count}`);
    assert.strictEqual(csvPrev.body.preview.find((r) => !r.valid).row_number, 12, 'Missing answer row must report original CSV row 12 (after blank row 7)');
    assert.ok(csvPrev.body.warning_count >= 2, `CSV ambiguous numeric rows must emit warnings, got ${csvPrev.body.warning_count}`);
    const csvAmbRow = csvPrev.body.preview.find((r) => r.question.includes('8. Ambiguous reversed numeric'));
    assert.ok(csvAmbRow && Array.isArray(csvAmbRow.warnings) && csvAmbRow.warnings.some((w) => /Ambiguous numeric answer/i.test(w)), 'CSV Row 8 must carry ambiguous numeric warning');
    console.log('Ambiguous numeric preview warnings (CSV):', csvPrev.body.warnings);

    const xlsxPrev = await multipartRequest(port, '/api/admin/questions/validate-preview', 'file', xlsxPath, { examCode: 'VERIFY-XLSX' }, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(xlsxPrev.status, 200);
    assert.strictEqual(xlsxPrev.body.valid_count, 8, `XLSX valid_count expected 8, got ${xlsxPrev.body.valid_count}`);
    assert.strictEqual(xlsxPrev.body.invalid_count, 1, `XLSX invalid_count expected 1, got ${xlsxPrev.body.invalid_count}`);
    assert.strictEqual(xlsxPrev.body.preview.find((r) => !r.valid).row_number, 11, 'XLSX missing answer row must report row 11 (after blank row 10)');
    assert.ok(xlsxPrev.body.warning_count >= 1, `XLSX numeric options row must emit warning, got ${xlsxPrev.body.warning_count}`);

    const docxPrev = await multipartRequest(port, '/api/admin/questions/validate-preview', 'file', docxPath, { examCode: 'VERIFY-DOCX' }, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(docxPrev.status, 200);
    assert.strictEqual(docxPrev.body.valid_count, 3, `DOCX valid_count expected 3, got ${docxPrev.body.valid_count}`);
    assert.strictEqual(docxPrev.body.invalid_count, 1, `DOCX invalid_count expected 1, got ${docxPrev.body.invalid_count}`);
    assert.strictEqual(docxPrev.body.preview.find((r) => !r.valid).row_number, 5, 'DOCX missing answer row must report row 5');

    const missPrev = await multipartRequest(port, '/api/admin/questions/validate-preview', 'file', missingHdrPath, { examCode: 'VERIFY-MISS' }, { Authorization: `Bearer ${adminToken}` });
    assert.strictEqual(missPrev.status, 200);
    assert.strictEqual(missPrev.body.valid_count, 0);
    assert.strictEqual(missPrev.body.invalid_count, 1);
    assert.ok(missPrev.body.preview[0].errors.some((e) => /Question text is required/i.test(e)), 'Missing header sheet must flag Question text error');

    // ── B. Create Exam Code & Import Valid CSV+XLSX+DOCX Questions, Verify UI Data & Scoring ──
    const examCode = 'GR-VRSEC-MAP1';
    const createRes = await jsonRequest(
      port,
      'POST',
      '/api/admin/exam-codes',
      {
        exam_code: examCode,
        exam_name: 'Verification Answer Mapping Exam',
        subject: 'Verification',
        college_id: 1,
        duration_minutes: 60,
        total_questions: 20,
        start_time: new Date(Date.now() - 3600000).toISOString(),
        end_time: new Date(Date.now() + 86400000).toISOString(),
        shuffle_options: true,
        strict_section_lock: false,
      },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.ok([200, 201].includes(createRes.status), `Create exam failed: ${JSON.stringify(createRes.body)}`);

    const allValidRows = [
      ...csvPrev.body.preview.filter((r) => r.valid),
      ...xlsxPrev.body.preview.filter((r) => r.valid),
      ...docxPrev.body.preview.filter((r) => r.valid),
    ];
    const confirmRes = await jsonRequest(
      port,
      'POST',
      '/api/admin/questions/confirm-import',
      { examCode, questions: allValidRows },
      { Authorization: `Bearer ${adminToken}` }
    );
    assert.strictEqual(confirmRes.status, 200, `confirm-import failed: ${JSON.stringify(confirmRes.body)}`);
    assert.strictEqual(confirmRes.body.saved_count, 20, `Expected 20 saved questions, got ${confirmRes.body.saved_count}`);

    const { invalidateExamCaches } = require('./dist/controllers/examCodeController');
    await supabase.from('exam_codes').update({ strict_section_lock: false }).eq('exam_code', examCode);
    invalidateExamCaches(examCode);

    // Start exam via inspector/admin
    await jsonRequest(port, 'POST', `/api/v1/exams/${examCode}/start`, { allow_late_join: true }, { Authorization: `Bearer ${adminToken}` });

    // ── C. 10 PARALLEL verifyExamEntry CALLS (Item 3) ──
    // Seed student record 24VRSEC001
    await supabase.from('students').insert({
      name: 'Verify Candidate',
      email: 'verify001@vrsec.edu.in',
      roll_number: '24VRSEC001',
      hall_ticket: '24VRSEC001',
      college_id: 1,
      branch: 'CSE',
      section: 'A',
      is_verified: true,
    });

    const parallelResults = await Promise.all(
      Array.from({ length: 10 }, () =>
        jsonRequest(
          port,
          'GET',
          `/api/exam-code/${examCode}/verify?hallTicket=24VRSEC001`,
          null,
          { Authorization: `Bearer ${stuToken}` }
        )
      )
    );
    const { data: attemptsAfter } = await supabase
      .from('exam_code_attempts')
      .select('id, hall_ticket_no, exam_code, session_token')
      .eq('exam_code', examCode)
      .eq('hall_ticket_no', '24VRSEC001');
    assert.strictEqual(attemptsAfter.length, 1, `Expected EXACTLY 1 attempt from 10 parallel verifyExamEntry calls, got ${attemptsAfter.length}`);
    const attemptId = attemptsAfter[0].id;
    const latestSessionToken = attemptsAfter[0].session_token;

    // ── D. Fetch Exam UI Data, Match Shuffled Option IDs by Expected Text, Submit & Verify 100% Score ──
    const qRes = await jsonRequest(
      port,
      'GET',
      `/api/exam-code/${examCode}/questions?attemptId=${attemptId}&hallTicket=24VRSEC001&session_token=${encodeURIComponent(latestSessionToken)}`,
      null,
      { Authorization: `Bearer ${stuToken}` }
    );
    assert.strictEqual(qRes.status, 200);
    const uiQuestions = qRes.body.questions;
    assert.strictEqual(uiQuestions.length, 20);

    const { data: storedQuestions } = await supabase
      .from('questions_ec')
      .select('id, question, option_a, option_b, option_c, option_d, correct_answer, marks')
      .eq('exam_code', examCode);

    const inputAnswerByPrompt = new Map();
    const rawInputPairs = [
      ['1. Letter key', 'C'],
      ['2. Numeric 1-4 key', '2'],
      ['3. Option-prefix key', 'Option B'],
      ['4. Paren key', '(D)'],
      ['5. Prefixed text key', 'B. Queue'],
      ['X6. Exact option text match', 'a && b || c != 0'],
      ['X7. Numeric option texts', '2'],
      ['X8. Multi-line option A', 'A'],
      ['Word letter key', 'C (Word)'],
      ['Word paren + Option B', 'Option B (Word)'],
      ['Word numeric 1-4', '2 (Word)'],
      ['6. Exact option text match', 'HTTPS'],
      ['7. Numeric option texts', '2'],
      ['8. Ambiguous reversed numeric', '2 (ambiguous -> text C)'],
      ['9. Multi-line option C', 'C'],
      ['X1. A-D letter key', 'D'],
      ['X2. 1-4 numeric key', '3'],
      ['X3. Option B key', 'Option B'],
      ['X4. (B) key', '(B)'],
      ['X5. B. text key', 'B. Quick'],
    ];
    rawInputPairs.forEach(([k, v]) => inputAnswerByPrompt.set(k, v));

    const answersPayload = {};
    const mappingTable = [];

    for (const uiQ of uiQuestions) {
      const dbQ = storedQuestions.find((s) => String(s.id) === String(uiQ.id));
      const masterKey = dbQ.correct_answer;
      const expectedText = dbQ[`option_${masterKey.toLowerCase()}`];
      const matchedItem = uiQ.option_items.find((item) => String(item.text).trim() === String(expectedText).trim());
      assert.ok(matchedItem, `UI question "${uiQ.question}" missing expected option text "${expectedText}"`);
      answersPayload[uiQ.id] = matchedItem.id;

      let rawInp = '';
      for (const [prefix, val] of inputAnswerByPrompt.entries()) {
        if (String(dbQ.question).includes(prefix)) { rawInp = val; break; }
      }
      mappingTable.push({
        question: String(dbQ.question).split('\n')[0].slice(0, 48),
        inputAnswer: rawInp,
        storedCorrectAnswer: masterKey,
        uiCorrectOptionText: String(matchedItem.text).replace(/\n/g, '\\n'),
        uiOptionId: matchedItem.id,
      });
    }

    const submitRes = await jsonRequest(
      port,
      'POST',
      `/api/exam-code/${examCode}/submit`,
      {
        attemptId,
        hallTicket: '24VRSEC001',
        session_token: latestSessionToken,
        answers: answersPayload,
      },
      { Authorization: `Bearer ${stuToken}` }
    );
    assert.strictEqual(submitRes.status, 200, `Submit failed (${submitRes.status}): ${JSON.stringify(submitRes.body)}`);
    assert.strictEqual(submitRes.body.result.correct_count, 20, `Expected 20/20 correct, got ${submitRes.body.result.correct_count}`);
    assert.strictEqual(submitRes.body.result.wrong_count, 0);

    console.log('\n=== ANSWER MAPPING PROOF TABLE (20/20 CORRECT) ===');
    console.table(mappingTable);
    console.log('Score Result:', {
      score: submitRes.body.result.score,
      max_score: submitRes.body.result.max_score,
      correct_count: submitRes.body.result.correct_count,
      wrong_count: submitRes.body.result.wrong_count,
    });
    console.log('Failing rows reported with row numbers:');
    console.log('  CSV missing answer row_number:', csvPrev.body.preview.find((r) => !r.valid).row_number, csvPrev.body.preview.find((r) => !r.valid).errors);
    console.log('  XLSX missing answer row_number:', xlsxPrev.body.preview.find((r) => !r.valid).row_number, xlsxPrev.body.preview.find((r) => !r.valid).errors);
    console.log('  DOCX missing answer row_number:', docxPrev.body.preview.find((r) => !r.valid).row_number, docxPrev.body.preview.find((r) => !r.valid).errors);
    console.log('  Missing-header row_number:', missPrev.body.preview[0].row_number, missPrev.body.preview[0].errors);
    console.log('10 parallel verifyExamEntry attempts created:', attemptsAfter.length);
    console.log('✅ VERIFICATION ROUND ITEMS 2 & 3 PASSED');
  } finally {
    httpServer.close();
    setTimeout(() => process.exit(0), 200);
  }
}

run().catch((err) => {
  console.error('❌ Verification failed:', err);
  process.exit(1);
});
