import { Request, Response } from 'express';
import crypto from 'crypto';
import { supabase } from '../db/supabase';
import { recordAuditLog } from '../middleware/auditLog';
import { normalizeDifficulty, normalizeQuestionType } from '../utils/questionNormalize';
import { invalidateExamCaches } from './examCodeController';

interface SavedPaperItemSnapshot {
  id: string;
  paper_id: string;
  source_question_id?: string | null;
  question_order: number;
  section: string;
  topic?: string;
  question_type: string;
  question_text: string;
  option_a?: string | null;
  option_b?: string | null;
  option_c?: string | null;
  option_d?: string | null;
  correct_answer?: string | null;
  marks: number;
  difficulty: string;
  explanation?: string | null;
  diagram_url?: string | null;
  pinned_options?: string[];
  word_limit_min?: number;
  word_limit_max?: number;
  starter_code?: string | null;
  test_cases?: any[];
}

export interface SavedPaperRecord {
  id: string;
  title: string;
  description?: string;
  college_id?: string | null;
  department?: string | null;
  category?: string | null;
  section?: string | null;
  topic?: string | null;
  total_questions: number;
  total_marks: number;
  duration_minutes: number;
  section_meta?: any[];
  is_archived: boolean;
  created_by?: string;
  source_paper_id?: string | null;
  source_exam_code?: string | null;
  created_at: string;
  updated_at: string;
  items?: SavedPaperItemSnapshot[];
}

const FALLBACK_KEY = 'saved_question_papers_v1';
let fallbackMemoryCache: SavedPaperRecord[] | null = null;

async function loadFallbackPapers(): Promise<SavedPaperRecord[]> {
  try {
    const { data, error } = await supabase
      .from('platform_settings')
      .select('setting_value')
      .eq('setting_key', FALLBACK_KEY)
      .maybeSingle();
    if (!error && Array.isArray(data?.setting_value)) {
      fallbackMemoryCache = data.setting_value;
      return data.setting_value;
    }
  } catch { }
  try {
    const { data: logRow, error: logErr } = await supabase
      .from('audit_log')
      .select('id, payload')
      .eq('action', 'SAVED_QUESTION_PAPERS_STORE')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!logErr && Array.isArray((logRow as any)?.payload?.papers)) {
      fallbackMemoryCache = (logRow as any).payload.papers;
      return (logRow as any).payload.papers;
    }
  } catch { }
  return fallbackMemoryCache ? [...fallbackMemoryCache] : [];
}

async function saveFallbackPapers(list: SavedPaperRecord[]): Promise<void> {
  fallbackMemoryCache = list;
  const nowIso = new Date().toISOString();
  try {
    const { error } = await supabase.from('platform_settings').upsert({
      setting_key: FALLBACK_KEY,
      setting_value: list,
      updated_at: nowIso,
    }, { onConflict: 'setting_key' });
    if (!error) return;
  } catch { }
  try {
    const { data: existingRow } = await supabase
      .from('audit_log')
      .select('id')
      .eq('action', 'SAVED_QUESTION_PAPERS_STORE')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (existingRow?.id) {
      if (list.length === 0) {
        await supabase.from('audit_log').delete().eq('id', existingRow.id);
      } else {
        await supabase.from('audit_log').update({ payload: { papers: list } }).eq('id', existingRow.id);
      }
    } else if (list.length > 0) {
      await supabase.from('audit_log').insert({
        admin_id: 'system',
        action: 'SAVED_QUESTION_PAPERS_STORE',
        target_table: 'question_papers',
        target_id: FALLBACK_KEY,
        payload: { papers: list },
        created_at: nowIso,
      });
    }
  } catch { }
}

function isMissingTableError(err: any): boolean {
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  return code === '42P01' || code === 'PGRST205' || msg.includes('question_papers') || msg.includes('does not exist');
}

