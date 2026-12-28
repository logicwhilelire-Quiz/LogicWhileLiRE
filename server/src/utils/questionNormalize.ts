import type { SupabaseClient } from '@supabase/supabase-js';

export type CanonicalDifficulty = 'Easy' | 'Medium' | 'Hard';
export type DbQuestionType = 'mcq' | 'coding' | 'essay';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Returns true if the given value is a valid RFC-4122 UUID string.
 * Use before passing dynamic IDs into Postgres UUID `.eq('id', ...)` / `.or('id.eq...')` filters to prevent 22P02 errors.
 */
export function isUuid(value: unknown): boolean {
  return UUID_REGEX.test(String(value ?? '').trim());
}

/**
 * Safely parses an optional integer input. Returns `undefined` if input is omitted,
 * `null` if empty string/null, or `NaN` if non-numeric (caller should return 400).
 */
export function parseOptionalInt(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : NaN;
}

/**
 * Safely parses an optional numeric input. Returns `undefined` if omitted,
 * `null` if empty string/null, or `NaN` if non-numeric.
 */
export function parseOptionalNumber(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * Safely normalizes an optional date/timestamp input: empty string becomes `null`.
 * Returns `'INVALID'` if a non-empty value cannot be parsed as a valid date.
 */
export function parseOptionalDateString(value: unknown): string | null | undefined | 'INVALID' {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const str = String(value).trim();
  if (!str) return null;
  const parsed = new Date(str);
  if (Number.isNaN(parsed.getTime())) return 'INVALID';
  return str;
}

/**
 * Normalizes any difficulty string to match Postgres CHECK (difficulty IN ('Easy', 'Medium', 'Hard')).
 */
export function normalizeDifficulty(raw: unknown): CanonicalDifficulty {
  const val = String(raw ?? 'Medium').trim().toLowerCase();
  if (val === 'easy' || val === 'beginner' || val === 'basic' || val === '1') return 'Easy';
  if (val === 'hard' || val === 'difficult' || val === 'advanced' || val === '3') return 'Hard';
  return 'Medium';
}

/**
 * Normalizes incoming question_type / type to the DB-safe value ('mcq' | 'coding' | 'essay')
 * while returning the semantic type label so aptitude/diagram/essay metadata is preserved.
 */
export function normalizeQuestionType(raw: unknown): {
  dbType: DbQuestionType;
  semanticType: 'mcq' | 'coding' | 'aptitude' | 'diagram' | 'pseudocode' | 'essay';
} {
  const val = String(raw ?? 'mcq').trim().toLowerCase();
  if (val === 'essay' || val === 'writing' || val === 'english_writing' || val === 'subjective' || val === 'descriptive' || val === 'long_answer' || val === 'paragraph') {
    return { dbType: 'essay', semanticType: 'essay' };
  }
  if (val === 'coding' || val === 'code' || val === 'programming' || val === 'dsa') {
    return { dbType: 'coding', semanticType: 'coding' };
  }
  if (val === 'pseudocode' || val === 'pseudo_code' || val === 'pseudo') {
    return { dbType: 'mcq', semanticType: 'pseudocode' };
  }
  if (val === 'aptitude' || val === 'quant' || val === 'logical' || val === 'logical_reasoning' || val === 'reasoning') {
    return { dbType: 'mcq', semanticType: 'aptitude' };
  }
  if (val === 'diagram' || val === 'image' || val === 'visual') {
    return { dbType: 'mcq', semanticType: 'diagram' };
  }
  return { dbType: 'mcq', semanticType: 'mcq' };
}

/**
 * Extracts normalized option_a..option_d and options array from any question shape
 * (flat option_a..d, array options, or { a, b, c, d } object options).
 */
export function extractQuestionOptions(q: Record<string, any>, dbType: DbQuestionType): {
  option_a: string;
  option_b: string;
  option_c: string;
  option_d: string;
  optionsArray: string[];
} {
  const rawOpts = q.options;
  let arrOpts: string[] = [];
  let objOpts: Record<string, any> = {};

  if (Array.isArray(rawOpts)) {
    arrOpts = rawOpts.map((v) => String(v ?? '').trim());
  } else if (rawOpts && typeof rawOpts === 'object') {
    objOpts = rawOpts;
  }

  let optA = String(q.option_a ?? objOpts.a ?? objOpts.A ?? arrOpts[0] ?? '').trim();
  let optB = String(q.option_b ?? objOpts.b ?? objOpts.B ?? arrOpts[1] ?? '').trim();
  let optC = String(q.option_c ?? objOpts.c ?? objOpts.C ?? arrOpts[2] ?? '').trim();
  let optD = String(q.option_d ?? objOpts.d ?? objOpts.D ?? arrOpts[3] ?? '').trim();

  if (dbType === 'coding' || dbType === 'essay') {
    const label = dbType === 'essay' ? 'Essay Response' : 'Code Submission';
    if (!optA) optA = label;
    if (!optB) optB = '-';
    if (!optC) optC = '-';
    if (!optD) optD = '-';
  }

  const optionsArray = [optA, optB, optC, optD].filter((o) => o.length > 0);
  return { option_a: optA, option_b: optB, option_c: optC, option_d: optD, optionsArray };
}

/**
 * Normalizes a spreadsheet/document header key by stripping UTF-8 BOM, zero-width spaces,
 * whitespace, underscores, hyphens, and parentheses.
 */
export function normalizeSpreadsheetHeader(rawKey: string): string {
  return String(rawKey ?? '')
    .replace(/[\uFEFF\u200B-\u200D\u2060]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_\-()]/g, '');
}

