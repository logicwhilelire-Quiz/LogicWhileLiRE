import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import AdminSidebar from '../../components/layout/AdminSidebar';
import AnimatedPage from '../../components/AnimatedPage';
import AnimatedCounter from '../../components/AnimatedCounter';
import PortalTableToolbar from '../../components/ui/PortalTableToolbar';
import PaginationBar from '../../components/ui/PaginationBar';
import { API_BASE_URL } from '../../lib/config';
import { IconShield, IconFileText, IconRefresh, IconAlert, IconEye } from '../../components/icons/HumanIcons';
import { getStaffSessionUser, hasStaffToken } from '../../lib/staffSession';

interface AuditLogItem {
  id: string;
  user_id: string;
  role: string;
  action: string;
  target: string;
  ip: string;
  user_agent: string;
  device_name?: string | null;
  os?: string | null;
  browser?: string | null;
  location?: string | null;
  network_type?: string | null;
  second_device_login?: boolean;
  timestamp: string;
  payload?: any;
}

export default function ActivityLogPage() {
  const navigate = useNavigate();
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Filters
  const [roleFilter, setRoleFilter] = useState('all');
  const [actionFilter, setActionFilter] = useState('all');
  const [dateFilter, setDateFilter] = useState('');
  const [search, setSearch] = useState('');
  const [selectedPayload, setSelectedPayload] = useState<any | null>(null);
  const [page, setPage] = useState(1);
  const LOG_PAGE_SIZE = 25;

  const currentUser = getStaffSessionUser();
  const isSuperAdmin = currentUser.role === 'super_admin' || currentUser.role === 'admin' || currentUser.role === 'inspector';

  useEffect(() => {
    if (!hasStaffToken()) {
      navigate('/admin/login', { replace: true });
      return;
    }
    if (!isSuperAdmin) {
      setLoading(false);
      return;
    }
    fetchLogs();
  }, [roleFilter, actionFilter, dateFilter, isSuperAdmin, navigate]);

  async function fetchLogs() {
    setLoading(true);
    setError('');
    try {
      const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
      const params: any = { limit: 200 };
      if (roleFilter !== 'all') params.role = roleFilter;
      if (actionFilter !== 'all') params.action = actionFilter;
      if (dateFilter) params.date = dateFilter;

      const res = await axios.get(`${API_BASE_URL}/api/admin/activity`, {
        headers: { Authorization: `Bearer ${token}` },
        params,
      });

      if (res.data?.logs) {
        setLogs(res.data.logs);
      }
    } catch (err: any) {
      if (err?.response?.status === 401) {
        setError('Admin session expired. Please re-authenticate.');
      }
    } finally {
      setLoading(false);
    }
  }

  if (!isSuperAdmin) {
    return (
      <AnimatedPage>
        <div className="page-center">
          <div className="card text-center" style={{ maxWidth: 440, padding: 36 }}>
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 12 }}>
              <IconShield size={44} color="#f59e0b" />
            </div>
            <h2 style={{ fontSize: '1.4rem', fontWeight: 800, marginBottom: 8 }}>Access Restricted</h2>
            <p className="text-muted text-sm mb-3">
              The Forensic Activity & Monitoring Log is strictly restricted to Super Administrators.
            </p>
            <button className="btn btn-primary" onClick={() => navigate('/admin/dashboard')}>
              Return to Console
            </button>
          </div>
        </div>
      </AnimatedPage>
    );
  }

  const filteredLogs = logs.filter((l) => {
    if (!search.trim()) return true;
    const s = search.toLowerCase();
    return (
      (l.user_id || '').toLowerCase().includes(s) ||
      (l.action || '').toLowerCase().includes(s) ||
      (l.target || '').toLowerCase().includes(s) ||
      (l.ip || '').toLowerCase().includes(s)
    );
  });

  const logTotalPages = Math.max(1, Math.ceil(filteredLogs.length / LOG_PAGE_SIZE));
  const safeLogPage = Math.min(page, logTotalPages);
  const paginatedLogs = filteredLogs.slice((safeLogPage - 1) * LOG_PAGE_SIZE, safeLogPage * LOG_PAGE_SIZE);

  const facultyActionsCount = logs.filter((l) => l.role === 'faculty').length;
  const inspectorActionsCount = logs.filter((l) => l.role === 'inspector' || l.role === 'college_admin').length;
  const loginEventsCount = logs.filter((l) => l.action.includes('LOGIN')).length;

  return (
    <AnimatedPage>
      <div className="admin-layout" style={{ display: 'flex', minHeight: '100vh', background: 'var(--color-bg, #050814)' }}>
        <AdminSidebar activeTab="activity" />

        <main className="admin-content" style={{ flex: 1, padding: '32px 40px', overflowY: 'auto' }}>
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24, flexWrap: 'wrap', gap: 12 }}>
            <div>
              <h1 style={{ fontSize: '1.7rem', fontWeight: 800, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 10 }}>
                <IconFileText size={24} color="#38bdf8" />
                <span>Institutional Activity &amp; Monitoring Trail</span>
              </h1>
              <p className="text-muted text-sm">
                Immutable audit trail tracking logins, failed attempts, exam start/stops, question edits, exports, and permission changes.
              </p>
            </div>
            <button className="btn btn-secondary" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }} onClick={fetchLogs} disabled={loading}>
              <IconRefresh size={14} color="currentColor" />
              <span>{loading ? 'Refreshing...' : 'Refresh Log'}</span>
            </button>
          </div>

          {error && (
            <div className="alert alert-error mb-3" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <IconAlert size={16} color="#ef4444" />
              <span>{error}</span>
            </div>
          )}

          {/* Stats Bar */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 16, marginBottom: 24, fontVariantNumeric: 'tabular-nums' }}>
            <div className="card card-sm">
              <div className="text-muted text-xs" style={{ marginBottom: 4 }}>
                Total recorded events
              </div>
              <div style={{ fontSize: '1.75rem', fontWeight: 600 }}>
                <AnimatedCounter value={logs.length} />
              </div>
            </div>
            <div className="card card-sm" style={{ borderLeft: '3px solid #10B981' }}>
              <div className="text-muted text-xs" style={{ marginBottom: 4 }}>
                Faculty actions
              </div>
              <div style={{ fontSize: '1.75rem', fontWeight: 600, color: '#34D399' }}>
                <AnimatedCounter value={facultyActionsCount} />
              </div>
            </div>
            <div className="card card-sm" style={{ borderLeft: '3px solid #F59E0B' }}>
              <div className="text-muted text-xs" style={{ marginBottom: 4 }}>
                Inspector actions
              </div>
              <div style={{ fontSize: '1.75rem', fontWeight: 600, color: '#FBBF24' }}>
                <AnimatedCounter value={inspectorActionsCount} />
              </div>
            </div>
            <div className="card card-sm" style={{ borderLeft: '3px solid #3B82F6' }}>
              <div className="text-muted text-xs" style={{ marginBottom: 4 }}>
                Authentication events
              </div>
              <div style={{ fontSize: '1.75rem', fontWeight: 600, color: '#60A5FA' }}>
                <AnimatedCounter value={loginEventsCount} />
              </div>
            </div>
          </div>

          {/* Filter & Real Count Toolbar */}
          <PortalTableToolbar
            searchValue={search}
            onSearchChange={(val) => { setSearch(val); setPage(1); }}
            searchPlaceholder="Search actor, action, target, or IP..."
            searchInputId="filter-search"
            totalItems={logs.length}
            filteredItems={filteredLogs.length}
            page={safeLogPage}
            pageSize={LOG_PAGE_SIZE}
            itemLabel="audit events"
            hasActiveFilters={roleFilter !== 'all' || actionFilter !== 'all' || Boolean(dateFilter)}
            onResetFilters={() => { setRoleFilter('all'); setActionFilter('all'); setDateFilter(''); setSearch(''); setPage(1); }}
            onRefresh={fetchLogs}
            refreshing={loading}
            filters={(
              <>
                <select
                  id="filter-role"
                  aria-label="Filter logs by role"
                  className="form-input form-input-sm"
                  value={roleFilter}
                  onChange={(e) => { setRoleFilter(e.target.value); setPage(1); }}
                  style={{ width: 'auto', minWidth: 155 }}
                >
                  <option value="all">All Roles</option>
                  <option value="student">Students (Device &amp; Network Log)</option>
                  <option value="faculty">Faculty Trainers</option>
                  <option value="inspector">College Inspectors</option>
                  <option value="super_admin">Super Administrators</option>
                </select>
                <select
                  id="filter-action"
                  aria-label="Filter logs by action type"
                  className="form-input form-input-sm"
                  value={actionFilter}
                  onChange={(e) => { setActionFilter(e.target.value); setPage(1); }}
                  style={{ width: 'auto', minWidth: 175 }}
                >
                  <option value="all">All Action Types</option>
                  <option value="LOGIN">LOGIN</option>
                  <option value="STUDENT_LOGIN">STUDENT_LOGIN (Device Telemetry)</option>
                  <option value="STUDENT_SECOND_DEVICE_LOGIN">STUDENT_SECOND_DEVICE_LOGIN</option>
                  <option value="FAILED_LOGIN">FAILED_LOGIN</option>
                  <option value="START_EXAM">START_EXAM</option>
                  <option value="END_EXAM">END_EXAM</option>
                  <option value="CREATE_QUESTION">CREATE_QUESTION</option>
                  <option value="UPDATE_QUESTION">UPDATE_QUESTION</option>
                  <option value="DELETE_QUESTION">DELETE_QUESTION</option>
                  <option value="UPDATE_STAFF_PERMISSIONS">UPDATE_STAFF_PERMISSIONS</option>
                  <option value="BULK_IMPORT_STUDENTS">BULK_IMPORT_STUDENTS</option>
                  <option value="CREATE_STUDENT">CREATE_STUDENT</option>
                  <option value="UPDATE_STUDENT">UPDATE_STUDENT</option>
                  <option value="RUN_SYSTEM_BACKUP">RUN_SYSTEM_BACKUP</option>
                </select>
                <input
                  id="filter-date"
                  aria-label="Filter logs by date"
                  type="date"
                  className="form-input form-input-sm"
                  value={dateFilter}
                  onChange={(e) => { setDateFilter(e.target.value); setPage(1); }}
                  style={{ width: 'auto' }}
                />
              </>
            )}
          />

          {/* Activity Table */}
          <div className="card" style={{ padding: 20, border: '1px solid var(--color-border)' }}>
            {loading ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="skeleton" style={{ height: 50, borderRadius: 8 }} />
                ))}
              </div>
            ) : filteredLogs.length === 0 ? (
              <p className="text-muted text-sm text-center py-4">No audit events match the selected filters.</p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--color-border)', textAlign: 'left' }}>
                      <th style={{ padding: '10px' }}>Timestamp</th>
                      <th style={{ padding: '10px' }}>User ID / Actor</th>
                      <th style={{ padding: '10px' }}>Role</th>
                      <th style={{ padding: '10px' }}>Action</th>
                      <th style={{ padding: '10px' }}>Target</th>
                      <th style={{ padding: '10px' }}>IP &amp; Location</th>
                      <th style={{ padding: '10px' }}>Device / OS &amp; Browser</th>
                      <th style={{ padding: '10px' }}>Network</th>
                      <th style={{ padding: '10px', textAlign: 'right' }}>Payload</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedLogs.map((item, idx) => {
                      const isAuthFailed = item.action === 'FAILED_LOGIN';
                      const isDangerAction = item.action.includes('DELETE') || item.action.includes('BLOCK') || isAuthFailed;
                      const isPermChange = item.action.includes('PERMISSIONS');

                      return (
                        <tr key={item.id || idx} style={{ borderBottom: '1px solid var(--color-border)', fontSize: '0.85rem' }}>
                          <td style={{ padding: '10px', whiteSpace: 'nowrap' }} className="font-mono text-xs text-muted">
                            {new Date(item.timestamp).toLocaleString()}
                          </td>
                          <td style={{ padding: '10px', fontWeight: 600, color: 'var(--color-text)' }}>
                            {item.user_id}
                          </td>
                          <td style={{ padding: '10px' }}>
                            <span
                              style={{
                                padding: '2px 6px',
                                borderRadius: 6,
                                fontSize: '0.72rem',
                                fontWeight: 700,
                                background:
                                  item.role === 'super_admin'
                                    ? 'rgba(59, 130, 246, 0.16)'
                                    : item.role === 'inspector'
                                      ? 'rgba(234, 179, 8, 0.16)'
                                      : 'rgba(16, 185, 129, 0.16)',
                                color:
                                  item.role === 'super_admin'
                                    ? 'var(--lw-blue-text, #93C5FD)'
                                    : item.role === 'inspector'
                                      ? 'var(--lw-gold-text, #FDE047)'
                                      : 'var(--lw-emerald-text, #6EE7B7)',
                              }}
                            >
                              {item.role}
                            </span>
                          </td>
                          <td style={{ padding: '10px' }}>
                            <span
                              style={{
                                padding: '2px 8px',
                                borderRadius: 6,
                                fontSize: '0.74rem',
                                fontWeight: 700,
                                fontFamily: 'monospace',
                                background: isDangerAction
                                  ? 'rgba(239, 68, 68, 0.16)'
                                  : isPermChange
                                    ? 'rgba(168, 85, 247, 0.16)'
                                    : 'rgba(59, 130, 246, 0.14)',
                                color: isDangerAction
                                  ? 'var(--color-danger, #EF4444)'
                                  : isPermChange
                                    ? 'var(--lw-blue-text, #8B5CF6)'
                                    : 'var(--lw-blue-text, #60A5FA)',
                              }}
                            >
                              {item.action}
                            </span>
                          </td>
                          <td style={{ padding: '10px', color: 'var(--color-text-muted)' }}>
                            {item.target || '—'}
                            {item.second_device_login && (
                              <span
                                style={{
                                  marginLeft: 6,
                                  padding: '2px 6px',
                                  borderRadius: 4,
                                  fontSize: '0.68rem',
                                  fontWeight: 800,
                                  background: 'rgba(239, 68, 68, 0.18)',
                                  border: '1px solid rgba(239, 68, 68, 0.45)',
                                  color: 'var(--color-danger, #EF4444)',
                                }}
                                title="Login detected from a different device/browser than previous session"
                              >
                                2nd Device
                              </span>
                            )}
                          </td>
                          <td style={{ padding: '10px', fontSize: '0.76rem' }} className="text-muted">
                            <div style={{ fontFamily: 'monospace' }}>{item.ip}</div>
                            {item.location && <div style={{ fontSize: '0.68rem', color: 'var(--color-text-muted)' }}>{item.location}</div>}
                          </td>
                          <td style={{ padding: '10px', maxWidth: 210 }} className="text-muted text-xs" title={item.user_agent}>
                            <div style={{ fontWeight: 700, color: 'var(--color-text)' }}>{item.device_name || '—'}</div>
                            <div style={{ fontSize: '0.68rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {item.os || item.browser ? `${item.os || ''} · ${item.browser || ''}` : item.user_agent}
                            </div>
                          </td>
                          <td style={{ padding: '10px', fontSize: '0.75rem', color: 'var(--lw-blue-text, #38BDF8)', fontWeight: 700 }}>
                            {item.network_type || '—'}
                          </td>
                          <td style={{ padding: '10px', textAlign: 'right' }}>
                            {item.payload ? (
                              <button
                                className="btn btn-xs btn-ghost"
                                onClick={() => setSelectedPayload(item.payload)}
                                style={{ fontSize: '0.72rem', padding: '2px 6px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                              >
                                <IconEye size={12} color="currentColor" />
                                <span>View</span>
                              </button>
                            ) : (
                              <span className="text-muted text-xs">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <PaginationBar
              page={safeLogPage}
              pageSize={LOG_PAGE_SIZE}
              totalItems={filteredLogs.length}
              onPageChange={setPage}
              itemLabel="audit events"
            />
          </div>
        </main>

        {/* Payload Inspection Modal */}
        {selectedPayload && (
          <div className="modal-overlay" onClick={() => setSelectedPayload(null)}>
            <div
              className="modal animate-slide-up"
              onClick={(e) => e.stopPropagation()}
              style={{ maxWidth: 520, background: 'rgba(15, 23, 42, 0.95)' }}
            >
              <h3 style={{ fontSize: '1.1rem', fontWeight: 800, marginBottom: 12 }}>
                Audit Event Payload Details
              </h3>
              <pre
                style={{
                  background: 'rgba(0, 0, 0, 0.5)',
                  padding: 14,
                  borderRadius: 8,
                  fontSize: '0.78rem',
                  overflowX: 'auto',
                  maxHeight: 300,
                  color: '#93C5FD',
                }}
              >
                {JSON.stringify(selectedPayload, null, 2)}
              </pre>
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
                <button className="btn btn-primary btn-sm" onClick={() => setSelectedPayload(null)}>
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AnimatedPage>
  );
}