function buildSnapshotItem(raw: any, paperId: string, orderIdx: number): SavedPaperItemSnapshot {
  const qTypeRaw = String(raw.question_type || raw.type || 'mcq').toLowerCase();
  const isEssay = qTypeRaw === 'essay' || qTypeRaw === 'writing';
  return {
    id: crypto.randomUUID(),
    paper_id: paperId,
    source_question_id: raw.source_question_id || raw.id || null,
    question_order: orderIdx,
    section: String(raw.section || raw.module_name || raw.topic || 'General').trim() || 'General',
    topic: raw.topic ? String(raw.topic).trim() : 'General',
    question_type: qTypeRaw,
    question_text: String(raw.question_text || raw.question || '').trim(),
    option_a: raw.option_a ?? (Array.isArray(raw.options) ? raw.options[0] : null) ?? null,
    option_b: raw.option_b ?? (Array.isArray(raw.options) ? raw.options[1] : null) ?? null,
    option_c: raw.option_c ?? (Array.isArray(raw.options) ? raw.options[2] : null) ?? null,
    option_d: raw.option_d ?? (Array.isArray(raw.options) ? raw.options[3] : null) ?? null,
    correct_answer: raw.correct_answer || raw.correct_option || 'A',
    marks: isEssay ? 0 : (Number(raw.marks) || 1),
    difficulty: normalizeDifficulty(raw.difficulty),
    explanation: raw.explanation || null,
    diagram_url: raw.diagram_url || raw.image_url || null,
    pinned_options: Array.isArray(raw.pinned_options) ? raw.pinned_options : [],
    word_limit_min: raw.word_limit_min ? Number(raw.word_limit_min) : (isEssay ? 150 : undefined),
    word_limit_max: raw.word_limit_max ? Number(raw.word_limit_max) : (isEssay ? 200 : undefined),
    starter_code: raw.starter_code || raw.code || null,
    test_cases: Array.isArray(raw.test_cases) ? raw.test_cases : [],
  };
}

/**
 * GET /api/admin/question-papers
 */
export async function listQuestionPapers(req: Request, res: Response): Promise<void> {
  const { college_id, department, category, section, topic, archived = 'active', search } = req.query;

  let papers: SavedPaperRecord[] = [];
  const { data, error } = await supabase
    .from('question_papers')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    if (!isMissingTableError(error)) {
      res.status(500).json({ success: false, error: error.message });
      return;
    }
    papers = await loadFallbackPapers();
  } else {
    papers = (data || []) as SavedPaperRecord[];
  }

  const filtered = papers.filter((p) => {
    if (archived === 'active' && p.is_archived) return false;
    if (archived === 'archived' && !p.is_archived) return false;
    if (college_id && college_id !== 'all' && String(p.college_id || '') !== String(college_id)) return false;
    if (department && department !== 'all' && String(p.department || '').toLowerCase() !== String(department).toLowerCase()) return false;
    if (category && category !== 'all' && String(p.category || '').toLowerCase() !== String(category).toLowerCase()) return false;
    if (section && section !== 'all' && String(p.section || '').toLowerCase() !== String(section).toLowerCase()) return false;
    if (topic && topic !== 'all' && String(p.topic || '').toLowerCase() !== String(topic).toLowerCase()) return false;
    if (search && String(search).trim()) {
      const s = String(search).toLowerCase().trim();
      const hay = `${p.title || ''} ${p.description || ''} ${p.department || ''} ${p.category || ''} ${p.section || ''} ${p.topic || ''}`.toLowerCase();
      if (!hay.includes(s)) return false;
    }
    return true;
  });

  // Enrich each saved paper with real "used_in_exams_count"
  let usageCounts = new Map<string, number>();
  try {
    const { data: examRows, error: exUseErr } = await supabase
      .from('exam_codes')
      .select('exam_code, paper_id');
    if (!exUseErr && Array.isArray(examRows)) {
      for (const ex of examRows) {
        const pid = String((ex as any)?.paper_id || (ex as any)?.source_paper_id || (ex as any)?.question_paper_id || '').trim();
        if (pid) usageCounts.set(pid, (usageCounts.get(pid) || 0) + 1);
      }
    }
  } catch { /* non-blocking usage count */ }

  const enriched = filtered.map((p) => ({
    ...p,
    used_in_exams_count: usageCounts.get(String(p.id)) || (p.source_exam_code ? 1 : 0),
  }));

  res.json({ success: true, papers: enriched, total: enriched.length });
}

