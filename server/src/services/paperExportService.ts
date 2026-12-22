import * as XLSX from 'xlsx';
import PDFDocument from 'pdfkit';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const archiver = require('archiver');
import { Writable } from 'stream';

export interface ExportableQuestion {
  section?: string | null;
  section_duration_minutes?: number | null;
  question_set?: string | null;
  question_type?: string | null;
  marks?: number | null;
  difficulty?: string | null;
  topic?: string | null;
  question_text?: string | null;
  question?: string | null;
  option_a?: string | null;
  option_b?: string | null;
  option_c?: string | null;
  option_d?: string | null;
  correct_answer?: string | null;
  correct_option?: string | null;
  explanation?: string | null;
  diagram_url?: string | null;
  image_url?: string | null;
  starter_code?: string | null;
  test_cases?: any;
  word_limit_min?: number | null;
  word_limit_max?: number | null;
}

export interface PaperExportMeta {
  title: string;
  code?: string;
  department?: string | null;
  durationMinutes?: number;
  sectionMeta?: Array<{ name?: string; duration_minutes?: number; instructions?: string }>;
  includeAnswerKey?: boolean;
}

function safeFileSlug(raw: string): string {
  return String(raw || 'Paper')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'Paper';
}

function escapeXml(str: unknown): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function cleanText(raw: unknown): string {
  return String(raw ?? '').replace(/\r\n/g, '\n').replace(/\*\*(.+?)\*\*/gs, '$1').trim();
}

function normalizeQuestionTypeLabel(q: ExportableQuestion): string {
  const t = String(q.question_type || 'mcq').toLowerCase();
  if (t === 'coding' || t === 'code') return 'CODING';
  if (t === 'essay' || t === 'writing') return 'ESSAY';
  if (t === 'pseudocode') return 'PSEUDOCODE';
  if (t === 'diagram') return 'DIAGRAM';
  if (t === 'aptitude') return 'APTITUDE';
  return 'MCQ';
}

