'use strict';

process.env.PORT = '0';
process.env.TEST_MOCK_ONLY = 'true';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-mock-jwt-key-2026-xyz';
process.env.ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'test-admin-jwt-key-2026-abc';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const zlib = require('zlib');
const jwt = require('jsonwebtoken');
const XLSX = require('./node_modules/xlsx');

const { repairShiftedOptionEColumns, findQuestionsMissingDiagrams, normalizeTestCases } = require('./dist/utils/questionNormalize');
const { parseDocxQuestions } = require('./dist/utils/docxQuestionParser');
const { parsePdfQuestions } = require('./dist/utils/pdfQuestionParser');
const { extractXlsxImagesByRow } = require('./dist/utils/xlsxImageExtractor');
const { parseAndValidateXlsx } = require('./dist/services/questionImportService');

// Minimal valid 1x1 PNG with specified width/height in IHDR for deterministic zip tests
function makeTinyPng(width = 120, height = 60) {
  // 8-byte PNG signature + IHDR chunk (13 bytes data) + minimal IDAT + IEND
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB
  const ihdr = Buffer.concat([
    Buffer.from([0, 0, 0, 13]),
    Buffer.from('IHDR'),
    ihdrData,
    Buffer.alloc(4),
  ]);
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, ihdr, iend]);
}

// Pure-Node ZIP builder (STORE method 0) for injecting drawing XML into an existing XLSX buffer
function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const content = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // STORE
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 10); // STORE
    central.writeUInt32LE(content.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, content);
    centralParts.push(central);
    offset += local.length + content.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function unzipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  assert.notStrictEqual(eocd, -1, 'Valid XLSX zip must have EOCD');
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOff = buf.readUInt32LE(eocd + 16);
  const out = [];
  let ptr = cdOff;
  while (ptr + 46 <= cdOff + cdSize) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break;
    const comp = buf.readUInt16LE(ptr + 10);
    const cSize = buf.readUInt32LE(ptr + 20);
    const fnLen = buf.readUInt16LE(ptr + 28);
    const exLen = buf.readUInt16LE(ptr + 30);
    const cmLen = buf.readUInt16LE(ptr + 32);
    const lOff = buf.readUInt32LE(ptr + 42);
    const name = buf.toString('utf8', ptr + 46, ptr + 46 + fnLen);
    ptr += 46 + fnLen + exLen + cmLen;
    if (name.endsWith('/')) continue;
    const lNameLen = buf.readUInt16LE(lOff + 26);
    const lExLen = buf.readUInt16LE(lOff + 28);
    const start = lOff + 30 + lNameLen + lExLen;
    const slice = buf.subarray(start, start + cSize);
    const data = comp === 0 ? Buffer.from(slice) : zlib.inflateRawSync(slice);
    out.push({ name, data });
  }
  return out;
}

