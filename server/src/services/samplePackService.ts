import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { supabase } from '../db/supabase';
import { invalidateExamCaches } from '../controllers/examCodeController';

const SAMPLE_COLLEGE_CODE = 'SAMPLE-LIT';
const SAMPLE_COLLEGE_NAME = 'SAMPLE — LogicWhile LiRE Institute of Technology';
const SAMPLE_EXAM_CODE = 'SAMPLE-INFOSYS-01';
const SAMPLE_PAPER_TITLE = '[SAMPLE] Infosys-Style 7-Section Full Placement Paper';
const SAMPLE_HT_PREFIX = 'SAMPLE2026';

export interface SamplePackStatus {
  sample_loaded: boolean;
  counts: {
    colleges: number;
    students: number;
    papers: number;
    exams: number;
    questions: number;
  };
  identifiers: {
    college_code: string;
    exam_code: string;
    paper_title: string;
    student_hall_ticket_prefix: string;
  };
}

const INFOSYS_SAMPLE_SECTIONS = [
  { name: 'Reasoning', count: 15, marksPerQ: 1, totalMarks: 15, durationMin: 25, type: 'mcq' },
  { name: 'Technical', count: 10, marksPerQ: 1, totalMarks: 10, durationMin: 35, type: 'mcq' },
  { name: 'Verbal', count: 20, marksPerQ: 1, totalMarks: 20, durationMin: 20, type: 'mcq' },
  { name: 'Pseudocode', count: 5, marksPerQ: 2, totalMarks: 10, durationMin: 10, type: 'pseudocode' },
  { name: 'Numerical Puzzle', count: 4, marksPerQ: 2.5, totalMarks: 10, durationMin: 10, type: 'mcq' },
  { name: 'English Grammar', count: 5, marksPerQ: 2, totalMarks: 10, durationMin: 10, type: 'mcq' },
  { name: 'Essay', count: 1, marksPerQ: 0, totalMarks: 0, durationMin: 10, type: 'essay' },
] as const;

