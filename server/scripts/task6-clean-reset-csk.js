/**
 * Task 6 — Safe Clean Data Reset Script (DRY-RUN BY DEFAULT)
 *
 * EXACT SCOPE (Wave 5 user-approved):
 *   KEEP:
 *     - colleges (CSK, id=98)
 *     - students: Katta Srinivas (07R11A0584), Redrowthu Krishna (24HU1A05F9)
 *     - exam_codes (all existing codes unless REMOVE_EXAM_CODES env list is explicitly passed)
 *     - questions & questions_ec
 *     - question_papers & question_paper_items
 *     - staff (all accounts untouched)
 *     - platform_settings (untouched)
 *     - audit_log (preserved)
 *     - academic_years & sections (preserved)
 *
 *   DELETE:
 *     - mail_logs (all historical rows)
 *     - email_queue (all queued/historical rows)
 *     - exam_code_attempts (all old attempts)
 *     - exam_sessions (all old sessions)
 *     - proctor_logs (all old proctor logs)
 *     - student_gate_passes (tolerates missing table PGRST205; only non-kept students if present)
 *     - students NOT in {07R11A0584, 24HU1A05F9} (currently 24M65A0221 — requires user confirmation)
 *
 * SAFETY:
 *   - NEVER writes unless BOTH `--apply` AND `CONFIRM_APPLY_RESET=APPLY` are passed.
 *   - Safe execution order (child telemetry/logs/attempts/sessions first, student row last).
 *   - Tolerates missing tables (PGRST205) cleanly so a missing optional table never aborts mid-run.
 *   - Idempotent: safe to re-run multiple times.
 *   - Uses `.not('id', 'is', null)` so it works for both UUID and integer PKs.
 *   - Always writes a timestamped sanitized JSON backup BEFORE any write.
 *
 * Usage (dry-run preview):
 *   node server/scripts/task6-clean-reset-csk.js
 *
 * Usage (apply after backup + migration + explicit approval):
 *   CONFIRM_APPLY_RESET=APPLY node server/scripts/task6-clean-reset-csk.js --apply
 */
const fs = require('fs');
const path = require('path');

