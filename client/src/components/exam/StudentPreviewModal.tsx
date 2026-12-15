import React, { useEffect, useState, useMemo } from 'react';
import ExamQuestionCard from './ExamQuestionCard';
import ExamCodeEditor from './ExamCodeEditor';
import AntiLeakWatermark from '../AntiLeakWatermark';
import { getAdminStudentPreview } from '../../lib/api';
import { IconAlert, IconClock, IconEye, IconCheck } from '../icons/HumanIcons';

interface StudentPreviewModalProps {
  examCode: string;
  examTitle?: string;
  onClose: () => void;
}

interface PreviewQuestionData {
  id: string;
  text: string;
  options?: string[];
  type: 'mcq' | 'code' | 'aptitude' | 'essay' | 'diagram';
  marks?: number;
  difficulty?: string;
  topic?: string;
  section?: string;
  starter_code?: string;
  code?: string;
  diagram_url?: string;
  image_url?: string;
  word_limit_min?: number;
  word_limit_max?: number;
  test_cases?: Array<{ id: string; input_text: string; expected_output?: string; is_hidden: boolean; marks?: number }>;
}

export default function StudentPreviewModal({ examCode, examTitle, onClose }: StudentPreviewModalProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [meta, setMeta] = useState<{ exam_name: string; duration_minutes: number; total_questions: number; is_launched: boolean } | null>(null);
  const [questions, setQuestions] = useState<PreviewQuestionData[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, number>>({});
  const [textAnswers, setTextAnswers] = useState<Record<string, string>>({});

  const sectionTabs = useMemo(() => {
    const map = new Map<string, number[]>();
    questions.forEach((q, idx) => {
      const sec = (q.section || q.topic || 'General').trim() || 'General';
      if (!map.has(sec)) map.set(sec, []);
      map.get(sec)!.push(idx);
    });
    return Array.from(map.entries());
  }, [questions]);

  const loadPreview = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await getAdminStudentPreview(examCode);
      if (res.data?.success) {
        setMeta(res.data.exam);
        setQuestions(Array.isArray(res.data.questions) ? res.data.questions : []);
        setCurrentIndex(0);
      } else {
        setError(res.data?.error || 'Could not load student preview.');
      }
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Failed to fetch exam preview.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPreview();
  }, [examCode]);

  const currentQuestion = questions[currentIndex];

  return (
    <div
      className="modal-overlay"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        background: 'rgba(2, 6, 23, 0.85)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'relative',
          width: '100%',
          maxWidth: currentQuestion?.type === 'code' ? 1240 : 1040,
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          background: '#080E1E',
          border: '1px solid rgba(234, 168, 18, 0.35)',
          borderRadius: 16,
          overflow: 'hidden',
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.65)',
        }}
      >
        {/* Top Simulated Student Header */}
        <div
          style={{
            padding: '14px 22px',
            background: 'linear-gradient(90deg, rgba(15, 23, 42, 0.98) 0%, rgba(30, 58, 138, 0.45) 100%)',
            borderBottom: '1px solid rgba(255, 255, 255, 0.1)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 10px',
                borderRadius: 999,
                background: 'rgba(56, 189, 248, 0.16)',
                border: '1px solid rgba(56, 189, 248, 0.4)',
                color: '#38BDF8',
                fontSize: '0.72rem',
                fontWeight: 800,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
              }}
            >
              <IconEye size={13} color="#38BDF8" />
              Preview as Student
            </span>
            <div>
              <div style={{ fontWeight: 800, fontSize: '1rem', color: '#f8fafc' }}>
                {meta?.exam_name || examTitle || examCode}
              </div>
              <div style={{ fontSize: '0.76rem', color: '#94a3b8', fontFamily: 'monospace' }}>
                {examCode} &bull; {questions.length} Question{questions.length === 1 ? '' : 's'} &bull; Answers hidden
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 12px',
                borderRadius: 8,
                background: 'rgba(15, 23, 42, 0.8)',
                border: '1px solid rgba(245, 158, 11, 0.35)',
                color: '#fbbf24',
                fontSize: '0.82rem',
                fontWeight: 800,
                fontFamily: 'monospace',
              }}
            >
              <IconClock size={14} color="#fbbf24" />
              {meta?.duration_minutes || 60}:00
            </div>
            <button
              type="button"
              onClick={onClose}
              className="btn btn-outline btn-sm"
              style={{ padding: '6px 14px', fontWeight: 700 }}
            >
              Close Preview
            </button>
          </div>
        </div>

        {/* Body */}
        <div style={{ flex: 1, overflowY: 'auto', padding: 24 }}>
          {loading ? (
            <div style={{ padding: '60px 20px', textAlign: 'center', color: '#94a3b8' }}>
              <div className="btn-spinner" style={{ width: 28, height: 28, margin: '0 auto 12px' }} />
              <div style={{ fontWeight: 700 }}>Loading candidate exam view...</div>
            </div>
          ) : error ? (
            <div style={{ padding: 24, borderRadius: 12, background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.35)', color: '#fca5a5', textAlign: 'center' }}>
              <IconAlert size={24} color="#ef4444" />
              <div style={{ marginTop: 8, fontWeight: 700 }}>{error}</div>
              <button type="button" onClick={loadPreview} className="btn btn-primary btn-sm" style={{ marginTop: 14 }}>
                Retry
              </button>
            </div>
          ) : questions.length === 0 ? (
            <div style={{ padding: 48, textAlign: 'center', borderRadius: 12, background: 'rgba(245, 158, 11, 0.08)', border: '1px solid rgba(245, 158, 11, 0.3)', color: '#fde68a' }}>
              <IconAlert size={28} color="#f59e0b" />
              <div style={{ fontSize: '1.05rem', fontWeight: 800, marginTop: 10 }}>
                0 Questions Attached to {examCode}
              </div>
              <p style={{ fontSize: '0.84rem', color: '#cbd5e1', marginTop: 6 }}>
                Upload questions via Excel or Question Bank first. Exams with 0 questions cannot be started for students.
              </p>
            </div>
          ) : (
            <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 14 }}>
              <AntiLeakWatermark examCode={examCode} hallTicket="PREVIEW" />
              {sectionTabs.length > 1 && (
                <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 4 }}>
                  {sectionTabs.map(([secName, indices]) => {
                    const active = indices.includes(currentIndex);
                    return (
                      <button
                        key={secName}
                        type="button"
                        onClick={() => setCurrentIndex(indices[0])}
                        style={{
                          padding: '5px 12px',
                          borderRadius: 8,
                          fontSize: '0.75rem',
                          fontWeight: 700,
                          whiteSpace: 'nowrap',
                          cursor: 'pointer',
                          border: active ? '1.5px solid #EAA812' : '1px solid rgba(255,255,255,0.12)',
                          background: active ? 'rgba(234, 168, 18, 0.16)' : 'rgba(15,23,42,0.75)',
                          color: active ? '#FDE047' : '#CBD5E1',
                        }}
                      >
                        {secName} ({indices.length})
                      </button>
                    );
                  })}
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: currentQuestion?.type === 'code' ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'minmax(0, 1fr) 230px', gap: 20, alignItems: 'start' }}>
                <div style={{ minWidth: 0 }}>
                  {currentQuestion && (
                    <ExamQuestionCard
                      question={currentQuestion}
                      questionIndex={currentIndex}
                      selectedOption={selectedAnswers[currentQuestion.id] ?? null}
                      onOptionSelect={(optIdx) => setSelectedAnswers((prev) => ({ ...prev, [currentQuestion.id]: optIdx }))}
                      onClearSelection={() =>
                        setSelectedAnswers((prev) => {
                          const copy = { ...prev };
                          delete copy[currentQuestion.id];
                          return copy;
                        })
                      }
                      essayValue={textAnswers[currentQuestion.id] || ''}
                      onEssayChange={(val) => setTextAnswers((prev) => ({ ...prev, [currentQuestion.id]: val }))}
                      sector={{ name: currentQuestion.section || currentQuestion.topic || 'General', color: '#38BDF8' }}
                    />
                  )}

                  {currentQuestion?.type === 'code' && currentQuestion.test_cases && currentQuestion.test_cases.length > 0 && (
                    <div style={{ marginTop: 14, padding: '14px 16px', borderRadius: 10, background: 'rgba(15, 23, 42, 0.75)', border: '1px solid rgba(147, 51, 234, 0.3)' }}>
                      <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#c084fc', marginBottom: 8 }}>
                        Sample Visible Test Cases
                      </div>
                      {currentQuestion.test_cases.map((tc, i) => (
                        <div key={tc.id || i} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: '0.78rem', fontFamily: 'monospace', color: '#e2e8f0', padding: '6px 0', borderTop: i > 0 ? '1px solid rgba(255,255,255,0.06)' : 'none' }}>
                          <div><strong>Input:</strong> {tc.input_text || '(empty)'}</div>
                          <div><strong>Expected:</strong> {tc.expected_output || '(empty)'}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16 }}>
                    <button
                      type="button"
                      disabled={currentIndex === 0}
                      onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
                      className="btn btn-outline btn-sm"
                    >
                      &larr; Previous
                    </button>
                    <span style={{ fontSize: '0.8rem', color: '#94a3b8' }}>
                      Question {currentIndex + 1} of {questions.length}
                    </span>
                    <button
                      type="button"
                      disabled={currentIndex >= questions.length - 1}
                      onClick={() => setCurrentIndex((i) => Math.min(questions.length - 1, i + 1))}
                      className="btn btn-primary btn-sm"
                    >
                      Next &rarr;
                    </button>
                  </div>
                </div>

                {currentQuestion?.type === 'code' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ fontSize: '0.76rem', color: '#38BDF8', fontWeight: 700, padding: '6px 10px', borderRadius: 8, background: 'rgba(56,189,248,0.08)', border: '1px solid rgba(56,189,248,0.25)' }}>
                      Live Compiler Preview — Paste or write code and click Run Code to test against visible test cases or custom stdin.
                    </div>
                    <ExamCodeEditor
                      value={textAnswers[currentQuestion.id] ?? currentQuestion.starter_code ?? ''}
                      onChange={(val) => setTextAnswers((prev) => ({ ...prev, [currentQuestion.id]: val }))}
                      height={340}
                      questionId={currentQuestion.id}
                      examCode={examCode}
                      testCases={currentQuestion.test_cases || []}
                      allowPaste={true}
                    />
                  </div>
                ) : (
                  /* Right Mini Palette */
                  <div style={{ padding: 16, borderRadius: 12, background: 'rgba(15, 23, 42, 0.7)', border: '1px solid rgba(255, 255, 255, 0.08)' }}>
                    <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#cbd5e1', textTransform: 'uppercase', marginBottom: 10 }}>
                      Question Palette
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                      {questions.map((q, idx) => {
                        const isAnswered = q.type === 'code' || q.type === 'essay' ? Boolean(textAnswers[q.id]?.trim()) : selectedAnswers[q.id] !== undefined;
                        const isActive = idx === currentIndex;
                        return (
                          <button
                            key={q.id}
                            type="button"
                            onClick={() => setCurrentIndex(idx)}
                            style={{
                              padding: '8px 0',
                              borderRadius: 8,
                              fontSize: '0.82rem',
                              fontWeight: 800,
                              cursor: 'pointer',
                              border: isActive ? '2px solid #38BDF8' : '1px solid rgba(255,255,255,0.12)',
                              background: isAnswered ? 'rgba(34, 197, 94, 0.25)' : isActive ? 'rgba(56, 189, 248, 0.18)' : 'rgba(255,255,255,0.04)',
                              color: isAnswered ? '#4ade80' : '#f8fafc',
                            }}
                          >
                            {idx + 1}
                          </button>
                        );
                      })}
                    </div>
                    <div style={{ marginTop: 14, paddingTop: 10, borderTop: '1px solid rgba(255,255,255,0.08)', fontSize: '0.74rem', color: '#94a3b8', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <IconCheck size={14} color="#4ade80" />
                      Read-only admin preview — test selections do not record an attempt.
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