/**
 * Parses an Excel (.xlsx/.xls) or CSV (.csv) buffer cleanly, stripping UTF-8 BOM on CSVs
 * and filtering out completely empty trailing rows while preserving 1-based Excel row numbers.
 */
export function readSpreadsheetRowsWithRowNumbers(
  XLSXLib: typeof import('xlsx'),
  buffer: Buffer,
  originalName = '',
  mime = ''
): { rows: Array<{ row: Record<string, any>; rowNumber: number }>; matrix: unknown[][] } {
  const lowerName = String(originalName || '').toLowerCase();
  const lowerMime = String(mime || '').toLowerCase();
  const isCsv =
    lowerName.endsWith('.csv') ||
    lowerMime.includes('csv') ||
    lowerMime === 'text/plain';

  let workbook: import('xlsx').WorkBook;
  if (isCsv) {
    // Decode UTF-8 cleanly and strip BOM (\uFEFF) so first column header isn't corrupted
    const csvText = buffer.toString('utf8').replace(/^\uFEFF/, '');
    workbook = XLSXLib.read(csvText, { type: 'string', raw: false });
  } else {
    workbook = XLSXLib.read(buffer, { type: 'buffer' });
  }

  const sheetName = workbook.SheetNames.includes('Questions') ? 'Questions' : workbook.SheetNames[0];
  if (!sheetName) {
    return { rows: [], matrix: [] };
  }

  const sheet = workbook.Sheets[sheetName];
  const matrix: unknown[][] = XLSXLib.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: true });
  const rawObjects = XLSXLib.utils.sheet_to_json<Record<string, any>>(sheet, { defval: '', raw: true, blankrows: true });

  const rows: Array<{ row: Record<string, any>; rowNumber: number }> = [];
  for (let i = 0; i < rawObjects.length; i++) {
    const raw = rawObjects[i];
    const cleanObj: Record<string, any> = {};
    let hasAnyValue = false;
    for (const [k, v] of Object.entries(raw)) {
      const cleanKey = String(k).replace(/[\uFEFF\u200B-\u200D\u2060]/g, '').trim();
      cleanObj[cleanKey] = v;
      if (String(v ?? '').trim() !== '') {
        hasAnyValue = true;
      }
    }
    if (!hasAnyValue) continue;
    rows.push({ row: cleanObj, rowNumber: i + 2 });
  }

  return { rows, matrix };
}

