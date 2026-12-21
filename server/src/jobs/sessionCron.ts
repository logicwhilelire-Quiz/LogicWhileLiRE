import cron from 'node-cron';
import { supabase } from '../db/supabase';
import { autoSubmitExpiredExamCodeAttempts, autoSubmitExpiredSessions } from '../services/autoSubmitService';
import { recordCronRun } from '../utils/cronTelemetry';

export async function runScheduleAndCleanupPass(): Promise<{ openedCount: number; closedCount: number; cleanedAttempts: number }> {
  const nowIso = new Date().toISOString();
  const staleCutoffIso = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
  let openedCount = 0;
  let closedCount = 0;
  let cleanedAttempts = 0;

  try {
    // 1. Auto-open scheduled waiting lobbies whose start_time has arrived and end_time is still ahead
    //    (scoped to unlaunched, unarchived exams so manually closed post-launch exams stay closed)
    const { data: opened } = await supabase
      .from('exam_codes')
      .update({ is_active: true })
      .eq('is_active', false)
      .eq('is_launched', false)
      .or('is_archived.is.null,is_archived.eq.false')
      .lte('start_time', nowIso)
      .gt('end_time', nowIso)
      .select('exam_code');
    openedCount = Array.isArray(opened) ? opened.length : 0;

    // 2. Auto-close exams whose scheduled end_time has passed cleanly
    const { data: closed } = await supabase
      .from('exam_codes')
      .update({ is_active: false })
      .eq('is_active', true)
      .lt('end_time', nowIso)
      .select('exam_code');
    closedCount = Array.isArray(closed) ? closed.length : 0;

    // 2b. Immediately auto-submit & score any open in-progress attempts for closed exam windows
    if (closedCount > 0) {
      await autoSubmitExpiredExamCodeAttempts(nowIso);
    }

    // 3. Clean up abandoned lobby attempts older than 12 hours
    const { data: cleaned } = await supabase
      .from('exam_code_attempts')
      .update({ status: 'auto_submitted_expired', end_time: nowIso })
      .in('status', ['waiting_verification', 'in_lobby'])
      .lt('created_at', staleCutoffIso)
      .select('id');
    cleanedAttempts = Array.isArray(cleaned) ? cleaned.length : 0;
  } catch (err) {
    console.warn('[SessionCron] Schedule/cleanup pass notice:', (err as any)?.message);
    recordCronRun('lobby_cleanup_cron', 'error', (err as any)?.message || 'Cleanup error');
    recordCronRun('stale_session_cleanup_cron', 'error', (err as any)?.message || 'Cleanup error');
    return { openedCount, closedCount, cleanedAttempts };
  }

  recordCronRun('lobby_cleanup_cron', 'ok', `opened=${openedCount}, closed=${closedCount}`);
  recordCronRun('stale_session_cleanup_cron', 'ok', `cleaned=${cleanedAttempts}`);
  return { openedCount, closedCount, cleanedAttempts };
}

/**
 * Cron job:
 * 1. Every 30 seconds: auto-submit expired exam_sessions and exam_code_attempts.
 * 2. Every 5 minutes: auto open/close scheduled exam lobbies & clean stale idle lobby rows.
 */
export function startSessionCron(): void {
  cron.schedule('*/30 * * * * *', async () => {
    try {
      await autoSubmitExpiredSessions();
      recordCronRun('auto_submit_cron', 'ok', 'Checked expired sessions');
    } catch (err) {
      console.error('[SessionCron] Unhandled error:', err);
      recordCronRun('auto_submit_cron', 'error', (err as any)?.message || 'Auto-submit error');
    }
  });

  cron.schedule('*/5 * * * *', async () => {
    await runScheduleAndCleanupPass();
  });

  console.log('[SessionCron] Auto-submit (30s) & schedule/cleanup (5m) cron started');
}
