import { motion } from 'framer-motion'

interface ExamTimerProgressProps {
  timeLeft: number
  totalTime: number
}

/**
 * ExamTimerProgress — Lightweight 2D SVG circular progress ring for exam timer
 * Strictly 0% WebGL / Three.js overhead for maximum exam focus & performance.
 */
export default function ExamTimerProgress({ timeLeft, totalTime }: ExamTimerProgressProps) {
  const pct = Math.max(0, Math.min(100, (timeLeft / (totalTime || 1)) * 100))
  const r = 14
  const circumference = 2 * Math.PI * r
  const offset = circumference - (pct / 100) * circumference
  const color = pct > 50 ? '#34D399' : pct > 15 ? '#FBBF24' : '#F87171'

  return (
    <div style={{ width: 36, height: 36, position: 'relative', flexShrink: 0 }} aria-hidden="true">
      <svg
        style={{ transform: 'rotate(-90deg)', width: '100%', height: '100%' }}
        viewBox="0 0 36 36"
      >
        <circle
          cx="18"
          cy="18"
          r={r}
          fill="none"
          stroke="rgba(255,255,255,0.16)"
          strokeWidth="3.2"
        />
        <motion.circle
          cx="18"
          cy="18"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeDasharray={circumference}
          animate={{ strokeDashoffset: offset }}
          transition={{ duration: 0.6, ease: 'easeOut' }}
        />
      </svg>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <span
          style={{
            width: 7,
            height: 7,
            borderRadius: '50%',
            background: color,
          }}
        />
      </div>
    </div>
  )
}
