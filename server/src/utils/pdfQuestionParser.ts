import zlib from 'zlib';
import { normalizeTestCases } from './questionNormalize';

export interface ParsedPdfQuestionRow {
  'Question Type': string;
  Section: string;
  'Section Duration'?: number;
  Topic: string;
  Question: string;
  'Option A': string;
  'Option B': string;
  'Option C': string;
  'Option D': string;
  'Option E'?: string;
  'Correct Answer': string;
  Marks: number;
  Difficulty: string;
  Explanation: string;
  'Starter Code': string;
  'Test Cases'?: string;
}

/**
 * Decodes PDF literal string escapes inside parentheses `(...)`.
 */
function decodePdfLiteralString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === 'n') { out += '\n'; i++; }
      else if (next === 'r') { out += '\r'; i++; }
      else if (next === 't') { out += '\t'; i++; }
      else if (next === 'b') { out += '\b'; i++; }
      else if (next === 'f') { out += '\f'; i++; }
      else if (next === '(' || next === ')' || next === '\\') { out += next; i++; }
      else if (/[0-7]/.test(next)) {
        const oct = raw.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)?.[0] || next;
        out += String.fromCharCode(parseInt(oct, 8));
        i += oct.length;
      } else {
        out += next;
        i++;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Decodes PDF hex string `<48656C6C6F>` (supports UTF-16BE BOM and ASCII/Latin1).
 */
function decodePdfHexString(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (!clean) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const buf = Buffer.from(padded, 'hex');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    let str = '';
    for (let i = 2; i + 1 < buf.length; i += 2) {
      str += String.fromCharCode((buf[i] << 8) | buf[i + 1]);
    }
    return str;
  }
  return buf.toString('latin1');
}

/**
 * Extracts text lines from a single decompressed PDF content stream.
 */
function extractTextFromContentStream(streamText: string): string[] {
  const lines: string[] = [];
  let currentLine = '';

  const flushLine = () => {
    const t = currentLine
      .replace(/\x95/g, '•')
      .replace(/\x96/g, '–')
      .replace(/\x97/g, '—')
      .replace(/[\x91\x92]/g, "'")
      .replace(/[\x93\x94]/g, '"')
      .replace(/\s+/g, ' ')
      .trim();
    if (t) lines.push(t);
    currentLine = '';
  };

  // Match text blocks BT ... ET
  const btRegex = /\bBT\b([\s\S]*?)\bET\b/g;
  let btMatch: RegExpExecArray | null;
  while ((btMatch = btRegex.exec(streamText)) !== null) {
    const block = btMatch[1];
    let pending = '';
    let inArray = false;
    let arrayBuf = '';

    // Parse simple TJ arrays and Tj strings cleanly
    for (let i = 0; i < block.length; i++) {
      const ch = block[i];
      if (ch === '[') {
        inArray = true;
        arrayBuf = '';
        continue;
      }
      if (ch === ']' && inArray) {
        inArray = false;
        const innerTok = /\((?:\\.|[^\\()])*\)|<[0-9a-fA-F\s]*>|-?\d+(?:\.\d+)?/g;
        let it: RegExpExecArray | null;
        while ((it = innerTok.exec(arrayBuf)) !== null) {
          const val = it[0];
          if (val.startsWith('(')) currentLine += decodePdfLiteralString(val.slice(1, -1));
          else if (val.startsWith('<')) currentLine += decodePdfHexString(val.slice(1, -1));
          else if (Number(val) < -180 && currentLine && !currentLine.endsWith(' ')) {
            currentLine += ' ';
          }
        }
        arrayBuf = '';
        continue;
      }
      if (inArray) {
        arrayBuf += ch;
        continue;
      }
      if (ch === '(') {
        let depth = 1;
        let j = i + 1;
        let lit = '';
        while (j < block.length && depth > 0) {
          if (block[j] === '\\' && j + 1 < block.length) {
            lit += block[j] + block[j + 1];
            j += 2;
            continue;
          }
          if (block[j] === '(') depth++;
          else if (block[j] === ')') {
            depth--;
            if (depth === 0) break;
          }
          lit += block[j];
          j++;
        }
        pending += decodePdfLiteralString(lit);
        i = j;
        continue;
      }
      if (ch === '<' && block[i + 1] !== '<') {
        const end = block.indexOf('>', i + 1);
        if (end > i) {
          pending += decodePdfHexString(block.slice(i + 1, end));
          i = end;
          continue;
        }
      }
      if ((ch === 'T' || ch === '\'') && !/[A-Za-z]/.test(block[i - 1] || '')) {
        const ahead = block.slice(i, i + 3);
        if (ahead.startsWith('Tj')) {
          currentLine += pending;
          pending = '';
          i += 1;
        } else if (ahead.startsWith('Td') || ahead.startsWith('TD') || ahead.startsWith('Tm') || ahead.startsWith('T*')) {
          flushLine();
          pending = '';
          i += 1;
        } else if (ch === '\'') {
          flushLine();
          currentLine += pending;
          pending = '';
        }
      }
    }
    if (pending) currentLine += pending;
    flushLine();
  }

  return lines;
}

