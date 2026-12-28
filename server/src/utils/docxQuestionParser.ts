import zlib from 'zlib';
import { combineDataUrlsToDiagramUri } from './xlsxImageExtractor';
import { normalizeTestCases } from './questionNormalize';

export interface ParsedDocxRow {
  Section: string;
  'Section Duration'?: number;
  'Question Type': string;
  Question: string;
  'Option A': string;
  'Option B': string;
  'Option C': string;
  'Option D': string;
  'Option E'?: string;
  'Correct Answer': string;
  Marks: number;
  Difficulty: string;
  Topic: string;
  Explanation: string;
  'Diagram URL'?: string;
  word_limit_min?: number;
  word_limit_max?: number;
  'Starter Code'?: string;
  'Test Cases'?: string;
}

/**
 * Pure-Node ZIP entry extractor (reads word/document.xml from a .docx buffer).
 */
export function extractFileFromZipBuffer(buffer: Buffer, targetEntryPath: string): Buffer | null {
  // Locate End of Central Directory record (0x06054b50) searching backwards from buffer end
  let eocdOffset = -1;
  const minSearch = Math.max(0, buffer.length - 65558);
  for (let i = buffer.length - 22; i >= minSearch; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return null;

  const centralDirSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);
  const endOffset = centralDirOffset + centralDirSize;
  let ptr = centralDirOffset;

  while (ptr + 46 <= endOffset && ptr + 46 <= buffer.length) {
    if (buffer.readUInt32LE(ptr) !== 0x02014b50) break;
    const compressionMethod = buffer.readUInt16LE(ptr + 10);
    const compressedSize = buffer.readUInt32LE(ptr + 20);
    const fileNameLength = buffer.readUInt16LE(ptr + 28);
    const extraLength = buffer.readUInt16LE(ptr + 30);
    const commentLength = buffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42);

    const fileName = buffer.toString('utf8', ptr + 46, ptr + 46 + fileNameLength);
    ptr += 46 + fileNameLength + extraLength + commentLength;

    if (fileName === targetEntryPath) {
      if (localHeaderOffset + 30 > buffer.length) return null;
      if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) return null;
      const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const slice = buffer.subarray(dataStart, dataStart + compressedSize);
      if (compressionMethod === 0) return Buffer.from(slice);
      if (compressionMethod === 8) return zlib.inflateRawSync(slice);
      return null;
    }
  }
  return null;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function extractParagraphText(pXml: string): string {
  // Wrap line breaks (<w:br/>) and tabs (<w:tab/>) as <w:t> nodes so they are captured alongside text runs
  const withBreaks = pXml
    .replace(/<w:br\b[^>]*\/>/g, '<w:t>\n</w:t>')
    .replace(/<w:tab\b[^>]*\/>/g, '<w:t>  </w:t>');
  const texts: string[] = [];
  const regex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(withBreaks)) !== null) {
    texts.push(decodeXmlEntities(m[1]));
  }
  return texts.join('').replace(/\r\n/g, '\n').trim();
}

function extractAllImageRelIds(xmlFragment: string): string[] {
  const ids: string[] = [];
  const regex = /r:embed="([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(xmlFragment)) !== null) {
    if (m[1]) ids.push(m[1]);
  }
  return ids;
}

function parseDocxRelationships(relsXml: string): Map<string, string> {
  const relMap = new Map<string, string>();
  const matches = relsXml.match(/<Relationship\b[^>]*>/g) || [];
  for (const tag of matches) {
    const idM = tag.match(/Id="([^"]+)"/);
    const targetM = tag.match(/Target="([^"]+)"/);
    if (idM && targetM && /media\//i.test(targetM[1])) {
      relMap.set(idM[1], targetM[1].replace(/^\/+/, ''));
    }
  }
  return relMap;
}

function getImageDataUrlFromDocx(buffer: Buffer, targetRel: string): string | null {
  try {
    const normalizedPath = targetRel.startsWith('word/') ? targetRel : `word/${targetRel.replace(/^(\.\.\/)+/, '')}`;
    const imgBuf = extractFileFromZipBuffer(buffer, normalizedPath);
    if (!imgBuf || imgBuf.length === 0 || imgBuf.length > 1_500_000) return null;
    const lower = normalizedPath.toLowerCase();
    const mime = lower.endsWith('.jpg') || lower.endsWith('.jpeg')
      ? 'image/jpeg'
      : lower.endsWith('.webp')
        ? 'image/webp'
        : 'image/png';
    return `data:${mime};base64,${imgBuf.toString('base64')}`;
  } catch {
    return null;
  }
}

