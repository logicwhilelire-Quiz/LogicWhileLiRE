import { Router, Request, Response } from 'express';
import { supabase } from '../db/supabase';
import { adminAuth, requireRole } from '../middleware/adminAuth';
import { auditLog } from '../middleware/auditLog';
import { normalizeCorrectAnswer, extractQuestionOptions, normalizeQuestionType } from '../utils/questionNormalize';

export interface SectorItem {
  id: string;
  sectorNumber: number;
  code: string;
  name: string;
  shortName: string;
  tagline: string;
  description: string;
  badge: string;
  color: string;
  glowColor: string;
  geometryType: 'octahedron' | 'icosahedron' | 'dodecahedron' | 'torusKnot' | 'hypercube';
  topics: string[];
  totalQuestions: number;
  avgDurationMinutes: number;
  difficultyDistribution: { easy: number; medium: number; hard: number };
  skillsTargeted: string[];
  sampleQuestion: {
    question: string;
    options: string[];
    correctIndex: number;
    explanation: string;
  };
}

export const SECTORS_CATALOG: SectorItem[] = [
  {
    id: 'sector-quant',
    sectorNumber: 1,
    code: 'SEC-QUANT',
    name: 'Quantitative Aptitude & Numerical Velocity',
    shortName: 'Quantitative Aptitude',
    tagline: 'Speed, Precision, and Mathematical Modelling',
    description: 'Master arithmetic mastery, speed mathematics, time-work relations, probability, and advanced coordinate geometry.',
    badge: '📐 Set A',
    color: '#F59E0B',
    glowColor: 'rgba(245, 158, 11, 0.45)',
    geometryType: 'octahedron',
    topics: [
      'Time & Distance (Relative Velocity)',
      'Time, Work & Efficiency Equations',
      'Permutations, Combinations & Probability',
      'Profit, Loss & Compound Discounting',
      'Algebraic Quadratic Solutions',
      'Ratio, Proportion & Mixture Allegation',
    ],
    totalQuestions: 15,
    avgDurationMinutes: 20,
    difficultyDistribution: { easy: 40, medium: 45, hard: 15 },
    skillsTargeted: ['Mental Computation', 'Rate Analysis', 'Probabilistic Inference', 'Data Sufficiency'],
    sampleQuestion: {
      question: 'A train 180 meters long running at 54 km/h passes a stationary pole. How many seconds does it take?',
      options: ['10 seconds', '12 seconds', '15 seconds', '18 seconds'],
      correctIndex: 1,
      explanation: 'Speed = 54 km/h = 54 * (5/18) = 15 m/s. Time = Distance / Speed = 180 / 15 = 12 seconds.',
    },
  },
  {
    id: 'sector-logic',
    sectorNumber: 2,
    code: 'SEC-LOGIC',
    name: 'Logical Reasoning & Deductive Logic',
    shortName: 'Logical Reasoning',
    tagline: 'Pattern Recognition & Algorithmic Deductions',
    description: 'Evaluate complex constraint satisfaction, relational topologies, syllogistic validity, and sequential pattern decoding.',
    badge: '🧩 Set B',
    color: '#8B5CF6',
    glowColor: 'rgba(139, 92, 246, 0.45)',
    geometryType: 'icosahedron',
    topics: [
      'Categorical Syllogisms & Venn Logic',
      'Multi-Variable Seating Arrangements',
      'Coded Bloodline Relationships',
      'Cryptarithmetic & Pattern Sequences',
      'Critical Deduction & Statement Assumptions',
      'Direction & Topological Grid Traversal',
    ],
    totalQuestions: 15,
    avgDurationMinutes: 20,
    difficultyDistribution: { easy: 35, medium: 50, hard: 15 },
    skillsTargeted: ['Analytical Deduction', 'Spatial Constraint Mapping', 'Symbolic Translation', 'Fallacy Detection'],
    sampleQuestion: {
      question: 'In a code, "LOGIC" is written as "MQHKE". How is "WHILE" written in that same cipher?',
      options: ['XIKMG', 'XJJMH', 'XIKMH', 'YJLNG'],
      correctIndex: 0,
      explanation: 'Pattern: +1, +2, +1, +2, +1. W(+1)=X, H(+1 wait, +2)=J? L(+1)=M, O(+2)=Q, G(+1)=H, I(+2)=K, C(+2)=E. Thus W+1=X, H+1=I, I+2=K, L+1=M, E+2=G -> XIKMG.',
    },
  },
  {
    id: 'sector-core-cs',
    sectorNumber: 3,
    code: 'SEC-CORECS',
    name: 'Core Computer Science & Systems',
    shortName: 'Core Computer Science',
    tagline: 'Operating Systems, DBMS Normalization, Networking & Compilers',
    description: 'Rigorous examination of process scheduling, virtual memory paging, relational algebra, ACID isolation levels, and TCP socket states.',
    badge: '💻 Set C',
    color: '#10B981',
    glowColor: 'rgba(16, 185, 129, 0.45)',
    geometryType: 'dodecahedron',
    topics: [
      'OS Deadlock Prevention & Semaphore Sync',
      'Virtual Memory Page Replacement (LRU, Clock)',
      'Database Normalization (BCNF, 4NF) & B+ Trees',
      'TCP/IP 3-Way Handshake & Sliding Window Flow Control',
      'Compiler Lexical & Syntax AST Tree Generation',
      'Computer Architecture & Instruction Pipelining',
    ],
    totalQuestions: 18,
    avgDurationMinutes: 25,
    difficultyDistribution: { easy: 30, medium: 50, hard: 20 },
    skillsTargeted: ['Concurrency Model', 'Transaction Serializability', 'Network Protocols', 'Memory Safety'],
    sampleQuestion: {
      question: 'Which CPU scheduling algorithm is mathematically proven to guarantee minimal average waiting time for non-preemptive processes?',
      options: ['First-Come First-Served', 'Shortest Job First', 'Round Robin', 'Priority Scheduling'],
      correctIndex: 1,
      explanation: 'Shortest Job First (SJF) is mathematically optimal with respect to minimum average waiting time.',
    },
  },
  {
    id: 'sector-dsa',
    sectorNumber: 4,
    code: 'SEC-DSA',
    name: 'Data Structures & Algorithmic Complexity',
    shortName: 'DSA & Algorithms',
    tagline: 'Big-O Optimization, Trees, Graphs, DP & Heaps',
    description: 'Solve competitive algorithmic challenges covering balanced AVL trees, Dijkstra shortest paths, Dynamic Programming memoization, and amortized bounds.',
    badge: '⚡ Set D',
    color: '#38BDF8',
    glowColor: 'rgba(56, 189, 248, 0.45)',
    geometryType: 'torusKnot',
    topics: [
      'Graph Traversals (BFS, DFS, Dijkstra, Tarjan SCC)',
      'Dynamic Programming & Multi-Dimensional State Transitions',
      'Binary Search on Answer Range',
      'Self-Balancing Trees (AVL, Red-Black Trees)',
      'Monotonic Queues & Segment Trees',
      'Amortized Complexity & Disjoint Set Union (DSU)',
    ],
    totalQuestions: 20,
    avgDurationMinutes: 30,
    difficultyDistribution: { easy: 25, medium: 50, hard: 25 },
    skillsTargeted: ['Time-Space Complexity', 'Graph Theory', 'Optimal Substructure', 'Invariant Verification'],
    sampleQuestion: {
      question: 'What is the tight worst-case time complexity of building a Binary Heap from an arbitrary array of N elements?',
      options: ['O(N log N)', 'O(N)', 'O(log N)', 'O(N^2)'],
      correctIndex: 1,
      explanation: 'Bottom-up heap construction (Heapify) runs in O(N) linear time because the sum of heights across all nodes converges to 2N.',
    },
  },
  {
    id: 'sector-fullstack',
    sectorNumber: 5,
    code: 'SEC-FULLSTACK',
    name: 'Full-Stack Architecture & Distributed Systems',
    shortName: 'Full-Stack & Systems',
    tagline: 'APIs, Event Loops, Microservices, Caching & Cloud',
    description: 'Design distributed architectures, async non-blocking event loops, Redis tiered cache hierarchies, and WebSockets telemetry pipelines.',
    badge: '🌐 Set E',
    color: '#F43F5E',
    glowColor: 'rgba(244, 63, 94, 0.45)',
    geometryType: 'hypercube',
    topics: [
      'Node.js Libuv Async Event Loop Phases',
      'React Fiber Virtual DOM Reconciliation & Concurrency',
      'Distributed Caching & Redis Cache-Aside Patterns',
      'CAP Theorem & Eventual Consistency Models',
      'WebSocket Telemetry vs Server-Sent Events',
      'Zero-Trust Auth, JWT Refresh Rotation & CORS Hardening',
    ],
    totalQuestions: 18,
    avgDurationMinutes: 25,
    difficultyDistribution: { easy: 30, medium: 45, hard: 25 },
    skillsTargeted: ['Distributed Architecture', 'Async Event Loop', 'State Synchronization', 'API Design'],
    sampleQuestion: {
      question: 'In the Node.js event loop, which phase executes callbacks scheduled by setImmediate()?',
      options: ['Timers Phase', 'Poll Phase', 'Check Phase', 'Close Callbacks Phase'],
      correctIndex: 2,
      explanation: 'setImmediate() callbacks are processed exclusively in the Check phase of the libuv event loop, right after the Poll phase.',
    },
  },
];

