import { Request, Response } from 'express';
import * as XLSX from 'xlsx';
import { supabase } from '../db/supabase';
import { autoSaveExamPaperSnapshot } from './questionPaperController';

/**
 * GET /api/admin/exam-codes/:code/export-paper
 * Downloads all questions of an exam code (`questions_ec`) as a ready-to-reuse .xlsx file
 * matching the LogicWhile LiRE Excel importer columns (section, dual timers, marks, options, answer, diagram, coding).
 */
export async function exportExamCodePaperXlsx(req: Request, res: Response): Promise<void> {
  const code = String(req.params.code || '').trim().toUpperCase();
  if (!code) {
    res.status(400).json({ success: false, error: 'Exam code is required' });
    return;
  }

  try {
    const [{ data: ec }, { data: questions, error: qErr }] = await Promise.all([
      supabase.from('exam_codes').select('exam_code, exam_name, section_meta, duration_minutes').eq('exam_code', code).maybeSingle(),
      supabase.from('questions_ec').select('*').eq('exam_code', code).order('id', { ascending: true }),
    ]);

    if (qErr) {
      res.status(500).json({ success: false, error: qErr.message });
      return;
    }
    if (!questions || questions.length === 0) {
      res.status(404).json({ success: false, error: `No questions found for exam code ${code}.` });
      return;
    }

    const secDurMap = new Map<string, { duration?: number; qTimer?: number }>();
    if (Array.isArray(ec?.section_meta)) {
      for (const sm of ec.section_meta) {
        const key = String(sm?.name || '').trim().toLowerCase();
        if (!key) continue;
        secDurMap.set(key, {
          duration: sm?.duration_minutes ? Number(sm.duration_minutes) : undefined,
          qTimer: sm?.question_timer_seconds ? Number(sm.question_timer_seconds) : undefined,
        });
      }
    }

    const rows = questions.map((q: any) => {
      const secName = String(q.section || 'General').trim();
      const sm = secDurMap.get(secName.toLowerCase());
      return {
        Section: secName,
        'Section Duration (Min)': q.section_duration_minutes ?? sm?.duration ?? '',
        'Question Timer (Sec)': q.question_timer_seconds ?? sm?.qTimer ?? '',
        Type: q.question_type || 'mcq',
        Marks: Number(q.marks ?? (q.question_type === 'essay' ? 0 : 1)),
        Difficulty: q.difficulty || 'Medium',
        Topic: q.topic || '',
        Question: q.question_text || q.question || '',
        'Option A': q.option_a ?? '',
        'Option B': q.option_b ?? '',
        'Option C': q.option_c ?? '',
        'Option D': q.option_d ?? '',
        'Correct Answer': q.correct_answer ?? '',
        Explanation: q.explanation ?? '',
        'Image Reference': q.diagram_url ?? q.image_url ?? '',
        'Starter Code': q.starter_code ?? '',
        'Test Cases': Array.isArray(q.test_cases) && q.test_cases.length > 0 ? JSON.stringify(q.test_cases) : '',
      };
    });

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, 'Questions');
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

    const safeName = String(ec?.exam_name || code)
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .slice(0, 48);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${code}_${safeName}_Paper.xlsx"`);
    res.send(buffer);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to export exam paper' });
  }
}

/**
 * POST /api/admin/exam-codes/:code/save-to-library
 * Idempotently saves an existing exam code's questions into the reusable Question Paper Library
 * (`question_papers` + `question_paper_items`) and links `exam_codes.paper_id`.
 */
export async function saveExamCodeToPaperLibrary(req: Request, res: Response): Promise<void> {
  const code = String(req.params.code || '').trim().toUpperCase();
  if (!code) {
    res.status(400).json({ success: false, error: 'Exam code is required' });
    return;
  }

  try {
    const [{ data: ec }, { data: questions, error: qErr }] = await Promise.all([
      supabase.from('exam_codes').select('*').eq('exam_code', code).maybeSingle(),
      supabase.from('questions_ec').select('*').eq('exam_code', code).order('id', { ascending: true }),
    ]);

    if (qErr) {
      res.status(500).json({ success: false, error: qErr.message });
      return;
    }
    if (!ec) {
      res.status(404).json({ success: false, error: `Exam code ${code} not found.` });
      return;
    }
    if (!questions || questions.length === 0) {
      res.status(400).json({ success: false, error: `Exam code ${code} has 0 questions. Upload questions first.` });
      return;
    }

    await autoSaveExamPaperSnapshot({
      sourceExamCode: code,
      title: String(ec.exam_name || `Exam Paper ${code}`).trim(),
      collegeId: ec.college_id ?? null,
      department: ec.branch || null,
      sectionMeta: Array.isArray(ec.section_meta) ? ec.section_meta : [],
      durationMinutes: Number(ec.duration_minutes || 60),
      questions,
      createdBy: req.admin?.sub || 'admin',
    });

    // Resolve saved paper id and link exam_codes.paper_id
    const { data: paper } = await supabase
      .from('question_papers')
      .select('id, title, total_questions, total_marks')
      .eq('source_exam_code', code)
      .maybeSingle();

    if (paper?.id && !ec.paper_id) {
      await supabase.from('exam_codes').update({ paper_id: paper.id }).eq('exam_code', code);
    }

    res.json({
      success: true,
      paper_id: paper?.id || ec.paper_id || null,
      title: paper?.title || ec.exam_name || code,
      question_count: questions.length,
      message: `Saved "${ec.exam_name || code}" (${questions.length} questions) to the reusable Paper Library.`,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to save paper to library' });
  }
}
