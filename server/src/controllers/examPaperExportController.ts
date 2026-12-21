import { Request, Response } from 'express';
import { supabase } from '../db/supabase';
import { autoSaveExamPaperSnapshot } from './questionPaperController';
import {
  buildPaperXlsxBuffer,
  buildPaperPdfBuffer,
  buildPaperDocxBuffer,
  type ExportableQuestion,
  type PaperExportMeta,
} from '../services/paperExportService';

async function sendPaperInFormat(
  res: Response,
  formatRaw: string,
  meta: PaperExportMeta,
  questions: ExportableQuestion[],
): Promise<void> {
  const fmt = String(formatRaw || 'xlsx').trim().toLowerCase();
  if (fmt === 'pdf') {
    const { buffer, filename } = await buildPaperPdfBuffer(meta, questions);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
    return;
  }
  if (fmt === 'docx' || fmt === 'word' || fmt === 'doc') {
    const { buffer, filename } = await buildPaperDocxBuffer(meta, questions);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
    return;
  }
  const { buffer, filename } = buildPaperXlsxBuffer(meta, questions);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(buffer);
}

/**
 * GET /api/admin/exam-codes/:code/export-paper?format=xlsx|pdf|docx&includeKey=1
 * Downloads all questions of an exam code (`questions_ec`) as Excel (.xlsx), PDF (.pdf), or Word (.docx).
 */
export async function exportExamCodePaperXlsx(req: Request, res: Response): Promise<void> {
  const code = String(req.params.code || '').trim().toUpperCase();
  if (!code) {
    res.status(400).json({ success: false, error: 'Exam code is required' });
    return;
  }

  try {
    const [{ data: ec }, { data: questions, error: qErr }] = await Promise.all([
      supabase.from('exam_codes').select('exam_code, exam_name, branch, section_meta, duration_minutes').eq('exam_code', code).maybeSingle(),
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

    const includeAnswerKey = String(req.query.includeKey ?? '1') !== '0';
    await sendPaperInFormat(
      res,
      String(req.query.format || 'xlsx'),
      {
        title: String(ec?.exam_name || code),
        code,
        department: ec?.branch || null,
        durationMinutes: Number(ec?.duration_minutes || 60),
        sectionMeta: Array.isArray(ec?.section_meta) ? ec.section_meta : [],
        includeAnswerKey,
      },
      questions as ExportableQuestion[],
    );
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to export exam paper' });
  }
}

/**
 * GET /api/admin/question-papers/:id/export?format=xlsx|pdf|docx&includeKey=1
 * Downloads a saved reusable paper from `question_papers` + `question_paper_items` as Excel, PDF, or Word (.docx).
 */
export async function exportSavedQuestionPaper(req: Request, res: Response): Promise<void> {
  const id = String(req.params.id || '').trim();
  if (!id) {
    res.status(400).json({ success: false, error: 'Paper ID is required' });
    return;
  }

  try {
    const [{ data: paper, error: pErr }, { data: items, error: iErr }] = await Promise.all([
      supabase.from('question_papers').select('*').eq('id', id).maybeSingle(),
      supabase.from('question_paper_items').select('*').eq('paper_id', id).order('question_order', { ascending: true }),
    ]);

    if (pErr) {
      res.status(500).json({ success: false, error: pErr.message });
      return;
    }
    if (!paper) {
      res.status(404).json({ success: false, error: 'Saved question paper not found' });
      return;
    }
    if (iErr) {
      res.status(500).json({ success: false, error: iErr.message });
      return;
    }
    if (!items || items.length === 0) {
      res.status(404).json({ success: false, error: `Saved paper "${paper.title}" has 0 questions.` });
      return;
    }

    const includeAnswerKey = String(req.query.includeKey ?? '1') !== '0';
    await sendPaperInFormat(
      res,
      String(req.query.format || 'xlsx'),
      {
        title: String(paper.title || 'Saved_Paper'),
        code: paper.source_exam_code || undefined,
        department: paper.department || null,
        durationMinutes: Number(paper.duration_minutes || 60),
        sectionMeta: Array.isArray(paper.section_meta) ? paper.section_meta : [],
        includeAnswerKey,
      },
      items as ExportableQuestion[],
    );
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to export saved paper' });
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