const router = Router();
const CUSTOM_SECTORS_SETTING_KEY = 'custom_sectors_v1';

async function loadResolvedSectors(): Promise<SectorItem[]> {
  try {
    const { data } = await supabase
      .from('platform_settings')
      .select('setting_value')
      .eq('setting_key', CUSTOM_SECTORS_SETTING_KEY)
      .maybeSingle();
    const overrides = Array.isArray(data?.setting_value) ? data.setting_value : [];
    if (overrides.length === 0) return SECTORS_CATALOG;

    return SECTORS_CATALOG.map((base) => {
      const match = overrides.find(
        (o: any) =>
          String(o?.id || '').toLowerCase() === base.id.toLowerCase() ||
          Number(o?.sectorNumber) === base.sectorNumber ||
          String(o?.code || '').toUpperCase() === base.code
      );
      if (!match) return base;
      return {
        ...base,
        name: String(match.name || base.name).trim() || base.name,
        shortName: String(match.shortName || match.name || base.shortName).trim() || base.shortName,
        tagline: match.tagline !== undefined ? String(match.tagline) : base.tagline,
        description: match.description !== undefined ? String(match.description) : base.description,
        badge: match.badge !== undefined ? String(match.badge) : base.badge,
        color: match.color !== undefined ? String(match.color) : base.color,
      };
    });
  } catch {
    return SECTORS_CATALOG;
  }
}

