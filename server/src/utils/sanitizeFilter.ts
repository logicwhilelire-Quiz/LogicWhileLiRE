/**
 * Sanitizes a user-supplied value before interpolating it into a PostgREST
 * `.or(...)` / `.filter(...)` string so `,`, `(`, `)`, `*`, and `\` cannot
 * inject additional filter predicates or wildcard patterns.
 */
export function sanitizePostgrestValue(val: unknown): string {
  if (val === undefined || val === null) return '';
  return String(val)
    .replace(/[,()\\*]/g, '')
    .trim();
}
