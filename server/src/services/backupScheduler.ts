import cron from 'node-cron';
import { executeGoogleDriveBackup } from './driveBackupService';
import { sendAdminAlert } from './mailService';
import { systemAlertAgent } from './systemAlertService';
import { recordCronRun } from '../utils/cronTelemetry';

let scheduledTask: any = null;

/**
 * Initializes the nightly scheduled backup job.
 * Default runs every night at 02:00 AM server time (configurable via BACKUP_CRON_SCHEDULE).
 */
export function startBackupScheduler(): void {
  if (scheduledTask) {
    return; // Already started
  }

  const cronExpression = process.env.BACKUP_CRON_SCHEDULE || '0 2 * * *';

  if (!cron.validate(cronExpression)) {
    console.error(`[BackupScheduler] Invalid cron expression: "${cronExpression}". Falling back to "0 2 * * *".`);
  }

  const validExpr = cron.validate(cronExpression) ? cronExpression : '0 2 * * *';

  scheduledTask = cron.schedule(validExpr, async () => {
    console.log(`[BackupScheduler] ⏰ Nightly backup job triggered automatically (${validExpr})...`);
    try {
      const result = await executeGoogleDriveBackup({ trigger: 'scheduled' });
      recordCronRun('nightly_backup_cron', 'ok', `backup=${result.id}, drive=${result.drive_status}`);
      console.log(`[BackupScheduler] ✅ Nightly backup completed: ID=${result.id}, Files=${result.file_count}, DriveStatus=${result.drive_status}`);
      sendAdminAlert({
        alertType: 'daily_backup_completed',
        title: 'Nightly Database Backup Completed',
        message: 'The automated daily disaster recovery backup was executed successfully.',
        details: {
          backupId: result.id,
          trigger: 'scheduled',
          fileCount: result.file_count,
          googleDriveStatus: result.drive_status,
        },
      }).catch((e) => console.warn('[BackupScheduler] Failed to dispatch admin_alert email:', e));
    } catch (err: any) {
      console.error('[BackupScheduler] ❌ Nightly backup failed:', err?.message || err);
      recordCronRun('nightly_backup_cron', 'error', err?.message || 'Backup failed');
      systemAlertAgent.recordFailedBackup({ backupType: 'scheduled_google_drive', error: err }).catch(() => {});
    }
  });

  console.log(`[BackupScheduler] 🚀 Nightly backup cron initialized with schedule: "${validExpr}"`);
}

export function stopBackupScheduler(): void {
  if (scheduledTask) {
    scheduledTask.stop();
    scheduledTask = null;
  }
}
