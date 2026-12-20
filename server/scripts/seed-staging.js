'use strict';

/**
 * Staging-Only Seed Script (`server/scripts/seed-staging.js`)
 *
 * SAFETY GUARD:
 *   - Requires ALLOW_STAGING_SEED=true
 *   - Uses STAGING_SUPABASE_URL and STAGING_SUPABASE_SERVICE_ROLE_KEY ONLY
 *   - Refuses production Supabase / API hosts
 *
 * Usage (PowerShell):
 *   $env:ALLOW_STAGING_SEED="true"
 *   $env:STAGING_SUPABASE_URL="https://<your-staging-ref>.supabase.co"
 *   $env:STAGING_SUPABASE_SERVICE_ROLE_KEY="<your-staging-service-role-key>"
 *   node server/scripts/seed-staging.js
 */
const { createClient } = require('@supabase/supabase-js');

const ALLOW = String(process.env.ALLOW_STAGING_SEED || '').toLowerCase() === 'true';
const URL_VAL = String(process.env.STAGING_SUPABASE_URL || '').trim();
const KEY_VAL = String(process.env.STAGING_SUPABASE_SERVICE_ROLE_KEY || '').trim();

const FORBIDDEN_HOSTS = [
  'xhutjekdbyccscselzdy.supabase.co',
  'logicwhilelire-api.onrender.com',
  'logicwhilelire.com',
];

if (!ALLOW || !URL_VAL || !KEY_VAL) {
  console.error(
    '❌ Refusing to run: set ALLOW_STAGING_SEED=true, STAGING_SUPABASE_URL, and STAGING_SUPABASE_SERVICE_ROLE_KEY.'
  );
  process.exit(1);
}

for (const bad of FORBIDDEN_HOSTS) {
  if (URL_VAL.toLowerCase().includes(bad)) {
    console.error(`❌ SAFETY ABORT: Refusing to seed forbidden production host (${bad}).`);
    process.exit(1);
  }
}

const supabase = createClient(URL_VAL, KEY_VAL, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function main() {
  console.log(`Seeding staging database: ${URL_VAL}`);

  // 1. Seed Staging College
  const { data: college, error: colErr } = await supabase
    .from('colleges')
    .upsert(
      {
        college_code: 'STAGE-COL',
        college_name: 'LogicWhile Staging Test Campus',
        city: 'Hyderabad',
        state: 'Telangana',
        is_active: true,
      },
      { onConflict: 'college_code' }
    )
    .select('id, college_code, college_name')
    .maybeSingle();

  if (colErr) {
    console.warn('Notice seeding college:', colErr.message);
  }
  const collegeId = college?.id || null;

  // 2. Seed 10 Staging Test Students (example.edu — zero real email spam)
  const students = Array.from({ length: 10 }, (_, idx) => {
    const num = String(idx + 1).padStart(2, '0');
    const ht = `24STG05${num}`;
    return {
      roll_number: ht,
      hall_ticket: ht,
      name: `Staging Student ${num}`,
      first_name: 'Staging',
      last_name: `Student ${num}`,
      email: `staging.student.${num}@example.edu`,
      college_id: collegeId,
      college_name: 'LogicWhile Staging Test Campus',
      branch_code: idx < 5 ? 'CSE' : 'ECE',
      branch: idx < 5 ? 'CSE' : 'ECE',
      section: idx % 2 === 0 ? 'A' : 'B',
      batch: 'Batch 2028',
      year_of_passing: 2028,
      passout_year: 2028,
      is_verified: true,
      is_blocked: false,
      is_archived: false,
    };
  });

  const { error: stuErr } = await supabase
    .from('students')
    .upsert(students, { onConflict: 'roll_number' });
  if (stuErr) {
    console.warn('Notice seeding students:', stuErr.message);
  } else {
    console.log('✅ Seeded 10 staging test students (24STG0501–24STG0510).');
  }

  // 3. Seed STAGE-1000 Exam with BOTH shuffle toggles ON
  const EXAM_CODE = 'STAGE-1000';
  const { error: exErr } = await supabase
    .from('exam_codes')
    .upsert(
      {
        exam_code: EXAM_CODE,
        exam_name: 'Staging Load & Shuffle Verification Exam',
        subject: 'Aptitude & CS Fundamentals',
        college_id: collegeId,
        branch: 'CSE',
        passout_year: 2028,
        duration_minutes: 60,
        total_marks: 6,
        passing_percentage: 40,
        total_questions: 6,
        shuffle_questions: true,
        shuffle_options: true,
        allow_reentry: true,
        is_leaderboard_public: false,
        proctoring_enabled: true,
        max_violations: 5,
        is_active: true,
        is_launched: true,
        started_at: new Date().toISOString(),
        start_time: new Date(Date.now() - 60_000).toISOString(),
        end_time: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      },
      { onConflict: 'exam_code' }
    );
  if (exErr) {
    throw new Error(`Failed to seed exam ${EXAM_CODE}: ${exErr.message}`);
  }

  // 4. Replace STAGE-1000 questions (idempotent re-runs)
  await supabase.from('questions_ec').delete().eq('exam_code', EXAM_CODE);
  const questions = [
    { section: 'Section A', topic: 'Quantitative', question: 'What is 15% of 200?', option_a: '20', option_b: '30', option_c: '35', option_d: '40', correct_answer: 'B', marks: 1 },
    { section: 'Section A', topic: 'Quantitative', question: 'If 3x + 5 = 20, what is x?', option_a: '3', option_b: '4', option_c: '5', option_d: '6', correct_answer: 'C', marks: 1 },
    { section: 'Section A', topic: 'Reasoning', question: 'Which comes next: 2, 6, 12, 20, ?', option_a: '28', option_b: '30', option_c: '32', option_d: '36', correct_answer: 'B', marks: 1 },
    { section: 'Section B', topic: 'CS Core', question: 'Which data structure uses FIFO order?', option_a: 'Stack', option_b: 'Queue', option_c: 'Heap', option_d: 'Tree', correct_answer: 'B', marks: 1 },
    { section: 'Section B', topic: 'CS Core', question: 'Which HTTP status code means Unauthorized?', option_a: '200', option_b: '401', option_c: '403', option_d: '404', correct_answer: 'B', marks: 1 },
    { section: 'Section B', topic: 'CS Core', question: 'Which complexity is best for binary search?', option_a: 'O(n)', option_b: 'O(log n)', option_c: 'O(n^2)', option_d: 'O(n log n)', correct_answer: 'B', marks: 1 },
  ].map((q, idx) => ({
    exam_code: EXAM_CODE,
    question: q.question,
    question_text: q.question,
    option_a: q.option_a,
    option_b: q.option_b,
    option_c: q.option_c,
    option_d: q.option_d,
    correct_answer: q.correct_answer,
    marks: q.marks,
    section: q.section,
    topic: q.topic,
    difficulty: 'Medium',
    question_type: 'mcq',
    display_order: idx + 1,
  }));

  const { error: qErr } = await supabase.from('questions_ec').insert(questions);
  if (qErr) {
    throw new Error(`Failed to seed questions for ${EXAM_CODE}: ${qErr.message}`);
  }

  console.log(`✅ Seeded ${EXAM_CODE} with ${questions.length} questions (Section A + Section B, both shuffle toggles ON).`);
  console.log('Done! Remember to create your staging admin account via Render env vars (ADMIN_USERNAME + ADMIN_PASSWORD_HASH).');
}

main().catch((err) => {
  console.error('❌ Staging seed failed:', err.message || err);
  process.exit(1);
});