function questionMatchesSector(q: any, sector: SectorItem): boolean {
  const haystack = [
    q.sector,
    q.topic,
    q.section,
    q.category,
    ...(Array.isArray(q.tags) ? q.tags : []),
  ]
    .filter(Boolean)
    .map((v) => String(v).toLowerCase())
    .join(' | ');

  if (!haystack) return false;
  if (haystack.includes(sector.id.toLowerCase())) return true;
  if (haystack.includes(sector.code.toLowerCase())) return true;
  if (haystack.includes(`sector ${sector.sectorNumber}`) || haystack.includes(`sector_${sector.sectorNumber}`)) return true;
  if (haystack.includes(sector.name.toLowerCase()) || haystack.includes(sector.shortName.toLowerCase())) return true;

  // Semantic keyword fallback for standard 5 sectors
  if (sector.sectorNumber === 1 && (haystack.includes('quant') || haystack.includes('aptitude') || haystack.includes('pre-exam'))) return true;
  if (sector.sectorNumber === 2 && (haystack.includes('logic') || haystack.includes('reason') || haystack.includes('practice'))) return true;
  if (sector.sectorNumber === 3 && (haystack.includes('core cs') || haystack.includes('computer science') || haystack.includes('systems'))) return true;
  if (sector.sectorNumber === 4 && (haystack.includes('dsa') || haystack.includes('algorithm') || haystack.includes('data structure'))) return true;
  if (sector.sectorNumber === 5 && (haystack.includes('full-stack') || haystack.includes('fullstack') || haystack.includes('cloud'))) return true;
  return false;
}

