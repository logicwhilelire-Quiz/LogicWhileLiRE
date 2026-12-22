'use strict';
/**
 * Generates both Master Question Bank upload files for LogicWhileLiRE:
 *  1. LogicWhileLiRE_Master_Question_Bank.xlsx (3 sheets, 63 Qs, Sets A/B/C, side-by-side options)
 *  2. LogicWhileLiRE_Master_Question_Bank.docx (Landscape A4 Word table, side-by-side options, embedded diagram PNGs, preserved code line breaks)
 *
 * Outputs saved to BOTH repo root and client/public/templates/.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const XLSX = require('xlsx');

const ROOT = path.resolve(__dirname, '../..');
const INFOSYS_PATH = path.join(ROOT, 'Infosys_Question_Import_Template.xlsx');
const IMG_DIR = path.join(ROOT, 'question-images');
const PUBLIC_TPL_DIR = path.join(ROOT, 'client/public/templates');

// ── Pure-Node CRC32 & ZIP Builder (zero extra dependencies) ──
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const deflated = zlib.deflateRawSync(raw);
    const useStore = deflated.length >= raw.length;
    const body = useStore ? raw : deflated;
    const method = useStore ? 0 : 8;
    const crc = crc32(raw);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(body.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    localParts.push(lfh, nameBuf, body);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(body.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);
    centralParts.push(cdh, nameBuf);

    offset += lfh.length + nameBuf.length + body.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function xmlEsc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// ── 1. Build unified 63-question Master Dataset (Infosys 60 Qs + 3 Coding Qs) ──
const infosysWb = XLSX.readFile(INFOSYS_PATH);
const baseRows = XLSX.utils.sheet_to_json(infosysWb.Sheets[infosysWb.SheetNames[0]], { defval: '' });

const codingRows = [
  {
    Question: 'Two Sum Indices\nGiven an integer array nums and an integer target, print the 0-based indices i and j (i < j) such that nums[i] + nums[j] == target.\nInput format:\n  Line 1: n (array size)\n  Line 2: n space-separated integers\n  Line 3: target integer',
    'Option A': 'Code Submission',
    'Option B': '-',
    'Option C': '-',
    'Option D': '-',
    'Correct Answer': 'A',
    Marks: 10,
    Section: '08 Coding Assessment',
    'Section Duration': 30,
    'Question Type': 'coding',
    Difficulty: 'Easy',
    Topic: 'Arrays & Hashing',
    'Image Reference': '',
    'Starter Code': 'def solve(nums, target):\n    seen = {}\n    for i, val in enumerate(nums):\n        need = target - val\n        if need in seen:\n            return seen[need], i\n        seen[val] = i\n    return -1, -1',
    'Test Cases': JSON.stringify([
      { input: '4\n2 7 11 15\n9', output: '0 1' },
      { input: '3\n3 2 4\n6', output: '1 2' },
    ]),
    Explanation: 'Use a hash map to achieve O(n) time and O(n) space.',
  },
  {
    Question: 'Valid Palindrome (Alphanumeric)\nRead a line of text and print true if it reads the same forward and backward after converting to lowercase and removing non-alphanumeric characters; otherwise print false.',
    'Option A': 'Code Submission',
    'Option B': '-',
    'Option C': '-',
    'Option D': '-',
    'Correct Answer': 'A',
    Marks: 10,
    Section: '08 Coding Assessment',
    'Section Duration': 30,
    'Question Type': 'coding',
    Difficulty: 'Medium',
    Topic: 'Strings & Two Pointers',
    'Image Reference': '',
    'Starter Code': 'def is_palindrome(s):\n    cleaned = [ch.lower() for ch in s if ch.isalnum()]\n    return cleaned == cleaned[::-1]',
    'Test Cases': JSON.stringify([
      { input: 'A man, a plan, a canal: Panama', output: 'true' },
      { input: 'LogicWhileLiRE', output: 'false' },
    ]),
    Explanation: 'Filter alphanumeric characters, normalize case, and compare symmetric pointers.',
  },
  {
    Question: 'Balanced Brackets Checker\nGiven a string containing only (), {}, and [], print YES if every opening bracket is matched and closed in the proper order, otherwise print NO.',
    'Option A': 'Code Submission',
    'Option B': '-',
    'Option C': '-',
    'Option D': '-',
    'Correct Answer': 'A',
    Marks: 10,
    Section: '08 Coding Assessment',
    'Section Duration': 30,
    'Question Type': 'coding',
    Difficulty: 'Medium',
    Topic: 'Stacks',
    'Image Reference': '',
    'Starter Code': 'def is_balanced(expr):\n    stack = []\n    pairs = {")": "(", "}": "{", "]": "["}\n    for ch in expr:\n        if ch in "({[":\n            stack.append(ch)\n        elif ch in pairs:\n            if not stack or stack.pop() != pairs[ch]:\n                return False\n    return not stack',
    'Test Cases': JSON.stringify([
      { input: '{[()]}', output: 'YES' },
      { input: '([)]', output: 'NO' },
    ]),
    Explanation: 'Use a stack; push opening brackets and match closing brackets in LIFO order.',
  },
];

const SET_LABELS = ['Set A', 'Set B', 'Set C'];
const masterRows = [...baseRows, ...codingRows].map((r, idx) => ({
  Set: SET_LABELS[idx % SET_LABELS.length],
  Section: r.Section || 'General',
  'Section Duration': Number(r['Section Duration'] || 10),
  'Question Type': String(r['Question Type'] || 'mcq').toLowerCase(),
  Question: String(r.Question || ''),
  'Option A': String(r['Option A'] ?? ''),
  'Option B': String(r['Option B'] ?? ''),
  'Option C': String(r['Option C'] ?? ''),
  'Option D': String(r['Option D'] ?? ''),
  'Correct Answer': String(r['Correct Answer'] || 'A'),
  Marks: String(r['Question Type'] || '').toLowerCase() === 'essay' ? 0 : Number(r.Marks ?? 1),
  Difficulty: r.Difficulty || 'Medium',
  Topic: r.Topic || 'General',
  'Image Reference': String(r['Image Reference'] || ''),
  'Starter Code': String(r['Starter Code'] || ''),
  'Test Cases': String(r['Test Cases'] || ''),
  Explanation: String(r.Explanation || ''),
}));

// ── 2. Build Master Excel (.xlsx) with 3 Sheets ──
const secMap = new Map();
for (const row of masterRows) {
  const prev = secMap.get(row.Section) || { Section: row.Section, Questions: 0, Marks: 0, 'Duration (Min)': row['Section Duration'], Sets: new Set(), Types: new Set() };
  prev.Questions += 1;
  prev.Marks += Number(row.Marks || 0);
  prev.Sets.add(row.Set);
  prev.Types.add(row['Question Type']);
  secMap.set(row.Section, prev);
}
const blueprintRows = Array.from(secMap.values()).map((s) => ({
  Section: s.Section,
  Questions: s.Questions,
  'Total Marks': s.Marks,
  'Section Duration (Min)': s['Duration (Min)'],
  'Question Types': Array.from(s.Types).join(', '),
  'Sets Included': Array.from(s.Sets).sort().join(', '),
}));
blueprintRows.push({
  Section: 'TOTAL (8 Sections)',
  Questions: masterRows.length,
  'Total Marks': masterRows.reduce((s, r) => s + Number(r.Marks || 0), 0),
  'Section Duration (Min)': Array.from(secMap.values()).reduce((s, x) => s + Number(x['Duration (Min)'] || 0), 0),
  'Question Types': 'mcq, aptitude, pseudocode, diagram, essay, coding',
  'Sets Included': 'Set A, Set B, Set C',
});

const instructionsRows = [
  { Step: 1, Area: 'Side-by-Side Options', Guidance: 'Keep Option A, Option B, Option C, and Option D in separate columns side by side. On the exam screen they render in a steady 2×2 grid on laptops and cleanly stacked on phones.' },
  { Step: 2, Area: 'Images & Diagrams', Guidance: 'Paste a public HTTPS URL, a repo path like /question-images/image1.png, OR open Question Bank → Add/Edit Question and press Ctrl+V to paste any screenshot directly.' },
  { Step: 3, Area: 'Code & Pseudocode', Guidance: 'Paste multiline code directly inside the Question or Starter Code cell (Alt+Enter inside Excel). Indentation and line breaks are preserved on upload and rendered in a syntax-highlighted code block.' },
  { Step: 4, Area: 'Sets (Set A / B / C)', Guidance: 'Use the Set column (Set A, Set B, Set C or A, B, C, 1, 2, 3) to balance difficulty across sets. LogicWhileLiRE also shuffles questions and options deterministically inside each section.' },
  { Step: 5, Area: 'Essay Questions', Guidance: 'Set Question Type = "essay" and Marks = 0 (Marks: NA — 5-level rubric evaluated by AI with Admin override).' },
  { Step: 6, Area: 'Coding Questions', Guidance: 'Set Question Type = "coding", add Starter Code and JSON Test Cases [{"input":"...","output":"..."}], and Marks = 10.' },
  { Step: 7, Area: 'Uploading Excel or Word', Guidance: 'Go to Admin → Import Questions (Excel) and drop either LogicWhileLiRE_Master_Question_Bank.xlsx or LogicWhileLiRE_Master_Question_Bank.docx. Both auto-preview with per-row validation.' },
];

const xlsxWb = XLSX.utils.book_new();
const wsQ = XLSX.utils.json_to_sheet(masterRows);
wsQ['!cols'] = [
  { wch: 8 }, { wch: 24 }, { wch: 15 }, { wch: 14 }, { wch: 52 },
  { wch: 24 }, { wch: 24 }, { wch: 24 }, { wch: 24 }, { wch: 13 },
  { wch: 8 }, { wch: 11 }, { wch: 20 }, { wch: 28 }, { wch: 36 },
  { wch: 30 }, { wch: 40 },
];
const wsB = XLSX.utils.json_to_sheet(blueprintRows);
wsB['!cols'] = [{ wch: 26 }, { wch: 12 }, { wch: 13 }, { wch: 22 }, { wch: 32 }, { wch: 22 }];
const wsI = XLSX.utils.json_to_sheet(instructionsRows);
wsI['!cols'] = [{ wch: 6 }, { wch: 24 }, { wch: 96 }];

XLSX.utils.book_append_sheet(xlsxWb, wsQ, 'Questions');
XLSX.utils.book_append_sheet(xlsxWb, wsB, 'Section_Blueprint');
XLSX.utils.book_append_sheet(xlsxWb, wsI, 'Instructions');

fs.mkdirSync(PUBLIC_TPL_DIR, { recursive: true });
const xlsxBuf = XLSX.write(xlsxWb, { type: 'buffer', bookType: 'xlsx' });
const xlsxRootPath = path.join(ROOT, 'LogicWhileLiRE_Master_Question_Bank.xlsx');
const xlsxPublicPath = path.join(PUBLIC_TPL_DIR, 'LogicWhileLiRE_Master_Question_Bank.xlsx');
fs.writeFileSync(xlsxRootPath, xlsxBuf);
fs.writeFileSync(xlsxPublicPath, xlsxBuf);

// ── 3. Build Master Word Document (.docx) with Side-by-Side Table & Embedded Diagram Images ──
const mediaFiles = [];
const imageRelByFile = new Map();
let relIdx = 2; // rId1 reserved for styles.xml
for (const fileName of ['image1.png', 'image2.png', 'image3.png', 'image4.png', 'image5.png']) {
  const full = path.join(IMG_DIR, fileName);
  if (fs.existsSync(full)) {
    const rId = `rId${relIdx++}`;
    mediaFiles.push({ fileName, rId, data: fs.readFileSync(full) });
    imageRelByFile.set(fileName, rId);
  }
}

function pXml(text, opts = {}) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const boldTag = opts.bold ? '<w:b/>' : '';
  const colorTag = opts.color ? `<w:color w:val="${opts.color}"/>` : '';
  const sizeTag = opts.size ? `<w:sz w:val="${opts.size}"/><w:szCs w:val="${opts.size}"/>` : '<w:sz w:val="16"/><w:szCs w:val="16"/>';
  const fontTag = opts.mono ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>' : '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>';
  const runs = lines.map((line, i) => {
    const br = i > 0 ? '<w:br/>' : '';
    return `${br}<w:r><w:rPr>${fontTag}${boldTag}${colorTag}${sizeTag}</w:rPr><w:t xml:space="preserve">${xmlEsc(line)}</w:t></w:r>`;
  }).join('');
  return `<w:p><w:pPr><w:spacing w:before="20" w:after="20"/></w:pPr>${runs}</w:p>`;
}

function drawingXml(rId, docPrId, name) {
  // ~2.3 in wide x 1.35 in tall in EMUs (914400 EMUs = 1 inch)
  const cx = 2100000;
  const cy = 1230000;
  return `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${docPrId}" name="${xmlEsc(name)}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/picture"><pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${xmlEsc(name)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rId}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

function cellXml(innerXml, widthDxa, shadingHex) {
  const shd = shadingHex ? `<w:shd w:val="clear" w:color="auto" w:fill="${shadingHex}"/>` : '';
  return `<w:tc><w:tcPr><w:tcW w:w="${widthDxa}" w:type="dxa"/>${shd}<w:tcMar><w:top w:w="60" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tcMar></w:tcPr>${innerXml}</w:tc>`;
}

// Landscape A4 printable width ~15600 dxa (11 in total - margins)
const DOC_COLS = [
  { key: 'Set', w: 680 },
  { key: 'Section', w: 1300 },
  { key: 'Question Type', w: 800 },
  { key: 'Question', w: 3400 },
  { key: 'Option A', w: 1200 },
  { key: 'Option B', w: 1200 },
  { key: 'Option C', w: 1200 },
  { key: 'Option D', w: 1200 },
  { key: 'Correct Answer', w: 680 },
  { key: 'Marks', w: 560 },
  { key: 'Difficulty', w: 720 },
  { key: 'Topic', w: 1000 },
  { key: 'Starter Code', w: 1660 },
];

const headerRowXml = `<w:tr><w:trPr><w:tblHeader/></w:trPr>${DOC_COLS.map((c) => cellXml(pXml(c.key, { bold: true, color: 'FFFFFF', size: 15 }), c.w, '0A1C68')).join('')}</w:tr>`;

let imgCounter = 1;
const bodyRowsXml = masterRows.map((row, idx) => {
  const bg = idx % 2 === 1 ? 'F8FAFC' : 'FFFFFF';
  const imgFile = row['Image Reference'] ? path.basename(row['Image Reference']) : '';
  const rId = imgFile ? imageRelByFile.get(imgFile) : null;
  const cells = DOC_COLS.map((col) => {
    const val = row[col.key];
    if (col.key === 'Question' && rId) {
      return cellXml(`${pXml(val, { size: 15 })}${drawingXml(rId, imgCounter++, imgFile)}`, col.w, bg);
    }
    if (col.key === 'Starter Code' && val) {
      return cellXml(pXml(val, { mono: true, size: 13, color: '0F172A' }), col.w, 'EEF2FF');
    }
    if (col.key === 'Set') {
      return cellXml(pXml(val, { bold: true, size: 14, color: '0A1C68' }), col.w, bg);
    }
    return cellXml(pXml(val, { size: 14, mono: col.key === 'Question' && row['Question Type'] === 'pseudocode' }), col.w, bg);
  }).join('');
  return `<w:tr>${cells}</w:tr>`;
}).join('');

const tblGrid = DOC_COLS.map((c) => `<w:gridCol w:w="${c.w}"/>`).join('');
const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${pXml('LogicWhileLiRE — Master Question Bank (Word Upload Format)', { bold: true, color: '0A1C68', size: 32 })}
    ${pXml(`Total Questions: ${masterRows.length}  |  Sections: 8 (Infosys 60 Qs / 75 Marks + 3 Coding Qs / 30 Marks)  |  Sets: Set A, Set B, Set C  |  Side-by-Side Options: A | B | C | D  |  Embedded Diagrams: ${mediaFiles.length}`, { color: '475569', size: 18 })}
    ${pXml('Upload directly via Admin → Import Questions (Excel / Word). Essay marks are 0 (NA rubric). Coding & Pseudocode line breaks and embedded diagram images are preserved automatically.', { color: '64748B', size: 16 })}
    <w:tbl>
      <w:tblPr>
        <w:tblW w:w="${DOC_COLS.reduce((s, c) => s + c.w, 0)}" w:type="dxa"/>
        <w:tblLayout w:type="fixed"/>
        <w:tblBorders>
          <w:top w:val="single" w:sz="6" w:color="CBD5E1"/>
          <w:left w:val="single" w:sz="6" w:color="CBD5E1"/>
          <w:bottom w:val="single" w:sz="6" w:color="CBD5E1"/>
          <w:right w:val="single" w:sz="6" w:color="CBD5E1"/>
          <w:insideH w:val="single" w:sz="4" w:color="CBD5E1"/>
          <w:insideV w:val="single" w:sz="4" w:color="CBD5E1"/>
        </w:tblBorders>
      </w:tblPr>
      <w:tblGrid>${tblGrid}</w:tblGrid>
      ${headerRowXml}
      ${bodyRowsXml}
    </w:tbl>
    <w:sectPr>
      <w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>
      <w:pgMar w:top="540" w:right="540" w:bottom="540" w:left="540" w:header="240" w:footer="240" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  ${mediaFiles.map((m) => `<Relationship Id="${m.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.fileName}"/>`).join('\n  ')}
</Relationships>`;

const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>`;

const docxEntries = [
  { name: '[Content_Types].xml', data: contentTypesXml },
  { name: '_rels/.rels', data: rootRelsXml },
  { name: 'word/document.xml', data: documentXml },
  { name: 'word/styles.xml', data: stylesXml },
  { name: 'word/_rels/document.xml.rels', data: docRelsXml },
  ...mediaFiles.map((m) => ({ name: `word/media/${m.fileName}`, data: m.data })),
];

const docxBuf = buildZip(docxEntries);
const docxRootPath = path.join(ROOT, 'LogicWhileLiRE_Master_Question_Bank.docx');
const docxPublicPath = path.join(PUBLIC_TPL_DIR, 'LogicWhileLiRE_Master_Question_Bank.docx');
fs.writeFileSync(docxRootPath, docxBuf);
fs.writeFileSync(docxPublicPath, docxBuf);

console.log('GENERATED_XLSX:', xlsxRootPath, '| bytes=' + xlsxBuf.length, '| rows=' + masterRows.length, '| totalMarks=' + masterRows.reduce((s, r) => s + Number(r.Marks || 0), 0));
console.log('GENERATED_DOCX:', docxRootPath, '| bytes=' + docxBuf.length, '| embeddedImages=' + mediaFiles.length);
console.log('BLUEPRINT:', JSON.stringify(blueprintRows, null, 2));
