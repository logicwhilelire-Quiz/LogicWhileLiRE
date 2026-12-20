/**
 * One-Time Staff 2FA (TOTP) Recovery Script
 *
 * Resets 2FA on a SINGLE staff account in case an administrator loses their
 * authenticator device and backup codes. DRY-RUN BY DEFAULT.
 *
 * Usage (dry-run check):
 *   node server/scripts/reset-staff-2fa.js --email=admin@logicwhilelire.com
 *
 * Usage (apply recovery):
 *   CONFIRM_RESET_2FA=RESET node server/scripts/reset-staff-2fa.js --email=admin@logicwhilelire.com --apply
 */
const APPLY = process.argv.includes('--apply');
const CONFIRMED = process.env.CONFIRM_RESET_2FA === 'RESET';
const emailArg = process.argv.find((a) => a.startsWith('--email='));
const targetEmail = (emailArg ? emailArg.slice('--email='.length) : process.env.RESET_STAFF_EMAIL || '').trim().toLowerCase();

async function main() {
  if (!targetEmail) {
    console.error('❌ Pass --email=<staff_email> (or RESET_STAFF_EMAIL env var).');
    process.exit(1);
  }
  const { createClient } = require('@supabase/supabase-js');
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('❌ Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY before running.');
    process.exit(1);
  }
  const sb = createClient(url, key);

  const { data: staff, error } = await sb
    .from('staff')
    .select('id, name, email, role, is_2fa_enabled, is_active')
    .eq('email', targetEmail)
    .maybeSingle();

  if (error) {
    console.error('❌ DB lookup failed:', error.message);
    process.exit(1);
  }
  if (!staff) {
    console.error(`❌ No staff account found for email: ${targetEmail}`);
    process.exit(1);
  }

  console.log(`Target staff: ${staff.name} (${staff.email}) | role=${staff.role} | is_2fa_enabled=${Boolean(staff.is_2fa_enabled)}`);
  if (!APPLY || !CONFIRMED) {
    console.log('\nDRY RUN — zero changes made.');
    console.log(`To clear 2FA for this account, run:\n  CONFIRM_RESET_2FA=RESET node server/scripts/reset-staff-2fa.js --email=${targetEmail} --apply`);
    return;
  }

  const { error: uErr } = await sb
    .from('staff')
    .update({
      is_2fa_enabled: false,
      totp_secret: null,
      two_factor_backup_codes: [],
    })
    .eq('id', staff.id);
  if (uErr) {
    console.error('❌ Failed resetting 2FA:', uErr.message);
    process.exit(1);
  }

  // Record recovery event in audit_log (non-fatal if schema differs)
  try {
    await sb.from('audit_log').insert({
      admin_id: 'cli_recovery',
      action: 'RESET_2FA_RECOVERY',
      target_table: 'staff',
      target_id: String(staff.id),
      details: { email: staff.email, role: staff.role, reason: 'one_time_cli_recovery' },
      created_at: new Date().toISOString(),
    });
  } catch {}

  console.log(`\n✅ 2FA cleared for ${staff.email}. On next login (if ENFORCE_MANDATORY_2FA=true), you will be prompted to enroll a new authenticator.`);
}

main().catch((e) => {
  console.error('❌ Recovery script error:', e.message || e);
  process.exit(1);
});
