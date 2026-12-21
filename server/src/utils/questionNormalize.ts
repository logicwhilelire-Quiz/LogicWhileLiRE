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
 * Normalizes correct_answer for DB storage ('A' | 'B' | 'C' | 'D' for MCQ; safe fallback for coding).
 */
export function normalizeCorrectAnswer(raw: unknown, dbType: DbQuestionType): string {
  if (dbType === 'essay') {
    const rawStr = String(raw ?? '').trim();
    return rawStr ? rawStr.slice(0, 4000) : 'ESSAY';
  }
  const str = String(raw ?? '').trim().toUpperCase();
  if (str === '0') return 'A';
  if (str === '1') return 'B';
  if (str === '2') return 'C';
  if (str === '3') return 'D';
  if (['A', 'B', 'C', 'D'].includes(str)) return str;
  return dbType === 'coding' ? 'A' : (str || 'A');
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
