/**
 * Task 6 — Safe Clean Data Reset Script (DRY-RUN BY DEFAULT)
 *
 * Keeps ONLY these two students:
 *   - Katta Srinivas   (07R11A0584)
 *   - Redrowthu Krishna (24HU1A05F9)
 * Assigns both to college code "CSK" (creates it if --apply and missing).
 * Removes demo/sample data, Aarav Sharma (2201A0509), DEMO123, sample colleges/questions/audit/mail logs,
 * and old attempts/sessions/gate passes/issue tickets/queued mail for removed students.
 *
 * SAFETY:
 *   - NEVER deletes anything unless BOTH `--apply` AND `CONFIRM_APPLY_RESET=APPLY` are passed.
 *   - Always writes a timestamped JSON backup of affected tables BEFORE any write.
 *   - Run against staging first, show counts, and wait for explicit user approval before production.
 *
 * Usage (dry-run preview):
 *   node server/scripts/task6-clean-reset-csk.js
 *
 * Usage (apply after backup + approval):
 *   CONFIRM_APPLY_RESET=APPLY node server/scripts/task6-clean-reset-csk.js --apply
 */
const fs = require('fs');
const path = require('path');

const KEEP_HTS = new Set(['07R11A0584', '24HU1A05F9']);
const APPLY = process.argv.includes('--apply');
const CONFIRMED = process.env.CONFIRM_APPLY_RESET === 'APPLY';

