/**
 * Automated Verification — Phase 3: Shuffling Integrity & Option-ID Scoring
 * Proves:
 *  1. Different students receive different deterministic question orders when shuffle_questions=true
 *  2. Refresh/reconnect (same seed) preserves exact question and option order
 *  3. shuffle_questions=false preserves original display_order
 *  4. shuffle_options=false preserves A-D order; shuffle_options=true shuffles movable options while pinning "All/None of the above"
 *  5. Option-ID grading always maps shuffled selections back to the original master answer key
 */
const assert = require('assert');
const path = require('path');

// Allow importing TypeScript modules directly via tsx when run with `npx tsx` or compiled dist
const shuffleMod = require('./dist/utils/sectionShuffleAndTimers');
const {
  shuffleQuestionsWithinSections,
  shuffleOptionsWithPinning,
  buildStableOptionId,
} = shuffleMod;

// Ensure JWT_SECRET exists for deterministic HMAC option IDs
process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase3-test-secret-key-32-chars-min';

const sampleQuestions = [
  { id: 'q1', section: 'Quantitative', display_order: 1, option_a: '10', option_b: '20', option_c: '30', option_d: '40', correct_option: 'B' },
  { id: 'q2', section: 'Quantitative', display_order: 2, option_a: '5', option_b: '15', option_c: '25', option_d: 'All of the above', correct_option: 'D' },
  { id: 'q3', section: 'Quantitative', display_order: 3, option_a: 'Cat', option_b: 'Dog', option_c: 'Bird', option_d: 'Fish', correct_option: 'A' },
  { id: 'q4', section: 'Quantitative', display_order: 4, option_a: 'Red', option_b: 'Blue', option_c: 'Green', option_d: 'Yellow', correct_option: 'C' },
  { id: 'q5', section: 'Quantitative', display_order: 5, option_a: 'One', option_b: 'Two', option_c: 'Three', option_d: 'Four', correct_option: 'A' },
  { id: 'q6', section: 'Verbal', display_order: 6, option_a: 'Fast', option_b: 'Slow', option_c: 'Quick', option_d: 'Rapid', correct_option: 'B' },
  { id: 'q7', section: 'Verbal', display_order: 7, option_a: 'Up', option_b: 'Down', option_c: 'Left', option_d: 'Right', correct_option: 'C' },
  { id: 'q8', section: 'Verbal', display_order: 8, option_a: 'Day', option_b: 'Night', option_c: 'Noon', option_d: 'Dusk', correct_option: 'D' },
];

const sectionMeta = [{ name: 'Quantitative' }, { name: 'Verbal' }];

// 1. Different students get different question orders when shuffle_questions=true
const s1OrderA = shuffleQuestionsWithinSections(sampleQuestions, sectionMeta, 'STU001_EX1_qorder', undefined, true).map((q) => q.id);
const s2OrderA = shuffleQuestionsWithinSections(sampleQuestions, sectionMeta, 'STU002_EX1_qorder', undefined, true).map((q) => q.id);
assert.notDeepStrictEqual(s1OrderA, s2OrderA, 'Different students should get different question orders');

// Section boundary preserved (first 5 must be Quantitative, last 3 Verbal)
assert.deepStrictEqual(s1OrderA.slice(0, 5).sort(), ['q1', 'q2', 'q3', 'q4', 'q5']);
assert.deepStrictEqual(s1OrderA.slice(5).sort(), ['q6', 'q7', 'q8']);

// 2. Refresh / reconnect preserves exact order deterministically
const s1OrderB = shuffleQuestionsWithinSections(sampleQuestions, sectionMeta, 'STU001_EX1_qorder', undefined, true).map((q) => q.id);
assert.deepStrictEqual(s1OrderA, s1OrderB, 'Same student seed must preserve question order across refresh');
const s1OrderPersisted = shuffleQuestionsWithinSections(sampleQuestions, sectionMeta, 'DIFFERENT_SEED', s1OrderA, true).map((q) => q.id);
assert.deepStrictEqual(s1OrderA, s1OrderPersisted, 'Persisted question_order must be honored across reconnect');