const KEEP_HTS = new Set(['07R11A0584', '24HU1A05F9']);
const APPLY = process.argv.includes('--apply');
const CONFIRMED = process.env.CONFIRM_APPLY_RESET === 'APPLY';
const CLEAR_STALE_ROSTER = String(process.env.CLEAR_STALE_ROSTER || '').toLowerCase() === 'true';
const OPTIONAL_REMOVE_CODES = new Set(
  String(process.env.REMOVE_EXAM_CODES || '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
);

function isMissingTableErr(err) {
  if (!err) return false;
  return err.code === 'PGRST205' || err.code === '42P01' || /could not find the table/i.test(String(err.message || ''));
}

async function safeCount(sb, table) {
  const { count, error } = await sb.from(table).select('*', { count: 'exact', head: true });
  if (isMissingTableErr(error)) return { exists: false, count: 0, error: null };
  if (error) return { exists: true, count: null, error: `${error.code}: ${error.message}` };
  if (count === null) {
    // PostgREST HEAD requests can omit PGRST205 body; verify table existence with GET limit 0
    const probe = await sb.from(table).select('*').limit(0);
    if (isMissingTableErr(probe.error)) return { exists: false, count: 0, error: null };
    if (probe.error) return { exists: true, count: null, error: `${probe.error.code}: ${probe.error.message}` };
    return { exists: true, count: 0, error: null };
  }
  return { exists: true, count, error: null };
}

async function safeDeleteAll(sb, table) {
  const pre = await safeCount(sb, table);
  if (!pre.exists) {
    console.log(`  [SKIP] ${table} (table not present in schema cache)`);
    return { deleted: 0, skipped: true };
  }
  if (pre.error) {
    throw new Error(`Failed reading ${table}: ${pre.error}`);
  }
  if (pre.count === 0) {
    console.log(`  [OK]   ${table} (already 0 rows)`);
    return { deleted: 0, skipped: false };
  }
  const { error } = await sb.from(table).delete().not('id', 'is', null);
  if (error) {
    throw new Error(`Failed deleting ${table}: ${error.code} ${error.message}`);
  }
  console.log(`  [DEL]  ${table}: cleared ${pre.count} rows`);
  return { deleted: pre.count, skipped: false };
}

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

  const [
    collegesRes, studentsRes, examsRes, rosterRes,
    cQuestions, cQuestionsEc, cPapers, cPaperItems,
    cAttempts, cSessions, cProctor, cGatePass,
    cMailLogs, cEmailQueue, cAudit, cStaff, cSettings, cYears,
  ] = await Promise.all([
    sb.from('colleges').select('*'),
    sb.from('students').select('*'),
    sb.from('exam_codes').select('*'),
    sb.from('student_roster').select('id, roll_number, name, college_id'),
    safeCount(sb, 'questions'),
    safeCount(sb, 'questions_ec'),
    safeCount(sb, 'question_papers'),
    safeCount(sb, 'question_paper_items'),
    safeCount(sb, 'exam_code_attempts'),
    safeCount(sb, 'exam_sessions'),
    safeCount(sb, 'proctor_logs'),
    safeCount(sb, 'student_gate_passes'),
    safeCount(sb, 'mail_logs'),
    safeCount(sb, 'email_queue'),
    safeCount(sb, 'audit_log'),
    safeCount(sb, 'staff'),
    safeCount(sb, 'platform_settings'),
    safeCount(sb, 'academic_years'),
  ]);

  const colleges = collegesRes.data || [];
  const students = studentsRes.data || [];
  const examCodes = examsRes.data || [];
  const rosterRows = rosterRes.data || [];
  const staleRosterRows = rosterRows.filter((r) => !KEEP_HTS.has(String(r.roll_number || '').trim().toUpperCase()));
  const keepStudents = students.filter((s) => KEEP_HTS.has(String(s.hall_ticket || s.roll_number || '').trim().toUpperCase()));
  const removeStudents = students.filter((s) => !KEEP_HTS.has(String(s.hall_ticket || s.roll_number || '').trim().toUpperCase()));
  const cskCollege = colleges.find((c) => String(c.college_code || '').toUpperCase() === 'CSK');
  const removeExamCodes = examCodes.filter((e) => OPTIONAL_REMOVE_CODES.has(String(e.exam_code || '').toUpperCase()));

  console.log('=== PER-TABLE RESET PLAN ===');
  console.log(`  colleges              : ${colleges.length} -> KEEP ALL (CSK id=${cskCollege?.id ?? 'MISSING'})`);
  console.log(`  students              : ${students.length} -> KEEP ${keepStudents.length} | DELETE ${removeStudents.length} (${removeStudents.map((s) => s.hall_ticket || s.roll_number).join(', ') || 'none'})`);
  console.log(`  student_roster        : ${rosterRows.length} -> ${CLEAR_STALE_ROSTER ? `DELETE ${staleRosterRows.length} stale` : 'KEEP (pass CLEAR_STALE_ROSTER=true to delete stale)'} (${staleRosterRows.map((r) => r.roll_number).join(', ') || 'none'})`);
  console.log(`  exam_codes            : ${examCodes.length} -> KEEP ${examCodes.length - removeExamCodes.length} (reset to clean idle state) | DELETE ${removeExamCodes.length} + all children (questions_ec, attempts, sessions, proctor_logs)${removeExamCodes.length ? ` (${removeExamCodes.map((e) => e.exam_code).join(', ')})` : ''}`);
  console.log(`  questions             : ${cQuestions.count ?? '?'} -> KEEP ALL`);
  console.log(`  questions_ec          : ${cQuestionsEc.count ?? '?'} -> KEEP ALL${removeExamCodes.length ? ' (except removed exam_codes)' : ''}`);
  console.log(`  question_papers       : ${cPapers.count ?? '?'} -> KEEP ALL`);
  console.log(`  question_paper_items  : ${cPaperItems.count ?? '?'} -> KEEP ALL`);
  console.log(`  exam_code_attempts    : ${cAttempts.count ?? '?'} -> DELETE ALL`);
  console.log(`  exam_sessions         : ${cSessions.count ?? '?'} -> DELETE ALL`);
  console.log(`  proctor_logs          : ${cProctor.count ?? '?'} -> DELETE ALL`);
  console.log(`  student_gate_passes   : ${cGatePass.exists ? cGatePass.count : 'TABLE MISSING'} -> ${cGatePass.exists ? 'DELETE non-kept' : 'SKIP (safe)'}`);
  console.log(`  mail_logs             : ${cMailLogs.count ?? '?'} -> DELETE ALL`);
  console.log(`  email_queue           : ${cEmailQueue.count ?? '?'} -> DELETE ALL`);
  console.log(`  audit_log             : ${cAudit.count ?? '?'} -> KEEP ALL`);
  console.log(`  staff                 : ${cStaff.count ?? '?'} -> KEEP ALL (NEVER modified)`);
  console.log(`  platform_settings     : ${cSettings.count ?? '?'} -> KEEP ALL (NEVER modified)`);
  console.log(`  academic_years        : ${cYears.count ?? '?'} -> KEEP ALL`);

  // Write pre-change sanitized JSON backup always (supports custom OneDrive BACKUP_OUT_DIR)
  const backupDir = process.env.BACKUP_OUT_DIR
    ? path.resolve(process.env.BACKUP_OUT_DIR)
    : path.resolve(__dirname, '../backups/task6_pre_reset');
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFile = path.join(backupDir, `pre_reset_backup_${stamp}.json`);
  const [{ data: attemptsSnap }, { data: mailLogsSnap }, { data: proctorSnap }] = await Promise.all([
    sb.from('exam_code_attempts').select('*').limit(5000),
    sb.from('mail_logs').select('id, to_email, template, subject, status, created_at').limit(5000),
    sb.from('proctor_logs').select('*').limit(5000),
  ]);
  fs.writeFileSync(backupFile, JSON.stringify({
    captured_at: new Date().toISOString(),
    target_url: url,
    colleges,
    students: students.map(({ password_hash, password, verification_otp, ...rest }) => rest),
    exam_codes: examCodes,
    exam_code_attempts: attemptsSnap || [],
    proctor_logs: proctorSnap || [],
    mail_logs_summary: mailLogsSnap || [],
  }, null, 2));
  console.log(`\n✅ Pre-reset sanitized backup saved: ${backupFile}`);

  if (!APPLY || !CONFIRMED) {
    console.log('\nDRY RUN COMPLETE — zero rows modified.');
    console.log('Wait for explicit user "APPLY" confirmation before running:');
    console.log('  CONFIRM_APPLY_RESET=APPLY node server/scripts/task6-clean-reset-csk.js --apply');
    return;
  }

  if (!cskCollege) {
    console.error('❌ College CSK not found. Aborting safely with zero writes.');
    process.exit(1);
  }

  // Note: Supabase REST API does not expose multi-statement SQL transactions,
  // so we delete strictly in dependency-safe order (children/logs first, parent rows last).
  // Every step is idempotent so re-running after any transient error finishes cleanly.
  console.log('\n=== EXECUTING SAFE RESET ORDER ===');
  await safeDeleteAll(sb, 'email_queue');
  await safeDeleteAll(sb, 'mail_logs');
  await safeDeleteAll(sb, 'proctor_logs');
  await safeDeleteAll(sb, 'exam_sessions');
  await safeDeleteAll(sb, 'exam_code_attempts');

  const removeHts = removeStudents.map((s) => String(s.hall_ticket || s.roll_number || '').trim()).filter(Boolean);
  if (cGatePass.exists && removeHts.length > 0) {
    const { error } = await sb.from('student_gate_passes').delete().in('hall_ticket', removeHts);
    if (error && !isMissingTableErr(error)) throw new Error(`Failed deleting student_gate_passes: ${error.message}`);
    console.log(`  [DEL]  student_gate_passes: cleared non-kept (${removeHts.join(', ')})`);
  } else {
    console.log(`  [SKIP] student_gate_passes (${cGatePass.exists ? 'no non-kept rows' : 'table not present'})`);
  }

  if (removeExamCodes.length > 0) {
    const codes = removeExamCodes.map((e) => e.exam_code);
    // Clean up all child tables for removed codes explicitly (zero orphans; idempotent)
    await sb.from('exam_code_attempts').delete().in('exam_code', codes);
    await sb.from('exam_sessions').delete().in('exam_code', codes);
    await sb.from('proctor_logs').delete().in('exam_code', codes);
    if (cGatePass.exists) {
      await sb.from('student_gate_passes').delete().in('exam_code', codes);
    }
    const { error: qErr } = await sb.from('questions_ec').delete().in('exam_code', codes);
    if (qErr) throw new Error(`Failed deleting questions_ec for removed codes: ${qErr.message}`);
    const { error: eErr } = await sb.from('exam_codes').delete().in('exam_code', codes);
    if (eErr) throw new Error(`Failed deleting exam_codes: ${eErr.message}`);
    console.log(`  [DEL]  exam_codes + all children (questions_ec, attempts, sessions, proctor_logs): ${codes.join(', ')}`);
  }

  // Ensure all KEPT exam_codes are in a clean idle state (no stale launched/active lobby clock)
  const keptCodes = examCodes
    .filter((e) => !OPTIONAL_REMOVE_CODES.has(String(e.exam_code || '').toUpperCase()))
    .map((e) => e.exam_code);
  if (keptCodes.length > 0) {
    const { error: resetErr } = await sb
      .from('exam_codes')
      .update({
        is_launched: false,
        is_active: false,
        started_at: null,
        server_start_time: null,
        server_end_time: null,
      })
      .in('exam_code', keptCodes);
    if (resetErr) throw new Error(`Failed resetting kept exam_codes to idle state: ${resetErr.message}`);
    console.log(`  [CLEAN] kept exam_codes reset to idle (is_launched=false, is_active=false): ${keptCodes.join(', ')}`);
  }

  if (removeStudents.length > 0) {
    const { error: sErr } = await sb.from('students').delete().in('id', removeStudents.map((s) => s.id));
    if (sErr) throw new Error(`Failed deleting non-kept students: ${sErr.code} ${sErr.message}`);
    console.log(`  [DEL]  students: removed ${removeStudents.length} (${removeHts.join(', ')})`);
  } else {
    console.log('  [OK]   students: already clean (only kept students present)');
  }

  if (CLEAR_STALE_ROSTER && staleRosterRows.length > 0) {
    const { error: rErr } = await sb.from('student_roster').delete().in('id', staleRosterRows.map((r) => r.id));
    if (rErr) throw new Error(`Failed deleting stale student_roster rows: ${rErr.code} ${rErr.message}`);
    console.log(`  [DEL]  student_roster: removed ${staleRosterRows.length} stale (${staleRosterRows.map((r) => r.roll_number).join(', ')})`);
  }

  // Ensure both kept students point to CSK college_id (college_code column does not exist on students)
  for (const ks of keepStudents) {
    const { error: uErr } = await sb.from('students').update({ college_id: cskCollege.id }).eq('id', ks.id);
    if (uErr) throw new Error(`Failed verifying CSK assignment for ${ks.hall_ticket}: ${uErr.message}`);
  }

  // Post-reset verification
  const [fStudents, fAttempts, fSessions, fProctor, fMail, fQueue, fStaff, fAudit] = await Promise.all([
    safeCount(sb, 'students'),
    safeCount(sb, 'exam_code_attempts'),
    safeCount(sb, 'exam_sessions'),
    safeCount(sb, 'proctor_logs'),
    safeCount(sb, 'mail_logs'),
    safeCount(sb, 'email_queue'),
    safeCount(sb, 'staff'),
    safeCount(sb, 'audit_log'),
  ]);
  const { count: staleLaunched } = await sb
    .from('exam_codes')
    .select('id', { count: 'exact', head: true })
    .or('is_launched.eq.true,is_active.eq.true');
  console.log('\n=== POST-RESET VERIFICATION ===');
  console.log(`  students           : ${fStudents.count} (expected 2)`);
  console.log(`  exam_codes stale   : ${staleLaunched ?? 0} launched/active (expected 0)`);
  console.log(`  exam_code_attempts : ${fAttempts.count} (expected 0)`);
  console.log(`  exam_sessions      : ${fSessions.count} (expected 0)`);
  console.log(`  proctor_logs       : ${fProctor.count} (expected 0)`);
  console.log(`  mail_logs          : ${fMail.count} (expected 0)`);
  console.log(`  email_queue        : ${fQueue.count} (expected 0)`);
  console.log(`  staff              : ${fStaff.count} (unchanged)`);
  console.log(`  audit_log          : ${fAudit.count} (preserved)`);
  console.log(`  backup             : ${backupFile}`);
  console.log('\n✅ RESET COMPLETE!');
}

main().catch((e) => {
  console.error('❌ Reset error (script is idempotent — safe to inspect & re-run):', e.message || e);
  process.exit(1);
});
