/**
 * One-Time Idempotent Question Paper Library Backfill Script
 *
 * Saves the questions of kept exam_codes (`questions_ec`) into reusable
 * `question_papers` + `question_paper_items` rows, and links `exam_codes.paper_id`
 * by reference so papers appear in the Library and can be attached to other
 * colleges and exam codes without duplicating questions.
 *
 * DRY-RUN BY DEFAULT:
 *   node server/scripts/backfill-question-papers.js
 *
 * APPLY (after migration 20261220000000_prod_consolidated_additive.sql):
 *   CONFIRM_BACKFILL_PAPERS=APPLY node server/scripts/backfill-question-papers.js --apply
 *
 * Optional: limit to specific codes:
 *   EXAM_CODES=GR-CSK-2VZRCY,GR-CSK-E8CPLX node server/scripts/backfill-question-papers.js
 */
const APPLY = process.argv.includes('--apply');
const CONFIRMED = process.env.CONFIRM_BACKFILL_PAPERS === 'APPLY';
const ONLY_CODES = new Set(
  String(process.env.EXAM_CODES || '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
);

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

  // Check whether source_exam_code exists yet
  const colProbe = await sb.from('question_papers').select('source_exam_code').limit(0);
  const hasSourceExamCode = !colProbe.error;
  if (!hasSourceExamCode) {
    console.log('⚠️  Notice: question_papers.source_exam_code not found yet. Run migration 20261220000000 first for full source-code dedupe (falling back to paper_id/title match).');
  }

  const [{ data: codes, error: cErr }, { data: existingPapers }] = await Promise.all([
    sb.from('exam_codes').select('*').order('created_at', { ascending: false }),
    sb.from('question_papers').select(hasSourceExamCode ? 'id, title, source_exam_code' : 'id, title'),
  ]);
  if (cErr) throw new Error(`Failed reading exam_codes: ${cErr.message}`);

  const paperByCode = new Map();
  const paperByTitle = new Map();
  for (const p of existingPapers || []) {
    if (hasSourceExamCode && p.source_exam_code) {
      paperByCode.set(String(p.source_exam_code).toUpperCase(), p);
    }
    if (p.title) paperByTitle.set(String(p.title).trim().toLowerCase(), p);
  }

  const targets = (codes || []).filter((c) => {
    const code = String(c.exam_code || '').toUpperCase();
    return ONLY_CODES.size === 0 || ONLY_CODES.has(code);
  });

  let created = 0;
  let skipped = 0;
  let linkedOnly = 0;

  for (const ec of targets) {
    const code = String(ec.exam_code || '').toUpperCase();
    const title = String(ec.exam_name || `Exam Paper ${code}`).trim();
    const { data: qRows, error: qErr } = await sb
      .from('questions_ec')
      .select('*')
      .eq('exam_code', code)
      .order('id', { ascending: true });
    if (qErr) throw new Error(`Failed reading questions_ec for ${code}: ${qErr.message}`);
    const questions = qRows || [];

    if (questions.length === 0) {
      console.log(`  [SKIP] ${code} ("${title}") -> 0 questions`);
      skipped++;
      continue;
    }

    const existing = (ec.paper_id ? { id: ec.paper_id, title } : null)
      || paperByCode.get(code)
      || (!hasSourceExamCode ? paperByTitle.get(title.toLowerCase()) : null);

    if (existing) {
      if (!ec.paper_id && APPLY && CONFIRMED) {
        await sb.from('exam_codes').update({ paper_id: existing.id }).eq('exam_code', code);
        linkedOnly++;
        console.log(`  [LINK] ${code} -> linked to existing paper ${existing.id}`);
      } else {
        skipped++;
        console.log(`  [SKIP] ${code} ("${title}", ${questions.length} Qs) -> already in Library (${existing.id})`);
      }
      continue;
    }

    const totalMarks = questions.reduce((sum, q) => {
      const isEssay = String(q.question_type || '').toLowerCase() === 'essay';
      return sum + (isEssay ? 0 : Number(q.marks ?? 1));
    }, 0);
    if (!APPLY || !CONFIRMED) {
      console.log(`  [PLAN] ${code} ("${title}") -> CREATE paper (${questions.length} Qs, ${totalMarks} marks) & link exam_codes.paper_id`);
      created++;
      continue;
    }

    const paperRow = {
      title,
      description: `Backfilled from exam code ${code}`,
      college_id: ec.college_id != null ? String(ec.college_id) : null,
      department: ec.branch || null,
      total_questions: questions.length,
      total_marks: totalMarks,
      is_archived: false,
      created_by: 'backfill_script',
      ...(hasSourceExamCode ? { source_exam_code: code } : {}),
      ...(ec.section_meta ? { section_meta: ec.section_meta } : {}),
      ...(ec.duration_minutes ? { duration_minutes: ec.duration_minutes } : {}),
    };

    const { data: insertedPaper, error: pErr } = await sb
      .from('question_papers')
      .insert(paperRow)
      .select('id')
      .single();
    if (pErr) throw new Error(`Failed inserting question_papers for ${code}: ${pErr.code} ${pErr.message}`);

    const items = questions.map((q, idx) => ({
      paper_id: insertedPaper.id,
      source_question_id: q.id != null ? String(q.id) : null,
      question_order: idx + 1,
      section: q.section || 'General',
      topic: q.topic || null,
      question_type: q.question_type || 'mcq',
      question_text: q.question_text || q.question || '',
      option_a: q.option_a ?? null,
      option_b: q.option_b ?? null,
      option_c: q.option_c ?? null,
      option_d: q.option_d ?? null,
      correct_answer: q.correct_answer ?? q.correct_option ?? null,
      marks: Number(q.marks ?? 1),
      difficulty: q.difficulty || 'Medium',
      explanation: q.explanation ?? null,
      diagram_url: q.diagram_url ?? q.image_url ?? null,
      pinned_options: Array.isArray(q.pinned_options) ? q.pinned_options : [],
      word_limit_min: q.word_limit_min ?? 150,
      word_limit_max: q.word_limit_max ?? 250,
      starter_code: q.starter_code ?? null,
      test_cases: Array.isArray(q.test_cases) ? q.test_cases : [],
    }));

    const { error: iErr } = await sb.from('question_paper_items').insert(items);
    if (iErr) throw new Error(`Failed inserting question_paper_items for ${code}: ${iErr.code} ${iErr.message}`);

    await sb.from('exam_codes').update({ paper_id: insertedPaper.id }).eq('exam_code', code);
    created++;
    console.log(`  [DONE] ${code} -> created paper ${insertedPaper.id} (${items.length} items) & linked`);
  }

  console.log(`\n=== SUMMARY (${APPLY && CONFIRMED ? 'APPLIED' : 'DRY RUN'}) ===`);
  console.log(`  papers ${APPLY && CONFIRMED ? 'created' : 'planned'}: ${created} | linked only: ${linkedOnly} | skipped: ${skipped}`);
  if (!APPLY || !CONFIRMED) {
    console.log('To apply after migration + backup, run:\n  CONFIRM_BACKFILL_PAPERS=APPLY node server/scripts/backfill-question-papers.js --apply');
  }
}

main().catch((e) => {
  console.error('❌ Backfill error (idempotent — safe to re-run):', e.message || e);
  process.exit(1);
});