/**
 * GET /api/admin/question-papers/:id
 * Returns saved paper + student-safe preview questions (without leaking answer keys when ?preview=student).
 */
export async function getQuestionPaperDetail(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || '').trim();
  const isStudentPreview = req.query.preview === 'student';

  let paper: SavedPaperRecord | null = null;
  let items: SavedPaperItemSnapshot[] = [];

  const { data: row, error } = await supabase
    .from('question_papers')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error && isMissingTableError(error)) {
    const all = await loadFallbackPapers();
    const match = all.find((p) => String(p.id) === id);
    if (match) {
      paper = match;
      items = Array.isArray(match.items) ? match.items : [];
    }
  } else if (row) {
    paper = row as SavedPaperRecord;
    const { data: itemRows } = await supabase
      .from('question_paper_items')
      .select('*')
      .eq('paper_id', id)
      .order('question_order', { ascending: true });
    items = (itemRows || []) as SavedPaperItemSnapshot[];
  }

  if (!paper) {
    res.status(404).json({ success: false, error: 'Saved question paper not found' });
    return;
  }

  const sanitizedItems = isStudentPreview
    ? items.map((it) => {
        const { correct_answer: _ca, explanation: _ex, ...safe } = it;
        return safe;
      })
    : items;

  res.json({ success: true, paper, items: sanitizedItems });
}

/**
 * POST /api/admin/question-papers
 * Saves an immutable snapshot of bank or explicit questions as a reusable paper.
 */