function groupBySection(questions: ExportableQuestion[]): Array<{ name: string; items: ExportableQuestion[] }> {
  const map = new Map<string, ExportableQuestion[]>();
  for (const q of questions) {
    const sec = String(q.section || 'General').trim() || 'General';
    if (!map.has(sec)) map.set(sec, []);
    map.get(sec)!.push(q);
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
    .map(([name, items]) => ({ name, items }));
}

function buildSectionDurationMap(sectionMeta?: PaperExportMeta['sectionMeta']): Map<string, number> {
  const map = new Map<string, number>();
  if (Array.isArray(sectionMeta)) {
    for (const sm of sectionMeta) {
      const key = String(sm?.name || '').trim().toLowerCase();
      if (key && sm?.duration_minutes) map.set(key, Number(sm.duration_minutes));
    }
  }
  return map;
}

/**
 * Generates an Excel (.xlsx) workbook buffer matching the LogicWhile LiRE importer columns.
 */
export function buildPaperXlsxBuffer(meta: PaperExportMeta, questions: ExportableQuestion[]): { buffer: Buffer; filename: string } {
  const secDurMap = buildSectionDurationMap(meta.sectionMeta);
  const rows = questions.map((q) => {
    const secName = String(q.section || 'General').trim() || 'General';
    const typeLower = String(q.question_type || 'mcq').toLowerCase();
    const isEssay = typeLower === 'essay' || typeLower === 'writing';
    return {
      Section: secName,
      'Section Duration (Min)': q.section_duration_minutes ?? secDurMap.get(secName.toLowerCase()) ?? '',
      Set: q.question_set || '',
      Type: q.question_type || 'mcq',
      Marks: isEssay ? 0 : Number(q.marks ?? 1),
      Difficulty: q.difficulty || 'Medium',
      Topic: q.topic || '',
      Question: cleanText(q.question_text || q.question || ''),
      'Option A': q.option_a ?? '',
      'Option B': q.option_b ?? '',
      'Option C': q.option_c ?? '',
      'Option D': q.option_d ?? '',
      'Correct Answer': isEssay ? '' : String(q.correct_answer || q.correct_option || '').toUpperCase(),
      Explanation: cleanText(q.explanation || ''),
      'Image Reference': q.diagram_url ?? q.image_url ?? '',
      'Starter Code': q.starter_code ?? '',
      'Test Cases': Array.isArray(q.test_cases) && q.test_cases.length > 0 ? JSON.stringify(q.test_cases) : '',
    };
  });

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 22 }, { wch: 18 }, { wch: 6 }, { wch: 12 }, { wch: 8 },
    { wch: 10 }, { wch: 20 }, { wch: 56 }, { wch: 22 }, { wch: 22 },
    { wch: 22 }, { wch: 22 }, { wch: 14 }, { wch: 36 }, { wch: 24 },
    { wch: 36 }, { wch: 24 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Questions');
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  const prefix = meta.code ? `${safeFileSlug(meta.code)}_` : '';
  return { buffer, filename: `${prefix}${safeFileSlug(meta.title)}_Paper.xlsx` };
}

/**
 * Generates a clean printable A4 PDF question paper buffer using PDFKit.
 */
export async function buildPaperPdfBuffer(meta: PaperExportMeta, questions: ExportableQuestion[]): Promise<{ buffer: Buffer; filename: string }> {
  const includeKey = meta.includeAnswerKey !== false;
  const secDurMap = buildSectionDurationMap(meta.sectionMeta);
  const groups = groupBySection(questions);
  const totalMarks = questions.reduce((sum, q) => {
    const isEssay = String(q.question_type || '').toLowerCase() === 'essay';
    return sum + (isEssay ? 0 : (Number(q.marks ?? 1) || 0));
  }, 0);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 42, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('error', reject);
    doc.on('end', () => {
      const prefix = meta.code ? `${safeFileSlug(meta.code)}_` : '';
      resolve({ buffer: Buffer.concat(chunks), filename: `${prefix}${safeFileSlug(meta.title)}_Paper.pdf` });
    });

    const pageW = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const leftX = doc.page.margins.left;

    // Header Band
    doc.rect(leftX, doc.y, pageW, 60).fill('#0F172A');
    const hdrY = doc.y + 10;
    doc.fillColor('#FFB400').font('Helvetica-Bold').fontSize(10).text('LogicWhile LiRE  •  Official Question Paper', leftX + 14, hdrY);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(15).text(meta.title, leftX + 14, hdrY + 14, { width: pageW - 28, ellipsis: true });
    const subParts = [
      meta.code ? `Code: ${meta.code}` : '',
      meta.department ? `Dept: ${meta.department}` : '',
      `${questions.length} Questions`,
      `${totalMarks} Marks`,
      meta.durationMinutes ? `${meta.durationMinutes} min` : '',
    ].filter(Boolean);
    doc.fillColor('#CBD5E1').font('Helvetica').fontSize(9).text(subParts.join('  •  '), leftX + 14, hdrY + 34, { width: pageW - 28 });
    doc.y = hdrY + 62;

    const ensureSpace = (needed: number) => {
      if (doc.y + needed > doc.page.height - doc.page.margins.bottom - 18) {
        doc.addPage();
      }
    };

    let qNum = 0;
    const keyEntries: Array<{ num: number; section: string; type: string; ans: string; explanation: string }> = [];

    for (const grp of groups) {
      ensureSpace(46);
      const secDur = secDurMap.get(grp.name.toLowerCase());
      const secMarks = grp.items.reduce((s, q) => s + (String(q.question_type || '').toLowerCase() === 'essay' ? 0 : (Number(q.marks ?? 1) || 0)), 0);
      doc.moveDown(0.5);
      const sy = doc.y;
      doc.rect(leftX, sy, pageW, 22).fill('#E2E8F0');
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10.5)
        .text(`${grp.name}   (${grp.items.length} Qs • ${secMarks} Marks${secDur ? ` • ${secDur} min` : ''})`, leftX + 8, sy + 6, { width: pageW - 16 });
      doc.y = sy + 28;

      for (const q of grp.items) {
        qNum += 1;
        const typeLbl = normalizeQuestionTypeLabel(q);
        const isEssay = typeLbl === 'ESSAY';
        const isCoding = typeLbl === 'CODING';
        const marksLbl = isEssay ? 'Marks: NA (Rubric)' : `${Number(q.marks ?? 1)} Mark${Number(q.marks ?? 1) === 1 ? '' : 's'}`;
        const ans = isEssay ? 'Subjective / AI Rubric' : String(q.correct_answer || q.correct_option || '').toUpperCase();
        keyEntries.push({ num: qNum, section: grp.name, type: typeLbl, ans: ans || '-', explanation: cleanText(q.explanation || '') });

        ensureSpace(75);
        doc.fillColor('#475569').font('Helvetica-Bold').fontSize(8.2)
          .text(`Q${qNum}.  [${typeLbl}]  •  ${marksLbl}${q.question_set ? `  •  Set ${q.question_set}` : ''}${q.difficulty ? `  •  ${q.difficulty}` : ''}`, leftX, doc.y);

        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.6)
          .text(cleanText(q.question_text || q.question || ''), leftX, doc.y + 2, { width: pageW, lineGap: 2 });

        if (q.starter_code && String(q.starter_code).trim()) {
          ensureSpace(45);
          const codeTxt = String(q.starter_code).replace(/\r\n/g, '\n').trim();
          doc.font('Courier').fontSize(8);
          const ch = doc.heightOfString(codeTxt, { width: pageW - 18 }) + 12;
          const cy = doc.y + 4;
          doc.rect(leftX, cy, pageW, ch).fill('#F1F5F9');
          doc.rect(leftX, cy, pageW, ch).stroke('#CBD5E1');
          doc.fillColor('#0F172A').text(codeTxt, leftX + 9, cy + 6, { width: pageW - 18 });
          doc.y = cy + ch + 4;
        }

        if ((q.diagram_url || q.image_url) && String(q.diagram_url || q.image_url).trim()) {
          const dUrl = String(q.diagram_url || q.image_url).trim();
          doc.fillColor('#64748B').font('Helvetica-Oblique').fontSize(8)
            .text(dUrl.startsWith('data:image/') ? '[Embedded diagram image included in digital exam]' : `Diagram: ${dUrl}`, leftX, doc.y + 2, { width: pageW });
        }

        if (!isEssay && !isCoding && (q.option_a || q.option_b || q.option_c || q.option_d)) {
          ensureSpace(34);
          const colW = (pageW - 12) / 2;
          const opts = [
            ['A', q.option_a],
            ['B', q.option_b],
            ['C', q.option_c],
            ['D', q.option_d],
          ];
          doc.font('Helvetica').fontSize(9).fillColor('#1E293B');
          for (let row = 0; row < 2; row++) {
            const leftOpt = opts[row * 2];
            const rightOpt = opts[row * 2 + 1];
            const rowY = doc.y + 3;
            const lText = `${leftOpt[0]}. ${cleanText(leftOpt[1] || '-')}`;
            const rText = `${rightOpt[0]}. ${cleanText(rightOpt[1] || '-')}`;
            const lh = doc.heightOfString(lText, { width: colW });
            const rh = doc.heightOfString(rText, { width: colW });
            doc.text(lText, leftX + 4, rowY, { width: colW });
            doc.text(rText, leftX + colW + 12, rowY, { width: colW });
            doc.y = rowY + Math.max(lh, rh, 12) + 2;
          }
        } else if (isEssay) {
          doc.fillColor('#64748B').font('Helvetica-Oblique').fontSize(8.5)
            .text(`Write response within ${q.word_limit_min || 150}–${q.word_limit_max || 250} words.`, leftX, doc.y + 3);
        }

        doc.moveDown(0.35);
        doc.moveTo(leftX, doc.y).lineTo(leftX + pageW, doc.y).strokeColor('#E2E8F0').lineWidth(0.5).stroke();
        doc.moveDown(0.35);
      }
    }

    // Answer Key & Explanations appendix
    if (includeKey && keyEntries.length > 0) {
      doc.addPage();
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(14).text('Answer Key & Explanations', leftX, doc.y);
      doc.fillColor('#64748B').font('Helvetica').fontSize(8.5).text(`${meta.title}${meta.code ? ` (${meta.code})` : ''} — Confidential (Admin Copy)`, leftX, doc.y + 2);
      doc.moveDown(0.7);

      for (const ke of keyEntries) {
        ensureSpace(26);
        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(8.8)
          .text(`Q${ke.num} [${ke.type}] -> ${ke.ans}`, leftX, doc.y, { continued: Boolean(ke.explanation) });
        if (ke.explanation) {
          doc.fillColor('#334155').font('Helvetica').fontSize(8.4)
            .text(`   —  ${ke.explanation}`, { width: pageW });
        }
        doc.moveDown(0.2);
      }
    }

    // Page footers
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      doc.fillColor('#94A3B8').font('Helvetica').fontSize(7.5)
        .text(`LogicWhile LiRE  •  ${meta.title}  •  Page ${i + 1} of ${range.count}`, leftX, doc.page.height - 28, { width: pageW, align: 'center' });
    }

    doc.end();
  });
}

