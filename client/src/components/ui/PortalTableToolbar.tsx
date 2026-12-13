import type { ReactNode } from 'react';
import { IconSearch, IconRefresh } from '../icons/HumanIcons';

interface PortalTableToolbarProps {
  searchValue?: string;
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;
  searchInputId?: string;
  totalItems: number;
  filteredItems: number;
  page?: number;
  pageSize?: number;
  itemLabel?: string;
  hasActiveFilters?: boolean;
  onResetFilters?: () => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  filters?: ReactNode;
  actions?: ReactNode;
}

/**
 * Unified search, filter, and real-count toolbar shared across LogicWhile LiRE portals.
 */
export default function PortalTableToolbar({
  searchValue,
  onSearchChange,
  searchPlaceholder = 'Search records...',
  searchInputId,
  totalItems,
  filteredItems,
  page,
  pageSize,
  itemLabel = 'records',
  hasActiveFilters = false,
  onResetFilters,
  onRefresh,
  refreshing = false,
  filters,
  actions,
}: PortalTableToolbarProps) {
  const showPaginationSlice =
    typeof page === 'number' && typeof pageSize === 'number' && filteredItems > pageSize;
  const totalPages = showPaginationSlice ? Math.max(1, Math.ceil(filteredItems / pageSize!)) : 1;
  const safePage = showPaginationSlice ? Math.min(Math.max(1, page!), totalPages) : 1;
  const start = filteredItems === 0 ? 0 : showPaginationSlice ? (safePage - 1) * pageSize! + 1 : 1;
  const end = showPaginationSlice ? Math.min(filteredItems, safePage * pageSize!) : filteredItems;

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        marginBottom: 16,
        padding: '12px 14px',
        borderRadius: 12,
        background: 'rgba(15, 23, 42, 0.72)',
        border: '1px solid rgba(148, 163, 184, 0.18)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        {onSearchChange && (
          <div style={{ flex: '1 1 240px', minWidth: 210, position: 'relative' }}>
            <span
              style={{
                position: 'absolute',
                left: 11,
                top: '50%',
                transform: 'translateY(-50%)',
                pointerEvents: 'none',
                display: 'inline-flex',
                opacity: 0.7,
              }}
            >
              <IconSearch size={14} color="#94A3B8" />
            </span>
            <input
              id={searchInputId}
              type="text"
              className="form-input form-input-sm"
              placeholder={searchPlaceholder}
              value={searchValue || ''}
              onChange={(e) => onSearchChange(e.target.value)}
              style={{
                width: '100%',
                paddingLeft: 34,
                paddingRight: searchValue ? 30 : 12,
                background: 'rgba(9, 14, 29, 0.9)',
                border: '1px solid rgba(148, 163, 184, 0.25)',
                color: '#F8FAFC',
              }}
            />
            {searchValue && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => onSearchChange('')}
                style={{
                  position: 'absolute',
                  right: 8,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'transparent',
                  border: 'none',
                  color: '#94A3B8',
                  cursor: 'pointer',
                  fontSize: '0.85rem',
                  padding: '2px 4px',
                }}
              >
                ✕
              </button>
            )}
          </div>
        )}

        {filters}

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {(hasActiveFilters || Boolean(searchValue)) && onResetFilters && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onResetFilters}
              style={{
                fontSize: '0.78rem',
                border: '1px solid rgba(148, 163, 184, 0.22)',
                padding: '6px 10px',
              }}
            >
              Reset Filters
            </button>
          )}
          {onRefresh && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onRefresh}
              disabled={refreshing}
              style={{
                fontSize: '0.78rem',
                border: '1px solid rgba(56, 189, 248, 0.28)',
                color: '#38BDF8',
                padding: '6px 10px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
              }}
            >
              <IconRefresh size={13} />
              <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
            </button>
          )}
          {actions}
        </div>
      </div>

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          fontSize: '0.8rem',
          color: '#94A3B8',
        }}
      >
        <span>
          {filteredItems === 0 ? (
            <>
              Showing <strong>0</strong> of <strong>{totalItems}</strong> {itemLabel}
            </>
          ) : showPaginationSlice ? (
            <>
              Showing <strong style={{ color: '#E2E8F0' }}>{start}–{end}</strong> of{' '}
              <strong style={{ color: '#E2E8F0' }}>{filteredItems}</strong> {itemLabel}
              {filteredItems !== totalItems ? ` (filtered from ${totalItems} total)` : ''}
            </>
          ) : (
            <>
              Showing <strong style={{ color: '#E2E8F0' }}>{filteredItems}</strong> of{' '}
              <strong style={{ color: '#E2E8F0' }}>{totalItems}</strong> {itemLabel}
            </>
          )}
        </span>
      </div>
    </div>
  );
}