export async function createQuestionPaper(req: Request, res: Response): Promise<void> {
  const body = req.body || {};
  const title = String(body.title || '').trim();
  if (!title) {
    res.status(400).json({ success: false, error: 'Paper title is required' });
    return;
  }

  let sourceQuestions: any[] = Array.isArray(body.questions) ? body.questions : [];
  if (sourceQuestions.length === 0 && Array.isArray(body.question_ids) && body.question_ids.length > 0) {
    const { data: ecRows } = await supabase
      .from('questions_ec')
      .select('*')
      .in('id', body.question_ids);
    const { data: bankRows } = await supabase
      .from('questions')
      .select('*')
      .in('id', body.question_ids);
    const byId = new Map<string, any>();
    for (const r of bankRows || []) byId.set(String(r.id), r);
    for (const r of ecRows || []) byId.set(String(r.id), r);
    sourceQuestions = body.question_ids.map((qid: any) => byId.get(String(qid))).filter(Boolean);
  }

  if (sourceQuestions.length === 0) {
    res.status(400).json({ success: false, error: 'Include at least 1 question to save a reusable paper' });
    return;
  }

  const paperId = crypto.randomUUID();
  const snapshots = sourceQuestions.map((q, idx) => buildSnapshotItem(q, paperId, idx));
  const totalMarks = snapshots.reduce((sum, s) => sum + (s.question_type === 'essay' ? 0 : (Number(s.marks) || 0)), 0);
  const nowIso = new Date().toISOString();

  const paperRecord: SavedPaperRecord = {
    id: paperId,
    title,
    description: String(body.description || '').trim() || undefined,
    college_id: body.college_id ? String(body.college_id) : null,
    department: body.department ? String(body.department).trim() : null,
    category: body.category ? String(body.category).trim() : null,
    section: body.section ? String(body.section).trim() : (snapshots[0]?.section || null),
    topic: body.topic ? String(body.topic).trim() : (snapshots[0]?.topic || null),
    total_questions: snapshots.length,
    total_marks: totalMarks,
    duration_minutes: Number(body.duration_minutes || 120),
    section_meta: Array.isArray(body.section_meta) ? body.section_meta : [],
    is_archived: false,
    created_by: String(req.admin?.name || req.admin?.staff_id || 'admin'),
    source_paper_id: null,
    created_at: nowIso,
    updated_at: nowIso,
  };

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  let { error: insertPaperErr } = await supabase.from('question_papers').insert(paperRecord);
  if (insertPaperErr && String(insertPaperErr.code || '') === '22P02') {
    // Graceful compatibility if live question_papers.college_id is currently UUID while colleges.id is integer
    const sanitizedPaper = {
      ...paperRecord,
      college_id: paperRecord.college_id && UUID_RE.test(paperRecord.college_id) ? paperRecord.college_id : null,
    };
    const retry = await supabase.from('question_papers').insert(sanitizedPaper);
    insertPaperErr = retry.error;
    if (!insertPaperErr) {
      Object.assign(paperRecord, sanitizedPaper);
    }
  }
  if (insertPaperErr && isMissingTableError(insertPaperErr)) {
    const existing = await loadFallbackPapers();
    existing.unshift({ ...paperRecord, items: snapshots });
    await saveFallbackPapers(existing);
  } else if (insertPaperErr) {
    res.status(500).json({ success: false, error: insertPaperErr.message });
    return;
  } else {
    let { error: itemsErr } = await supabase.from('question_paper_items').insert(snapshots);
    if (itemsErr && String(itemsErr.code || '') === '22P02') {
      const sanitizedItems = snapshots.map((it) => ({
        ...it,
        source_question_id: it.source_question_id && UUID_RE.test(String(it.source_question_id)) ? it.source_question_id : null,
      }));
      const retryItems = await supabase.from('question_paper_items').insert(sanitizedItems);
      itemsErr = retryItems.error;
    }
    if (itemsErr) {
      res.status(500).json({ success: false, error: itemsErr.message });
      return;
    }
  }

  if (req.admin) recordAuditLog(req.admin, 'CREATE_QUESTION_PAPER', 'question_papers', paperId, { title, total_questions: snapshots.length }, req).catch(() => {});
  res.status(201).json({ success: true, paper: paperRecord, items: snapshots });
}

/**
 * POST /api/admin/question-papers/:id/duplicate
 */
export async function duplicateQuestionPaper(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || '').trim();
  const newTitle = req.body?.title ? String(req.body.title).trim() : undefined;

  let origPaper: SavedPaperRecord | null = null;
  let origItems: SavedPaperItemSnapshot[] = [];

  const { data: row, error } = await supabase.from('question_papers').select('*').eq('id', id).maybeSingle();
  if (error && isMissingTableError(error)) {
    const all = await loadFallbackPapers();
    const match = all.find((p) => String(p.id) === id);
    if (match) {
      origPaper = match;
      origItems = Array.isArray(match.items) ? match.items : [];
    }
  } else if (row) {
    origPaper = row as SavedPaperRecord;
    const { data: iRows } = await supabase.from('question_paper_items').select('*').eq('paper_id', id).order('question_order', { ascending: true });
    origItems = (iRows || []) as SavedPaperItemSnapshot[];
  }

  if (!origPaper) {
    res.status(404).json({ success: false, error: 'Paper not found to duplicate' });
    return;
  }

  const cloneId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const clonedItems = origItems.map((it, idx) => ({ ...it, id: crypto.randomUUID(), paper_id: cloneId, question_order: idx }));
  const clonedPaper: SavedPaperRecord = {
    ...origPaper,
    id: cloneId,
    title: newTitle || `Copy of ${origPaper.title}`,
    is_archived: false,
    source_paper_id: origPaper.id,
    created_at: nowIso,
    updated_at: nowIso,
  };
  delete (clonedPaper as any).items;

  if (error && isMissingTableError(error)) {
    const all = await loadFallbackPapers();
    all.unshift({ ...clonedPaper, items: clonedItems });
    await saveFallbackPapers(all);
  } else {
    const { error: pErr } = await supabase.from('question_papers').insert(clonedPaper);
    if (pErr) {
      res.status(500).json({ success: false, error: pErr.message });
      return;
    }
    if (clonedItems.length > 0) {
      await supabase.from('question_paper_items').insert(clonedItems);
    }
  }

  if (req.admin) recordAuditLog(req.admin, 'DUPLICATE_QUESTION_PAPER', 'question_papers', cloneId, { source_paper_id: id }, req).catch(() => {});
  res.status(201).json({ success: true, paper: clonedPaper, items: clonedItems });
}

