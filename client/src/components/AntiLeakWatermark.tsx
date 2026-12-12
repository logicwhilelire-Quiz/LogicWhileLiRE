import React, { useMemo } from 'react'

interface AntiLeakWatermarkProps {
  hallTicket: string
  candidateName?: string
  examCode?: string
}

export const AntiLeakWatermark: React.FC<AntiLeakWatermarkProps> = ({
  hallTicket,
  examCode,
}) => {
  const watermarkText = useMemo(() => {
    const code = String(examCode || 'EXAM').trim().toUpperCase()
    const ht = String(hallTicket || 'CANDIDATE').trim().toUpperCase()
    return `LogicWhile LiRE | ${code} | ${ht}`
  }, [hallTicket, examCode])

  // Repeated diagonal grid tiling behind all MCQ and Coding exam content
  const gridPositions = useMemo(() => {
    const items: Array<{ top: string; left: string; id: string }> = []
    for (let row = 0; row < 6; row++) {
      for (let col = 0; col < 4; col++) {
        items.push({
          top: `${row * 18 + 3}%`,
          left: `${col * 27 - 4}%`,
          id: `${row}-${col}`,
        })
      }
    }
    return items
  }, [])

  return (
    <div
      data-testid="exam-diagonal-watermark"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 0,
        pointerEvents: 'none',
        userSelect: 'none',
        overflow: 'hidden',
        opacity: 0.055,
      }}
      aria-hidden="true"
    >
      {gridPositions.map(pos => (
        <div
          key={pos.id}
          style={{
            position: 'absolute',
            top: pos.top,
            left: pos.left,
            transform: 'rotate(-24deg)',
            fontFamily: "var(--font-mono, 'JetBrains Mono', monospace)",
            fontSize: '0.78rem',
            fontWeight: 700,
            letterSpacing: '0.08em',
            color: '#E2E8F0',
            whiteSpace: 'nowrap',
          }}
        >
          {watermarkText}
        </div>
      ))}
    </div>
  )
}

export default AntiLeakWatermark