/**
 * GET /api/v1/sectors or /api/sectors
 * Returns complete metadata for all 5 sectors (with admin-edited names) and real DB-derived cohort benchmarks
 */
router.get('/', async (_req: Request, res: Response) => {
  res.set('Cache-Control', 'no-cache, must-revalidate');

  const resolvedSectors = await loadResolvedSectors();
  let totalEvaluated = 0;
  let globalAvg = 0;
  const sectorTotals: Record<string, { sum: number; count: number }> = {
    'Quantitative Aptitude': { sum: 0, count: 0 },
    'Logical Reasoning': { sum: 0, count: 0 },
    'Core Computer Science': { sum: 0, count: 0 },
    'DSA & Algorithms': { sum: 0, count: 0 },
    'Full-Stack & Systems': { sum: 0, count: 0 },
  };

  try {
    const [{ data: ecAttempts }, { data: legacyResults }] = await Promise.all([
      supabase
        .from('exam_code_attempts')
        .select('score, max_score, total_marks, percentage, topic_breakdown, status')
        .in('status', ['completed', 'submitted', 'auto_submitted_expired'])
        .limit(500),
      supabase
        .from('results')
        .select('total_score, max_score, normalized_score, topic_breakdown')
        .limit(500),
    ]);

    const pctList: number[] = [];

    for (const a of ecAttempts || []) {
      const maxM = Number(a.max_score || a.total_marks || 0);
      const pct = a.percentage !== undefined && a.percentage !== null
        ? Number(a.percentage)
        : maxM > 0 ? Math.round((Number(a.score || 0) / maxM) * 100) : 0;
      pctList.push(pct);
      totalEvaluated += 1;
      const tb = a.topic_breakdown as Record<string, any> | null;
      if (tb && typeof tb === 'object') {
        for (const [k, v] of Object.entries(tb)) {
          const kl = k.toLowerCase();
          const valPct = typeof v === 'number' ? v : Number(v?.percentage ?? v?.accuracy ?? 0);
          if (isNaN(valPct)) continue;
          const bucket =
            kl.includes('quant') || kl.includes('math') ? 'Quantitative Aptitude'
            : kl.includes('logic') || kl.includes('reason') ? 'Logical Reasoning'
            : kl.includes('dsa') || kl.includes('algo') || kl.includes('struct') ? 'DSA & Algorithms'
            : kl.includes('cloud') || kl.includes('web') || kl.includes('stack') || kl.includes('system') ? 'Full-Stack & Systems'
            : 'Core Computer Science';
          sectorTotals[bucket].sum += valPct;
          sectorTotals[bucket].count += 1;
        }
      }
    }

    for (const r of legacyResults || []) {
      const maxM = Number(r.max_score || 0);
      const pct = maxM > 0
        ? Math.round((Number(r.total_score || 0) / maxM) * 100)
        : Number(r.normalized_score || 0);
      pctList.push(pct);
      totalEvaluated += 1;
    }

    if (pctList.length > 0) {
      globalAvg = Number((pctList.reduce((acc, p) => acc + p, 0) / pctList.length).toFixed(1));
    }
  } catch {
    // Keep zero counts on query failure rather than returning synthetic benchmarks
  }

  const radarAverages: Record<string, number> = {};
  for (const [label, stats] of Object.entries(sectorTotals)) {
    radarAverages[label] = stats.count > 0 ? Number((stats.sum / stats.count).toFixed(1)) : 0;
  }

  const rankedSectors = Object.entries(radarAverages).sort((a, b) => b[1] - a[1]);
  const highestSector = rankedSectors[0]?.[1] > 0 ? rankedSectors[0][0] : 'Awaiting Submissions';
  const lowestSector = rankedSectors.filter(([, v]) => v > 0).pop()?.[0] || 'Awaiting Submissions';

  res.json({
    success: true,
    platform: 'LogicWhile LiRE',
    total_sectors: resolvedSectors.length,
    sectors: resolvedSectors,
    cohort_benchmarks: {
      total_candidates_evaluated: totalEvaluated,
      global_average_score: globalAvg,
      highest_performing_sector: highestSector,
      most_demanding_sector: lowestSector,
      radar_averages: radarAverages,
    },
  });
});