/**
 * PATCH /api/admin/question-papers/:id/archive
 */
export async function archiveQuestionPaper(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || '').trim();
  const archived = req.body?.archived !== false;

  const { data, error } = await supabase
    .from('question_papers')
    .update({ is_archived: archived, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select('*')
    .maybeSingle();

  if (error && isMissingTableError(error)) {
    const all = await loadFallbackPapers();
    const idx = all.findIndex((p) => String(p.id) === id);
    if (idx === -1) {
      res.status(404).json({ success: false, error: 'Paper not found' });
      return;
    }
    all[idx].is_archived = archived;
    all[idx].updated_at = new Date().toISOString();
    await saveFallbackPapers(all);
    res.json({ success: true, paper: all[idx] });
    return;
  }

  if (error || !data) {
    res.status(404).json({ success: false, error: error?.message || 'Paper not found' });
    return;
  }

  res.json({ success: true, paper: data });
}

/**
 * PATCH /api/admin/question-papers/:id
 * Edits saved paper metadata and/or replaces saved snapshot questions cleanly.
 */
export async function updateQuestionPaper(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || '').trim();
  const { title, description, college_id, department, category, section, topic, duration_minutes, total_marks, section_meta, questions } = req.body || {};

  const { data: existing, error } = await supabase.from('question_papers').select('*').eq('id', id).maybeSingle();
  if (error && !isMissingTableError(error)) {
    res.status(500).json({ success: false, error: error.message });
    return;
  }

  let paperRecord: any = existing;
  let usingFallback = false;
  if (!paperRecord && (!error || isMissingTableError(error))) {
    const list = await loadFallbackPapers();
    paperRecord = list.find((p) => p.id === id) || null;
    if (paperRecord) usingFallback = true;
  }

  if (!paperRecord) {
    res.status(404).json({ success: false, error: 'Saved question paper not found' });
    return;
  }

  const normalizedQs = Array.isArray(questions)
    ? questions.map((raw, idx) => buildSnapshotItem(raw, id, idx + 1))
    : null;

  const computedMarks = normalizedQs
    ? normalizedQs.reduce((sum, q) => sum + (q.question_type === 'essay' ? 0 : (Number(q.marks) || 1)), 0)
    : Number(total_marks ?? paperRecord.total_marks ?? 0);

  const updates: Record<string, any> = {
    title: title !== undefined ? String(title).trim() || paperRecord.title : paperRecord.title,
    description: description !== undefined ? description : paperRecord.description,
    college_id: college_id !== undefined ? (college_id ? String(college_id) : null) : paperRecord.college_id,
    department: department !== undefined ? String(department || '').trim().toUpperCase() || null : paperRecord.department,
    category: category !== undefined ? String(category || '').trim() || null : paperRecord.category,
    section: section !== undefined ? section : paperRecord.section,
    topic: topic !== undefined ? topic : paperRecord.topic,
    duration_minutes: duration_minutes !== undefined ? Number(duration_minutes) || 60 : paperRecord.duration_minutes,
    total_marks: Number(total_marks !== undefined ? total_marks : computedMarks) || 0,
    ...(normalizedQs ? { total_questions: normalizedQs.length } : {}),
    ...(Array.isArray(section_meta) ? { section_meta } : {}),
    updated_at: new Date().toISOString(),
  };

  if (usingFallback || (error && isMissingTableError(error))) {
    const list = await loadFallbackPapers();
    const idx = list.findIndex((p) => p.id === id);
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...updates, ...(normalizedQs ? { items: normalizedQs } : {}) };
      await saveFallbackPapers(list);
      res.json({ success: true, paper: list[idx], message: 'Saved question paper updated cleanly.' });
      return;
    }
  }

  await supabase.from('question_papers').update(updates).eq('id', id);
  if (normalizedQs && normalizedQs.length > 0) {
    await supabase.from('question_paper_items').delete().eq('paper_id', id);
    await supabase.from('question_paper_items').insert(
      normalizedQs.map((item) => ({ ...item, paper_id: id }))
    );
  }

  res.json({ success: true, paper: { ...paperRecord, ...updates }, message: 'Saved question paper updated cleanly.' });
}