/**
 * Generates a genuine OpenXML Word document (.docx) buffer using archiver (zero extra dependencies).
 */
export async function buildPaperDocxBuffer(meta: PaperExportMeta, questions: ExportableQuestion[]): Promise<{ buffer: Buffer; filename: string }> {
  const includeKey = meta.includeAnswerKey !== false;
  const secDurMap = buildSectionDurationMap(meta.sectionMeta);
  const groups = groupBySection(questions);
  const totalMarks = questions.reduce((sum, q) => {
    const isEssay = String(q.question_type || '').toLowerCase() === 'essay';
    return sum + (isEssay ? 0 : (Number(q.marks ?? 1) || 0));
  }, 0);

  const pXml = (text: string, opts?: { bold?: boolean; italic?: boolean; color?: string; size?: number; mono?: boolean; spaceAfter?: number; spaceBefore?: number }) => {
    const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
    const rPr = `<w:rPr>${opts?.mono ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>'}${opts?.bold ? '<w:b/>' : ''}${opts?.italic ? '<w:i/>' : ''}${opts?.color ? `<w:color w:val="${opts.color}"/>` : ''}<w:sz w:val="${(opts?.size ?? 10) * 2}"/></w:rPr>`;
    const runs = lines.map((line, i) => `${i > 0 ? '<w:br/>' : ''}<w:t xml:space="preserve">${escapeXml(line)}</w:t>`).join('');
    const pPr = `<w:pPr><w:spacing w:before="${opts?.spaceBefore ?? 0}" w:after="${opts?.spaceAfter ?? 80}"/></w:pPr>`;
    return `<w:p>${pPr}<w:r>${rPr}${runs}</w:r></w:p>`;
  };

  const optionTableXml = (q: ExportableQuestion) => {
    const cell = (label: string, val: unknown, fill: string) => `
      <w:tc>
        <w:tcPr>
          <w:tcW w:w="4800" w:type="dxa"/>
          <w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>
          <w:tcMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tcMar>
        </w:tcPr>
        ${pXml(`${label}. ${cleanText(val || '-')}`, { size: 9.5, spaceAfter: 0 })}
      </w:tc>`;
    return `<w:tbl>
      <w:tblPr>
        <w:tblW w:w="9600" w:type="dxa"/>
        <w:tblBorders>
          <w:top w:val="single" w:sz="4" w:color="CBD5E1"/>
          <w:left w:val="single" w:sz="4" w:color="CBD5E1"/>
          <w:bottom w:val="single" w:sz="4" w:color="CBD5E1"/>
          <w:right w:val="single" w:sz="4" w:color="CBD5E1"/>
          <w:insideH w:val="single" w:sz="4" w:color="CBD5E1"/>
          <w:insideV w:val="single" w:sz="4" w:color="CBD5E1"/>
        </w:tblBorders>
      </w:tblPr>
      <w:tr>${cell('A', q.option_a, 'F8FAFC')}${cell('B', q.option_b, 'F8FAFC')}</w:tr>
      <w:tr>${cell('C', q.option_c, 'FFFFFF')}${cell('D', q.option_d, 'FFFFFF')}</w:tr>
    </w:tbl>`;
  };

  const bodyParts: string[] = [];
  bodyParts.push(pXml('LogicWhile LiRE  •  Official Question Paper', { bold: true, color: 'D97706', size: 10, spaceAfter: 40 }));
  bodyParts.push(pXml(meta.title, { bold: true, color: '0F172A', size: 18, spaceAfter: 60 }));
  const summaryLine = [
    meta.code ? `Exam Code: ${meta.code}` : '',
    meta.department ? `Department: ${meta.department}` : '',
    `Total Questions: ${questions.length}`,
    `Total Marks: ${totalMarks}`,
    meta.durationMinutes ? `Duration: ${meta.durationMinutes} min` : '',
  ].filter(Boolean).join('   |   ');
  bodyParts.push(pXml(summaryLine, { color: '475569', size: 9.5, spaceAfter: 200 }));

  const keyEntries: Array<{ num: number; type: string; ans: string; explanation: string }> = [];
  let qNum = 0;

  for (const grp of groups) {
    const secDur = secDurMap.get(grp.name.toLowerCase());
    const secMarks = grp.items.reduce((s, q) => s + (String(q.question_type || '').toLowerCase() === 'essay' ? 0 : (Number(q.marks ?? 1) || 0)), 0);
    bodyParts.push(`<w:tbl>
      <w:tblPr><w:tblW w:w="9600" w:type="dxa"/></w:tblPr>
      <w:tr><w:tc>
        <w:tcPr><w:tcW w:w="9600" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="0F172A"/>
          <w:tcMar><w:top w:w="80" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar>
        </w:tcPr>
        ${pXml(`${grp.name}   (${grp.items.length} Questions • ${secMarks} Marks${secDur ? ` • ${secDur} min` : ''})`, { bold: true, color: 'FFB400', size: 11, spaceAfter: 0 })}
      </w:tc></w:tr>
    </w:tbl>`);
    bodyParts.push(pXml('', { spaceAfter: 60 }));

    for (const q of grp.items) {
      qNum += 1;
      const typeLbl = normalizeQuestionTypeLabel(q);
      const isEssay = typeLbl === 'ESSAY';
      const isCoding = typeLbl === 'CODING';
      const marksLbl = isEssay ? 'Marks: NA (Rubric)' : `${Number(q.marks ?? 1)} Mark${Number(q.marks ?? 1) === 1 ? '' : 's'}`;
      const ans = isEssay ? 'Subjective / AI Rubric' : String(q.correct_answer || q.correct_option || '').toUpperCase();
      keyEntries.push({ num: qNum, type: typeLbl, ans: ans || '-', explanation: cleanText(q.explanation || '') });

      bodyParts.push(pXml(`Q${qNum}.  [${typeLbl}]  •  ${marksLbl}${q.question_set ? `  •  Set ${q.question_set}` : ''}${q.difficulty ? `  •  ${q.difficulty}` : ''}`, { bold: true, color: '475569', size: 8.5, spaceBefore: 80, spaceAfter: 40 }));
      bodyParts.push(pXml(cleanText(q.question_text || q.question || ''), { bold: true, color: '0F172A', size: 10.5, spaceAfter: 60 }));

      if (q.starter_code && String(q.starter_code).trim()) {
        bodyParts.push(`<w:tbl>
          <w:tblPr><w:tblW w:w="9600" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:color="CBD5E1"/><w:left w:val="single" w:sz="12" w:color="0284C7"/><w:bottom w:val="single" w:sz="4" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:color="CBD5E1"/></w:tblBorders></w:tblPr>
          <w:tr><w:tc>
            <w:tcPr><w:tcW w:w="9600" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>
              <w:tcMar><w:top w:w="80" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar>
            </w:tcPr>
            ${pXml(String(q.starter_code).replace(/\r\n/g, '\n').trim(), { mono: true, size: 8.5, color: '0F172A', spaceAfter: 0 })}
          </w:tc></w:tr>
        </w:tbl>`);
        bodyParts.push(pXml('', { spaceAfter: 40 }));
      }

      if ((q.diagram_url || q.image_url) && String(q.diagram_url || q.image_url).trim()) {
        const dUrl = String(q.diagram_url || q.image_url).trim();
        bodyParts.push(pXml(dUrl.startsWith('data:image/') ? '[Embedded diagram image included in digital exam]' : `Diagram: ${dUrl}`, { italic: true, color: '64748B', size: 8.5, spaceAfter: 40 }));
      }

      if (!isEssay && !isCoding && (q.option_a || q.option_b || q.option_c || q.option_d)) {
        bodyParts.push(optionTableXml(q));
        bodyParts.push(pXml('', { spaceAfter: 100 }));
      } else if (isEssay) {
        bodyParts.push(pXml(`Write response within ${q.word_limit_min || 150}–${q.word_limit_max || 250} words.`, { italic: true, color: '64748B', size: 9, spaceAfter: 100 }));
      } else {
        bodyParts.push(pXml('', { spaceAfter: 80 }));
      }
    }
  }

  if (includeKey && keyEntries.length > 0) {
    bodyParts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    bodyParts.push(pXml('Answer Key & Explanations (Admin Copy)', { bold: true, color: '0F172A', size: 14, spaceAfter: 120 }));
    for (const ke of keyEntries) {
      bodyParts.push(pXml(`Q${ke.num} [${ke.type}] -> ${ke.ans}${ke.explanation ? `   -   ${ke.explanation}` : ''}`, { size: 9.5, color: '1E293B', spaceAfter: 60 }));
    }
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${bodyParts.join('\n')}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="720" w:right="900" w:bottom="720" w:left="900" w:header="360" w:footer="360"/>
    </w:sectPr>
  </w:body>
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

  const wordRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`;

  const buffer = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(Buffer.from(chunk));
        cb();
      },
    });
    sink.on('finish', () => resolve(Buffer.concat(chunks)));
    sink.on('error', reject);

    const createZip = typeof archiver === 'function'
      ? () => archiver('zip', { zlib: { level: 6 } })
      : archiver?.ZipArchive
        ? () => new archiver.ZipArchive({ zlib: { level: 6 } })
        : () => (archiver.default || archiver)('zip', { zlib: { level: 6 } });
    const archive = createZip();
    archive.on('error', reject);
    archive.pipe(sink);
    archive.append(contentTypesXml, { name: '[Content_Types].xml' });
    archive.append(relsXml, { name: '_rels/.rels' });
    archive.append(documentXml, { name: 'word/document.xml' });
    archive.append(wordRelsXml, { name: 'word/_rels/document.xml.rels' });
    void archive.finalize();
  });

  const prefix = meta.code ? `${safeFileSlug(meta.code)}_` : '';
  return { buffer, filename: `${prefix}${safeFileSlug(meta.title)}_Paper.docx` };
}