/**
 * Extracts readable text lines from a text-based PDF buffer (supports FlateDecode & raw streams).
 */
export function extractTextLinesFromPdf(buffer: Buffer): string[] {
  if (!buffer || buffer.length < 8 || buffer.subarray(0, 4).toString('latin1') !== '%PDF') {
    throw new Error('Invalid PDF file header. Please upload a valid .pdf document.');
  }

  const rawLatin = buffer.toString('latin1');
  const allLines: string[] = [];

  // Iterate PDF stream ... endstream blocks
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\n?endstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(rawLatin)) !== null) {
    const startIdx = match.index + match[0].indexOf('\n') + 1;
    let endIdx = match.index + match[0].lastIndexOf('endstream');
    while (endIdx > startIdx && (buffer[endIdx - 1] === 0x0a || buffer[endIdx - 1] === 0x0d)) {
      endIdx--;
    }
    const rawSlice = buffer.subarray(startIdx, endIdx);
    const dictBefore = rawLatin.slice(Math.max(0, match.index - 260), match.index);
    const isFlate = /\/FlateDecode\b/.test(dictBefore);
    const isImageOrFont = /\/Subtype\s*\/Image\b|\/Length1\b|\/Subtype\s*\/Type1C\b/.test(dictBefore);
    if (isImageOrFont) continue;

    let decoded = '';
    if (isFlate) {
      try {
        decoded = zlib.inflateSync(rawSlice).toString('latin1');
      } catch {
        try {
          decoded = zlib.inflateRawSync(rawSlice).toString('latin1');
        } catch {
          continue;
        }
      }
    } else {
      decoded = rawSlice.toString('latin1');
    }

    if (decoded.includes('BT') && decoded.includes('ET')) {
      allLines.push(...extractTextFromContentStream(decoded));
    }
  }

  return allLines;
}

/**
 * Parses a text-based PDF exam paper into structured question rows matching the Excel/Word validator.
 * Handles both standard exam formats (`Q1. ...`, `A) ...`, `Answer: B`) and LogicWhile LiRE exported PDFs
 * (including trailing Answer Key & Explanations appendix).
 */