/**
 * Automatically snapshots any uploaded or newly created exam paper into the
 * reusable Exam Paper Library.
 */
export async function autoSaveExamPaperSnapshot(params: {
  sourceExamCode: string;
  title: string;
  collegeId?: any;
  department?: string | null;
  category?: string | null;
  sectionMeta?: any[];
  durationMinutes?: number;
  questions: any[];
  createdBy?: string;
}): Promise<void> {
  if (!Array.isArray(params.questions) || params.questions.length === 0) return;
  const codeUpper = String(params.sourceExamCode || '').trim().toUpperCase();
  if (!codeUpper) return;

  try {
    const draftId = crypto.randomUUID();
    const items = params.questions.map((raw, idx) => buildSnapshotItem(raw, draftId, idx + 1));
    const totalMarks = items.reduce((sum, q) => sum + (q.question_type === 'essay' ? 0 : (Number(q.marks) || 1)), 0);
    const paperTitle = String(params.title || codeUpper).trim();
    const nowIso = new Date().toISOString();

    const { data: existing, error: findErr } = await supabase
      .from('question_papers')
      .select('id')
      .eq('source_exam_code', codeUpper)
      .maybeSingle();

    if (findErr && isMissingTableError(findErr)) {
      const list = await loadFallbackPapers();
      const idx = list.findIndex((p) => String(p.source_exam_code || '').toUpperCase() === codeUpper);
      const record: SavedPaperRecord = {
        id: idx >= 0 ? list[idx].id : `paper_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        title: paperTitle,
        description: `Auto-saved paper from exam ${codeUpper}`,
        college_id: params.collegeId ? String(params.collegeId) : null,
        department: params.department ? String(params.department).toUpperCase() : null,
        category: params.category || 'Exam Paper',
        source_exam_code: codeUpper,
        section: items[0]?.section || 'General',
        topic: items[0]?.topic || 'Mixed',
        total_questions: items.length,
        total_marks: totalMarks,
        duration_minutes: Number(params.durationMinutes || 60),
        section_meta: Array.isArray(params.sectionMeta) ? params.sectionMeta : [],
        is_archived: false,
        created_by: params.createdBy || 'admin',
        created_at: nowIso,
        updated_at: nowIso,
        items: items.map((it) => ({ ...it, paper_id: idx >= 0 ? list[idx].id : draftId })),
      };
      if (idx >= 0) list[idx] = record;
      else list.unshift(record);
      await saveFallbackPapers(list);
      return;
    }

    if (existing?.id) {
      await supabase
        .from('question_papers')
        .update({
          title: paperTitle,
          total_questions: items.length,
          total_marks: totalMarks,
          ...(Array.isArray(params.sectionMeta) && params.sectionMeta.length > 0 ? { section_meta: params.sectionMeta } : {}),
          updated_at: nowIso,
        })
        .eq('id', existing.id);
      await supabase.from('question_paper_items').delete().eq('paper_id', existing.id);
      await supabase.from('question_paper_items').insert(items.map((it) => ({ ...it, paper_id: existing.id })));
      return;
    }

    const paperId = draftId;
    const row: Record<string, any> = {
      id: paperId,
      title: paperTitle,
      description: `Auto-saved paper from exam ${codeUpper}`,
      college_id: params.collegeId ?? null,
      department: params.department ? String(params.department).toUpperCase() : null,
      category: params.category || 'Exam Paper',
      source_exam_code: codeUpper,
      section: items[0]?.section || 'General',
      topic: items[0]?.topic || 'Mixed',
      total_questions: items.length,
      total_marks: totalMarks,
      duration_minutes: Number(params.durationMinutes || 60),
      section_meta: Array.isArray(params.sectionMeta) ? params.sectionMeta : [],
      is_archived: false,
      created_by: params.createdBy || 'admin',
      created_at: nowIso,
    };
    let { error: insErr } = await supabase.from('question_papers').insert(row);
    if (insErr && String(insErr.code || '') === '22P02') {
      const { college_id: _c, ...withoutCol } = row;
      insErr = (await supabase.from('question_papers').insert(withoutCol)).error;
    }
    if (insErr && (String(insErr.code || '') === '42703' || String(insErr.code || '') === 'PGRST204')) {
      const { source_exam_code: _s, section_meta: _sm, duration_minutes: _d, ...minimalRow } = row;
      insErr = (await supabase.from('question_papers').insert(minimalRow)).error;
    }
    if (!insErr) {
      await supabase.from('question_paper_items').insert(items.map((it) => ({ ...it, paper_id: paperId })));
    } else {
      console.warn('[AutoSaveExamPaper] DB insert failed, storing in fallback library:', insErr.message);
      const list = await loadFallbackPapers();
      const idx = list.findIndex((p) => String(p.source_exam_code || '').toUpperCase() === codeUpper);
      const record: SavedPaperRecord = {
        id: idx >= 0 ? list[idx].id : paperId,
        title: paperTitle,
        description: `Auto-saved paper from exam ${codeUpper}`,
        college_id: params.collegeId ? String(params.collegeId) : null,
        department: params.department ? String(params.department).toUpperCase() : null,
        category: params.category || 'Exam Paper',
        source_exam_code: codeUpper,
        section: items[0]?.section || 'General',
        topic: items[0]?.topic || 'Mixed',
        total_questions: items.length,
        total_marks: totalMarks,
        duration_minutes: Number(params.durationMinutes || 60),
        section_meta: Array.isArray(params.sectionMeta) ? params.sectionMeta : [],
        is_archived: false,
        created_by: params.createdBy || 'admin',
        created_at: nowIso,
        updated_at: nowIso,
        items: items.map((it) => ({ ...it, paper_id: idx >= 0 ? list[idx].id : paperId })),
      };
      if (idx >= 0) list[idx] = record;
      else list.unshift(record);
      await saveFallbackPapers(list);
    }
  } catch (err: any) {
    console.warn('[AutoSaveExamPaper] Non-fatal notice:', err?.message);
  }
}

/**
 * POST /api/admin/question-papers/:id/apply-to-exam
 * Clones snapshot questions into questions_ec for a target exam without mutating bank or past exams.
 */
export async function applyQuestionPaperToExam(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || '').trim();
  const examCode = String(req.body?.exam_code || '').toUpperCase().trim();
  if (!examCode) {
    res.status(400).json({ success: false, error: 'Target exam_code is required' });
    return;
  }

  let paper: SavedPaperRecord | null = null;
  let items: SavedPaperItemSnapshot[] = [];

  const { data: row, error } = await supabase.from('question_papers').select('*').eq('id', id).maybeSingle();
  if (error && isMissingTableError(error)) {
    const all = await loadFallbackPapers();
    const match = all.find((p) => String(p.id) === id);
    if (match) {
      paper = match;
      items = Array.isArray(match.items) ? match.items : [];
    }
  } else if (row) {
    paper = row as SavedPaperRecord;
    const { data: iRows } = await supabase.from('question_paper_items').select('*').eq('paper_id', id).order('question_order', { ascending: true });
    items = (iRows || []) as SavedPaperItemSnapshot[];
  }

  if (!paper || items.length === 0) {
    res.status(404).json({ success: false, error: 'Saved question paper or its questions not found' });
    return;
  }

  const ecRows = items.map((it, idx) => {
    const { dbType } = normalizeQuestionType(it.question_type || 'mcq');
    return {
      exam_code: examCode,
      section: it.section || 'General',
      topic: it.topic || 'General',
      question_type: dbType,
      question: it.question_text,
      question_text: it.question_text,
      option_a: it.option_a,
      option_b: it.option_b,
      option_c: it.option_c,
      option_d: it.option_d,
      correct_answer: it.correct_answer || 'A',
      marks: dbType === 'essay' ? 0 : (Number(it.marks) || 1),
      difficulty: normalizeDifficulty(it.difficulty),
      explanation: it.explanation || null,
      diagram_url: it.diagram_url || null,
      pinned_options: Array.isArray(it.pinned_options) ? it.pinned_options : [],
      word_limit_min: it.word_limit_min,
      word_limit_max: it.word_limit_max,
      starter_code: it.starter_code || null,
      test_cases: Array.isArray(it.test_cases) ? it.test_cases : [],
      display_order: idx + 1,
      snapshot_source_id: it.source_question_id || it.id,
      paper_id: paper!.id,
    };
  });

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  let { error: insErr } = await supabase.from('questions_ec').insert(ecRows);
  if (insErr && String(insErr.code || '') === '22P02') {
    const uuidSafeRows = ecRows.map((r) => ({
      ...r,
      snapshot_source_id: r.snapshot_source_id && UUID_RE.test(String(r.snapshot_source_id)) ? r.snapshot_source_id : null,
      paper_id: r.paper_id && UUID_RE.test(String(r.paper_id)) ? r.paper_id : null,
    }));
    const retryUuid = await supabase.from('questions_ec').insert(uuidSafeRows);
    insErr = retryUuid.error;
  }
  if (insErr && (String(insErr.code || '') === '42703' || String(insErr.code || '') === 'PGRST204')) {
    const trimmedRows = ecRows.map(({ pinned_options: _po, word_limit_min: _wl1, word_limit_max: _wl2, snapshot_source_id: _ss, paper_id: _pid, ...rest }) => rest);
    const retry = await supabase.from('questions_ec').insert(trimmedRows);
    insErr = retry.error;
  }

  if (insErr) {
    res.status(500).json({ success: false, error: insErr.message });
    return;
  }

  const totalMarks = ecRows.reduce((acc, r) => acc + (r.question_type === 'essay' ? 0 : Number(r.marks || 0)), 0);
  const ecMetaUpdate: Record<string, any> = {
    total_questions: ecRows.length,
    total_marks: totalMarks,
    ...(Array.isArray(paper.section_meta) && paper.section_meta.length > 0 ? { section_meta: paper.section_meta } : {}),
    paper_id: paper.id,
    source_paper_id: paper.id,
  };
  let { error: ecMetaErr } = await supabase
    .from('exam_codes')
    .update(ecMetaUpdate)
    .eq('exam_code', examCode);
  if (ecMetaErr && (String(ecMetaErr.code || '') === '42703' || String(ecMetaErr.code || '') === 'PGRST204' || String(ecMetaErr.code || '') === '22P02')) {
    const { source_paper_id: _sp, paper_id: _pp, ...minimalMeta } = ecMetaUpdate;
    await supabase.from('exam_codes').update(minimalMeta).eq('exam_code', examCode);
  }

  invalidateExamCaches(examCode);
  res.json({
    success: true,
    applied_questions: ecRows.length,
    total_marks: totalMarks,
    exam_code: examCode,
    paper_id: paper.id,
  });
}