const EXPLICIT_ANSWER_KEY_HEADERS = new Set([
  'correctanswers',
  'correctanswer',
  'correctoption',
  'correctoptions',
  'correctkey',
  'answerkey',
  'key',
  'correct',
  'correctindex',
  'answerindex',
]);

/**
 * Detects whether a sheet uses an explicit `*index` column header (`Correct Index`, `Answer Index`)
 * and whether its numeric keys are 0-based (contains `0` or `*index` header).
 */
export function detectAnswerKeyMode(rows: Array<Record<string, any>>): {
  useZeroBased: boolean;
  hasIndexHeader: boolean;
} {
  let hasIndexHeader = false;
  let hasZeroValue = false;
  for (const r of rows) {
    for (const [k, v] of Object.entries(r)) {
      const ck = normalizeSpreadsheetHeader(k);
      if (ck === 'correctindex' || ck === 'answerindex') hasIndexHeader = true;
      if (EXPLICIT_ANSWER_KEY_HEADERS.has(ck)) {
        if (String(v ?? '').trim() === '0') hasZeroValue = true;
      }
    }
  }
  return {
    useZeroBased: hasIndexHeader || hasZeroValue,
    hasIndexHeader,
  };
}

export function detectZeroBasedAnswerSheet(rows: Array<Record<string, any>>): boolean {
  return detectAnswerKeyMode(rows).useZeroBased;
}

/**
 * Resolves an MCQ answer key from letter ("A", "(B)", "Option C", "C. Paris"),
 * numeric index (0-based or 1-based), or exact option text match.
 *
 * Canonical Ambiguous Numeric Rule:
 *  - If `isIndexHeader` is true (column is `Correct Index` / `Answer Index`),
 *    bare numeric values `0..4` are ALWAYS treated as positional option indices
 *    before comparing option texts.
 *  - Otherwise (for `Correct Answer` / `Correct Option` / `Answer Key`), if the
 *    trimmed answer uniquely matches one of `options` (case-insensitive), exact
 *    option-text match takes precedence (so options ["1","2","3","4"] + "2" -> B,
 *    and options ["4","3","2","1"] + "2" -> C). If no unique option-text match
 *    exists, bare digits fall back to positional indexing (1->A..4->D by default,
 *    or 0->A..3->D when `useZeroBased` is true).
 */
export function resolveMcqAnswerKey(
  rawVal: unknown,
  options: Array<string | undefined | null>,
  useZeroBased = false,
  hasExplicitCol = true,
  isIndexHeader = false
): string {
  const trimmed = String(rawVal ?? '').replace(/[\uFEFF\u200B-\u200D\u2060]/g, '').trim();
  if (!trimmed) return '';

  // 0. If explicit *Index header and bare digit, index wins unconditionally
  if (isIndexHeader && /^[0-5]$/.test(trimmed)) {
    const num = Number(trimmed);
    const idx = useZeroBased ? num : num - 1;
    if (idx >= 0 && idx <= 4) return ['A', 'B', 'C', 'D', 'E'][idx];
    return trimmed;
  }

  // 1. Exact option text match (case-insensitive) when unique among options
  const normOpts = options.map((o) => String(o ?? '').trim().toLowerCase());
  const trimmedLower = trimmed.toLowerCase();
  const textMatches: number[] = [];
  normOpts.forEach((o, idx) => {
    if (o && o === trimmedLower) textMatches.push(idx);
  });
  if (textMatches.length === 1 && textMatches[0] <= 4) {
    return ['A', 'B', 'C', 'D', 'E'][textMatches[0]];
  }

  // 2. Pure numeric key (0..5)
  if (/^[0-5]$/.test(trimmed)) {
    const num = Number(trimmed);
    const idx = useZeroBased ? num : num - 1;
    if (idx >= 0 && idx <= 4) return ['A', 'B', 'C', 'D', 'E'][idx];
    return trimmed;
  }

  // 3. Prefixed numeric like "Option 2" or "2. Paris" or "(2)"
  const numPrefix = trimmed.match(/^(?:(?:option|choice|ans(?:wer)?)\s*)?\(?([1-5])\)?(?:[.):\-\s]+.*)?$/i);
  if (numPrefix) {
    const idx = Number(numPrefix[1]) - 1;
    if (idx >= 0 && idx <= 4) return ['A', 'B', 'C', 'D', 'E'][idx];
  }

  // 4. Letter key: "A", "(b)", "Option C", "Choice D", "B. Paris", "C) 42"
  const letterOnly = trimmed.match(/^(?:(?:option|choice|ans(?:wer)?)\s*[:\-]?\s*)?\(?([a-e])\)?$/i);
  if (letterOnly) return letterOnly[1].toUpperCase();

  const letterPrefixed = trimmed.match(/^(?:(?:option|choice|ans(?:wer)?)\s*[:\-]?\s*)?\(?([a-e])\)?[.):\-]\s+\S+/i);
  if (letterPrefixed) return letterPrefixed[1].toUpperCase();

  return hasExplicitCol ? trimmed : '';
}