(async () => {
  console.log('================================================================');
  console.log('🧪 XLSX IMAGES, SHIFTED OPTION E REPAIR & CORS PREFLIGHT TESTS');
  console.log('================================================================\n');

  // ── 1. Unit: repairShiftedOptionEColumns ──
  const shifted = repairShiftedOptionEColumns({
    optA: '120 km, 20 kmph',
    optB: '120 km, 24 kmph',
    optC: '100 km, 22 kmph',
    optD: '110 km, 21.5 kmph',
    optE: '2',
    explicitKeyRaw: 'Let the distance be d. d/20 - d/30 = 2, so d = 120 km.',
    explanation: '',
    useZeroBased: false,
  });
  assert.strictEqual(shifted.wasShifted, true, 'Shifted 4-option row must be repaired');
  assert.strictEqual(shifted.explicitKeyRaw, '2', 'Numeric key must move out of Option E');
  assert.strictEqual(shifted.optE, '', 'Option E must be cleared after unshift');
  assert.ok(shifted.explanation.includes('Let the distance be d'), 'Explanation text must be preserved');

  const unshifted5Opt = repairShiftedOptionEColumns({
    optA: 'Only I',
    optB: 'Only II',
    optC: 'Either I or II',
    optD: 'Neither I nor II',
    optE: 'Both I and II follow',
    explicitKeyRaw: '4',
    explanation: 'J > K = P and P < R.',
    useZeroBased: false,
  });
  assert.strictEqual(unshifted5Opt.wasShifted, false, 'Genuine 5-option row must NOT be shifted');

  const unshiftedNumericOpts = repairShiftedOptionEColumns({
    optA: '1',
    optB: '2',
    optC: '3',
    optD: '4',
    optE: '5',
    explicitKeyRaw: '2',
    explanation: 'Sum equals 2',
    useZeroBased: false,
  });
  assert.strictEqual(unshiftedNumericOpts.wasShifted, false, 'Valid 5-option numeric MCQ must remain untouched');
  console.log('✅ PASS 1: repairShiftedOptionEColumns unit checks');

  // ── 2. Build synthetic XLSX with shifted rows + multi-image Row 2 + single-image Row 4 + Essay Row 5 ──
  const sheetRows = [
    [
      'Question Type', 'Question', 'Subject', 'Topic', 'Subtopic', 'difficulty',
      'Option A', 'Option B', 'Option C', 'Option D', 'Option E', 'Correct Answer(s)', 'Answer',
    ],
    [
      'MCQ', 'Which diagram best represents Dogs, Pets, and Animals?', 'Reasoning Ability', 'Venn Diagrams', 'Logic', 'easy',
      'Figure A', 'Figure B', 'Figure C', 'Figure D', '', '2', 'Dogs are pets inside animals.',
    ],
    [
      'MCQ', '**Directions:**\n\nUse the following coded relationships:\n‘A # B’ means A > B.\n‘A @ B’ means A = B.\nStatements: J # K, K @ P, P δ R\nConclusions: I. J # R', 'Reasoning Ability', 'Coded Inequalities', 'Symbols', 'medium',
      'Only I', 'Only II', 'Either I or II', 'Neither I nor II', 'Both follow', '4', 'J > K = P < R',
    ],
    [
      'MCQ', 'Find the missing number in the lower circle of the third group.', 'Numerical Puzzle', 'Number Puzzle', 'Circle', 'hard',
      '566', '600', '625', '650', '3', 'Cube left and square right.', '',
    ],
    [
      'MCQ', 'Food grains travel at 30 km/h vs 20 km/h.', 'Technical Ability', 'TSD', 'Speed', 'medium',
      '120 km, 20 kmph', '120 km, 24 kmph', '100 km, 22 kmph', '110 km, 21.5 kmph', '2', 'd/20 - d/30 = 2 so d = 120 km and speed = 24.', '',
    ],
    [
      'Essay', 'Write an essay on Responsible AI in Schools.', 'English Writing', 'Essay', 'Essay', 'medium',
      '', '', '', '', '', 'Sample rubric response...', '',
    ],
  ];

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(sheetRows);
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  const baseBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

  const entries = unzipEntries(baseBuf).filter(
    (e) => e.name !== 'xl/worksheets/_rels/sheet1.xml.rels' && !e.name.startsWith('xl/drawings/') && !e.name.startsWith('xl/media/')
  );
  entries.push(
    {
      name: 'xl/worksheets/_rels/sheet1.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>',
    },
    {
      name: 'xl/drawings/_rels/drawing1.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image2.png"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image3.png"/></Relationships>',
    },
    {
      name: 'xl/drawings/drawing1.xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
        + '<xdr:oneCellAnchor><xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>100</xdr:rowOff></xdr:from><xdr:ext cx="1200000" cy="600000"/><xdr:pic><xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>'
        + '<xdr:oneCellAnchor><xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>800</xdr:rowOff></xdr:from><xdr:ext cx="900000" cy="700000"/><xdr:pic><xdr:blipFill><a:blip r:embed="rId2"/></xdr:blipFill></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>'
        + '<xdr:oneCellAnchor><xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>3</xdr:row><xdr:rowOff>100</xdr:rowOff></xdr:from><xdr:ext cx="1500000" cy="800000"/><xdr:pic><xdr:blipFill><a:blip r:embed="rId3"/></xdr:blipFill></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>'
        + '</xdr:wsDr>',
    },
    { name: 'xl/media/image1.png', data: makeTinyPng(300, 100) },
    { name: 'xl/media/image2.png', data: makeTinyPng(200, 120) },
    { name: 'xl/media/image3.png', data: makeTinyPng(370, 158) },
  );
  const syntheticXlsx = buildZip(entries);

  const imgMap = extractXlsxImagesByRow(syntheticXlsx);
  assert.ok(String(imgMap.get(2) || '').startsWith('data:image/svg+xml;base64,'), 'Row 2 with 2 PNGs must produce combined SVG data URI');
  assert.ok(String(imgMap.get(4) || '').startsWith('data:image/png;base64,'), 'Row 4 with 1 PNG must produce PNG data URI');

  const svcRes = parseAndValidateXlsx(syntheticXlsx);
  assert.strictEqual(svcRes.valid, true, `parseAndValidateXlsx errors: ${JSON.stringify(svcRes.errors)}`);
  assert.strictEqual(svcRes.rows.length, 5, 'All 5 rows must pass parseAndValidateXlsx');
  assert.strictEqual(svcRes.rows[2].correct_option, 'c', 'Shifted Row 4 key "3" must resolve to c');
  assert.ok(String(svcRes.rows[2].diagram_url || '').startsWith('data:image/png;base64,'), 'Row 4 must have embedded diagram_url');
  assert.strictEqual(svcRes.rows[3].correct_option, 'b', 'Shifted Row 5 key "2" must resolve to b');
  assert.ok(findQuestionsMissingDiagrams(svcRes.rows).length === 0, 'Diagram guard must pass on extracted XLSX diagrams');
  console.log('✅ PASS 2: extractXlsxImagesByRow + parseAndValidateXlsx');

  // ── 3. HTTP Tests: CORS Preflight (x-device-mobile) & /api/admin/questions/validate-preview ──
  const { httpServer } = require('./dist/index.js');
  await new Promise((resolve) => {
    if (httpServer.listening) return resolve();
    httpServer.listen(0, '127.0.0.1', resolve);
  });
  const port = httpServer.address().port;

  // 3a. CORS OPTIONS preflight test
  const preflightRes = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method: 'OPTIONS',
      path: '/api/exam-code/GR-TEST-001/verify?hallTicket=24HU1A05F9',
      headers: {
        Origin: 'https://logicwhilelire.com',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization,x-device-id,x-device-mobile,x-tab-id',
      },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
  const allowedHdrs = String(preflightRes.headers['access-control-allow-headers'] || '').toLowerCase();
  assert.ok(allowedHdrs.includes('x-device-mobile'), `Expected x-device-mobile in ACAH, got: ${allowedHdrs}`);
  console.log('✅ PASS 3a: CORS preflight allows x-device-mobile header');

  // 3b. Multipart upload to /api/admin/questions/validate-preview using Node built-in FormData + fetch
  const adminToken = jwt.sign(
    { staff_id: 'admin-1', role: 'super_admin', username: 'admin' },
    process.env.ADMIN_JWT_SECRET,
    { expiresIn: '1h' }
  );

  const postPreview = async (xlsxBuf, filename) => {
    const fd = new FormData();
    fd.append('file', new Blob([xlsxBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename);
    fd.append('examCode', 'GR-CSK-SYNTH');
    const r = await fetch(`http://127.0.0.1:${port}/api/admin/questions/validate-preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: fd,
    });
    return { status: r.status, data: await r.json() };
  };

  const synthPreview = await postPreview(syntheticXlsx, 'synthetic.xlsx');
  assert.strictEqual(synthPreview.status, 200);
  assert.strictEqual(synthPreview.data.valid_count, 5, `Expected 5 valid synthetic rows, got ${synthPreview.data.valid_count}; errors=${JSON.stringify(synthPreview.data.errors)}`);
  assert.strictEqual(synthPreview.data.invalid_count, 0);
  assert.ok(synthPreview.data.preview[0].diagram_url.startsWith('data:image/svg+xml;base64,'));
  assert.ok(synthPreview.data.preview[2].diagram_url.startsWith('data:image/png;base64,'));
  assert.strictEqual(synthPreview.data.preview[2].correct_answer, 'C');
  assert.strictEqual(synthPreview.data.preview[3].correct_answer, 'B');
  console.log('✅ PASS 3b: /api/admin/questions/validate-preview parses shifted rows & embedded diagrams');

  // 3c. Optional check against uploaded Workbook1.xlsx if present locally
  const userWorkbookPath = 'C:\\Users\\venka\\.gemini\\antigravity\\brain\\c1da1923-e0ac-4c51-9064-fe8e95479e81\\.user_uploaded\\media_1798436423649_320022a2.xlsx';
  if (fs.existsSync(userWorkbookPath)) {
    const wbBuf = fs.readFileSync(userWorkbookPath);
    const wbPreview = await postPreview(wbBuf, 'Workbook1.xlsx');
    assert.strictEqual(wbPreview.status, 200);
    assert.strictEqual(wbPreview.data.total_rows, 19);
    assert.strictEqual(wbPreview.data.valid_count, 18, `Expected 18 unique valid rows in Workbook1.xlsx; errors=${JSON.stringify(wbPreview.data.errors)}`);
    assert.strictEqual(wbPreview.data.duplicate_count, 1, 'Row 10 exact duplicate of Row 8 must remain flagged cleanly');
    const missingDiag = findQuestionsMissingDiagrams(wbPreview.data.preview.filter((r) => r.valid));
    assert.strictEqual(missingDiag.length, 0, `Expected 0 missing diagrams in Workbook1.xlsx; got ${JSON.stringify(missingDiag)}`);
    console.log('✅ PASS 3c: User Workbook1.xlsx -> 18/19 valid (only genuine duplicate Row 10 flagged), all 4 embedded diagrams attached');
  } else {
    console.log('ℹ️  Skipped optional local Workbook1.xlsx check (fixture absent)');
  }

  // ── 4. normalizeTestCases + DOCX Coding & Multi-Image + PDF Coding checks ──
  const tcFromJson = normalizeTestCases('[{"input":"2 3","output":"5"}]');
  assert.strictEqual(tcFromJson.length, 1);
  assert.strictEqual(tcFromJson[0].input_text, '2 3');
  assert.strictEqual(tcFromJson[0].expected_output, '5');

  const tcFromText = normalizeTestCases('Input: 10 20; Output: 30\nSample Input: 4 5; Expected Output: 9');
  assert.strictEqual(tcFromText.length, 2);
  assert.strictEqual(tcFromText[1].input_text, '4 5');
  assert.strictEqual(tcFromText[1].expected_output, '9');

  const docxDocXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<w:body>' +
    '<w:p><w:r><w:t>01 Coding</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>Q1. Sum two numbers from stdin. Sample Input: 3 4 Expected Output: 7</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>Answer: print(sum(map(int, input().split())))</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>02 Visual Reasoning</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>Q-2) Which Venn figure matches Dogs and Pets?</w:t></w:r><w:r><w:drawing r:embed="rId1"/></w:r></w:p>' +
    '<w:p><w:r><w:drawing r:embed="rId2"/></w:r></w:p>' +
    '<w:p><w:r><w:t>A. Opt1</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>B. Opt2</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>C. Opt3</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>D. Opt4</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>Answer: B</w:t></w:r></w:p>' +
    '</w:body></w:document>';
  const docxRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/img1.png"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/img2.png"/>' +
    '</Relationships>';
  const sampleDocx = buildZip([
    { name: 'word/document.xml', data: docxDocXml },
    { name: 'word/_rels/document.xml.rels', data: docxRelsXml },
    { name: 'word/media/img1.png', data: makeTinyPng(200, 80) },
    { name: 'word/media/img2.png', data: makeTinyPng(180, 90) },
  ]);
  const docxRows = parseDocxQuestions(sampleDocx);
  assert.strictEqual(docxRows.length, 2);
  assert.strictEqual(docxRows[0]['Question Type'], 'Coding');
  assert.ok(String(docxRows[0]['Test Cases'] || '').includes('"input":"3 4"'), 'DOCX coding must extract Test Cases');
  assert.ok(String(docxRows[1]['Diagram URL'] || '').startsWith('data:image/svg+xml;base64,'), 'DOCX multi-image must combine into stacked SVG data URI');

  const samplePdfStream = [
    'BT',
    '/F1 12 Tf',
    '72 720 Td',
    '(Section 1: Coding) Tj T*',
    '(Q1. [Coding] Add two integers. Sample Input: 8 9 Expected Output: 17) Tj T*',
    '(Section 2: Aptitude) Tj T*',
    '(Ques 2: What is 2 + 3?) Tj T*',
    '(A: 4) Tj T*',
    '(B: 5) Tj T*',
    '(C: 6) Tj T*',
    '(D: 7) Tj T*',
    '(Ans. B) Tj T*',
    'ET',
  ].join('\n');
  const samplePdfBuf = Buffer.from(
    `%PDF-1.4\n1 0 obj << /Length ${Buffer.byteLength(samplePdfStream)} >>\nstream\n${samplePdfStream}\nendstream\nendobj\n%%EOF\n`,
    'latin1'
  );
  const pdfRows = parsePdfQuestions(samplePdfBuf);
  assert.strictEqual(pdfRows.length, 2);
  assert.strictEqual(pdfRows[0]['Question Type'], 'Coding');
  assert.ok(String(pdfRows[0]['Test Cases'] || '').includes('"output":"17"'), 'PDF coding must extract Test Cases');
  assert.strictEqual(pdfRows[1]['Option B'], '5');
  assert.strictEqual(pdfRows[1]['Correct Answer'], 'B');
  console.log('✅ PASS 4: normalizeTestCases, DOCX multi-image/coding & PDF coding parity');

  console.log('\n🎉 ALL XLSX IMAGE, SHIFT REPAIR & CORS TESTS PASSED!');
  try { httpServer.close(); } catch {}
  process.exit(0);
})().catch((err) => {
  console.error('❌ TEST FAILED:', err);
  process.exit(1);
});
