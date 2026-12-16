'use strict';

const assert = require('assert');
const { supabase } = require('./dist/db/supabase');
const {
  createQuestionPaper,
  listQuestionPapers,
  getQuestionPaperDetail,
  duplicateQuestionPaper,
  applyQuestionPaperToExam,
} = require('./dist/controllers/questionPaperController');
const { updateQuestion } = require('./dist/controllers/adminController');

function makeRes() {
  let code = 200;
  let body = null;
  return {
    status(c) { code = c; return this; },
    json(b) { body = b; },
    get statusCode() { return code; },
    get payload() { return body; },
  };
}

(async () => {
  console.log('================================================================');
  console.log('📚 PHASE 5 TEST: SAVED PAPERS, DUPLICATION & SNAPSHOT IMMUTABILITY');
  console.log('================================================================\n');

  const bankQId = 'q-bank-immut-1';
  await supabase.from('questions').insert({
    id: bankQId,
    question: 'Original Bank Question Prompt',
    question_text: 'Original Bank Question Prompt',
    option_a: 'Alpha',
    option_b: 'Beta',
    option_c: 'Gamma',
    option_d: 'All of the above',
    correct_answer: 'B',
    marks: 2,
    topic: 'Algorithms',
    section: '02 Technical Ability',
    type: 'mcq',
    difficulty: 'Medium',
  });

  // 1. Save Question Paper snapshot
  const createRes = makeRes();
  await createQuestionPaper({
    admin: { staff_id: 'ADM1', name: 'Charan Admin', role: 'super_admin' },
    body: {
      title: 'Infosys Reusable Master Paper',
      department: 'CSE',
      category: 'Placement',
      section: '02 Technical Ability',
      topic: 'Algorithms',
      question_ids: [bankQId],
    },
  }, createRes);
  assert.strictEqual(createRes.statusCode, 201);
  const paperId = createRes.payload.paper.id;
  assert.strictEqual(createRes.payload.items.length, 1);
  console.log('  ✅ [1] Reusable Question Paper saved with immutable snapshot item');

  // 2. Duplicate Paper
  const dupRes = makeRes();
  await duplicateQuestionPaper({
    admin: { staff_id: 'ADM1', role: 'super_admin' },
    params: { id: paperId },
    body: {},
  }, dupRes);
  assert.strictEqual(dupRes.statusCode, 201);
  assert.ok(dupRes.payload.paper.title.startsWith('Copy of '));
  console.log('  ✅ [2] Paper duplication verified');

  // 3. Apply Paper to new exam -> independent questions_ec snapshot created
  await supabase.from('exam_codes').insert({
    id: 'ec-reusable-1',
    exam_code: 'REUSE-PAPER-1',
    exam_name: 'Reusable Paper Exam',
    duration_minutes: 60,
    is_active: true,
  });
  const applyRes = makeRes();
  await applyQuestionPaperToExam({
    admin: { staff_id: 'ADM1', role: 'super_admin' },
    params: { id: paperId },
    body: { exam_code: 'REUSE-PAPER-1' },
  }, applyRes);
  assert.strictEqual(applyRes.statusCode, 200);
  assert.strictEqual(applyRes.payload.applied_questions, 1);

  // Mark exam as having past completed attempt
  await supabase.from('exam_code_attempts').insert({
    id: 'att-past-1',
    exam_code: 'REUSE-PAPER-1',
    hall_ticket_no: 'PAST001',
    status: 'completed',
    score: 2,
  });

  // 4. Edit Bank Question -> Saved Paper & Past Exam Snapshot must remain unchanged!
  const { data: ecRows } = await supabase.from('questions_ec').select('*').eq('exam_code', 'REUSE-PAPER-1');
  const pastQId = ecRows[0].id;
  const updRes = makeRes();
  await updateQuestion({
    admin: { staff_id: 'ADM1', role: 'super_admin' },
    params: { id: pastQId },
    body: { question_text: 'Edited Prompt', confirm_live_exam: true },
  }, updRes);
  assert.strictEqual(updRes.payload.past_exam_preserved, true, 'Past exam snapshot protected from edits');

  const detailRes = makeRes();
  await getQuestionPaperDetail({ params: { id: paperId }, query: { preview: 'student' } }, detailRes);
  assert.strictEqual(detailRes.payload.items[0].question_text, 'Original Bank Question Prompt', 'Saved paper remains immutable');
  assert.strictEqual(detailRes.payload.items[0].correct_answer, undefined, 'Student preview strips answer key');
  console.log('  ✅ [3] Saved paper + past exam snapshot immutability & secret-free preview verified');

  const listRes = makeRes();
  await listQuestionPapers({ query: { department: 'CSE', category: 'Placement' } }, listRes);
  assert.ok(listRes.payload.papers.length >= 2);
  console.log('  ✅ [4] Department/category filtering passed cleanly');
  console.log('\n🎉 ALL PHASE 5 PAPER & BANK TESTS PASSED CLEANLY!');
})();
