/**
 * Lightweight in-memory Cron & Background Worker Telemetry
 * Tracks real last_run_at timestamps, run counts, and last status for /admin/health.
 */
export interface CronJobStatus {
  name: string;
  schedule: string;
  last_run_at: string | null;
  run_count: number;
  last_status: 'ok' | 'error' | 'waiting';
  last_detail: string;
}

const registry = new Map<string, CronJobStatus>([
  ['auto_submit_cron', { name: 'Auto-Submit Expired Exams', schedule: 'every 30s', last_run_at: null, run_count: 0, last_status: 'waiting', last_detail: 'Scheduled' }],
  ['lobby_cleanup_cron', { name: 'Waiting Lobby & Schedule Cleanup', schedule: 'every 5m', last_run_at: null, run_count: 0, last_status: 'waiting', last_detail: 'Scheduled' }],
  ['stale_session_cleanup_cron', { name: 'Stale Session Cleanup', schedule: 'every 5m', last_run_at: null, run_count: 0, last_status: 'waiting', last_detail: 'Scheduled' }],
  ['nightly_backup_cron', { name: 'Nightly System Backup (30d retention)', schedule: process.env.BACKUP_CRON_SCHEDULE || '0 2 * * *', last_run_at: null, run_count: 0, last_status: 'waiting', last_detail: 'Scheduled' }],
  ['mail_retry_worker', { name: 'Queued Mail & Retry Worker', schedule: 'continuous (non-blocking)', last_run_at: null, run_count: 0, last_status: 'waiting', last_detail: 'Idle' }],
  ['health_alert_agent', { name: 'Health & Security Alert Agent', schedule: 'continuous', last_run_at: null, run_count: 0, last_status: 'ok', last_detail: 'Listening' }],
]);

export function recordCronRun(
  key: 'auto_submit_cron' | 'lobby_cleanup_cron' | 'stale_session_cleanup_cron' | 'nightly_backup_cron' | 'mail_retry_worker' | 'health_alert_agent',
  status: 'ok' | 'error' = 'ok',
  detail = 'Completed'
): void {
  const cur = registry.get(key) || {
    name: key,
    schedule: 'custom',
    last_run_at: null,
    run_count: 0,
    last_status: 'waiting' as const,
    last_detail: '',
  };
  registry.set(key, {
    ...cur,
    last_run_at: new Date().toISOString(),
    run_count: cur.run_count + 1,
    last_status: status,
    last_detail: detail,
  });
}

export function getAllCronStatuses(): Record<string, CronJobStatus> {
  const out: Record<string, CronJobStatus> = {};
  for (const [k, v] of registry.entries()) {
    out[k] = { ...v };
  }
  return out;
}
