#!/usr/bin/env node
/**
 * LogicWhile LiRE — Attempt Counts & Section Times Backfill Script
 *
 * Recomputes correct_count, wrong_count, unanswered, and section_times for
 * existing rows in public.exam_code_attempts from stored answers & section_timers.
 *
 * Usage:
 *   node scripts/backfill-attempt-counts.js            # DRY-RUN (default; prints counts, writes nothing)
 *   node scripts/backfill-attempt-counts.js --dry-run  # Explicit DRY-RUN
 *   node scripts/backfill-attempt-counts.js --apply    # Writes recomputed values to Supabase
 *
 * IMPORTANT: Always take a backup and run the Batch 2 SQL migration BEFORE running with --apply.
 */

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const { createClient } = require('@supabase/supabase-js');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const DRY_RUN = !APPLY || args.includes('--dry-run');
const BATCH_SIZE = 250;

function normalizeLetterAnswer(raw) {
  if (raw === undefined || raw === null) return '';
  const s = String(raw).trim().toUpperCase();
  if (!s) return '';
  if (['A', 'B', 'C', 'D'].includes(s)) return s;
  if (s === '0' || s === '1' || s === '2' || s === '3') {
    return ['A', 'B', 'C', 'D'][Number(s)];
  }
  const optMatch = s.match(/^OPTION[_\s-]?([A-D])$/);
  if (optMatch) return optMatch[1];
  return s;
}

function extractPerSectionTimes(sectionTimersRaw) {
  const out = {};
  const sectionsObj = sectionTimersRaw && sectionTimersRaw.sections;
  if (!sectionsObj || typeof sectionsObj !== 'object') return out;

  for (const [secName, info] of Object.entries(sectionsObj)) {
    const total = Number(info?.total_seconds || info?.total || 0);
    const rem = Number(info?.remaining_seconds ?? info?.remaining ?? 0);
    const elapsed = Number(info?.elapsed_seconds ?? Math.max(0, total - rem));
    out[secName] = {
      elapsed_seconds: Math.max(0, Math.round(elapsed)),
      allocated_seconds: Math.max(0, Math.round(total)),
      status: String(info?.status || 'completed'),
    };
  }
  return out;
}

