'use strict';

/**
 * Live Supabase RLS & Privilege Enforcement Verification
 * Tests directly against REAL Supabase using:
 *  1) anon publishable key
 *  2) real signed-in `authenticated` Supabase Auth user JWT (deleted in finally)
 * Confirms neither anon nor authenticated can SELECT or INSERT/WRITE sensitive tables.
 */
require('dns').setDefaultResultOrder('ipv4first');
require('dotenv').config();
const assert = require('assert');
const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const ANON_KEY =
  process.env.SUPABASE_ANON_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  'sb_publishable_dNAfXpoQ-y4EAPF3RCh4dw_LnpRLEcw';

if (!SUPABASE_URL || !SERVICE_KEY || SUPABASE_URL.includes('mock.supabase.co')) {
  console.error('❌ Real Supabase credentials missing');
  process.exit(1);
}

const TABLES_TO_CHECK = [
  { name: 'questions', dummyInsert: { question_text: 'RLS_PROBE', correct_answer: 'A', marks: 1, difficulty: 'Medium' } },
  { name: 'questions_ec', dummyInsert: { exam_code: 'RLS-PROBE', question_text: 'RLS_PROBE', correct_answer: 'A', marks: 1, difficulty: 'Medium' } },
  { name: 'exam_code_attempts', dummyInsert: { exam_code: 'RLS-PROBE', hall_ticket_no: 'RLS001', status: 'in_progress' } },
  { name: 'session_answers', dummyInsert: { session_id: '00000000-0000-0000-0000-000000000000', question_id: '00000000-0000-0000-0000-000000000000', chosen_option: 'A' } },
  { name: 'results', dummyInsert: { exam_code: 'RLS-PROBE', hall_ticket: 'RLS001', total_score: 0 } },
  { name: 'question_papers', dummyInsert: { title: 'RLS_PROBE_PAPER' } },
  { name: 'question_paper_items', dummyInsert: { paper_id: '00000000-0000-0000-0000-000000000000', question_text: 'RLS_PROBE' } },
  { name: 'exam_codes', dummyInsert: { exam_code: 'RLS-PROBE', exam_name: 'RLS Probe', start_time: new Date().toISOString(), end_time: new Date().toISOString() } },
  { name: 'students', dummyInsert: { name: 'RLS Probe', email: 'rls_probe@test.local', college_id: '1', roll_number: 'RLS001', hall_ticket: 'RLS001' } },
  { name: 'staff', dummyInsert: { name: 'RLS Probe', email: 'rls_probe@test.local', password_hash: '$2b$10$dummyhash', role: 'faculty' } },
  { name: 'proctor_logs', dummyInsert: { exam_id: 'RLS-PROBE', event_type: 'rls_probe' } },
  { name: 'audit_log', dummyInsert: { action: 'RLS_PROBE', admin_id: 'rls' } },
  { name: 'google_drive_connections', dummyInsert: { id: 'rls_probe', provider: 'oauth2', encrypted_refresh_token: 'dummy_tok' } },
];

(async () => {
  const adminClient = createClient(SUPABASE_URL, SERVICE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const anonClient = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const testEmail = `zz_rls_probe_${Date.now()}@example.com`;
  const testPassword = `RlsProbe#${Date.now()}!`;
  let createdAuthUserId = null;

  try {
    // Provision a temporary real Supabase Auth user (`authenticated` role)
    const { data: userCreated, error: createErr } = await adminClient.auth.admin.createUser({
      email: testEmail,
      password: testPassword,
      email_confirm: true,
    });
    if (createErr || !userCreated?.user?.id) {
      throw new Error(`Failed to create temp auth user: ${createErr?.message || 'unknown'}`);
    }
    createdAuthUserId = userCreated.user.id;

    const { data: signedIn, error: signInErr } = await anonClient.auth.signInWithPassword({
      email: testEmail,
      password: testPassword,
    });
    if (signInErr || !signedIn?.session?.access_token) {
      throw new Error(`Failed to sign in temp auth user: ${signInErr?.message || 'no session'}`);
    }

    const authClient = createClient(SUPABASE_URL, ANON_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { headers: { Authorization: `Bearer ${signedIn.session.access_token}` } },
    });

    const summary = [];
    let anyExposed = false;

    for (const tbl of TABLES_TO_CHECK) {
      const anonRead = await anonClient.from(tbl.name).select('id').limit(1);
      const anonWrite = await anonClient.from(tbl.name).insert(tbl.dummyInsert);
      const authRead = await authClient.from(tbl.name).select('id').limit(1);
      const authWrite = await authClient.from(tbl.name).insert(tbl.dummyInsert);
      const svcRead = await adminClient.from(tbl.name).select('id', { count: 'exact', head: true });

      const isSchemaMismatch = (err) => String(err?.code || '').startsWith('PGRST');
      const anonReadBlocked = Boolean(anonRead.error) && !isSchemaMismatch(anonRead.error) && (!anonRead.data || anonRead.data.length === 0);
      const anonWriteBlocked = Boolean(anonWrite.error) && !isSchemaMismatch(anonWrite.error);
      const authReadBlocked = Boolean(authRead.error) && !isSchemaMismatch(authRead.error) && (!authRead.data || authRead.data.length === 0);
      const authWriteBlocked = Boolean(authWrite.error) && !isSchemaMismatch(authWrite.error);

      if (!anonReadBlocked || !anonWriteBlocked || !authReadBlocked || !authWriteBlocked) {
        anyExposed = true;
      }

      summary.push({
        table: tbl.name,
        service_role_exists: !svcRead.error,
        anon_read: anonReadBlocked ? `BLOCKED (${anonRead.error?.code || anonRead.status})` : `EXPOSED (${(anonRead.data || []).length} rows)`,
        anon_write: anonWriteBlocked ? `BLOCKED (${anonWrite.error?.code || anonWrite.status})` : 'EXPOSED',
        auth_read: authReadBlocked ? `BLOCKED (${authRead.error?.code || authRead.status})` : `EXPOSED (${(authRead.data || []).length} rows)`,
        auth_write: authWriteBlocked ? `BLOCKED (${authWrite.error?.code || authWrite.status})` : 'EXPOSED',
      });
    }

    console.table(summary);
    assert.strictEqual(anyExposed, false, 'At least one table allowed anon or authenticated read/write access!');
    console.log('\n✅ ALL 13 SENSITIVE TABLES BLOCKED BOTH ANON & AUTHENTICATED READ + WRITE ACCESS!');
  } finally {
    if (createdAuthUserId) {
      await adminClient.auth.admin.deleteUser(createdAuthUserId).catch(() => {});
    }
  }
})().catch((err) => {
  console.error('❌ Live RLS verification failed:', err);
  process.exit(1);
});