/**
 * Repairs rows in Excel templates where `Option E` was omitted for a 4-option MCQ and
 * cells shifted left by one column (`Option E` holds answer key 1..4 / A..D,
 * `Correct Answer(s)` holds explanation prose, and `Answer`/`Explanation` is blank).
 */
export function repairShiftedOptionEColumns(params: {
  optA: string;
  optB: string;
  optC: string;
  optD: string;
  optE: string;
  explicitKeyRaw: string;
  explanation: string;
  useZeroBased?: boolean;
}): {
  optE: string;
  explicitKeyRaw: string;
  explanation: string;
  wasShifted: boolean;
} {
  const { optA, optB, optC, optD, optE, explicitKeyRaw, explanation, useZeroBased = false } = params;
  const trimE = String(optE ?? '').trim();
  const trimKey = String(explicitKeyRaw ?? '').trim();
  const trimExpl = String(explanation ?? '').trim();

  if (!optA.trim() || !optB.trim() || !optC.trim() || !optD.trim() || !trimE || trimExpl) {
    return { optE, explicitKeyRaw, explanation, wasShifted: false };
  }

  const keyTokenRegex = useZeroBased
    ? /^(?:(?:option|choice)\s*)?\(?([A-Da-d]|[0-3])\)?$/i
    : /^(?:(?:option|choice)\s*)?\(?([A-Da-d]|[1-4])\)?$/i;
  if (!keyTokenRegex.test(trimE)) {
    return { optE, explicitKeyRaw, explanation, wasShifted: false };
  }

  const resolvedFromExplicit = trimKey
    ? resolveMcqAnswerKey(trimKey, [optA, optB, optC, optD, optE], useZeroBased, true).trim().toUpperCase()
    : '';
  if (['A', 'B', 'C', 'D', 'E'].includes(resolvedFromExplicit)) {
    return { optE, explicitKeyRaw, explanation, wasShifted: false };
  }

  // Only treat as left-shifted when Correct Answer(s) is either empty or prose/explanation text
  if (!trimKey || trimKey.length > 15 || /\s/.test(trimKey)) {
    return {
      optE: '',
      explicitKeyRaw: trimE,
      explanation: trimKey || explanation,
      wasShifted: true,
    };
  }

  return { optE, explicitKeyRaw, explanation, wasShifted: false };
}

export interface NormalizedTestCase {
  id: string;
  input_text: string;
  expected_output: string;
  is_hidden: boolean;
  marks: number;
}

/**
 * Normalizes Coding question test cases from arrays, JSON strings, or "Input: ...; Output: ..." pairs
 * into `{ id, input_text, expected_output, is_hidden, marks }[]` expected by the exam runtime.
 */
