import React, { useMemo } from 'react';

interface AntiLeakWatermarkProps {
  hallTicket: string;
  candidateName?: string;
  examCode?: string;
  opacity?: number;
  showExamCode?: boolean;
}

/**
 * Repeats a diagonal anti-leak watermark behind MCQ, essay, and coding areas.
 * Primary line shows Candidate Name + Hall Ticket; secondary smaller line shows Exam Code + LogicWhileLiRE.
 * Strictly pointer-events: none so clicks and readability are never hindered.
 */
export const AntiLeakWatermark: React.FC<AntiLeakWatermarkProps> = React.memo(({
  hallTicket,
  candidateName,
  examCode,
  opacity,
  showExamCode = true,
}) => {
  const safeOpacity = useMemo(() => {
    const val = Number(opacity);
    if (!Number.isFinite(val) || val <= 0) return 0.1;
    return Math.min(0.28, Math.max(0.02, val));
  }, [opacity]);

  const primaryLine = useMemo(() => {
    const namePart = String(candidateName || '').trim();
    const ht = String(hallTicket || 'CANDIDATE').trim().toUpperCase();
    return namePart ? `${namePart} • ${ht}` : ht;
  }, [candidateName, hallTicket]);

  const secondaryLine = useMemo(() => {
    const code = String(examCode || 'EXAM').trim().toUpperCase();
    return showExamCode ? `${code} · LogicWhile LiRE` : 'LogicWhile LiRE';
  }, [examCode, showExamCode]);

  const cells = useMemo(() => Array.from({ length: 40 }, (_, i) => i), []);

  return (
    <div
      aria-hidden="true"
      data-testid="anti-leak-watermark"
      style={{
        position: 'fixed',
        inset: 0,
        overflow: 'hidden',
        pointerEvents: 'none',
        userSelect: 'none',
        zIndex: 12,
        display: 'grid',
        gridTemplateColumns: 'repeat(4, minmax(220px, 1fr))',
        gridTemplateRows: 'repeat(10, 120px)',
        transform: 'rotate(-24deg) scale(1.28)',
        transformOrigin: 'center center',
        opacity: safeOpacity,
      }}
    >
      {cells.map((idx) => (
        <div
          key={idx}
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 2,
            textAlign: 'center',
            padding: 8,
            pointerEvents: 'none',
          }}
        >
          <span
            style={{
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
              fontSize: 13,
              fontWeight: 800,
              letterSpacing: '0.07em',
              color: 'rgba(226, 232, 240, 0.92)',
              whiteSpace: 'nowrap',
            }}
          >
            {primaryLine}
          </span>
          <span
            style={{
              fontFamily: 'ui-sans-serif, system-ui, sans-serif',
              fontSize: 10,
              fontWeight: 600,
              letterSpacing: '0.1em',
              color: 'rgba(148, 163, 184, 0.78)',
              whiteSpace: 'nowrap',
            }}
          >
            {secondaryLine}
          </span>
        </div>
      ))}
    </div>
  );
});

export default AntiLeakWatermark;
