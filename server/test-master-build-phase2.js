'use strict';

const assert = require('assert');
const {
  shuffleQuestionsWithinSections,
  shuffleOptionsWithPinning,
  syncServerSectionTimers,
  buildStableOptionId,
} = require('./dist/utils/sectionShuffleAndTimers');
const { resolveMasterLetterForStudentAnswer } = require('./dist/controllers/examCodeController');

console.log('================================================================');
console.log('⏱️ PHASE 2 TEST: WITHIN-SECTION SHUFFLE, PINNING & SECTION TIMERS');
console.log('================================================================\n');

const sampleQuestions = [
  { id: 'q-s1-1', section: '01 Reasoning Ability', question_type: 'mcq', marks: 1 },
  { id: 'q-s1-2', section: '01 Reasoning Ability', question_type: 'mcq', marks: 1 },
  { id: 'q-s1-3', section: '01 Reasoning Ability', question_type: 'mcq', marks: 1 },
  { id: 'q-s1-4', section: '01 Reasoning Ability', question_type: 'mcq', marks: 1 },
  { id: 'q-s2-1', section: '02 Technical Ability', question_type: 'mcq', marks: 1 },
  { id: 'q-s2-2', section: '02 Technical Ability', question_type: 'mcq', marks: 1 },
  { id: 'q-s2-3', section: '02 Technical Ability', question_type: 'mcq', marks: 1 },
  { id: 'q-s2-4', section: '02 Technical Ability', question_type: 'mcq', marks: 1 },
  { id: 'q-s7-1', section: '07 English Writing', question_type: 'essay', marks: 0 },
];

const secMeta = [
  { name: '01 Reasoning Ability', duration_minutes: 25 },
  { name: '02 Technical Ability', duration_minutes: 35 },
  { name: '07 English Writing', duration_minutes: 10 },
];

const s1Order = shuffleQuestionsWithinSections(sampleQuestions, secMeta, 'STU_A_EXAM1_qorder');
const s2Order = shuffleQuestionsWithinSections(sampleQuestions, secMeta, 'STU_B_EXAM1_qorder');
const s1Refresh = shuffleQuestionsWithinSections(sampleQuestions, secMeta, 'STU_A_EXAM1_qorder', s1Order.map((q) => q.id));

assert.strictEqual(s1Order.length, sampleQuestions.length, 'All questions preserved');
assert.deepStrictEqual(s1Order.slice(0, 4).map((q) => q.section), ['01 Reasoning Ability', '01 Reasoning Ability', '01 Reasoning Ability', '01 Reasoning Ability'], 'Section 1 never leaves Section 1');
assert.deepStrictEqual(s1Order.slice(4, 8).map((q) => q.section), ['02 Technical Ability', '02 Technical Ability', '02 Technical Ability', '02 Technical Ability'], 'Section 2 never leaves Section 2');
assert.strictEqual(s1Order[8].section, '07 English Writing', 'Essay stays in Section 7');
assert.deepStrictEqual(s1Order.map((q) => q.id), s1Refresh.map((q) => q.id), 'Refresh preserves exact student question order');
assert.notStrictEqual(s1Order.map((q) => q.id).join(','), s2Order.map((q) => q.id).join(','), 'Two students get distinct orderings');
console.log('  ✅ [1] Within-section shuffle + section boundary isolation + refresh persistence passed');

const opts = [
  { key: 'A', text: 'First choice' },
  { key: 'B', text: 'Second choice' },
  { key: 'C', text: 'Third choice' },
  { key: 'D', text: 'All of the above' },
];
const shufA = shuffleOptionsWithPinning(opts, [], 'STU_A_q1');
const shufB = shuffleOptionsWithPinning(opts, [], 'STU_B_q1');
assert.strictEqual(shufA[3].key, 'D', '"All of the above" stays pinned in slot D for Student A');
assert.strictEqual(shufB[3].key, 'D', '"All of the above" stays pinned in slot D for Student B');
assert.notStrictEqual(shufA.map((o) => o.key).join(''), shufB.map((o) => o.key).join(''), 'Movable options shuffle per student');

const fakeQ = { id: 'q-s1-1', option_a: 'First', option_b: 'Second', option_c: 'Third', option_d: 'All of the above', correct_answer: 'B' };
const optIdB = buildStableOptionId('INF01', '24HU1A0501', 'q-s1-1', 'B');
const optMap = { [optIdB]: 'B' };
assert.strictEqual(resolveMasterLetterForStudentAnswer(fakeQ, optIdB, 'INF01', '24HU1A0501', optMap), 'B', 'Stable Option ID scores identically regardless of slot position');
console.log('  ✅ [2] MCQ option pinning + deterministic Option ID grading passed');

const t0 = 1_700_000_000_000;
const secSummary = [
  { name: '01 Reasoning Ability', total_questions: 4, duration_minutes: 25 },
  { name: '02 Technical Ability', total_questions: 4, duration_minutes: 35 },
  { name: '07 English Writing', total_questions: 1, duration_minutes: 10 },
];
const state0 = syncServerSectionTimers(null, s1Order, secSummary, 70 * 60, t0);
assert.strictEqual(state0.active_section, '01 Reasoning Ability');
assert.strictEqual(state0.sections['01 Reasoning Ability'].status, 'active');
assert.strictEqual(state0.sections['02 Technical Ability'].status, 'pending');
assert.strictEqual(state0.sections['01 Reasoning Ability'].remaining_seconds, 1500);

// Simulate 100s elapsed -> refresh does NOT reset timer
const state100 = syncServerSectionTimers(state0, s1Order, secSummary, 70 * 60, t0 + 100_000);
assert.strictEqual(state100.sections['01 Reasoning Ability'].remaining_seconds, 1400, 'Refresh preserves elapsed server time');

// Complete section early -> locks Sec 1, opens Sec 2 with its OWN 2100s (NO carry-forward of 1400s!)
const stateAdv = syncServerSectionTimers(state100, s1Order, secSummary, 70 * 60, t0 + 100_000, { type: 'advance', fromSection: '01 Reasoning Ability' });
assert.strictEqual(stateAdv.sections['01 Reasoning Ability'].status, 'completed');
assert.strictEqual(stateAdv.sections['01 Reasoning Ability'].remaining_seconds, 0);
assert.strictEqual(stateAdv.active_section, '02 Technical Ability');
assert.strictEqual(stateAdv.sections['02 Technical Ability'].remaining_seconds, 2100, 'Zero carry-forward on advance');

// Simulate Sec 2 reaching zero (2100s later) -> auto-locks Sec 2 & opens Essay
const stateSec2Exp = syncServerSectionTimers(stateAdv, s1Order, secSummary, 70 * 60, t0 + 100_000 + 2_100_000);
assert.strictEqual(stateSec2Exp.sections['02 Technical Ability'].status, 'locked');
assert.strictEqual(stateSec2Exp.active_section, '07 English Writing');
assert.strictEqual(stateSec2Exp.sections['07 English Writing'].remaining_seconds, 600);
console.log('  ✅ [3] Server-authoritative section countdown, auto-lock at zero & zero carry-forward passed');

console.log('\n🎉 ALL PHASE 2 VERIFICATION CHECKS PASSED CLEANLY!');