export function parsePdfQuestions(buffer: Buffer): ParsedPdfQuestionRow[] {
  const lines = extractTextLinesFromPdf(buffer);
  if (lines.length === 0) {
    throw new Error(
      'This PDF contains no selectable text (it may be a scanned image). Please upload a text-based PDF, Word (.docx), or Excel (.xlsx) file.'
    );
  }

  // Split optional "Answer Key" appendix at the end
  let answerKeyStart = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^answer\s+key\b/i.test(lines[i])) {
      answerKeyStart = i;
      break;
    }
  }

  const keyMap = new Map<number, { ans: string; explanation: string }>();
  const bodyLines = answerKeyStart >= 0 ? lines.slice(0, answerKeyStart) : lines;
  const keyLines = answerKeyStart >= 0 ? lines.slice(answerKeyStart + 1) : [];

  for (const kl of keyLines) {
    const km = kl.match(/^Q(\d+)\s*(?:\[[^\]]*\])?\s*(?:→|->|:|=|!['’])\s*(?:(?:option|choice|part)\s*)?\(?([A-E1-5]|Subjective[^\s—-]*)\)?(?:\s*[—.-]\s*(.*))?$/i);
    if (km) {
      const rawToken = km[2].toUpperCase();
      const mapped = /^[1-5]$/.test(rawToken)
        ? ['A', 'B', 'C', 'D', 'E'][Number(rawToken) - 1]
        : (/^[A-E]$/.test(rawToken) ? rawToken : 'A');
      keyMap.set(Number(km[1]), {
        ans: mapped,
        explanation: (km[3] || '').trim(),
      });
    }
  }

  const rows: ParsedPdfQuestionRow[] = [];
  let currentSection = 'General';
  let currentDuration: number | undefined = undefined;
  let current: {
    num?: number;
    type: string;
    marks: number;
    difficulty: string;
    section: string;
    question: string[];
    options: Record<'A' | 'B' | 'C' | 'D' | 'E', string>;
    ans: string;
    explanation: string;
  } | null = null;
  let lastOpt: 'A' | 'B' | 'C' | 'D' | 'E' | null = null;

  const commitCurrent = () => {
    if (!current) return;
    let qText = current.question.join('\n').replace(/\*\*(.+?)\*\*/gs, '$1').trim();
    if (!qText) {
      current = null;
      return;
    }
    let starterCode = '';
    const fence = qText.match(/```[a-zA-Z0-9_-]*\r?\n?([\s\S]*?)```/);
    if (fence) {
      starterCode = fence[1].trim();
      qText = qText.replace(fence[0], '').trim() || qText;
    } else {
      const qLines = qText.split('\n');
      const codeStartIdx = qLines.findIndex((ln, idx) => {
        if (idx === 0) return false;
        const t = ln.trim();
        return /^(?:Function\s+[a-zA-Z_]|Set\s+[a-zA-Z_]\w*\s*(?:,\s*[a-zA-Z_]\w*\s*)*=|Declare\s+[a-zA-Z_]|Integer\s+[a-zA-Z_]|def\s+[a-zA-Z_]|class\s+[a-zA-Z_]|#include\b|public\s+static\b|int\s+main\b)/i.test(t);
      });
      if (codeStartIdx > 0) {
        starterCode = qLines.slice(codeStartIdx).join('\n').trim();
        qText = qLines.slice(0, codeStartIdx).join('\n').trim() || qText;
      }
    }
    const keyInfo = current.num ? keyMap.get(current.num) : undefined;
    const isEssay = current.type.toLowerCase() === 'essay';
    const isCoding = current.type.toLowerCase() === 'coding';
    const resolvedAns = isEssay
      ? 'A'
      : (current.ans || keyInfo?.ans || '').toUpperCase();
    const resolvedExpl = (current.explanation || keyInfo?.explanation || '').trim();

    let testCasesStr = '';
    if (isCoding) {
      const tcExplicit = qText.match(/test\s*cases?\s*[:\-]\s*(\[[\s\S]*?\])/i);
      const tcs = normalizeTestCases(tcExplicit ? tcExplicit[1] : qText);
      if (tcs.length > 0) {
        testCasesStr = JSON.stringify(tcs.map((t) => ({ input: t.input_text, output: t.expected_output })));
      }
    }

    rows.push({
      'Question Type': isEssay ? 'Essay' : isCoding ? 'Coding' : current.type,
      Section: current.section || 'General',
      ...(currentDuration && currentDuration > 0 ? { 'Section Duration': currentDuration } : {}),
      Topic: current.section || 'General',
      Question: qText,
      'Option A': isEssay ? 'Essay Response' : current.options.A.trim(),
      'Option B': isEssay ? '-' : current.options.B.trim(),
      'Option C': isEssay ? '-' : current.options.C.trim(),
      'Option D': isEssay ? '-' : current.options.D.trim(),
      ...(!isEssay && !isCoding && current.options.E.trim() ? { 'Option E': current.options.E.trim() } : {}),
      'Correct Answer': resolvedAns,
      Marks: isEssay ? 0 : (current.marks > 0 ? current.marks : 1),
      Difficulty: current.difficulty || 'Medium',
      Explanation: resolvedExpl,
      'Starter Code': starterCode,
      ...(testCasesStr ? { 'Test Cases': testCasesStr } : {}),
    });
    current = null;
    lastOpt = null;
  };

  for (const rawLine of bodyLines) {
    const line = rawLine.trim();
    if (!line) continue;
    // Skip page headers/footers
    if (/^LogicWhile\s*LiRE\s+•/i.test(line) || /^Page\s+\d+\s+of\s+\d+/i.test(line)) continue;

    // Section heading detection (e.g. "01 Reasoning Ability (15 Qs • 15 Marks • 25 min)" or "Section 1: Aptitude")
    const labeledSec = line.match(/^Section\s+(\d{1,2})\s*[:.-]\s*([A-Za-z][A-Za-z0-9\s&/+-]{2,45})$/i);
    const secMatch = line.match(/^((?:\d{1,2}\s+|Section\s+\d+[:.\s-]*)[A-Za-z][A-Za-z0-9\s&/+-]{2,45}?)(?:\s*\(\d+\s*Q|\s*$)/i);
    if (labeledSec && !/^Q\d+/i.test(line) && !/Marks:/i.test(line)) {
      commitCurrent();
      currentSection = `${String(Number(labeledSec[1])).padStart(2, '0')} ${labeledSec[2].trim()}`;
      const durM = line.match(/(\d+)\s+min/i);
      currentDuration = durM ? Number(durM[1]) : undefined;
      continue;
    }
    if (secMatch && !/^Q\d+/i.test(line) && !/^[A-E][.)]\s/.test(line) && !/Marks:/i.test(line)) {
      if (/\(\d+\s*Qs?\b|^Section\s+\d+/i.test(line) || /^\d{2}\s+[A-Z]/.test(line)) {
        commitCurrent();
        currentSection = secMatch[1].trim();
        const durM = line.match(/(\d+)\s+min/i);
        currentDuration = durM ? Number(durM[1]) : undefined;
        continue;
      }
    }
    const standaloneDur = !current ? line.match(/(\d+)\s+questions?(?:\s*[•|]\s*\d+(?:\.\d+)?\s*marks?)?.*?(\d+)\s+min/i) : null;
    if (standaloneDur) {
      currentDuration = Number(standaloneDur[2]) || currentDuration;
      continue;
    }

    // Question start: "Q1. [MCQ] • 1 Mark • Easy", "Q-1.", "Ques 1:", "Question 1", or "1) ..."
    const qHeader = line.match(/^Q(?:ues)?\s*[-.:]?\s*(\d+)[.):]?\s*(?:\[([A-Za-z]+)\])?(?:\s*[•|]\s*(?:Marks:\s*NA[^•|]*|(\d+(?:\.\d+)?)\s*Marks?))?(?:\s*[•|]\s*Set\s+[A-Z])?(?:\s*[•|]\s*(Easy|Medium|Hard))?\s*(.*)$/i);
    const wordQHeader = !qHeader ? line.match(/^Question\s+(\d+)(?:\s*[:.)]\s*(.*))?$/i) : null;
    if (qHeader || wordQHeader) {
      commitCurrent();
      const isWordStyle = Boolean(wordQHeader);
      const qNum = isWordStyle ? Number(wordQHeader![1]) : Number(qHeader![1]);
      const qTypeRaw = isWordStyle
        ? (currentSection.toLowerCase().includes('writing') || currentSection.toLowerCase().includes('essay')
            ? 'ESSAY'
            : currentSection.toLowerCase().includes('coding')
            ? 'CODING'
            : 'MCQ')
        : (qHeader![2] || (currentSection.toLowerCase().includes('coding') ? 'CODING' : 'MCQ')).toUpperCase();
      const marksVal = !isWordStyle && qHeader![3] ? Number(qHeader![3]) : (qTypeRaw === 'ESSAY' ? 0 : 1);
      const rest = (isWordStyle ? (wordQHeader![2] || '') : (qHeader![5] || '')).trim();
      current = {
        num: qNum,
        type: (qTypeRaw === 'CODE' || qTypeRaw === 'CODING') ? 'Coding' : qTypeRaw === 'ESSAY' ? 'Essay' : qTypeRaw === 'PSEUDOCODE' ? 'Pseudocode' : qTypeRaw === 'APTITUDE' ? 'Aptitude' : qTypeRaw === 'DIAGRAM' ? 'Diagram' : 'MCQ',
        marks: marksVal,
        difficulty: !isWordStyle && qHeader![4] ? qHeader![4].replace(/^./, (c) => c.toUpperCase()) : 'Medium',
        section: currentSection,
        question: rest ? [rest] : [],
        options: { A: '', B: '', C: '', D: '', E: '' },
        ans: '',
        explanation: '',
      };
      continue;
    }

    const numStart = line.match(/^(\d{1,3})[.)]\s+(.+)$/);
    if (numStart && (!current || current.options.A || current.options.B || current.question.length > 0)) {
      if (current && !current.options.A && !current.options.B && !/^\d/.test(numStart[2])) {
        // Likely a numbered statement inside the current question
      } else {
        commitCurrent();
        current = {
          num: Number(numStart[1]),
          type: 'MCQ',
          marks: 1,
          difficulty: 'Medium',
          section: currentSection,
          question: [numStart[2].trim()],
          options: { A: '', B: '', C: '', D: '', E: '' },
          ans: '',
          explanation: '',
        };
        continue;
      }
    }

    if (!current) continue;

    // Inline Answer: "Answer: B", "Ans. B", "Correct Option: B", "Key - 2"
    const ansMatch = line.match(/^(?:correct\s+answer(?:\(s\))?|correct\s+option|correct|answer|ans|key)\s*[.:=-]\s*(?:(?:option|choice|part)\s*)?\(?([A-E1-5])\)?(?:\s*[—.-]\s*(.*))?$/i);
    if (ansMatch) {
      const rawK = ansMatch[1].toUpperCase();
      current.ans = /^[1-5]$/.test(rawK) ? ['A', 'B', 'C', 'D', 'E'][Number(rawK) - 1] : rawK;
      if (ansMatch[2]) current.explanation = ansMatch[2].trim();
      lastOpt = null;
      continue;
    }

    // Explanation line
    const explMatch = line.match(/^(?:explanation|solution|rationale)\s*[:=-]\s*(.+)$/i);
    if (explMatch) {
      current.explanation = explMatch[1].trim();
      lastOpt = null;
      continue;
    }

    // Two or more options on same line: "A. foo   B. bar   C. baz   D. qux"
    const inlineOptMatches = [...line.matchAll(/(?:^|\s{2,}|\t)(?:Option\s+)?\(?([A-Ea-e])\)?[.):]\s*([^\n]+?)(?=(?:(?:\s{2,}|\t)(?:Option\s+)?\(?[A-Ea-e]\)?[.):]\s)|$)/g)];
    if (inlineOptMatches.length > 1) {
      for (const om of inlineOptMatches) {
        const key = om[1].toUpperCase() as 'A' | 'B' | 'C' | 'D' | 'E';
        current.options[key] = om[2].trim();
        lastOpt = key;
      }
      continue;
    }

    // Single option: "A. foo", "(A) foo", "A) foo", "A: foo", "Option A: foo" (A through E)
    const optMatch = line.match(/^(?:Option\s+)?\(?([A-E])\)?[.):]\s+(.+)$/i);
    if (optMatch) {
      const k = optMatch[1].toUpperCase() as 'A' | 'B' | 'C' | 'D' | 'E';
      current.options[k] = optMatch[2].trim();
      lastOpt = k;
      continue;
    }

    if (lastOpt) {
      current.options[lastOpt] += ` ${line}`;
    } else {
      current.question.push(line);
    }
  }

  commitCurrent();

  if (rows.length === 0) {
    throw new Error(
      'Could not detect structured questions in this PDF. Format questions as "Q1. ...", "A. ...", "B. ...", "C. ...", "D. ...", "Answer: B" (or upload .docx / .xlsx).'
    );
  }

  return rows;
}