/**
 * PUT /api/v1/sectors or /api/sectors
 * Allows Admin or Inspector to rename and configure the 5 sectors (persisted in platform_settings)
 */
router.put('/', adminAuth, requireRole('super_admin', 'admin', 'inspector'), auditLog('UPDATE_SECTORS', 'platform_settings'), async (req: Request, res: Response) => {
  try {
    const incoming = Array.isArray(req.body?.sectors) ? req.body.sectors : [];
    if (incoming.length === 0) {
      return res.status(400).json({ success: false, error: 'sectors array is required' });
    }

    const sanitized = SECTORS_CATALOG.map((base, idx) => {
      const match = incoming.find(
        (s: any) =>
          String(s?.id || '').toLowerCase() === base.id.toLowerCase() ||
          Number(s?.sectorNumber) === base.sectorNumber ||
          String(s?.code || '').toUpperCase() === base.code
      ) || incoming[idx];

      if (!match) return base;
      const cleanName = String(match.name || base.name).trim().slice(0, 120) || base.name;
      return {
        id: base.id,
        sectorNumber: base.sectorNumber,
        code: base.code,
        name: cleanName,
        shortName: String(match.shortName || cleanName).trim().slice(0, 60) || base.shortName,
        badge: String(match.badge ?? base.badge).trim().slice(0, 60),
        tagline: String(match.tagline ?? base.tagline).trim().slice(0, 160),
        description: String(match.description ?? base.description).trim().slice(0, 500),
        color: String(match.color || base.color).trim(),
      };
    });

    const { error } = await supabase
      .from('platform_settings')
      .upsert({
        setting_key: CUSTOM_SECTORS_SETTING_KEY,
        setting_value: sanitized,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'setting_key' });

    if (error) {
      return res.status(500).json({ success: false, error: error.message });
    }

    const resolved = await loadResolvedSectors();
    res.json({ success: true, message: '5 Sectors updated successfully', sectors: resolved });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to update sectors' });
  }
});

/**
 * GET /api/v1/sectors/:sectorId/questions
 * Returns admin-uploaded questions belonging to a specific sector (safe student view without answer keys)
 */