function extractFirstImageRelId(xmlFragment: string): string | null {
  const m = xmlFragment.match(/r:embed="([^"]+)"/);
  return m ? m[1] : null;
}

function parseDocxTables(docXml: string, buffer: Buffer, relMap: Map<string, string>): Record<string, string>[] {
  const tableMatches = docXml.match(/<w:tbl\b[\s\S]*?<\/w:tbl>/g) || [];
  const mappedRows: Record<string, string>[] = [];

  for (const tblXml of tableMatches) {
    const trMatches = tblXml.match(/<w:tr\b[\s\S]*?<\/w:tr>/g) || [];
    if (trMatches.length < 2) continue;

    const extractCellsRaw = (trXml: string): string[] =>
      trXml.match(/<w:tc\b[\s\S]*?<\/w:tc>/g) || [];

    const extractCellText = (tcXml: string): string => {
      const ps = tcXml.match(/<w:p\b[\s\S]*?<\/w:p>/g) || [];
      return ps.map(extractParagraphText).filter(Boolean).join('\n');
    };

    const headers = extractCellsRaw(trMatches[0] || '').map((tc) => extractCellText(tc).trim());
    const headerLowerSet = new Set(headers.map((h) => h.toLowerCase()));
    const hasQuestionCol =
      headerLowerSet.has('question') ||
      headerLowerSet.has('question text') ||
      headerLowerSet.has('question stem');
    const hasOptionOrAnswerCol =
      headerLowerSet.has('option a') ||
      headerLowerSet.has('correct answer') ||
      headerLowerSet.has('correct answer(s)') ||
      headerLowerSet.has('answer') ||
      headerLowerSet.has('options') ||
      headerLowerSet.has('starter code');
    // Skip summary/rubric tables such as "Section | Questions | Marks | Time (min)"
    if (!hasQuestionCol || !hasOptionOrAnswerCol) continue;

    for (let i = 1; i < trMatches.length; i++) {
      const trXml = trMatches[i];
      if (!trXml) continue;
      const rawCells = extractCellsRaw(trXml);
      const vals = rawCells.map(extractCellText);
      if (vals.every((v) => !v.trim())) continue;
      const obj: Record<string, string> = {};
      headers.forEach((h, idx) => {
        if (h) obj[h] = vals[idx] ?? '';
      });
      // Extract embedded Word image (<w:drawing> / r:embed) automatically if no text URL is present
      const existingImg =
        obj['Image Reference'] || obj['Diagram URL'] || obj['Diagram'] || obj['Image'] || obj['Image URL'] || '';
      if (!existingImg.trim()) {
        const relIds = extractAllImageRelIds(trXml);
        const dataUrls = relIds
          .map((id) => relMap.get(id))
          .filter((t): t is string => Boolean(t))
          .map((t) => getImageDataUrlFromDocx(buffer, t))
          .filter((u): u is string => Boolean(u));
        if (dataUrls.length > 0) {
          obj['Diagram URL'] = combineDataUrlsToDiagramUri(dataUrls);
        }
      }
      mappedRows.push(obj);
    }
  }

  return mappedRows;
}

/**
 * Parse a Word .docx buffer (either tabular columns OR structured "Section / Q1. ... / Answer: ..." exam papers).
 */