export function normalizeTestCases(raw: unknown): NormalizedTestCase[] {
  const mapObj = (item: any, idx: number): NormalizedTestCase | null => {
    if (!item || typeof item !== 'object') return null;
    const inpRaw = item.input_text ?? item.input ?? item.stdin ?? item.in;
    const outRaw = item.expected_output ?? item.output ?? item.expected ?? item.stdout ?? item.out;
    if (inpRaw === undefined && outRaw === undefined) return null;
    return {
      id: String(item.id || `tc-${idx + 1}`),
      input_text: String(inpRaw ?? ''),
      expected_output: String(outRaw ?? ''),
      is_hidden: Boolean(item.is_hidden ?? item.hidden ?? false),
      marks: Number(item.marks) > 0 ? Number(item.marks) : 1,
    };
  };

  if (Array.isArray(raw)) {
    return raw.map(mapObj).filter((x): x is NormalizedTestCase => x !== null);
  }

  const str = String(raw ?? '').trim();
  if (!str) return [];

  try {
    const parsed = JSON.parse(str);
    if (Array.isArray(parsed)) {
      return parsed.map(mapObj).filter((x): x is NormalizedTestCase => x !== null);
    }
    if (parsed && typeof parsed === 'object') {
      const single = mapObj(parsed, 0);
      return single ? [single] : [];
    }
  } catch {
    // Fall through to Input/Output pair extraction
  }

  const pairs: NormalizedTestCase[] = [];
  const ioRegex = /(?:sample\s+)?(?:input|in)\s*[:\-]\s*([\s\S]+?)(?:;|,|\n|\s)+\s*(?:expected\s+|sample\s+)?(?:output|out)\s*[:\-]\s*([^\n;]+)/gi;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = ioRegex.exec(str)) !== null) {
    pairs.push({
      id: `tc-${++idx}`,
      input_text: m[1].trim(),
      expected_output: m[2].trim(),
      is_hidden: false,
      marks: 1,
    });
  }
  return pairs;
}

/**
 * Detects whether a bare numeric MCQ answer key (e.g. "2") is ambiguous against
 * numeric option values (e.g. options ["1","2","3","4"] or ["4","3","2","1"]).
 * Returns a human-readable warning string for import preview UI, or null if unambiguous.
 */
export function detectAmbiguousNumericAnswer(
  rawVal: unknown,
  options: Array<string | undefined | null>,
  useZeroBased = false,
  isIndexHeader = false
): string | null {
  if (isIndexHeader) return null;
  const trimmed = String(rawVal ?? '').replace(/[\uFEFF\u200B-\u200D\u2060]/g, '').trim();
  if (!/^[0-5]$/.test(trimmed)) return null;

  const letters = ['A', 'B', 'C', 'D', 'E'];
  const normOpts = options.map((o) => String(o ?? '').trim());
  const numericOptsCount = normOpts.filter((o) => /^-?\d+(?:\.\d+)?$/.test(o)).length;
  if (numericOptsCount === 0) return null;

  const textMatches: number[] = [];
  normOpts.forEach((o, idx) => {
    if (o && o.toLowerCase() === trimmed.toLowerCase()) textMatches.push(idx);
  });

  const num = Number(trimmed);
  const posIdx = useZeroBased ? num : num - 1;
  const posLetter = posIdx >= 0 && posIdx <= 4 ? letters[posIdx] : null;

  if (textMatches.length === 1 && textMatches[0] <= 4) {
    const matchedLetter = letters[textMatches[0]];
    if (posLetter && matchedLetter !== posLetter) {
      return `Ambiguous numeric answer "${trimmed}" with numeric options: matched exact option text (${matchedLetter} = "${normOpts[textMatches[0]]}") rather than positional index (${posLetter}). Use letter key "${matchedLetter}" or a "Correct Index" column to avoid ambiguity.`;
    }
    return `Numeric answer "${trimmed}" on numeric options interpreted as ${matchedLetter} ("${normOpts[textMatches[0]]}"). Use letter keys (A-D) to make intent explicit.`;
  }

  if (numericOptsCount >= 2 && posLetter) {
    return `Numeric answer "${trimmed}" with numeric options interpreted as positional option ${posLetter} ("${normOpts[posIdx] || ''}"). Use letter keys (A-D) to avoid ambiguity.`;
  }

  return null;
}

