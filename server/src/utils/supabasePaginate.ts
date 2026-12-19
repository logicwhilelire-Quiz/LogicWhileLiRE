/**
 * Paginated Supabase query helper to eliminate the 1,000-row REST cap
 * on student lists, exports, and exam result downloads.
 */
export async function fetchAllRows<T = any>(
  buildQuery: () => any,
  pageSize = 1000
): Promise<{ data: T[]; error: any }> {
  const all: T[] = [];
  let offset = 0;

  while (true) {
    const q = buildQuery();
    const res = typeof q?.range === 'function'
      ? await q.range(offset, offset + pageSize - 1)
      : await q;

    if (res?.error) {
      return { data: all, error: res.error };
    }

    const slice: T[] = Array.isArray(res?.data) ? res.data : [];
    if (slice.length === 0) break;

    all.push(...slice);

    // Non-paginated builders (e.g., if .range is absent) return once
    if (typeof q?.range !== 'function' || slice.length < pageSize) {
      break;
    }

    offset += pageSize;
  }

  return { data: all, error: null };
}
