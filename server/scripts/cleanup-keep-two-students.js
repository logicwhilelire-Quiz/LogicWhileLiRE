/**
 * Safe Dry-Run-By-Default Student Cleanup Script
 * Keeps ONLY hall tickets: 24HU1A05F9 and 07R11A0584 active.
 * NEVER hard-deletes! Archives all other students ONLY when explicitly invoked with:
 *   --apply AND CONFIRM_ARCHIVE_OTHERS=true
 *
 * Usage (dry-run preview):
 *   node server/scripts/cleanup-keep-two-students.js
 *
 * Usage (apply archive after taking DB backup!):
 *   CONFIRM_ARCHIVE_OTHERS=true node server/scripts/cleanup-keep-two-students.js --apply
 */
const KEEP_HALL_TICKETS = new Set(['24HU1A05F9', '07R11A0584']);
const APPLY = process.argv.includes('--apply');
const CONFIRMED = process.env.CONFIRM_ARCHIVE_OTHERS === 'true';

async function main() {
  const { createClient } = require('@supabase/supabase-js');
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('❌ Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment.');
    process.exit(1);
  }
  const sb = createClient(url, key);

  const { data: students, error } = await sb
    .from('students')
    .select('id, name, email, hall_ticket, roll_number, is_archived, is_active');
  if (error) {
    console.error('❌ Failed to read students:', error.message);
    process.exit(1);
  }

  const keep = [];
  const toArchive = [];
  for (const s of students || []) {
    const ht = String(s.hall_ticket || s.roll_number || '').trim().toUpperCase();
    if (KEEP_HALL_TICKETS.has(ht)) {
      keep.push(s);
    } else if (!s.is_archived) {
      toArchive.push(s);
    }
  }

  console.log(`Target DB: ${url}`);
  console.log(`Total students: ${(students || []).length}`);
  console.log(`Keeping active (${keep.length}):`, keep.map((s) => `${s.hall_ticket || s.roll_number} (${s.name})`));
  console.log(`Active others to archive (${toArchive.length}):`, toArchive.slice(0, 20).map((s) => s.hall_ticket || s.roll_number));
  if (toArchive.length > 20) console.log(`... and ${toArchive.length - 20} more.`);

  if (!APPLY || !CONFIRMED) {
    console.log('\nDRY RUN ONLY — no rows were modified.');
    console.log('To archive all other students after taking a DB backup, run:');
    console.log('  CONFIRM_ARCHIVE_OTHERS=true node server/scripts/cleanup-keep-two-students.js --apply');
    return;
  }

  const ids = toArchive.map((s) => s.id);
  if (ids.length === 0) {
    console.log('Nothing to archive — only the 2 specified students are active.');
    return;
  }

  const nowIso = new Date().toISOString();
  const { error: updErr } = await sb
    .from('students')
    .update({ is_archived: true, archived_at: nowIso })
    .in('id', ids);

  if (updErr) {
    console.error('❌ Archive failed:', updErr.message);
    process.exit(1);
  }
  console.log(`✅ Safely archived ${ids.length} student record(s). Kept active: ${keep.length}. (Zero hard deletes.)`);
}

main().catch((e) => {
  console.error('❌ Cleanup script error:', e);
  process.exit(1);
});