/**
 * Normalizes correct_answer for DB storage ('A' | 'B' | 'C' | 'D' for MCQ; safe fallback for coding).
 */
export function normalizeCorrectAnswer(
  raw: unknown,
  dbType: DbQuestionType,
  options?: Array<string | undefined | null>,
  useZeroBased = true
): string {
  if (dbType === 'essay') {
    const rawStr = String(raw ?? '').trim();
    return rawStr ? rawStr.slice(0, 4000) : 'ESSAY';
  }
  const str = String(raw ?? '').trim();
  if (!str) return dbType === 'coding' ? 'A' : 'A';

  if (options && options.length > 0) {
    const resolved = resolveMcqAnswerKey(str, options, useZeroBased, true).toUpperCase();
    if (['A', 'B', 'C', 'D'].includes(resolved)) return resolved;
  }

  const upper = str.toUpperCase();
  if (['A', 'B', 'C', 'D'].includes(upper)) return upper;

  const letterMatch = upper.match(/^(?:(?:OPTION|CHOICE|ANS(?:WER)?)\s*[:\-]?\s*)?\(?([A-D])\)?(?:[.):\-]\s*.*)?$/);
  if (letterMatch) return letterMatch[1];

  if (upper === '0') return 'A';
  if (upper === '1') return useZeroBased ? 'B' : 'A';
  if (upper === '2') return useZeroBased ? 'C' : 'B';
  if (upper === '3') return useZeroBased ? 'D' : 'C';
  if (upper === '4') return 'D';

  return dbType === 'coding' ? 'A' : upper;
}

/**
 * Resolves the expected master option letter ('A' | 'B' | 'C' | 'D') for any stored MCQ question row,
 * handling uppercase/lowercase letters, 'Option B', 0/1-based numbers, exact option text, and legacy correct_option.
 */
export function resolveQuestionExpectedMasterKey(q: Record<string, any>): string {
  if (!q || typeof q !== 'object') return 'A';
  const raw = q.correct_answer ?? q.correct_option ?? '';
  const trimmed = String(raw ?? '').trim();
  if (/^[A-D]$/i.test(trimmed)) return trimmed.toUpperCase();

  const { option_a, option_b, option_c, option_d } = extractQuestionOptions(q, 'mcq');
  const opts = [option_a, option_b, option_c, option_d];
  const zeroBased = typeof raw === 'number' || trimmed === '0';
  const resolved = normalizeCorrectAnswer(raw, 'mcq', opts, zeroBased).trim().toUpperCase();
  return resolved || 'A';
}

/**
 * Preserves internal line breaks, tabs, leading indentation on code lines, symbols, and long text
 * while normalizing CRLF -> LF and removing only completely empty leading/trailing blank lines.
 */
export function preserveFormattedText(raw: unknown): string {
  const normalized = String(raw ?? '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return '';
  return normalized.replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '');
}

/**
 * Returns true if the database error is a missing-column schema drift error (42703 / PGRST204).
 */
export function isDbColumnMissingError(err: any): boolean {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    /could not find the ['"][^'"]+['"] column/i.test(msg) ||
    /column ["']?[^"'\s]+["']? of relation/i.test(msg)
  );
}

/**
 * Extracts the offending missing column name from PostgreSQL / PostgREST errors.
 */