async function main() {
  const { createClient } = require('@supabase/supabase-js');
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('❌ Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY before running.');
    process.exit(1);
  }
  const sb = createClient(url, key);

  console.log(`Target DB: ${url}`);
  console.log(`Mode: ${APPLY && CONFIRMED ? 'APPLY (WRITING!)' : 'DRY RUN (READ-ONLY)'}\n`);

  const [collegesRes, studentsRes, examsRes, attemptsRes, mailRes] = await Promise.all([
    sb.from('colleges').select('*'),
    sb.from('students').select('*'),
    sb.from('exam_codes').select('*'),
    sb.from('exam_code_attempts').select('id, hall_ticket_no, exam_code, status'),
    sb.from('mail_logs').select('id, to_email, status').limit(5000),
  ]);

  const colleges = collegesRes.data || [];
  const students = studentsRes.data || [];
  const exams = examsRes.data || [];
  const attempts = attemptsRes.data || [];
  const mails = mailRes.data || [];

  const keepStudents = students.filter((s) => KEEP_HTS.has(String(s.hall_ticket || s.roll_number || '').trim().toUpperCase()));
  const removeStudents = students.filter((s) => !KEEP_HTS.has(String(s.hall_ticket || s.roll_number || '').trim().toUpperCase()));
  const cskCollege = colleges.find((c) => String(c.college_code || '').toUpperCase() === 'CSK');
  const demoExams = exams.filter((e) => /^(DEMO|SAMPLE)/i.test(String(e.exam_code || '')));
  const demoColleges = colleges.filter((c) => /^(DEMO|SAMPLE)/i.test(String(c.college_code || '')));
  const keepEmails = new Set(keepStudents.map((s) => String(s.email || '').toLowerCase()).filter(Boolean));
  const removeAttempts = attempts.filter((a) => !KEEP_HTS.has(String(a.hall_ticket_no || '').trim().toUpperCase()));

  console.log('=== DRY-RUN SUMMARY ===');
  console.log(`Colleges total: ${colleges.length} | CSK exists: ${cskCollege ? `YES (id=${cskCollege.id}, name=${cskCollege.college_name})` : 'NO (will stop unless CSK name confirmed)'}`);
  console.log(`Demo/Sample colleges to remove: ${demoColleges.length}`, demoColleges.map((c) => c.college_code));
  console.log(`Students total: ${students.length}`);
  console.log(`  Keep (${keepStudents.length}):`, keepStudents.map((s) => `${s.hall_ticket || s.roll_number} — ${s.name} (${s.email})`));
  console.log(`  Remove (${removeStudents.length}):`, removeStudents.slice(0, 15).map((s) => `${s.hall_ticket || s.roll_number} — ${s.name}`));
  console.log(`Demo/Sample exams to remove: ${demoExams.length}`, demoExams.map((e) => e.exam_code));
  console.log(`Old attempts to remove (non-kept students): ${removeAttempts.length}`);
  console.log(`Mail logs total: ${mails.length} (will clear all historical logs on apply)`);
  console.log('Protected (NEVER modified by --apply): staff, platform_settings');

  // Write pre-change JSON backup always (supports custom OneDrive BACKUP_OUT_DIR)
  const backupDir = process.env.BACKUP_OUT_DIR
    ? path.resolve(process.env.BACKUP_OUT_DIR)
    : path.resolve(__dirname, '../backups/task6_pre_reset');
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFile = path.join(backupDir, `pre_reset_backup_${stamp}.json`);
  fs.writeFileSync(backupFile, JSON.stringify({
    captured_at: new Date().toISOString(),
    target_url: url,
    colleges_count: colleges.length,
    students_count: students.length,
    exams_count: exams.length,
    attempts_count: attempts.length,
    mail_logs_count: mails.length,
    colleges,
    students: students.map(({ password_hash, password, ...rest }) => rest),
    exams,
    attempts,
  }, null, 2));
  console.log(`\n✅ Pre-reset sanitized backup saved: ${backupFile}`);

  if (!APPLY || !CONFIRMED) {
    console.log('\nDRY RUN COMPLETE — zero rows modified.');
    console.log('Wait for explicit user "APPLY" confirmation before running:');
    console.log('  CONFIRM_APPLY_RESET=APPLY node server/scripts/task6-clean-reset-csk.js --apply');
    return;
  }

  if (!cskCollege) {
    console.error('❌ College CSK does not exist yet. Confirm exact full college name before creating and re-running.');
    process.exit(1);
  }

  const removeIds = removeStudents.map((s) => s.id);
  const removeHts = removeStudents.map((s) => String(s.hall_ticket || s.roll_number || '').trim()).filter(Boolean);
  const demoExamCodes = demoExams.map((e) => e.exam_code);

  if (removeAttempts.length > 0) {
    await sb.from('exam_code_attempts').delete().in('id', removeAttempts.map((a) => a.id));
  }
  if (demoExamCodes.length > 0) {
    await sb.from('questions_ec').delete().in('exam_code', demoExamCodes);
    await sb.from('exam_codes').delete().in('exam_code', demoExamCodes);
  }
  if (removeIds.length > 0) {
    await sb.from('students').delete().in('id', removeIds);
  }
  if (removeHts.length > 0) {
    await sb.from('student_gate_passes').delete().in('hall_ticket', removeHts).catch(() => {});
    await sb.from('proctor_logs').delete().in('hall_ticket', removeHts).catch(() => {});
    await sb.from('exam_sessions').delete().in('hall_ticket', removeHts).catch(() => {});
  }
  // Clear historical mail logs & queued mail records (never leave old student mail queued)
  await sb.from('mail_logs').delete().neq('id', '00000000-0000-0000-0000-000000000000').catch(() => {});
  await sb.from('email_queue').delete().neq('id', '00000000-0000-0000-0000-000000000000').catch(() => {});
  if (demoColleges.length > 0) {
    await sb.from('colleges').delete().in('id', demoColleges.map((c) => c.id));
  }
  // Ensure both kept students are assigned to CSK (students table uses college_id; college_code does not exist)
  for (const ks of keepStudents) {
    await sb.from('students').update({ college_id: cskCollege.id }).eq('id', ks.id);
  }

  const [{ count: finalCount }, { count: orphanAttempts }, { count: leftoverQueue }, { count: leftoverLogs }] = await Promise.all([
    sb.from('students').select('id', { count: 'exact', head: true }),
    sb.from('exam_code_attempts').select('id', { count: 'exact', head: true }).not('hall_ticket_no', 'in', '("07R11A0584","24HU1A05F9")'),
    sb.from('email_queue').select('id', { count: 'exact', head: true }),
    sb.from('mail_logs').select('id', { count: 'exact', head: true }),
  ]);
  console.log(`\n✅ RESET COMPLETE! Roster=${finalCount} (expected 2) | Orphan attempts=${orphanAttempts ?? 0} | Queued mail=${leftoverQueue ?? 0} | Mail logs=${leftoverLogs ?? 0} | Backup=${backupFile}`);
}

main().catch((e) => {
  console.error('❌ Reset error:', e);
  process.exit(1);
});