function makeSvgDiagramDataUri(title: string, subtitle: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="200" viewBox="0 0 520 200"><rect width="520" height="200" rx="12" fill="#0B1226"/><rect x="28" y="34" width="120" height="56" rx="8" fill="#1E293B" stroke="#38BDF8" stroke-width="2"/><text x="88" y="67" fill="#F8FAFC" font-size="14" font-family="Arial" text-anchor="middle">${title}</text><path d="M148 62 L208 62" stroke="#FFB400" stroke-width="2.5" marker-end="url(#arr)"/><rect x="210" y="34" width="120" height="56" rx="8" fill="#1E293B" stroke="#10B981" stroke-width="2"/><text x="270" y="67" fill="#F8FAFC" font-size="14" font-family="Arial" text-anchor="middle">Process Node</text><path d="M330 62 L386 62" stroke="#FFB400" stroke-width="2.5"/><rect x="388" y="34" width="104" height="56" rx="8" fill="#1E293B" stroke="#F472B6" stroke-width="2"/><text x="440" y="67" fill="#F8FAFC" font-size="14" font-family="Arial" text-anchor="middle">Output</text><text x="260" y="142" fill="#94A3B8" font-size="13" font-family="monospace" text-anchor="middle">${subtitle}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const INFOSYS_SAMPLE_CODING_PROBLEMS = [
  {
    title: '[SAMPLE Coding #1] Two-Sum Pair Index Finder',
    prompt: '[SAMPLE Coding #1] Given integer array length N on line 1, space-separated integers on line 2, and target sum T on line 3, print the two 0-based indices i j (i < j) whose values add up to T, or -1 if none.',
    starterCode: 'n = int(input().strip())\narr = list(map(int, input().split()))\ntarget = int(input().strip())\n# Write solution\n',
    testCases: [
      { id: 'tc-1', input_text: '4\n2 7 11 15\n9', expected_output: '0 1', marks: 10, is_hidden: false },
      { id: 'tc-2', input_text: '3\n3 2 4\n6', expected_output: '1 2', marks: 10, is_hidden: true },
    ],
  },
  {
    title: '[SAMPLE Coding #2] Balanced Bracket Validator',
    prompt: '[SAMPLE Coding #2] Read a string containing (), {}, [] brackets and print VALID if every bracket closes in valid LIFO order, otherwise INVALID.',
    starterCode: 's = input().strip()\n# Print VALID or INVALID\n',
    testCases: [
      { id: 'tc-1', input_text: '{[()]}', expected_output: 'VALID', marks: 10, is_hidden: false },
      { id: 'tc-2', input_text: '([)]', expected_output: 'INVALID', marks: 10, is_hidden: true },
    ],
  },
  {
    title: '[SAMPLE Coding #3] Maximum Contiguous Subarray Sum',
    prompt: '[SAMPLE Coding #3] Given N integers, print the maximum contiguous subarray sum using Kadane’s algorithm.',
    starterCode: 'n = int(input().strip())\narr = list(map(int, input().split()))\n# Print max sum\n',
    testCases: [
      { id: 'tc-1', input_text: '5\n-2 1 -3 4 -1', expected_output: '4', marks: 10, is_hidden: false },
      { id: 'tc-2', input_text: '4\n1 2 3 4', expected_output: '10', marks: 10, is_hidden: true },
    ],
  },
];

function buildSampleQuestions(): Array<Record<string, any>> {
  const rows: Array<Record<string, any>> = [];
  let order = 1;

  for (const sec of INFOSYS_SAMPLE_SECTIONS) {
    for (let i = 1; i <= sec.count; i++) {
      if (sec.type === 'essay') {
        rows.push({
          id: crypto.randomUUID(),
          exam_code: SAMPLE_EXAM_CODE,
          section: sec.name,
          topic: sec.name,
          module_name: sec.name,
          question_type: 'essay',
          question_text: `[SAMPLE] Essay Prompt: Discuss how automated skill engines such as LogicWhile LiRE improve fairness and speed in campus placement drives. (150–200 words, AI-rated)`,
          question: `[SAMPLE] Essay Prompt: Discuss how automated skill engines such as LogicWhile LiRE improve fairness and speed in campus placement drives. (150–200 words, AI-rated)`,
          option_a: '',
          option_b: '',
          option_c: '',
          option_d: '',
          correct_answer: '',
          marks: 0,
          word_limit_min: 150,
          word_limit_max: 200,
          difficulty: 'medium',
          display_order: order++,
          tags: ['SAMPLE', 'INFOSYS_PRESET', sec.name],
        });
        continue;
      }

      // Include explicit diagram questions (2 in Reasoning, 1 in Technical)
      const isDiagramItem = (sec.name === 'Reasoning' && i <= 2) || (sec.name === 'Technical' && i === 1);
      if (isDiagramItem) {
        const diagUrl = makeSvgDiagramDataUri(`Node-${i}`, `Flow Ratio Step ${i}: Input x ${i + 1} -> Stage B`);
        const qText = `[SAMPLE Diagram #${i}] Observe the flow diagram above. If Input = ${i + 3}, after passing through the Process Node (multiply by 2, add ${i}), what value reaches Output?`;
        const opts = [
          `${(i + 3) * 2 + i}`,
          `${(i + 3) * 2}`,
          `${i + 10}`,
          `${(i + 3) + i}`,
        ];
        rows.push({
          id: crypto.randomUUID(),
          exam_code: SAMPLE_EXAM_CODE,
          section: sec.name,
          topic: sec.name,
          module_name: sec.name,
          question_type: 'diagram',
          diagram_url: diagUrl,
          image_url: diagUrl,
          question_text: qText,
          question: qText,
          option_a: opts[0],
          option_b: opts[1],
          option_c: opts[2],
          option_d: opts[3],
          options: opts,
          correct_answer: 'A',
          marks: sec.marksPerQ,
          difficulty: 'medium',
          display_order: order++,
          tags: ['SAMPLE', 'INFOSYS_PRESET', 'diagram', sec.name],
        });
        continue;
      }

      const stems: Record<string, { q: string; opts: [string, string, string, string]; ans: string }> = {
        Reasoning: {
          q: `[SAMPLE Reasoning #${i}] In a coded schedule, if SLOT-${i} precedes SLOT-${i + 2} and no two adjacent cohorts share a lab, which lab assignment satisfies all constraints?`,
          opts: [
            `Lab ${(i % 4) + 1} in alternating sequence`,
            `Same lab back-to-back for SLOT-${i} and SLOT-${i + 1}`,
            `Unassigned floating room`,
            `Duplicate supervisor in Room 0`,
          ],
          ans: 'A',
        },
        Technical: {
          q: `[SAMPLE Technical #${i}] Which time complexity describes binary search / indexed key lookup in a balanced B-Tree structure (Case ${i})?`,
          opts: ['O(log n)', 'O(n^2)', 'O(2^n)', 'O(n!)'],
          ans: 'A',
        },
        Verbal: {
          q: `[SAMPLE Verbal #${i}] Choose the most accurate synonym matching formal analytical writing in Passage Set ${i}:`,
          opts: ['Concise and methodical', 'Ambiguous and scattered', 'Redundant and vague', 'Hastily omitted'],
          ans: 'A',
        },
        Pseudocode: {
          q: `[SAMPLE Pseudocode #${i}] Trace loop output:\nSET sum = 0\nFOR k = 1 TO ${i + 2} DO\n  SET sum = sum + (k * 2)\nEND FOR\nPRINT sum`,
          opts: [
            `${(i + 2) * (i + 3)}`,
            `${(i + 2) * 2}`,
            `${i + 2}`,
            `0`,
          ],
          ans: 'A',
        },
        'Numerical Puzzle': {
          q: `[SAMPLE Numerical Puzzle #${i}] Find the missing grid cell value: Row multipliers [2, 3, 5] applied to seed ${i + 4} yield ${2 * (i + 4)}, ${3 * (i + 4)}, ?`,
          opts: [
            `${5 * (i + 4)}`,
            `${4 * (i + 4)}`,
            `${6 * (i + 4)}`,
            `${i + 9}`,
          ],
          ans: 'A',
        },
        'English Grammar': {
          q: `[SAMPLE Grammar #${i}] Identify the grammatically correct sentence for Report Item ${i}:`,
          opts: [
            'Neither the proctor nor the candidates have left the hall yet.',
            'Neither the proctor nor the candidates has left the hall yet.',
            'Neither the proctor or the candidates are leave the hall.',
            'Neither the proctor nor candidates leaving yet.',
          ],
          ans: 'A',
        },
      };

      const item = stems[sec.name] || stems.Reasoning;
      rows.push({
        id: crypto.randomUUID(),
        exam_code: SAMPLE_EXAM_CODE,
        section: sec.name,
        topic: sec.name,
        module_name: sec.name,
        question_type: sec.type,
        question_text: item.q,
        question: item.q,
        option_a: item.opts[0],
        option_b: item.opts[1],
        option_c: item.opts[2],
        option_d: item.opts[3],
        options: item.opts,
        correct_answer: item.ans,
        marks: sec.marksPerQ,
        difficulty: 'medium',
        display_order: order++,
        tags: ['SAMPLE', 'INFOSYS_PRESET', sec.name],
      });
    }
  }

  // Append 3 dedicated SAMPLE Coding Problems with starter code & custom stdin/expected output test cases
  for (const cp of INFOSYS_SAMPLE_CODING_PROBLEMS) {
    rows.push({
      id: crypto.randomUUID(),
      exam_code: SAMPLE_EXAM_CODE,
      section: 'Technical',
      topic: 'Coding',
      module_name: 'Technical Coding',
      question_type: 'coding',
      question_text: cp.prompt,
      question: cp.prompt,
      option_a: '',
      option_b: '',
      option_c: '',
      option_d: '',
      correct_answer: '',
      marks: 10,
      difficulty: 'medium',
      starter_code: cp.starterCode,
      test_cases: cp.testCases,
      display_order: order++,
      tags: ['SAMPLE', 'INFOSYS_PRESET', 'coding'],
    });
  }

  return rows;
}

export async function getSamplePackStatus(): Promise<SamplePackStatus> {
  const [collegesRes, studentsRes, papersRes, examsRes, qRes] = await Promise.all([
    supabase.from('colleges').select('id').eq('college_code', SAMPLE_COLLEGE_CODE),
    supabase.from('students').select('id').ilike('hall_ticket', `${SAMPLE_HT_PREFIX}%`),
    supabase.from('question_papers').select('id').eq('title', SAMPLE_PAPER_TITLE),
    supabase.from('exam_codes').select('id').eq('exam_code', SAMPLE_EXAM_CODE),
    supabase.from('questions_ec').select('id').eq('exam_code', SAMPLE_EXAM_CODE),
  ]);

  const counts = {
    colleges: (collegesRes.data || []).length,
    students: (studentsRes.data || []).length,
    papers: (papersRes.data || []).length,
    exams: (examsRes.data || []).length,
    questions: (qRes.data || []).length,
  };

  return {
    sample_loaded: counts.colleges > 0 || counts.students > 0 || counts.exams > 0 || counts.papers > 0,
    counts,
    identifiers: {
      college_code: SAMPLE_COLLEGE_CODE,
      exam_code: SAMPLE_EXAM_CODE,
      paper_title: SAMPLE_PAPER_TITLE,
      student_hall_ticket_prefix: SAMPLE_HT_PREFIX,
    },
  };
}

export async function loadSampleDataPack(adminActor = 'super_admin'): Promise<{
  success: boolean;
  already_loaded: boolean;
  status: SamplePackStatus;
}> {
  const current = await getSamplePackStatus();
  if (current.sample_loaded) {
    return { success: true, already_loaded: true, status: current };
  }

  // 1. Sample College
  let collegeId: any = null;
  const { data: createdCollege, error: colErr } = await supabase
    .from('colleges')
    .insert({
      college_name: SAMPLE_COLLEGE_NAME,
      college_code: SAMPLE_COLLEGE_CODE,
      courses: ['CSE', 'IT', 'ECE'],
      sections: ['A', 'B'],
      passing_years: [2026, 2027, 2028, 2029, 2030],
      is_archived: false,
    })
    .select('id')
    .maybeSingle();

  if (colErr && (String(colErr.code || '') === '42703' || String(colErr.code || '') === 'PGRST204')) {
    const retry = await supabase
      .from('colleges')
      .insert({
        college_name: SAMPLE_COLLEGE_NAME,
        college_code: SAMPLE_COLLEGE_CODE,
      })
      .select('id')
      .maybeSingle();
    collegeId = retry.data?.id || 9999;
  } else {
    collegeId = createdCollege?.id || 9999;
  }

  // 2. Sample Student List (randomly generated temporary hashes, never hardcoded login secrets)
  const randomTempSecret = crypto.randomBytes(16).toString('hex');
  const tempHash = await bcrypt.hash(randomTempSecret, 10);
  const sampleStudents = [1, 2, 3, 4, 5].map((n) => {
    const ht = `${SAMPLE_HT_PREFIX}0${n}`;
    return {
      name: `[SAMPLE] Candidate ${n}`,
      email: `sample.candidate${n}@sample-campus.local`,
      hall_ticket: ht,
      roll_number: ht,
      college_id: collegeId,
      college_name: SAMPLE_COLLEGE_NAME,
      course: n <= 3 ? 'CSE' : 'IT',
      branch: n <= 3 ? 'CSE' : 'IT',
      section: n % 2 === 1 ? 'A' : 'B',
      year_of_passing: n <= 2 ? 2026 : n <= 4 ? 2028 : 2030,
      password_hash: tempHash,
      must_change_password: true,
      is_active: true,
      gate_pass_code: `LWL-SAMPLE-${n}00${n}`,
    };
  });
  await supabase.from('students').insert(sampleStudents);

  // 3. Sample 60-Question 7-Section Infosys-Style Paper
  const sampleQuestions = buildSampleQuestions();
  const paperId = crypto.randomUUID();
  try {
    await supabase.from('question_papers').insert({
      id: paperId,
      title: SAMPLE_PAPER_TITLE,
      description: 'Auto-tagged SAMPLE paper with 7 Infosys-style timed sections (60 questions). Safe to remove in 1 click.',
      tags: ['SAMPLE', 'INFOSYS_7_SECTION'],
      total_questions: sampleQuestions.length,
      total_marks: 75,
      created_by: adminActor,
      is_archived: false,
    });
    await supabase.from('question_paper_items').insert(
      sampleQuestions.map((q, idx) => ({
        id: crypto.randomUUID(),
        paper_id: paperId,
        order_index: idx + 1,
        section: q.section,
        question_type: q.question_type,
        question_text: q.question_text,
        option_a: q.option_a,
        option_b: q.option_b,
        option_c: q.option_c,
        option_d: q.option_d,
        correct_answer: q.correct_answer,
        marks: q.marks,
      }))
    );
  } catch { /* non-blocking if question_papers table isn't migrated yet */ }

  // 4. Sample Exam Allocation (disabled by default until admin starts/launches it)
  await supabase.from('exam_codes').insert({
    id: crypto.randomUUID(),
    exam_code: SAMPLE_EXAM_CODE,
    exam_name: '[SAMPLE] Infosys-Style 7-Section Mock Drive',
    college_id: collegeId,
    college_name: SAMPLE_COLLEGE_NAME,
    branch: 'ALL',
    section_id: 'ALL',
    duration_minutes: 120,
    total_questions: sampleQuestions.length,
    max_violations: 5,
    shuffle_questions: true,
    shuffle_options: true,
    show_answers_in_review: true,
    is_active: true,
    is_launched: false,
    section_meta: INFOSYS_SAMPLE_SECTIONS.map((s, idx) => ({
      order: idx + 1,
      name: s.name,
      question_count: s.count,
      total_marks: s.totalMarks,
      duration_minutes: s.durationMin,
      ai_rated: s.type === 'essay',
    })),
  });

  await supabase.from('questions_ec').insert(sampleQuestions);
  invalidateExamCaches(SAMPLE_EXAM_CODE);

  const status = await getSamplePackStatus();
  return { success: true, already_loaded: false, status };
}

export async function removeSampleDataPack(): Promise<{
  success: boolean;
  removed: boolean;
  status: SamplePackStatus;
}> {
  // Remove in dependency-safe order (never cascades onto real institutional data)
  await supabase.from('exam_code_attempts').delete().eq('exam_code', SAMPLE_EXAM_CODE);
  await supabase.from('questions_ec').delete().eq('exam_code', SAMPLE_EXAM_CODE);
  await supabase.from('exam_codes').delete().eq('exam_code', SAMPLE_EXAM_CODE);
  invalidateExamCaches(SAMPLE_EXAM_CODE);

  const { data: papers } = await supabase.from('question_papers').select('id').eq('title', SAMPLE_PAPER_TITLE);
  for (const p of papers || []) {
    await supabase.from('question_paper_items').delete().eq('paper_id', p.id);
    await supabase.from('question_papers').delete().eq('id', p.id);
  }

  await supabase.from('students').delete().ilike('hall_ticket', `${SAMPLE_HT_PREFIX}%`);
  await supabase.from('colleges').delete().eq('college_code', SAMPLE_COLLEGE_CODE);

  const status = await getSamplePackStatus();
  return { success: true, removed: true, status };
}