export function extractMissingDbColumn(err: any): string | null {
  const msg = String(err?.message || '');
  const pgrstMatch = msg.match(/could not find the ['"]([a-zA-Z0-9_]+)['"] column/i);
  if (pgrstMatch?.[1]) return pgrstMatch[1];
  const pgMatch = msg.match(/column ["']?([a-zA-Z0-9_]+)["']?(?:\s+of relation|\s+does not exist)/i);
  if (pgMatch?.[1]) return pgMatch[1];
  return null;
}

/**
 * Returns true if the DB error is PostgreSQL value-too-long (22001).
 */
export function isDbValueTooLongError(err: any): boolean {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  return code === '22001' || /value too long for type/i.test(msg);
}

/**
 * Formats full Supabase/PostgreSQL error details for server diagnostics.
 */
export function formatDbError(err: any): string {
  if (!err) return 'Unknown database error';
  if (isDbValueTooLongError(err)) {
    return 'One or more text fields exceed the maximum database column length. Shorten long values and retry.';
  }
  const parts = [
    err.code ? `[code=${err.code}]` : null,
    err.message || String(err),
    err.details ? `details: ${err.details}` : null,
    err.hint ? `hint: ${err.hint}` : null,
  ].filter(Boolean);
  return parts.join(' | ');
}

/**
 * Formats a database error into a safe, actionable message for UI display
 * without exposing raw Postgres error codes, SQL statements, or internal IDs.
 */
export function formatUserDbError(err: any, fallbackMessage = 'Could not save changes. Please review your inputs and try again.'): string {
  if (!err) return fallbackMessage;
  if (isDbValueTooLongError(err)) {
    return 'One or more text fields exceed the allowed character limit. Shorten the text and try again.';
  }
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  if (code === '23505' || msg.includes('duplicate key') || msg.includes('already exists')) {
    return 'A record with this code or identifier already exists. Choose a different value or edit the existing item.';
  }
  if (code === '23503' || msg.includes('foreign key')) {
    return 'A linked college, section, or exam reference is missing or has been removed. Refresh and try again.';
  }
  if (code === '22P02' || msg.includes('invalid input syntax')) {
    return 'One or more numeric, date, or identifier fields have an invalid format. Check your entries and try again.';
  }
  if (code === '23502' || msg.includes('not-null constraint')) {
    return 'A required field is missing. Fill in all required details and try again.';
  }
  if (code === '42703' || code === 'PGRST204') {
    return fallbackMessage;
  }
  return fallbackMessage;
}

/**
 * Resolves a target exam identifier (exam_code or UUID from `exams` table) into a valid
 * non-UUID exam_code string (<= 30 chars for backward compatibility before migration).
 */
export async function resolveImportExamCode(
  rawTarget: string,
  db: SupabaseClient
): Promise<{ examCode: string; resolvedFromUuid: boolean; examTitle?: string }> {
  const clean = String(rawTarget || '').trim();
  if (!clean) {
    return { examCode: 'DEFAULT', resolvedFromUuid: false };
  }

  if (!UUID_REGEX.test(clean)) {
    return { examCode: clean.toUpperCase(), resolvedFromUuid: false };
  }

  // Target is a UUID — look up matching exam in `exams` or `exam_codes`
  const { data: examRow } = await db
    .from('exams')
    .select('id, exam_code, title')
    .eq('id', clean.toLowerCase())
    .maybeSingle();

  if (examRow?.exam_code && !UUID_REGEX.test(String(examRow.exam_code))) {
    return {
      examCode: String(examRow.exam_code).trim().toUpperCase(),
      resolvedFromUuid: true,
      examTitle: examRow.title,
    };
  }

  const derivedCode = `LW-${clean.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
  if (examRow) {
    try {
      await db.from('exams').update({ exam_code: derivedCode }).eq('id', examRow.id);
    } catch { /* non-fatal */ }
    return {
      examCode: derivedCode,
      resolvedFromUuid: true,
      examTitle: examRow.title,
    };
  }

  return { examCode: derivedCode, resolvedFromUuid: true };
}

const VALID_DIAGRAM_URL_REGEX = /^(https?:\/\/\S+|data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+|data:image\/svg\+xml[^,]*,[\s\S]+|\/[\S]+)$/i;
const VISUAL_DIAGRAM_TEXT_REGEX =
  /(\b(?:third|lower)\s+circle\b|\bmissing\s+(?:diagram|figure|image)\b|\b(?:refer\s+to|look\s+at|study|observe|from|in|based\s+on)\s+(?:the\s+)?(?:given\s+|following\s+|below\s+|above\s+|attached\s+)?(?:figure|diagram|fig\.?|image|picture|chart|graph|venn\s+diagram|pie\s+chart|bar\s+graph|circle\s+diagram)\b|\b(?:figure|diagram|image|picture|chart|graph|venn\s+diagram|pie\s+chart|bar\s+graph)\s+(?:shown|given|provided|attached)\s+(?:below|above|here)\b)/i;

export function hasValidDiagramReference(q: Record<string, any> | null | undefined): boolean {
  if (!q) return false;
  const tagDiag = Array.isArray(q.tags)
    ? q.tags.find((t: any) => String(t).startsWith('diagram:'))
    : null;
  const candidates = [
    q.diagram_url,
    q.image_url,
    tagDiag ? String(tagDiag).slice('diagram:'.length) : null,
  ];
  for (const raw of candidates) {
    const val = String(raw ?? '').trim();
    if (!val || val.toLowerCase() === 'null' || val.toLowerCase() === 'undefined') continue;
    if (VALID_DIAGRAM_URL_REGEX.test(val)) return true;
  }
  const qText = String(q.question_text || q.question || q.text || '');
  if (/<img\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/i.test(qText) || /data:image\/(?:[a-z0-9.+-]+;base64,|svg\+xml)/i.test(qText)) {
    return true;
  }
  return false;
}

export function questionRequiresDiagram(q: Record<string, any> | null | undefined): boolean {
  if (!q) return false;
  const rawType = String(q.question_type || q.type || '').trim().toLowerCase();
  if (rawType === 'diagram' || rawType === 'image' || rawType === 'visual' || q.requires_diagram === true || q.needs_diagram === true) {
    return true;
  }
  if (Array.isArray(q.tags) && q.tags.some((t: any) => String(t).trim().toLowerCase() === 'type:diagram')) {
    return true;
  }
  const qText = String(q.question_text || q.question || q.text || '');
  return VISUAL_DIAGRAM_TEXT_REGEX.test(qText);
}

export function findQuestionsMissingDiagrams(
  questions: Array<Record<string, any>> | null | undefined
): Array<{ index: number; id?: string; question: string; reason: string }> {
  if (!Array.isArray(questions) || questions.length === 0) return [];
  const missing: Array<{ index: number; id?: string; question: string; reason: string }> = [];
  questions.forEach((q, idx) => {
    const rawDiagram = String(q?.diagram_url || q?.image_url || '').trim();
    const hasInvalidProvidedUrl =
      Boolean(rawDiagram) &&
      rawDiagram.toLowerCase() !== 'null' &&
      rawDiagram.toLowerCase() !== 'undefined' &&
      !VALID_DIAGRAM_URL_REGEX.test(rawDiagram);
    if (hasInvalidProvidedUrl) {
      missing.push({
        index: idx + 1,
        id: q?.id ? String(q.id) : undefined,
        question: String(q?.question_text || q?.question || q?.text || '').slice(0, 120),
        reason: `Question #${idx + 1} has an invalid diagram/image URL ("${rawDiagram.slice(0, 60)}")`,
      });
      return;
    }
    if (questionRequiresDiagram(q) && !hasValidDiagramReference(q)) {
      missing.push({
        index: idx + 1,
        id: q?.id ? String(q.id) : undefined,
        question: String(q?.question_text || q?.question || q?.text || '').slice(0, 120),
        reason: `Question #${idx + 1} requires a diagram/image ("${String(q?.question_text || q?.question || '').slice(0, 70)}...") but has no image attached`,
      });
    }
  });
  return missing;
}

