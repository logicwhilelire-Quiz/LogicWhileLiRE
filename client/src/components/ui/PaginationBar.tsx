interface PaginationBarProps {
  page: number;
  pageSize: number;
  totalItems: number;
  onPageChange: (nextPage: number) => void;
  itemLabel?: string;
}

/**
 * Reusable accessible pagination controls for large Admin tables & lists.
 */
export default function PaginationBar({
  page,
  pageSize,
  totalItems,
  onPageChange,
  itemLabel = 'items',
}: PaginationBarProps) {
  if (totalItems <= pageSize) return null;

  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * pageSize + 1;
  const end = Math.min(totalItems, safePage * pageSize);

  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 12,
        padding: '12px 16px',
        marginTop: 14,
        borderRadius: 12,
        background: 'rgba(15, 23, 42, 0.72)',
        border: '1px solid rgba(148, 163, 184, 0.18)',
        fontSize: '0.82rem',
        color: '#CBD5E1',
      }}
    >
      <span>
        Showing <strong>{start}–{end}</strong> of <strong>{totalItems}</strong> {itemLabel}
      </span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={safePage <= 1}
          onClick={() => onPageChange(safePage - 1)}
          style={{
            padding: '5px 12px',
            border: '1px solid rgba(148, 163, 184, 0.25)',
            opacity: safePage <= 1 ? 0.45 : 1,
          }}
        >
          ← Prev
        </button>
        <span style={{ fontWeight: 700, color: '#F8FAFC', minWidth: 74, textAlign: 'center' }}>
          Page {safePage} / {totalPages}
        </span>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={safePage >= totalPages}
          onClick={() => onPageChange(safePage + 1)}
          style={{
            padding: '5px 12px',
            border: '1px solid rgba(148, 163, 184, 0.25)',
            opacity: safePage >= totalPages ? 0.45 : 1,
          }}
        >
          Next →
        </button>
      </div>
    </div>
  );
}