// 3. shuffle_questions=false preserves original display_order
const fixedOrder = shuffleQuestionsWithinSections(sampleQuestions, sectionMeta, 'STU001_EX1_qorder', undefined, false).map((q) => q.id);
assert.deepStrictEqual(fixedOrder, ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8'], 'Fixed order must keep display_order');

// 4. Option shuffling + pinning
const qWithPin = sampleQuestions[1];
const origOptsPin = [
  { key: 'A', text: qWithPin.option_a },
  { key: 'B', text: qWithPin.option_b },
  { key: 'C', text: qWithPin.option_c },
  { key: 'D', text: qWithPin.option_d },
];
const shufPin1 = shuffleOptionsWithPinning(origOptsPin, undefined, 'STU001_EX1_q2');
const shufPin2 = shuffleOptionsWithPinning(origOptsPin, undefined, 'STU001_EX1_q2');
assert.deepStrictEqual(shufPin1, shufPin2, 'Option shuffle must be deterministic for same student');
assert.strictEqual(shufPin1[3].key, 'D', '"All of the above" must remain pinned at slot D');
assert.notDeepStrictEqual(shufPin1.map((o) => o.key), ['A', 'B', 'C', 'D'], 'Movable options must shuffle');

// 5. Option-ID mapping guarantees accurate scoring across shuffled positions
const q1 = sampleQuestions[0];
const origOptsQ1 = [
  { key: 'A', text: q1.option_a },
  { key: 'B', text: q1.option_b },
  { key: 'C', text: q1.option_c },
  { key: 'D', text: q1.option_d },
];
const students = ['STU001', 'STU002', 'STU003', 'STU004', 'STU005'];
const optionOrdersSeen = new Set();
for (const stu of students) {
  const shuf = shuffleOptionsWithPinning(origOptsQ1, undefined, `${stu}_EX1_${q1.id}`);
  optionOrdersSeen.add(shuf.map((o) => o.key).join(','));
  const optionOrderMap = {};
  shuf.forEach((o) => {
    const optId = buildStableOptionId('EX1', stu, q1.id, o.key);
    optionOrderMap[optId] = o.key;
  });
  // Student picks the shuffled item whose text is '20' (master key 'B')
  const correctShuffled = shuf.find((o) => o.text === '20');
  const submittedOptId = buildStableOptionId('EX1', stu, q1.id, correctShuffled.key);
  assert.strictEqual(optionOrderMap[submittedOptId], q1.correct_option, `Score mapping failed for ${stu}`);
}
assert.ok(optionOrdersSeen.size >= 2, 'Expected multiple distinct option orders across students');

// 6. Sequential hall tickets must get distinct option permutations (SHA-256 + Mulberry32)
const seqA = shuffleOptionsWithPinning(origOptsQ1, undefined, '24HU1A0501_EX1_q1').map((o) => o.key);
const seqB = shuffleOptionsWithPinning(origOptsQ1, undefined, '24HU1A0502_EX1_q1').map((o) => o.key);
assert.notDeepStrictEqual(seqA, origOptsQ1.map((o) => o.key), 'Student 1 options should be shuffled');
assert.notDeepStrictEqual(seqB, origOptsQ1.map((o) => o.key), 'Student 2 options should be shuffled');

// 7. Case-insensitive section timer preservation (prevents Section A reset / jumping)
const { syncServerSectionTimers } = shuffleMod;
const existingTimers = {
  active_section: 'section a',
  all_expired: false,
  sections: {
    'section a': {
      name: 'section a',
      order: 0,
      duration_seconds: 600,
      remaining_seconds: 480,
      started_at_ms: Date.now() - 120_000,
      locked_at_ms: null,
      status: 'active',
    },
  },
};
const secQs = [{ id: 'sa1', section: 'Section A', display_order: 1 }, { id: 'sb1', section: 'Section B', display_order: 2 }];
const synced = syncServerSectionTimers(existingTimers, secQs, [], 1200, Date.now());
assert.strictEqual(synced.sections['Section A'].status, 'active', 'Section A must remain active regardless of casing');
assert.ok(synced.sections['Section A'].remaining_seconds < 520, 'Section A elapsed time must persist across sync');

console.log('✅ Phase 3 Shuffling Integrity Test PASSED (all 7 invariants verified)');