export function parseDocxQuestions(buffer: Buffer): Record<string, any>[] {
  const docBuf = extractFileFromZipBuffer(buffer, 'word/document.xml');
  if (!docBuf) {
    throw new Error('Invalid Word (.docx) file: missing word/document.xml');
  }
  const docXml = docBuf.toString('utf8');
  const relsBuf = extractFileFromZipBuffer(buffer, 'word/_rels/document.xml.rels');
  const relMap = relsBuf ? parseDocxRelationships(relsBuf.toString('utf8')) : new Map<string, string>();

  // 1. Prefer structured Word tables if a table contains a Question header column
  const tableRows = parseDocxTables(docXml, buffer, relMap);
  if (tableRows.length > 0) {
    return tableRows;
  }

  // 2. Fallback to paragraph/section-based question paper parsing (e.g. Infosys_Completed_Test_Paper_1/7.docx)
  const pMatches = docXml.match(/<w:p\b[\s\S]*?<\/w:p>/g) || [];
  const paragraphs = pMatches
    .map((pXml) => ({
      text: extractParagraphText(pXml),
      imageRelIds: extractAllImageRelIds(pXml),
    }))
    .filter((p) => p.text.length > 0 || p.imageRelIds.length > 0);

  const results: ParsedDocxRow[] = [];
  let currentSection = 'General';
  let currentDuration = 20;
  let sectionTotalQuestions = 0;
  let sectionTotalMarks = 0;
  let activeQ: {
    textLines: string[];
    options: Record<'A' | 'B' | 'C' | 'D' | 'E', string>;
    lastOptionKey: 'A' | 'B' | 'C' | 'D' | 'E' | null;
    answerLetter: string;
    answerRaw: string;
    explanationLines: string[];
    diagramUrls: string[];
    seenAnswer: boolean;
    marks: number;
  } | null = null;

  const flushQuestion = () => {
    if (!activeQ) return;
    const qText = activeQ.textLines.join('\n').trim();
    if (!qText) {
      activeQ = null;
      return;
    }

    const secLower = currentSection.toLowerCase();
    const qLower = qText.toLowerCase();
    const isEssay =
      secLower.includes('writing') ||
      secLower.includes('essay') ||
      /\bwrite an essay\b/i.test(qText) ||
      /\b\d+\s*[–-]\s*\d+\s*words\b/i.test(qText);

    const isCoding =
      !isEssay &&
      (secLower.includes('coding') || /\b(stdin|stdout|sample input|expected output)\b/i.test(qText)) &&
      !activeQ.options.A &&
      !activeQ.options.B;

    const isPseudocode = !isEssay && !isCoding && (secLower.includes('pseudocode') || /\bpseudocode\b/i.test(qText));
    const isPuzzleOrAptitude =
      !isEssay &&
      !isCoding &&
      !isPseudocode &&
      (secLower.includes('reasoning') || secLower.includes('puzzle') || secLower.includes('aptitude'));

    let qType = 'MCQ';
    if (isEssay) qType = 'Essay';
    else if (isCoding) qType = 'Coding';
    else if (isPseudocode) qType = 'Pseudocode';
    else if (isPuzzleOrAptitude) qType = 'Aptitude';

    let minWords: number | undefined;
    let maxWords: number | undefined;
    if (isEssay) {
      const m = qText.match(/(\d+)\s*[–-]\s*(\d+)\s*words/i);
      minWords = m ? Number(m[1]) : 150;
      maxWords = m ? Number(m[2]) : 200;
    }

    const explanationText = [
      ...(isEssay && activeQ.answerRaw && !/model essay/i.test(activeQ.answerRaw) ? [activeQ.answerRaw] : []),
      ...activeQ.explanationLines,
    ]
      .join('\n')
      .trim();

    // Resolve answer by matching option text or numeric index if letter wasn't explicitly extracted
    if (!isEssay && !isCoding && !activeQ.answerLetter && activeQ.answerRaw) {
      const rawAns = activeQ.answerRaw.trim();
      const optList = [activeQ.options.A, activeQ.options.B, activeQ.options.C, activeQ.options.D, activeQ.options.E];
      const textIdx = optList.findIndex((o) => o && o.trim().toLowerCase() === rawAns.toLowerCase());
      if (textIdx >= 0) {
        activeQ.answerLetter = ['A', 'B', 'C', 'D', 'E'][textIdx];
      } else if (/^[1-5]$/.test(rawAns)) {
        activeQ.answerLetter = ['A', 'B', 'C', 'D', 'E'][Number(rawAns) - 1];
      }
    }

    const combinedDiagUrl =
      activeQ.diagramUrls.length > 0 ? combineDataUrlsToDiagramUri(activeQ.diagramUrls) : undefined;
    let extractedTestCases = '';
    if (isCoding) {
      const tcFromExpl = explanationText.match(/test\s*cases?\s*[:\-]\s*(.+)$/im);
      const tcs = normalizeTestCases(tcFromExpl ? tcFromExpl[1] : `${qText}\n${explanationText}`);
      if (tcs.length > 0) {
        extractedTestCases = JSON.stringify(tcs.map((t) => ({ input: t.input_text, output: t.expected_output })));
      }
    }
    const inferredSecMarks =
      sectionTotalQuestions > 0 && sectionTotalMarks > 0
        ? Math.round((sectionTotalMarks / sectionTotalQuestions) * 100) / 100
        : 0;
    const activeMarksVal = activeQ.marks > 0 ? activeQ.marks : inferredSecMarks;
    results.push({
      Section: currentSection,
      'Section Duration': currentDuration,
      'Question Type': qType,
      Question: qText,
      'Option A': isEssay ? 'Essay Response' : isCoding ? 'Code Submission' : activeQ.options.A,
      'Option B': isEssay || isCoding ? '-' : activeQ.options.B,
      'Option C': isEssay || isCoding ? '-' : activeQ.options.C,
      'Option D': isEssay || isCoding ? '-' : activeQ.options.D,
      ...(!isEssay && !isCoding && activeQ.options.E ? { 'Option E': activeQ.options.E } : {}),
      'Correct Answer': isEssay ? 'A' : isCoding ? (activeQ.answerRaw || 'solve()') : activeQ.answerLetter,
      Marks: isEssay ? 0 : (activeMarksVal > 0 ? activeMarksVal : (isCoding ? 10 : 1)),
      Difficulty: 'Medium',
      Topic: currentSection.replace(/^\d+\s+/, '') || 'General',
      Explanation: explanationText,
      ...(extractedTestCases ? { 'Test Cases': extractedTestCases } : {}),
      ...(combinedDiagUrl ? { 'Diagram URL': combinedDiagUrl } : {}),
      ...(isEssay ? { word_limit_min: minWords, word_limit_max: maxWords } : {}),
    });
    activeQ = null;
  };

  let inAnswerKey = false;
  const answerKeyByIdx = new Map<number, { ans: string; explanation: string }>();

  const attachParagraphImages = (imageRelIds: string[]) => {
    if (!activeQ || imageRelIds.length === 0) return;
    for (const relId of imageRelIds) {
      const mediaTarget = relMap.get(relId);
      if (mediaTarget) {
        const dataUrl = getImageDataUrlFromDocx(buffer, mediaTarget);
        if (dataUrl && !activeQ.diagramUrls.includes(dataUrl)) {
          activeQ.diagramUrls.push(dataUrl);
        }
      }
    }
  };

  for (const para of paragraphs) {
    const line = para.text;
    if (!line) {
      attachParagraphImages(para.imageRelIds);
      continue;
    }

    if (/^answer\s+key\b/i.test(line)) {
      flushQuestion();
      inAnswerKey = true;
      continue;
    }
    if (inAnswerKey) {
      const km = line.match(/^Q(\d+)\s*(?:\[[^\]]*\])?\s*(?:→|->|:|=)\s*([A-E]|Subjective[^\s—-]*)(?:\s*[—-]\s*(.*))?$/i);
      if (km) {
        answerKeyByIdx.set(Number(km[1]) - 1, {
          ans: /^[A-E]$/i.test(km[2]) ? km[2].toUpperCase() : 'A',
          explanation: (km[3] || '').trim(),
        });
      }
      continue;
    }

    // Section header like "01  Reasoning Ability" or "Section 1: Reasoning Ability"
    const secHeaderMatch = line.match(/^(\d{2})\s{1,4}([A-Za-z][A-Za-z0-9 &\-/]+)$/);
    const labeledSecMatch = line.match(/^Section\s+(\d{1,2})\s*[:.-]\s*([A-Za-z][A-Za-z0-9 &\-/]+)$/i);
    if (secHeaderMatch || labeledSecMatch) {
      flushQuestion();
      const numRaw = secHeaderMatch ? secHeaderMatch[1] : String(Number(labeledSecMatch![1])).padStart(2, '0');
      const secTitle = (secHeaderMatch ? secHeaderMatch[2] : labeledSecMatch![2]).trim();
      currentSection = `${numRaw} ${secTitle}`;
      sectionTotalQuestions = 0;
      sectionTotalMarks = 0;
      continue;
    }

    // Section metadata line like "15 questions • 15 marks • 25 minutes" or "15 questions | 25 minutes"
    const durMatch = line.match(/(\d+)\s+questions?(?:\s*[•|]\s*(\d+(?:\.\d+)?)\s*marks?)?.*?(\d+)\s+min/i);
    if (durMatch && !activeQ) {
      sectionTotalQuestions = Number(durMatch[1]) || 0;
      sectionTotalMarks = durMatch[2] ? Number(durMatch[2]) : 0;
      currentDuration = Number(durMatch[3]) || currentDuration;
      continue;
    }

    // Question start: "Q1. ...", "Q-1:", "Ques 1.", "Question 1", or "1) ..." / "1. ..." after previous question
    const qMatch = line.match(/^Q(?:ues(?:tion)?)?\s*[-.:]?\s*\d+[.):]\s*(.*)$/i);
    const wordQMatch = !qMatch ? line.match(/^Question\s+\d+(?:\s*[:.]\s*(.*))?$/i) : null;
    const numQMatch = !qMatch && !wordQMatch ? line.match(/^\d{1,3}[.)]\s+(.+)$/) : null;
    const isNumberedQuestionStart = Boolean(
      numQMatch && (!activeQ || activeQ.options.A || activeQ.options.B || activeQ.seenAnswer)
    );
    if (qMatch || wordQMatch || isNumberedQuestionStart) {
      flushQuestion();
      const firstBody = (qMatch ? qMatch[1] : wordQMatch ? (wordQMatch[1] || '') : (numQMatch?.[1] || '')).trim();
      const isMetaOnly = firstBody.length > 0 && /^\[[A-Za-z]+\](?:\s*[•|].*)?$/.test(firstBody);
      const marksFromMeta = isMetaOnly ? firstBody.match(/(\d+(?:\.\d+)?)\s*Marks?/i) : null;
      activeQ = {
        textLines: firstBody && !isMetaOnly ? [firstBody] : [],
        options: { A: '', B: '', C: '', D: '', E: '' },
        lastOptionKey: null,
        answerLetter: '',
        answerRaw: '',
        explanationLines: [],
        diagramUrls: [],
        seenAnswer: false,
        marks: marksFromMeta ? Number(marksFromMeta[1]) : 0,
      };
      attachParagraphImages(para.imageRelIds);
      continue;
    }

    if (!activeQ) continue;
    attachParagraphImages(para.imageRelIds);

    if (/^model\s+essay\b/i.test(line)) {
      activeQ.seenAnswer = true;
      activeQ.lastOptionKey = null;
      activeQ.explanationLines.push(line);
      continue;
    }

    // Option lines: support "A. text", "A) text", "(A) text", "Option A: text" through E, or inline "A. foo  B. bar"
    const inlineOptMatches = [...line.matchAll(/(?:^|\s{2,}|\t)(?:Option\s+)?\(?([A-Ea-e])\)?[.):]\s*([^\n]+?)(?=(?:(?:\s{2,}|\t)(?:Option\s+)?\(?[A-Ea-e]\)?[.):]\s)|$)/g)];
    if (inlineOptMatches.length > 1 && !activeQ.seenAnswer) {
      for (const om of inlineOptMatches) {
        const key = om[1].toUpperCase() as 'A' | 'B' | 'C' | 'D' | 'E';
        activeQ.options[key] = om[2].trim();
        activeQ.lastOptionKey = key;
      }
      continue;
    }

    const optMatch = line.match(/^(?:Option\s+)?\(?([A-Ea-e])\)?[.):]\s*(.+)$/);
    if (optMatch && !activeQ.seenAnswer) {
      const key = optMatch[1].toUpperCase() as 'A' | 'B' | 'C' | 'D' | 'E';
      activeQ.options[key] = optMatch[2].trim();
      activeQ.lastOptionKey = key;
      continue;
    }

    // Answer line: support "Answer:", "Correct Answer:", "Ans:", "Key:", "Correct Option:"
    const ansMatch = line.match(/^(?:Correct\s+Answer|Correct\s+Option|Answer|Ans|Key)\s*[:\-–]\s*(.+)$/i);
    if (ansMatch) {
      activeQ.seenAnswer = true;
      activeQ.lastOptionKey = null;
      const body = ansMatch[1].trim();
      activeQ.answerRaw = body;
      const letterMatch = body.match(/^(?:(?:Option|Choice|Part)\s*[:\-]?\s*)?\(?([A-E])\)?(?:[.):\-\s]|$)/i);
      if (letterMatch) {
        activeQ.answerLetter = letterMatch[1].toUpperCase();
      } else {
        const numMatch = body.match(/^(?:Option\s*)?([1-5])(?:[.):\-\s]|$)/i);
        if (numMatch) {
          activeQ.answerLetter = ['A', 'B', 'C', 'D', 'E'][Number(numMatch[1]) - 1];
        }
      }
      continue;
    }

    if (activeQ.seenAnswer) {
      activeQ.explanationLines.push(line);
    } else if (activeQ.lastOptionKey) {
      // Multi-line option continuation before Answer line
      activeQ.options[activeQ.lastOptionKey] = `${activeQ.options[activeQ.lastOptionKey]}\n${line}`.trim();
    } else {
      activeQ.textLines.push(line);
    }
  }

  flushQuestion();
  // Merge trailing Answer Key & Explanations appendix (if present in DOCX)
  if (answerKeyByIdx.size > 0) {
    results.forEach((row, idx) => {
      const k = answerKeyByIdx.get(idx);
      if (!k) return;
      if (String(row['Question Type'] || '').toLowerCase() !== 'essay' && /^[A-E]$/.test(k.ans)) {
        row['Correct Answer'] = k.ans;
      }
      if (k.explanation && !row.Explanation) {
        row.Explanation = k.explanation;
      }
    });
  }
  return results;
}