router.get('/:sectorId/questions', async (req: Request, res: Response) => {
  try {
    const sectorIdParam = String(req.params.sectorId || '').toLowerCase();
    const resolved = await loadResolvedSectors();
    const sector = resolved.find(
      (s) => s.id.toLowerCase() === sectorIdParam || s.code.toLowerCase() === sectorIdParam || String(s.sectorNumber) === sectorIdParam
    );
    if (!sector) {
      return res.status(404).json({ success: false, error: `Sector "${req.params.sectorId}" not found` });
    }

    const { data: qEcRows } = await supabase
      .from('questions_ec')
      .select('id, exam_code, question, question_text, question_type, option_a, option_b, option_c, option_d, options, marks, difficulty, topic, section, sector, tags, starter_code, test_cases, diagram_url, is_archived')
      .order('created_at', { ascending: false })
      .limit(300);

    const matched = (qEcRows || [])
      .filter((q: any) => q.is_archived !== true && questionMatchesSector(q, sector))
      .slice(0, 50)
      .map((q: any) => {
        const { dbType, semanticType } = normalizeQuestionType(q.question_type || 'mcq');
        const opts = extractQuestionOptions(q, dbType);
        return {
          id: q.id,
          exam_code: q.exam_code,
          question: q.question_text || q.question || '',
          question_type: semanticType,
          options: { a: opts.option_a, b: opts.option_b, c: opts.option_c, d: opts.option_d },
          marks: Number(q.marks || 1),
          difficulty: q.difficulty || 'Medium',
          topic: q.topic || sector.name,
          sector: q.sector || sector.id,
          diagram_url: q.diagram_url || null,
          starter_code: q.starter_code || null,
          test_cases: Array.isArray(q.test_cases) ? q.test_cases.filter((tc: any) => !tc?.is_hidden) : [],
        };
      });

    res.json({
      success: true,
      sector,
      count: matched.length,
      questions: matched,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to load sector questions' });
  }
});

/**
 * GET /api/v1/sectors/:sectorId
 * Returns detail for a specific sector
 */
router.get('/:sectorId', async (req: Request, res: Response) => {
  const sectorIdParam = String(req.params.sectorId || '').toLowerCase();
  const resolved = await loadResolvedSectors();
  const sector = resolved.find(
    (s) => s.id.toLowerCase() === sectorIdParam || s.code.toLowerCase() === sectorIdParam || String(s.sectorNumber) === sectorIdParam
  );

  if (!sector) {
    return res.status(404).json({
      success: false,
      error: `Sector "${req.params.sectorId}" not found. Valid sectors are 1 to 5.`,
    });
  }

  res.json({
    success: true,
    sector,
  });
});

/**
 * POST /api/v1/sectors/:sectorId/evaluate
 * Evaluates sector practice responses against real DB questions (with sample-question fallback)
 */
router.post('/:sectorId/evaluate', async (req: Request, res: Response) => {
  const sectorIdParam = String(req.params.sectorId || '').toLowerCase();
  const { answers } = req.body;
  const resolved = await loadResolvedSectors();

  const sector = resolved.find(
    (s) => s.id.toLowerCase() === sectorIdParam || s.code.toLowerCase() === sectorIdParam || String(s.sectorNumber) === sectorIdParam
  );

  if (!sector) {
    return res.status(404).json({ success: false, error: 'Sector not found' });
  }

  const ansMap = answers && typeof answers === 'object' ? answers as Record<string, any> : {};
  const qIds = Object.keys(ansMap);
  let correctCount = 0;
  let wrongCount = 0;
  let totalEvaluated = 0;
  const review: Array<{ id: string; status: 'correct' | 'wrong' | 'unanswered'; given: string; correct_answer?: string }> = [];

  if (qIds.length > 0) {
    try {
      const { data: dbQs } = await supabase
        .from('questions_ec')
        .select('id, option_a, option_b, option_c, option_d, options, correct_answer, correct_option, explanation')
        .in('id', qIds);

      for (const q of dbQs || []) {
        const expected = normalizeCorrectAnswer(q.correct_answer ?? q.correct_option ?? '', 'mcq');
        const given = String(ansMap[q.id] ?? '').trim().toUpperCase();
        if (!given) {
          review.push({ id: q.id, status: 'unanswered', given: '', correct_answer: expected });
        } else if (expected && given === expected.toUpperCase()) {
          correctCount += 1;
          review.push({ id: q.id, status: 'correct', given, correct_answer: expected });
        } else {
          wrongCount += 1;
          review.push({ id: q.id, status: 'wrong', given, correct_answer: expected });
        }
        totalEvaluated += 1;
      }
    } catch { }
  }

  if (totalEvaluated === 0 && qIds.length > 0) {
    // Evaluate sample question if practicing built-in sector preview
    for (const qid of qIds) {
      const given = ansMap[qid];
      totalEvaluated += 1;
      if (Number(given) === sector.sampleQuestion.correctIndex || String(given).toUpperCase() === ['A', 'B', 'C', 'D'][sector.sampleQuestion.correctIndex]) {
        correctCount += 1;
      } else {
        wrongCount += 1;
      }
    }
  }

  const percentage = totalEvaluated > 0 ? Math.round((correctCount / totalEvaluated) * 100) : 0;

  res.json({
    success: true,
    sector_id: sector.id,
    sector_name: sector.name,
    score: correctCount,
    correct_count: correctCount,
    wrong_count: wrongCount,
    unanswered: Math.max(0, totalEvaluated - correctCount - wrongCount),
    total: totalEvaluated,
    percentage,
    review,
    competency_tier: percentage >= 85 ? 'Mastery' : percentage >= 70 ? 'Proficient' : 'Developing',
    recommendation: `Scored ${correctCount}/${totalEvaluated} (${percentage}%) in ${sector.shortName}.`,
  });
});

export default router;
