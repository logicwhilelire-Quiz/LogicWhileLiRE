export interface SectionMetaInput {
  name?: string;
  title?: string;
  type?: string;
  marks?: number;
  duration_minutes?: number;
  instructions?: string;
  description?: string;
}

export interface ExamSectionSummaryItem {
  name: string;
  title: string;
  type: 'coding' | 'mcq' | 'aptitude' | 'essay' | 'hybrid';
  total_questions: number;
  mcq_count: number;
  coding_count: number;
  aptitude_count: number;
  essay_count: number;
  total_marks: number;
  duration_minutes?: number;
  instructions?: string;
}

/**
 * Aggregates question list + optional admin section_meta into structured section summaries
 * without leaking any answer keys.
 */
export function buildExamSectionSummary(
  questions: Array<Record<string, any>>,
  sectionMeta?: SectionMetaInput[] | null,
): ExamSectionSummaryItem[] {
  const metaMap = new Map<string, SectionMetaInput>();
  if (Array.isArray(sectionMeta)) {
    for (const m of sectionMeta) {
      if (!m || (m as any).type === '__proctoring_config' || m.name === '__proctoring_config') continue;
      const key = String(m?.name || m?.title || '').trim();
      if (key) metaMap.set(key.toLowerCase(), m);
    }
  }

  const grouped = new Map<string, ExamSectionSummaryItem>();

  for (const q of Array.isArray(questions) ? questions : []) {
    const rawSec = String(q.section || q.module_name || q.topic || 'General').trim() || 'General';
    const rawType = String(q.question_type || q.type || 'mcq').toLowerCase();
    const isEssay = rawType === 'essay' || rawType === 'writing' || rawType === 'subjective';
    const isCode = !isEssay && (rawType === 'code' || rawType === 'coding' || (Array.isArray(q.test_cases) && q.test_cases.length > 0 && !q.option_a));
    const isApt = rawType === 'aptitude';
    // Essay marks are NA outside numeric exam total; numeric questions honor fractional marks (e.g. 2.5)
    const marks = isEssay ? 0 : (Number(q.marks) > 0 ? Number(q.marks) : 1);

    if (!grouped.has(rawSec)) {
      const configured = metaMap.get(rawSec.toLowerCase());
      grouped.set(rawSec, {
        name: rawSec,
        title: String(configured?.title || rawSec),
        type: 'mcq',
        total_questions: 0,
        mcq_count: 0,
        coding_count: 0,
        aptitude_count: 0,
        essay_count: 0,
        total_marks: 0,
        duration_minutes: configured?.duration_minutes ? Number(configured.duration_minutes) : undefined,
        instructions: configured?.instructions || configured?.description || undefined,
      });
    }

    const bucket = grouped.get(rawSec)!;
    bucket.total_questions += 1;
    bucket.total_marks += marks;
    if (isEssay) {
      bucket.essay_count += 1;
    } else if (isCode) {
      bucket.coding_count += 1;
    } else if (isApt) {
      bucket.aptitude_count += 1;
    } else {
      bucket.mcq_count += 1;
    }
  }

  // Include configured blueprint sections that might also have metadata descriptions
  if (Array.isArray(sectionMeta)) {
    for (const m of sectionMeta) {
      if (!m || (m as any).type === '__proctoring_config' || m.name === '__proctoring_config') continue;
      const key = String(m?.name || m?.title || '').trim();
      if (key && !grouped.has(key)) {
        const lowerT = String(m?.type || 'mcq').toLowerCase();
        const t: ExamSectionSummaryItem['type'] =
          lowerT === 'essay' || lowerT === 'writing'
            ? 'essay'
            : lowerT === 'coding' || lowerT === 'code'
            ? 'coding'
            : lowerT === 'aptitude'
            ? 'aptitude'
            : lowerT === 'hybrid'
            ? 'hybrid'
            : 'mcq';
        grouped.set(key, {
          name: key,
          title: String(m?.title || key),
          type: t,
          total_questions: 0,
          mcq_count: 0,
          coding_count: 0,
          aptitude_count: 0,
          essay_count: 0,
          total_marks: Number(m?.marks || 0) || 0,
          duration_minutes: m?.duration_minutes ? Number(m.duration_minutes) : undefined,
          instructions: m?.instructions || m?.description || undefined,
        });
      }
    }
  }

  for (const bucket of grouped.values()) {
    const activeKinds =
      (bucket.coding_count > 0 ? 1 : 0) +
      (bucket.mcq_count > 0 ? 1 : 0) +
      (bucket.aptitude_count > 0 ? 1 : 0) +
      (bucket.essay_count > 0 ? 1 : 0);
    if (activeKinds > 1) {
      bucket.type = 'hybrid';
    } else if (bucket.essay_count > 0) {
      bucket.type = 'essay';
    } else if (bucket.coding_count > 0) {
      bucket.type = 'coding';
    } else if (bucket.aptitude_count > 0) {
      bucket.type = 'aptitude';
    } else if (bucket.mcq_count > 0) {
      bucket.type = 'mcq';
    }
  }

  return Array.from(grouped.values());
}
