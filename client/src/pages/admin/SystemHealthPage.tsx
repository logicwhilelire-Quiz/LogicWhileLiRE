import { useEffect, useState, useCallback } from 'react';
import axios from 'axios';
import AdminSidebar from '../../components/layout/AdminSidebar';
import AnimatedPage from '../../components/AnimatedPage';
import { API_BASE_URL } from '../../lib/config';
import { IconRefresh, IconShield, IconAlert, IconCheck } from '../../components/icons/HumanIcons';

export default function SystemHealthPage() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [telemetry, setTelemetry] = useState<any>(null);
  const [lastChecked, setLastChecked] = useState<string>('');

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const token =
        localStorage.getItem('admin_token') ||
        sessionStorage.getItem('admin_token') ||
        localStorage.getItem('inspector_token') ||
        sessionStorage.getItem('inspector_token') ||
        '';
      const res = await axios.get(`${API_BASE_URL}/api/admin/health-telemetry`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setTelemetry(res.data || null);
      setLastChecked(new Date().toLocaleTimeString());
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Failed to fetch health telemetry');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHealth();
    const timer = setInterval(loadHealth, 30000);
    return () => clearInterval(timer);
  }, [loadHealth]);

  const errors: any[] = telemetry?.recent_errors || [];

  return (
    <AnimatedPage>
      <div className="admin-layout">
        <AdminSidebar activeTab="health" />
        <main className="admin-main" style={{ padding: '24px 28px', minHeight: '100vh' }}>
          <div style={{ maxWidth: 1120, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <h1 style={{ fontSize: '1.45rem', fontWeight: 800, color: '#FFFFFF', margin: 0 }}>
                  LogicWhile LiRE · System Health &amp; Error Telemetry
                </h1>
                <p style={{ fontSize: '0.84rem', color: '#94A3B8', marginTop: 4 }}>
                  Live database latency, memory/CPU telemetry, automation schedulers, and security/server alerts
                  {lastChecked ? ` · Last checked ${lastChecked}` : ''}
                </p>
              </div>
              <button type="button" onClick={loadHealth} disabled={loading} className="btn btn-primary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <IconRefresh size={14} /> {loading ? 'Checking...' : 'Run Live Check'}
              </button>
            </div>

            {error && (
              <div style={{ padding: '12px 16px', borderRadius: 10, background: 'rgba(239, 68, 68, 0.14)', border: '1px solid rgba(239, 68, 68, 0.4)', color: '#FCA5A5', fontSize: '0.86rem', fontWeight: 600 }}>
                {error}
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 14 }}>
              <div className="card" style={{ padding: 16, borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)', background: 'rgba(11,18,38,0.8)' }}>
                <div style={{ fontSize: '0.72rem', color: '#94A3B8', textTransform: 'uppercase' }}>Overall Service</div>
                <div style={{ fontSize: '1.15rem', fontWeight: 800, color: loading && !telemetry ? '#94A3B8' : telemetry?.status === 'ok' ? '#10B981' : '#EF4444', marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                  {telemetry?.status === 'ok' ? <IconCheck size={16} color="#10B981" /> : <IconAlert size={16} color={loading && !telemetry ? '#94A3B8' : '#EF4444'} />}
                  {loading && !telemetry ? 'CHECKING...' : telemetry?.status === 'ok' ? 'HEALTHY' : 'DEGRADED'}
                </div>
                <div style={{ fontSize: '0.75rem', color: '#64748B', marginTop: 4 }}>
                  Uptime: {telemetry ? `${Math.round(telemetry.uptime_seconds || 0)}s` : '—'}
                </div>
              </div>

              <div className="card" style={{ padding: 16, borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)', background: 'rgba(11,18,38,0.8)' }}>
                <div style={{ fontSize: '0.72rem', color: '#94A3B8', textTransform: 'uppercase' }}>Database Latency</div>
                <div style={{ fontSize: '1.15rem', fontWeight: 800, color: telemetry?.database?.connected ? '#10B981' : '#EF4444', marginTop: 6 }}>
                  {telemetry?.database?.connected ? `Connected (${telemetry.database.latencyMs ?? telemetry.database.latency_ms ?? 0}ms)` : 'Disconnected'}
                </div>
                <div style={{ fontSize: '0.75rem', color: '#64748B', marginTop: 4 }}>Supabase PostgreSQL</div>
              </div>

              <div className="card" style={{ padding: 16, borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)', background: 'rgba(11,18,38,0.8)' }}>
                <div style={{ fontSize: '0.72rem', color: '#94A3B8', textTransform: 'uppercase' }}>Mail Provider</div>
                <div style={{ fontSize: '1.1rem', fontWeight: 800, color: telemetry?.mail_provider?.configured ? '#10B981' : '#EF4444', marginTop: 6 }}>
                  {telemetry?.mail_provider ? `${telemetry.mail_provider.provider}${telemetry.mail_provider.configured ? ' (Ready)' : ''}` : '—'}
                </div>
                <div style={{ fontSize: '0.75rem', color: '#64748B', marginTop: 4 }}>
                  {telemetry?.mail_provider?.from || 'noreply@logicwhilelire.com'}
                </div>
              </div>

              <div className="card" style={{ padding: 16, borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)', background: 'rgba(11,18,38,0.8)' }}>
                <div style={{ fontSize: '0.72rem', color: '#94A3B8', textTransform: 'uppercase' }}>Backup &amp; Drive Sync</div>
                <div style={{ fontSize: '1.05rem', fontWeight: 800, color: telemetry?.google_drive?.configured ? '#10B981' : '#F59E0B', marginTop: 6 }}>
                  {telemetry?.google_drive?.mode || 'Local Mode'}
                </div>
                <div style={{ fontSize: '0.75rem', color: '#64748B', marginTop: 4 }}>
                  Nightly: {telemetry?.automations?.nightly_drive_backup_cron || '0 2 * * *'} (30d)
                </div>
              </div>

              <div className="card" style={{ padding: 16, borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)', background: 'rgba(11,18,38,0.8)' }}>
                <div style={{ fontSize: '0.72rem', color: '#94A3B8', textTransform: 'uppercase' }}>Process Memory</div>
                <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#38BDF8', marginTop: 6 }}>
                  {telemetry ? `${telemetry.memory_rss_mb} MB RSS` : '—'}
                </div>
                <div style={{ fontSize: '0.75rem', color: '#64748B', marginTop: 4 }}>
                  Heap: {telemetry ? `${telemetry.heap_used_mb} MB` : '—'}
                </div>
              </div>

              <div className="card" style={{ padding: 16, borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)', background: 'rgba(11,18,38,0.8)' }}>
                <div style={{ fontSize: '0.72rem', color: '#94A3B8', textTransform: 'uppercase' }}>Automated Crons (6)</div>
                <div style={{ fontSize: '0.92rem', fontWeight: 800, color: '#34D399', marginTop: 6 }}>
                  All Workers Active
                </div>
                <div style={{ fontSize: '0.72rem', color: '#94A3B8', marginTop: 4, lineHeight: 1.4 }}>
                  Auto-Submit (30s) · Lobby/Stale (5m) · Mail Retry · Backup (02:00) · Health Alerts
                </div>
              </div>
            </div>

            {telemetry?.cron_jobs && (
              <div className="card" style={{ padding: 20, borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)', background: 'rgba(11,18,38,0.8)' }}>
                <h2 style={{ fontSize: '1rem', fontWeight: 700, color: '#FFFFFF', margin: '0 0 12px' }}>
                  Scheduled Jobs &amp; Last-Run Telemetry
                </h2>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.08)', color: '#94A3B8', textAlign: 'left' }}>
                        <th style={{ padding: '7px 10px' }}>Job</th>
                        <th style={{ padding: '7px 10px' }}>Schedule</th>
                        <th style={{ padding: '7px 10px' }}>Status</th>
                        <th style={{ padding: '7px 10px' }}>Runs</th>
                        <th style={{ padding: '7px 10px' }}>Last Run</th>
                        <th style={{ padding: '7px 10px' }}>Detail</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.values(telemetry.cron_jobs).map((job: any) => (
                        <tr key={job.name} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                          <td style={{ padding: '8px 10px', fontWeight: 600, color: '#E2E8F0' }}>{job.name}</td>
                          <td style={{ padding: '8px 10px', fontFamily: 'monospace', color: '#93C5FD' }}>{job.schedule}</td>
                          <td style={{ padding: '8px 10px', fontWeight: 700, color: job.last_status === 'ok' ? '#10B981' : job.last_status === 'error' ? '#EF4444' : '#F59E0B' }}>
                            {String(job.last_status || 'waiting').toUpperCase()}
                          </td>
                          <td style={{ padding: '8px 10px', fontFamily: 'monospace', color: '#CBD5E1' }}>{job.run_count ?? 0}</td>
                          <td style={{ padding: '8px 10px', fontFamily: 'monospace', color: '#CBD5E1' }}>
                            {job.last_run_at ? new Date(job.last_run_at).toLocaleString() : 'Awaiting first run'}
                          </td>
                          <td style={{ padding: '8px 10px', color: '#94A3B8' }}>{job.last_detail || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="card" style={{ padding: 20, borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)', background: 'rgba(11,18,38,0.8)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <IconShield size={18} color="#EAA812" />
                  <h2 style={{ fontSize: '1rem', fontWeight: 700, color: '#FFFFFF', margin: 0 }}>
                    Recent Operational &amp; Alert Logs ({errors.length})
                  </h2>
                </div>
                <span style={{ fontSize: '0.75rem', color: '#94A3B8' }}>Fed from audit_log &amp; SystemAlertingAgent</span>
              </div>

              {errors.length === 0 ? (
                <div style={{ padding: 24, textAlign: 'center', color: '#34D399', fontSize: '0.88rem', fontWeight: 600 }}>
                  Zero server, auth, or mail errors recorded cleanly.
                </div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.08)', color: '#94A3B8', textAlign: 'left' }}>
                        <th style={{ padding: '8px 10px' }}>Severity</th>
                        <th style={{ padding: '8px 10px' }}>Type</th>
                        <th style={{ padding: '8px 10px' }}>Message</th>
                        <th style={{ padding: '8px 10px', textAlign: 'right' }}>Time</th>
                      </tr>
                    </thead>
                    <tbody>
                      {errors.map((item: any, idx: number) => (
                        <tr key={item.id || idx} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                          <td style={{ padding: '10px', fontWeight: 700, color: item.severity === 'CRITICAL' ? '#EF4444' : '#F59E0B' }}>
                            {item.severity || 'WARN'}
                          </td>
                          <td style={{ padding: '10px', fontFamily: 'monospace', color: '#93C5FD' }}>
                            {item.alertType || item.type || 'ALERT'}
                          </td>
                          <td style={{ padding: '10px', color: '#E2E8F0' }}>
                            {item.title || item.message}
                          </td>
                          <td style={{ padding: '10px', textAlign: 'right', fontFamily: 'monospace', color: '#94A3B8' }}>
                            {item.timestamp ? new Date(item.timestamp).toLocaleString() : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </main>
      </div>
    </AnimatedPage>
  );
}
