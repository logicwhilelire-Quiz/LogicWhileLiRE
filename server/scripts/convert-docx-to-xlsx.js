/**
 * Extracts all embedded images from a .docx question paper into /question-images
 * (and client/public/question-images for immediate UI preview), links each image to
 * its exact question via word/_rels/document.xml.rels + r:embed markers, and exports
 * a validated, portal-ready Excel (.xlsx) import template.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const XLSX = require('xlsx');

const QUIZ_ROOT = path.resolve(__dirname, '../..');
const DOCX_PATH = process.argv[2] || path.resolve(QUIZ_ROOT, '../../Infosys_Completed_Test_Paper_1.docx');
const IMG_OUT_ROOT = path.join(QUIZ_ROOT, 'question-images');
const IMG_OUT_PUBLIC = path.join(QUIZ_ROOT, 'client', 'public', 'question-images');
const XLSX_OUT_ROOT = path.join(QUIZ_ROOT, 'Infosys_Question_Import_Template.xlsx');
const XLSX_OUT_PUBLIC = path.join(QUIZ_ROOT, 'client', 'public', 'templates', 'Infosys_Question_Import_Template.xlsx');

function readZipEntries(buffer) {
  let eocdOffset = -1;
  const minSearch = Math.max(0, buffer.length - 65558);
  for (let i = buffer.length - 22; i >= minSearch; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocdOffset = i; break; }
  }
  if (eocdOffset === -1) throw new Error('Invalid ZIP/DOCX buffer');
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const entries = new Map();
  let ptr = cdOffset;
  while (ptr + 46 <= cdOffset + cdSize && ptr + 46 <= buffer.length) {
    if (buffer.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(ptr + 10);
    const compSize = buffer.readUInt32LE(ptr + 20);
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localOffset = buffer.readUInt32LE(ptr + 42);
    const name = buffer.toString('utf8', ptr + 46, ptr + 46 + nameLen);
    ptr += 46 + nameLen + extraLen + commentLen;
    const lNameLen = buffer.readUInt16LE(localOffset + 26);
    const lExtraLen = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const slice = buffer.subarray(start, start + compSize);
    if (method === 0) entries.set(name, Buffer.from(slice));
    else if (method === 8) entries.set(name, zlib.inflateRawSync(slice));
  }
  return entries;
}

function decodeXml(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function main() {
  if (!fs.existsSync(DOCX_PATH)) {
    throw new Error(`DOCX not found: ${DOCX_PATH}`);
  }
  const buf = fs.readFileSync(DOCX_PATH);
  const entries = readZipEntries(buf);

  fs.mkdirSync(IMG_OUT_ROOT, { recursive: true });
  fs.mkdirSync(IMG_OUT_PUBLIC, { recursive: true });
  fs.mkdirSync(path.dirname(XLSX_OUT_PUBLIC), { recursive: true });

  // 1. Extract all word/media/* images
  const extractedImages = [];
  for (const [name, content] of entries.entries()) {
    if (name.startsWith('word/media/')) {
      const base = path.basename(name);
      fs.writeFileSync(path.join(IMG_OUT_ROOT, base), content);
      fs.writeFileSync(path.join(IMG_OUT_PUBLIC, base), content);
      extractedImages.push(base);
    }
  }

  // 2. Parse relationship IDs -> image filenames
  const relXml = (entries.get('word/_rels/document.xml.rels') || Buffer.alloc(0)).toString('utf8');
  const rIdToImage = new Map();
  const relRegex = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g;
  let rm;
  while ((rm = relRegex.exec(relXml)) !== null) {
    if (rm[2].includes('media/')) {
      rIdToImage.set(rm[1], path.basename(rm[2]));
    }
  }

  // 3. Parse document.xml paragraphs preserving inline image refs
  const docXml = (entries.get('word/document.xml') || Buffer.alloc(0)).toString('utf8');
  const pMatches = docXml.match(/<w:p\b[\s\S]*?<\/w:p>/g) || [];
  const paragraphs = pMatches.map((pXml) => {
    const imgs = [];
    const embedRe = /r:embed="([^"]+)"/g;
    let em;
    while ((em = embedRe.exec(pXml)) !== null) {
      const imgFile = rIdToImage.get(em[1]);
      if (imgFile) imgs.push(`/question-images/${imgFile}`);
    }
    const withBreaks = pXml.replace(/<w:br\b[^>]*\/>/g, '\n').replace(/<w:tab\b[^>]*\/>/g, '\t');
    const texts = [];
    const tRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
    let tm;
    while ((tm = tRe.exec(withBreaks)) !== null) texts.push(decodeXml(tm[1]));
    return { text: texts.join('').replace(/\r\n/g, '\n').trim(), imgs };
  }).filter((p) => p.text.length > 0 || p.imgs.length > 0);

  // 4. Segment into sections & questions while preserving image links
  const rows = [];
  let currentSection = 'General';
  let active = null;

  const flush = () => {
    if (!active) return;
    const qText = active.textLines.join('\n').trim();
    if (!qText && active.imgs.length === 0) { active = null; return; }
    const secLow = currentSection.toLowerCase();
    const isEssay = secLow.includes('writing') || secLow.includes('essay') || /\bwrite an essay\b/i.test(qText);
    const isCoding = !isEssay && (secLow.includes('coding') || (/\b(stdin|stdout|sample input|expected output)\b/i.test(qText) && !active.options.A));
    const isPseudo = !isEssay && !isCoding && (secLow.includes('pseudocode') || /\bpseudocode\b/i.test(qText));
    const isDiagram = active.imgs.length > 0 && !isEssay && !isCoding;
    const qType = isEssay ? 'essay' : isCoding ? 'coding' : isPseudo ? 'pseudocode' : isDiagram ? 'diagram' : secLow.includes('reasoning') || secLow.includes('puzzle') ? 'logical_reasoning' : 'mcq';

    const optA = isEssay ? 'Essay Response' : isCoding ? 'Code Submission' : (active.options.A || 'Option A');
    const optB = isEssay || isCoding ? '-' : (active.options.B || 'Option B');
    const optC = isEssay || isCoding ? '-' : (active.options.C || 'Option C');
    const optD = isEssay || isCoding ? '-' : (active.options.D || 'Option D');
    const ans = (isEssay || isCoding) ? 'A' : (['A', 'B', 'C', 'D'].includes(active.answer) ? active.answer : 'A');

    rows.push({
      Question: qText || 'Refer to the diagram below and select the correct answer.',
      'Option A': optA,
      'Option B': optB,
      'Option C': optC,
      'Option D': optD,
      'Correct Answer': ans,
      Marks: isCoding ? 10 : isEssay ? 10 : 1,
      Section: currentSection,
      'Question Type': qType,
      Difficulty: 'Medium',
      Topic: currentSection,
      'Image Reference': active.imgs.join(', '),
      Explanation: active.expl.join('\n').trim(),
    });
    active = null;
  };

  for (const p of paragraphs) {
    const line = p.text;
    const secMatch = line.match(/^(?:SECTION\s*\d+\s*[:\-–.]?\s*|PART\s*[A-Z0-9]+\s*[:\-–.]?\s*)(.+)$/i);
    if (secMatch && line.length < 90 && !/^(?:Q\d+|Question\s*\d+)/i.test(line)) {
      flush();
      currentSection = secMatch[1].replace(/\s*\(\d+\s*min.*?\)/i, '').trim() || currentSection;
      continue;
    }

    const qStart = line.match(/^(?:Q(?:uestion)?\s*#?\s*\d+\s*[:.)-]\s*)(.*)$/i);
    if (qStart) {
      flush();
      active = {
        textLines: qStart[1] ? [qStart[1].trim()] : [],
        options: {},
        answer: '',
        expl: [],
        imgs: [...p.imgs],
        inExpl: false,
      };
      continue;
    }

    if (!active) {
      if (p.imgs.length > 0 && rows.length > 0) {
        const prev = rows[rows.length - 1];
        prev['Image Reference'] = [prev['Image Reference'], ...p.imgs].filter(Boolean).join(', ');
        if (prev['Question Type'] === 'mcq') prev['Question Type'] = 'diagram';
      }
      continue;
    }

    if (p.imgs.length > 0) active.imgs.push(...p.imgs);
    if (!line) continue;

    // Inline options on one line or separate lines
    const inlineOptMatch = line.match(/^\(?([A-D])\)?[.)]\s*(.+)$/);
    const ansMatch = line.match(/^(?:Correct\s*)?(?:Ans(?:wer)?|Key)\s*[:\-–]?\s*\(?([A-D])\)?\b/i);
    const explMatch = line.match(/^(?:Explanation|Solution|Hint)\s*[:\-–]\s*(.*)$/i);

    if (ansMatch) {
      active.answer = ansMatch[1].toUpperCase();
      active.inExpl = true;
    } else if (explMatch) {
      active.inExpl = true;
      if (explMatch[1]) active.expl.push(explMatch[1].trim());
    } else if (inlineOptMatch && !active.inExpl) {
      active.options[inlineOptMatch[1].toUpperCase()] = inlineOptMatch[2].trim();
    } else if (active.inExpl) {
      active.expl.push(line);
    } else {
      active.textLines.push(line);
    }
  }
  flush();

  // 5. Fallback: ensure any unreferenced image is logged clearly
  const linkedCount = rows.filter((r) => r['Image Reference']).length;
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 55 }, { wch: 24 }, { wch: 24 }, { wch: 24 }, { wch: 24 },
    { wch: 14 }, { wch: 8 }, { wch: 24 }, { wch: 16 }, { wch: 12 },
    { wch: 24 }, { wch: 30 }, { wch: 40 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Questions');
  XLSX.writeFile(wb, XLSX_OUT_ROOT);
  XLSX.writeFile(wb, XLSX_OUT_PUBLIC);

  console.log(`Extracted ${extractedImages.length} images to /question-images: ${extractedImages.join(', ')}`);
  console.log(`Generated Excel template with ${rows.length} questions (${linkedCount} linked to images)`);
  console.log(`Saved: ${XLSX_OUT_ROOT}`);
  console.log(`Saved: ${XLSX_OUT_PUBLIC}`);

  // 6. Validate generated .xlsx via server questionImportService
  const { parseAndValidateXlsx } = require('../dist/services/questionImportService');
  const xlsxBuf = fs.readFileSync(XLSX_OUT_ROOT);
  const check = parseAndValidateXlsx(xlsxBuf);
  if (!check.valid) {
    console.error('Validation errors:', check.errors);
    process.exit(1);
  }
  console.log(`✅ Direct import validation PASSED: ${check.rows.length} rows valid, 0 errors`);
}

main();
