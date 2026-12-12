import React from 'react';
import { IconAlert, IconShield } from '../icons/HumanIcons';

export interface AffectedLiveExamItem {
  exam_code: string;
  title: string;
  active_attempts?: number;
  reason?: string;
}

interface LiveExamConfirmModalProps {
  open: boolean;
  actionTitle: string;
  actionDescription?: string;
  affectedExams: AffectedLiveExamItem[];
  loading?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Explicit admin confirmation modal shown whenever a mutation (Edit or Archive)
 * impacts one or more currently live exams.
 */
export const LiveExamConfirmModal: React.FC<LiveExamConfirmModalProps> = ({
  open,
  actionTitle,
  actionDescription,
  affectedExams,
  loading = false,
  onCancel,
  onConfirm,
}) => {
  if (!open) return null;

  return (
    <div
      data-testid="live-exam-confirm-modal"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10050,
        background: 'rgba(2, 6, 23, 0.84)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={() => !loading && onCancel()}
    >
      <div
        className="card"
        style={{
          maxWidth: 520,
          width: '100%',
          background: '#0B1226',
          border: '1.5px solid rgba(245, 158, 11, 0.55)',
          borderRadius: 16,
          padding: 24,
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.85)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <div
            style={{
              width: 38,
              height: 38,
              borderRadius: 10,
              background: 'rgba(245, 158, 11, 0.16)',
              border: '1px solid rgba(245, 158, 11, 0.45)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <IconAlert size={20} color="#FBBF24" />
          </div>
          <div>
            <div style={{ fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.07em', color: '#FBBF24', fontWeight: 800 }}>
              Live Exam Impact Warning
            </div>
            <h3 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 800, color: '#FFFFFF' }}>
              {actionTitle}
            </h3>
          </div>
        </div>

        <p style={{ margin: '0 0 14px', fontSize: '0.88rem', lineHeight: 1.55, color: '#CBD5E1' }}>
          {actionDescription || 'This change directly affects one or more live exams currently open for students. Confirm before applying changes.'}
        </p>

        <div
          style={{
            background: 'rgba(15, 23, 42, 0.85)',
            border: '1px solid rgba(245, 158, 11, 0.3)',
            borderRadius: 10,
            padding: 12,
            marginBottom: 18,
            maxHeight: 180,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          {affectedExams.map((ex) => (
            <div
              key={ex.exam_code}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '8px 10px',
                borderRadius: 8,
                background: 'rgba(255, 255, 255, 0.03)',
                border: '1px solid rgba(255, 255, 255, 0.06)',
              }}
            >
              <div>
                <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#F8FAFC' }}>{ex.title || ex.exam_code}</div>
                <div style={{ fontSize: '0.74rem', color: '#94A3B8', marginTop: 2 }}>
                  <span style={{ color: '#FBBF24', fontFamily: 'monospace', fontWeight: 700 }}>{ex.exam_code}</span>
                  {ex.reason ? ` • ${ex.reason}` : ''}
                </div>
              </div>
              {typeof ex.active_attempts === 'number' && ex.active_attempts > 0 && (
                <span
                  style={{
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: 'rgba(16, 185, 129, 0.16)',
                    color: '#34D399',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {ex.active_attempts} Active
                </span>
              )}
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={loading}
            onClick={onCancel}
            data-testid="live-exam-confirm-cancel"
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={loading}
            onClick={onConfirm}
            data-testid="live-exam-confirm-proceed"
            style={{
              background: 'linear-gradient(135deg, #D97706, #F59E0B)',
              borderColor: '#F59E0B',
              color: '#0B1226',
              fontWeight: 800,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <IconShield size={14} color="#0B1226" />
            <span>{loading ? 'Applying...' : 'Confirm & Apply Change'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default LiveExamConfirmModal;