async function main() {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !supabaseKey) {
    console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY / SUPABASE_SECRET_KEY in server/.env');
    process.exit(1);
  }

  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  console.log('================================================================');
  console.log(`LogicWhile LiRE — Attempt Backfill [${DRY_RUN ? 'DRY-RUN (no writes)' : 'APPLY MODE'}]`);
  console.log('================================================================');

  const stats = {
    totalScanned: 0,
    alreadyPopulated: 0,
    noAnswersSkipped: 0,
    wouldUpdateCounts: 0,
    wouldUpdateSectionTimes: 0,
    scoreMismatches: 0,
    updatedRows: 0,
    errors: 0,
  };
  const scoreMismatchExamples = [];

  const questionsCache = new Map();
  let offset = 0;

  while (true) {
    const { data: attempts, error } = await supabase
      .from('exam_code_attempts')
      .select('id, exam_code, hall_ticket_no, score, answers, partial_answers, option_orders, section_timers, topic_breakdown, correct_count, wrong_count, unanswered, section_times')
      .order('id', { ascending: true })
      .range(offset, offset + BATCH_SIZE - 1);

    if (error) {
      console.error(`Failed to read exam_code_attempts at offset ${offset}:`, error.message);
      stats.errors += 1;
      break;
    }
    if (!attempts || attempts.length === 0) break;

    const missingCodes = Array.from(
      new Set(
        attempts
          .map((a) => String(a.exam_code || '').toUpperCase())
          .filter((c) => c && !questionsCache.has(c))
      )
    );

    if (missingCodes.length > 0) {
      const { data: qRows, error: qErr } = await supabase
        .from('questions_ec')
        .select('id, exam_code, question_type, correct_answer, correct_option, marks, negative_marks')
        .in('exam_code', missingCodes);

      if (qErr) {
        console.error('Failed loading questions_ec:', qErr.message);
        stats.errors += 1;
        break;
      }

      for (const c of missingCodes) questionsCache.set(c, []);
      for (const q of qRows || []) {
        const key = String(q.exam_code || '').toUpperCase();
        if (!questionsCache.has(key)) questionsCache.set(key, []);
        questionsCache.get(key).push(q);
      }
    }

    for (const a of attempts) {
      stats.totalScanned += 1;
      const code = String(a.exam_code || '').toUpperCase();
      const qs = questionsCache.get(code) || [];

      const ansObj =
        a.answers && typeof a.answers === 'object' && Object.keys(a.answers).length > 0
          ? a.answers
          : a.partial_answers && typeof a.partial_answers === 'object'
            ? a.partial_answers
            : {};

      const optOrders =
        a.option_orders && typeof a.option_orders === 'object'
          ? a.option_orders
          : a.section_timers?.__meta?.option_orders || {};

      const existingCorrect = Number(a.correct_count || 0);
      const existingWrong = Number(a.wrong_count || 0);
      const existingUnans = Number(a.unanswered || 0);
      const hasAnswers = Object.keys(ansObj).length > 0;

      const secTimesComputed = extractPerSectionTimes(a.section_timers || a.topic_breakdown?.__section_timers);
      const hasExistingSecTimes = a.section_times && typeof a.section_times === 'object' && Object.keys(a.section_times).length > 0;

      const patch = {};

      if (DRY_RUN && hasAnswers && qs.length > 0 && a.score !== undefined && a.score !== null) {
        let recomputedMarks = 0;
        for (const q of qs) {
          const qt = String(q.question_type || 'mcq').toLowerCase();
          if (qt === 'code' || qt === 'coding' || qt === 'essay') continue;
          const givenRaw = ansObj[q.id];
          if (givenRaw === undefined || givenRaw === null || String(givenRaw).trim() === '') continue;
          let givenKey = String(givenRaw).trim();
          const optOrder = optOrders?.[q.id];
          if (Array.isArray(optOrder) && givenKey.startsWith('opt_')) {
            const matched = optOrder.find((o) => String(o.option_id || '') === givenKey);
            if (matched?.origKey) givenKey = String(matched.origKey);
          }
          const normGiven = normalizeLetterAnswer(givenKey);
          const expected = normalizeLetterAnswer(q.correct_answer ?? q.correct_option ?? '');
          const qMarks = Number(q.marks ?? 1);
          const qNeg = Number(q.negative_marks ?? 0);
          if (expected && normGiven === expected) {
            recomputedMarks += qMarks;
          } else if (expected && qNeg > 0) {
            recomputedMarks -= qNeg;
          }
        }
        const storedScore = Number(a.score);
        if (!Number.isNaN(storedScore) && Math.abs(recomputedMarks - storedScore) > 0.01) {
          stats.scoreMismatches += 1;
          if (scoreMismatchExamples.length < 10) {
            scoreMismatchExamples.push({
              attempt: a.id,
              exam: code,
              hall_ticket: a.hall_ticket_no || '-',
              stored_score: storedScore,
              recomputed_marks: Number(recomputedMarks.toFixed(2)),
            });
          }
        }
      }

      if (existingCorrect === 0 && existingWrong === 0 && hasAnswers && qs.length > 0) {
        let c = 0;
        let w = 0;
        let u = 0;

        for (const q of qs) {
          const qt = String(q.question_type || 'mcq').toLowerCase();
          if (qt === 'code' || qt === 'coding' || qt === 'essay') continue;

          const givenRaw = ansObj[q.id];
          if (givenRaw === undefined || givenRaw === null || String(givenRaw).trim() === '') {
            u += 1;
            continue;
          }

          let givenKey = String(givenRaw).trim();
          const optOrder = optOrders?.[q.id];
          if (Array.isArray(optOrder) && givenKey.startsWith('opt_')) {
            const matched = optOrder.find((o) => String(o.option_id || '') === givenKey);
            if (matched?.origKey) givenKey = String(matched.origKey);
          }

          const normGiven = normalizeLetterAnswer(givenKey);
          const expected = normalizeLetterAnswer(q.correct_answer ?? q.correct_option ?? '');
          if (expected && normGiven === expected) {
            c += 1;
          } else if (expected) {
            w += 1;
          }
        }

        if (c !== existingCorrect || w !== existingWrong || u !== existingUnans) {
          patch.correct_count = c;
          patch.wrong_count = w;
          patch.unanswered = u;
          stats.wouldUpdateCounts += 1;
        }
      } else if (existingCorrect > 0 || existingWrong > 0) {
        stats.alreadyPopulated += 1;
      } else if (!hasAnswers) {
        stats.noAnswersSkipped += 1;
      }

      if (!hasExistingSecTimes && Object.keys(secTimesComputed).length > 0) {
        patch.section_times = secTimesComputed;
        stats.wouldUpdateSectionTimes += 1;
      }

      if (Object.keys(patch).length > 0) {
        if (DRY_RUN) {
          if (stats.wouldUpdateCounts + stats.wouldUpdateSectionTimes <= 10) {
            console.log(`  [DRY-RUN] attempt=${a.id} exam=${code} ht=${a.hall_ticket_no || '-'} ->`, JSON.stringify(patch));
          }
        } else {
          const { error: upErr } = await supabase
            .from('exam_code_attempts')
            .update(patch)
            .eq('id', a.id);
          if (upErr) {
            console.error(`  Failed updating attempt ${a.id}:`, upErr.message);
            stats.errors += 1;
          } else {
            stats.updatedRows += 1;
          }
        }
      }
    }

    if (attempts.length < BATCH_SIZE) break;
    offset += BATCH_SIZE;
  }

  console.log('\n--- Backfill Summary ---');
  console.log(`Mode                       : ${DRY_RUN ? 'DRY-RUN (0 writes performed)' : 'APPLIED'}`);
  console.log(`Total attempts scanned     : ${stats.totalScanned}`);
  console.log(`Already populated          : ${stats.alreadyPopulated}`);
  console.log(`No stored answers skipped  : ${stats.noAnswersSkipped}`);
  console.log(`Attempts needing count fix : ${stats.wouldUpdateCounts}`);
  console.log(`Attempts needing sec_times : ${stats.wouldUpdateSectionTimes}`);
  if (DRY_RUN) {
    console.log(`Stored score mismatches    : ${stats.scoreMismatches}`);
    if (scoreMismatchExamples.length > 0) {
      console.log('--- Score Mismatch Examples (up to 10; MCQ/objective vs stored score) ---');
      for (const ex of scoreMismatchExamples) {
        console.log(`  attempt=${ex.attempt} exam=${ex.exam} ht=${ex.hall_ticket} stored=${ex.stored_score} recomputed_mcq=${ex.recomputed_marks}`);
      }
    }
  }
  console.log(`Rows updated               : ${stats.updatedRows}`);
  console.log(`Errors                     : ${stats.errors}`);
}

main().catch((err) => {
  console.error('Fatal backfill error:', err);
  process.exit(1);
});
