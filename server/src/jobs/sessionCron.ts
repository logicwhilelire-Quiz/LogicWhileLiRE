import cron from 'node-cron';
import { supabase } from '../db/supabase';
import { autoSubmitExpiredSessions } from '../services/autoSubmitService';

/**
 * Cron job:
 * 1. Every 30 seconds: auto-submit expired exam_sessions and exam_code_attempts.
 * 2. Every 5 minutes: auto open/close scheduled exam lobbies & clean stale idle lobby rows.
 */
export function startSessionCron(): void {
  cron.schedule('*/30 * * * * *', async () => {
    try {
      await autoSubmitExpiredSessions();
    } catch (err) {
      console.error('[SessionCron] Unhandled error:', err);
    }
  });

  cron.schedule('*/5 * * * *', async () => {
    try {
      const nowIso = new Date().toISOString();
      const staleCutoffIso = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();

      // Auto-close exams whose scheduled end_time has passed cleanly
      await supabase
        .from('exam_codes')
        .update({ is_active: false })
        .eq('is_active', true)
        .lt('end_time', nowIso);

      // Clean up abandoned lobby attempts older than 12 hours
      await supabase
        .from('exam_code_attempts')
        .update({ status: 'auto_submitted_expired', end_time: nowIso })
        .in('status', ['waiting_verification', 'in_lobby'])
        .lt('created_at', staleCutoffIso);
    } catch (err) {
      console.warn('[SessionCron] Schedule/cleanup pass notice:', (err as any)?.message);
    }
  });

  console.log('[SessionCron] Auto-submit (30s) & schedule/cleanup (5m) cron started');
}
