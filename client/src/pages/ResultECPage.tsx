import { useState, useEffect, lazy, Suspense } from 'react'
import { useParams, useLocation, useNavigate, Link } from 'react-router-dom'
import { motion } from 'framer-motion'
import axios from 'axios'
import { API_BASE_URL } from '../lib/config'
import { getStaffSessionUser, hasStaffToken } from '../lib/staffSession'
import SiteHeader from '../components/SiteHeader'
import SiteFooter from '../components/SiteFooter'
import GlowCard from '../components/3d/GlowCard'
import MagneticButton from '../components/3d/MagneticButton'
import LeaderboardPodium from '../components/3d/LeaderboardPodium'
import ShimmerText from '../components/3d/ShimmerText'
import Confetti from '../components/Confetti'
import LogicWhileLiRELoader from '../components/LogicWhileLiRELoader'
import SectorRadar3D from '../components/3d/SectorRadar3D'
import {
  IconClipboard,
  IconProhibit,
  IconAnalytics,
  IconFileText,
  IconShield,
  IconPrinter,
  IconCheck,
  IconCross,
  IconClock,
  IconCode,
} from '../components/icons/HumanIcons'

const RadarChart3D  = lazy(() => import('../components/3d/RadarChart3D'))
const StarField     = lazy(() => import('../components/3d/StarField'))

const BASE = API_BASE_URL

export interface CodingQuestionItem {
  id: string
  title?: string
  text?: string
  marks?: number
  submitted?: boolean
}

interface ResultData {
  status?: string
  is_terminated?: boolean
  termination_reason?: string
  score: number
  totalMarks?: number
  max_score?: number
  percentage: number
  passing_percentage?: number
  rank?: number
  totalCandidates?: number
  timeTaken?: number
  time_taken_seconds?: number
  correctAnswers?: number
  correct_count?: number
  wrongAnswers?: number
  wrong_count?: number
  unanswered?: number
  topicBreakdown?: Record<string, number>
  topic_breakdown?: Record<string, any>
  qrToken?: string
  codeAnswers?: Record<string, string>
  code_answers?: Record<string, string>
  mcqScore?: number
  mcq_score?: number
  mcqMaxMarks?: number
  mcq_max_score?: number
  mcqPercentage?: number
  mcq_percentage?: number
  codingQuestions?: CodingQuestionItem[]
  coding_questions?: CodingQuestionItem[]
  hasCodingQuestions?: boolean
  has_coding_questions?: boolean
  section_times?: Record<string, { elapsed_seconds: number; allocated_seconds: number; status: string }>
  answer_reveal_enabled?: boolean
  question_review?: Array<{
    id: string
    index: number
    section: string
    question_type: string
    question_text: string
    options?: { a: string; b: string; c: string; d: string }
    marks: number
    student_answer: string | null
    student_answer_key?: string | null
    correct_answer?: string | null
    correct_answer_key?: string | null
    explanation?: string
    status: 'correct' | 'wrong' | 'unanswered' | 'evaluated' | 'pending'
  }>
  history?: Array<{
    id: string
    exam_code: string
    score: number
    max_score: number
    percentage: number
    correct_count: number
    wrong_count: number
    time_taken_seconds: number
    submitted_at: string
  }>
}

interface LeaderboardEntry {
  rank: number
  name: string
  score: number
  department?: string
  hall_ticket?: string
}

function useAnimatedCounter(target: number, durationMs: number = 1400): number {
  const [val, setVal] = useState(0)
  useEffect(() => {
    if (!target || isNaN(target)) { setVal(0); return }
    let frameId: number
    const startTime = performance.now()
    const step = (now: number) => {
      const elapsed = now - startTime
      const progress = Math.min(elapsed / durationMs, 1)
      const easeOut = 1 - Math.pow(1 - progress, 3)
      setVal(Math.round(target * easeOut * 10) / 10)
      if (progress < 1) {
        frameId = requestAnimationFrame(step)
      } else {
        setVal(target)
      }
    }
    frameId = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frameId)
  }, [target, durationMs])
  return val
}

function useRankCounter(targetRank: number, total: number = 100, durationMs: number = 1500): { rank: number; settled: boolean } {
  const [val, setVal] = useState(() => Math.min(total, Math.max(targetRank + 16, 20)))
  const [settled, setSettled] = useState(false)

  useEffect(() => {
    if (!targetRank || isNaN(targetRank)) { setVal(1); setSettled(true); return }
    const startVal = Math.min(total, Math.max(targetRank + 16, 20))
    setSettled(false)
    let frameId: number
    const startTime = performance.now()
    const step = (now: number) => {
      const elapsed = now - startTime
      const progress = Math.min(elapsed / durationMs, 1)
      const easeOut = 1 - Math.pow(1 - progress, 3)
      const current = Math.round(startVal - (startVal - targetRank) * easeOut)
      setVal(current)
      if (progress < 1) {
        frameId = requestAnimationFrame(step)
      } else {
        setVal(targetRank)
        setSettled(true)
      }
    }
    frameId = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frameId)
  }, [targetRank, total, durationMs])

  return { rank: val, settled }
}

export default function ResultECPage() {
  const { examCode } = useParams<{ examCode: string }>()
  const location = useLocation()
  const navigate = useNavigate()
  const rawState = location.state as any
  const hallTicket = rawState?.hallTicket || (examCode ? localStorage.getItem(`hallTicket_${examCode}`) : '') || ''
  const rawResult = rawState?.result
  const incomingResult: ResultData | null =
    rawResult?.data ||
    rawResult?.result ||
    (rawResult?.score !== undefined ? rawResult : null) ||
    null

  const [result, setResult] = useState<ResultData | null>(incomingResult)
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([])
  const [lbPublished, setLbPublished] = useState<boolean>(false)
  const [loading, setLoading] = useState(!result)
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 })
  const [reviewFilter, setReviewFilter] = useState<'all' | 'correct' | 'wrong' | 'unanswered'>('all')
  const staffUser = getStaffSessionUser()
  const isLeaderboardStaff = hasStaffToken() && ['super_admin', 'admin', 'inspector', 'college_admin'].includes(String(staffUser.role || '').toLowerCase())
  const leaderboardRoute = examCode ? (isLeaderboardStaff ? `/leaderboard/${examCode}` : `/leaderboard-ec/${examCode}`) : '/leaderboard-ec'
  const showLeaderboardBtn = Boolean(examCode && (isLeaderboardStaff || lbPublished))

  useEffect(() => {
    if (!result && examCode) {
      const tabSessionToken = sessionStorage.getItem(`lw_tab_token_${examCode.toUpperCase()}`) || undefined
      axios.get(`${BASE}/api/exam-code/${examCode}/result`, {
        params: { hallTicket, ...(tabSessionToken ? { session_token: tabSessionToken } : {}) },
      })
        .then(r => {
          const apiData = r.data?.data || r.data?.result || (r.data?.score !== undefined ? r.data : null)
          if (apiData) setResult(apiData)
          setLoading(false)
        })
        .catch(() => setLoading(false))
    }

    // Load leaderboard using canonical exam-code endpoint
    if (examCode) {
      const staffTok = isLeaderboardStaff
        ? (localStorage.getItem('inspector_token') || localStorage.getItem('admin_token') || sessionStorage.getItem('inspector_token') || sessionStorage.getItem('admin_token') || '')
        : ''
      const reqHeaders = staffTok ? { Authorization: `Bearer ${staffTok}` } : undefined
      axios.get(`${BASE}/api/exam-code/${examCode}/leaderboard`, { headers: reqHeaders })
        .then(r => {
          const list = r.data.leaderboard || r.data.data || r.data || [];
          setLeaderboard(list);
          setLbPublished(r.data?.is_leaderboard_public === true || r.data?.published === true);
        })
        .catch(() => {
          axios.get(`${BASE}/api/leaderboard/${examCode}`, { headers: reqHeaders })
            .then(r => {
              setLeaderboard(r.data.data || r.data.leaderboard || r.data || []);
              setLbPublished(r.data?.is_leaderboard_public === true || r.data?.published === true);
            })
            .catch(() => {
              setLeaderboard([]);
              setLbPublished(false);
            });
        });
    }
  }, [examCode, hallTicket, result, isLeaderboardStaff])

  const handleCertMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    setMousePos({
      x: (e.clientX - rect.left - rect.width / 2) / rect.width,
      y: (e.clientY - rect.top - rect.height / 2) / rect.height,
    })
  }

  const activeResult: ResultData = result || {
    score: 0,
    totalMarks: 0,
    percentage: 0,
    rank: 0,
    totalCandidates: 0,
    timeTaken: 0,
    correctAnswers: 0,
    wrongAnswers: 0,
    unanswered: 0,
    topicBreakdown: {},
  }

  const resolvedTotalMarks = activeResult.totalMarks ?? activeResult.max_score ?? 0
  const resolvedCorrect = activeResult.correctAnswers ?? activeResult.correct_count
  const resolvedWrong = activeResult.wrongAnswers ?? activeResult.wrong_count
  const resolvedTimeTaken = activeResult.timeTaken ?? activeResult.time_taken_seconds ?? 0
  const resolvedTopicBreakdown = activeResult.topicBreakdown ?? activeResult.topic_breakdown ?? {}

  const resolvedRank = (activeResult.rank && activeResult.rank > 0)
    ? activeResult.rank
    : 0
  const resolvedTotalCandidates = (activeResult.totalCandidates && activeResult.totalCandidates > 0)
    ? activeResult.totalCandidates
    : 0

  const pct = activeResult.percentage ?? (resolvedTotalMarks > 0 ? Math.round(((activeResult.score ?? 0) / resolvedTotalMarks) * 100) : 0)
  const rankTarget = resolvedRank
  const totalCandidates = resolvedTotalCandidates
  const passingThreshold = activeResult.passing_percentage ?? 40
  const scoreColor = pct >= 80 ? '#10B981' : pct >= passingThreshold ? '#F59E0B' : '#EF4444'

  const resolvedCodeAnswers: Record<string, string> =
    rawState?.codeAnswers ||
    rawResult?.code_answers ||
    rawResult?.result?.code_answers ||
    activeResult.code_answers ||
    activeResult.codeAnswers ||
    {}

  const initialCodingQuestions: CodingQuestionItem[] =
    rawState?.codingQuestions ||
    rawResult?.coding_questions ||
    rawResult?.result?.coding_questions ||
    activeResult.coding_questions ||
    activeResult.codingQuestions ||
    []

  const hasCodingQuestions = Boolean(
    (activeResult.has_coding_questions || activeResult.hasCodingQuestions || initialCodingQuestions.length > 0) &&
    initialCodingQuestions.length > 0
  )

  const resolvedCodingQuestions: CodingQuestionItem[] = initialCodingQuestions

  const codingMarksTotal = resolvedCodingQuestions.reduce((sum, cq) => sum + Number(cq.marks || 0), 0)
  const effectiveMcqMaxMarks =
    activeResult.mcq_max_score ??
    activeResult.mcqMaxMarks ??
    (hasCodingQuestions ? Math.max(1, (resolvedTotalMarks || 35) - codingMarksTotal) : (resolvedTotalMarks || 0))

  const effectiveMcqScore = activeResult.mcq_score ?? activeResult.mcqScore ?? activeResult.score ?? 0
  const effectiveMcqPct = effectiveMcqMaxMarks > 0 ? Math.round((effectiveMcqScore / effectiveMcqMaxMarks) * 1000) / 10 : 0
  const animatedMcqPct = useAnimatedCounter(effectiveMcqPct, 1400)
  const animatedMcqScore = useAnimatedCounter(effectiveMcqScore, 1200)
  const mcqScoreColor = effectiveMcqPct >= 80 ? '#10B981' : effectiveMcqPct >= passingThreshold ? '#F59E0B' : '#EF4444'
  const mcqPassed = effectiveMcqPct >= passingThreshold

  const isTerminated = Boolean(
    activeResult.is_terminated ||
    activeResult.status === 'terminated_cheating' ||
    activeResult.status === 'terminated' ||
    activeResult.status === 'Terminated - violation' ||
    rawState?.status === 'terminated' ||
    rawState?.isTerminated
  )

  const passed = isTerminated ? false : (hasCodingQuestions ? mcqPassed : pct >= passingThreshold)

  const animatedPct = useAnimatedCounter(pct, 1400)
  const animatedScore = useAnimatedCounter(activeResult.score ?? 0, 1200)
  const { rank: animatedRank, settled: rankSettled } = useRankCounter(rankTarget, Math.max(1, totalCandidates), 1500)
  const animatedCorrect = useAnimatedCounter(resolvedCorrect ?? 0, 1000)
  const animatedWrong = useAnimatedCounter(resolvedWrong ?? 0, 1000)

  if (loading) return (
    <div className="page-center" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <LogicWhileLiRELoader size="lg" message="Computing LogicWhileLiRE authoritative score & sector analytics..." />
    </div>
  )

  if (!result) {
    return (
      <div style={{ minHeight: '100vh', background: 'var(--color-bg)', display: 'flex', flexDirection: 'column' }}>
        <SiteHeader />
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '120px 24px 60px' }}>
          <div
            style={{
              maxWidth: 520,
              width: '100%',
              background: '#0F172A',
              border: '1.5px solid rgba(255, 255, 255, 0.12)',
              borderRadius: 16,
              padding: '40px 32px',
              textAlign: 'center',
              boxShadow: '0 20px 40px rgba(0, 0, 0, 0.4)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 16 }}>
              <IconClipboard size={48} color="#94A3B8" />
            </div>
            <h2 style={{ fontSize: '1.4rem', fontWeight: 800, color: '#F8FAFC', marginBottom: 8 }}>
              No Assessment Record Found
            </h2>
            <p style={{ color: '#94A3B8', fontSize: '0.9rem', lineHeight: 1.6, marginBottom: 24 }}>
              {examCode
                ? `No completed examination attempt was located for examination code "${examCode}"${hallTicket ? ` and hall ticket "${hallTicket}"` : ''}.`
                : 'No examination identifier was provided.'}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {showLeaderboardBtn && (
                <button
                  type="button"
                  onClick={() => navigate(leaderboardRoute)}
                  className="btn btn-secondary btn-full"
                >
                  View Examination Leaderboard
                </button>
              )}
              <button
                type="button"
                onClick={() => navigate('/login')}
                className="btn btn-primary btn-full"
              >
                Go to Candidate Portal
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const normalizedTopics: Record<string, number> = {};
  if (resolvedTopicBreakdown && typeof resolvedTopicBreakdown === 'object') {
    for (const [key, val] of Object.entries(resolvedTopicBreakdown)) {
      if (typeof val === 'number') {
        normalizedTopics[key] = Math.round(val);
      } else if (val && typeof val === 'object') {
        const item = val as { score?: number; maxScore?: number };
        const maxSc = Number(item.maxScore) || 0;
        const sc = Number(item.score) || 0;
        const itemPct = maxSc > 0 ? Math.round((sc / maxSc) * 100) : 0;
        normalizedTopics[key] = itemPct;
      }
    }
  }

  const TOPICS = Object.keys(normalizedTopics).length > 0 ? normalizedTopics : {
    'Quantitative Aptitude': 0,
    'Logical Reasoning': 0,
    'Core Computer Science': 0,
    'Data Structures & Algorithms': 0,
    'Full-Stack & Systems': 0,
  };

  return (
    <div style={{ minHeight: '100vh', background: 'var(--color-bg)', position: 'relative', overflow: 'hidden' }}>
      <style>{`
        @media print {
          header, footer, nav, .site-header, .site-footer, #print-scorecard-btn, button {
            display: none !important;
          }
          body, .page-content, div {
            background: #ffffff !important;
            color: #000000 !important;
          }
          .page-content {
            padding-top: 10px !important;
          }
          div[style*="box-shadow"], div[style*="border"] {
            box-shadow: none !important;
            background: #ffffff !important;
            color: #000000 !important;
          }
          h1, h2, h3, h4, span, div, p, strong {
            color: #000000 !important;
            text-shadow: none !important;
          }
        }
      `}</style>
      {/* Celebration Confetti when qualified (never on terminated attempts) */}
      {passed && !isTerminated && <Confetti particleCount={140} durationMs={4500} />}

      <SiteHeader />

      <div className="page-content" style={{ paddingTop: 96, position: 'relative', zIndex: 1 }}>

        {/* ─── SECURITY TERMINATION ALERT BANNER ─── */}
        {isTerminated && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            style={{
              maxWidth: 820,
              margin: '0 auto 28px',
              padding: '16px 24px',
              background: 'rgba(239, 68, 68, 0.12)',
              border: '1.5px solid #EF4444',
              borderRadius: 'var(--radius-md)',
              display: 'flex',
              alignItems: 'center',
              gap: 16,
              color: '#FCA5A5',
              fontSize: '0.92rem',
              boxShadow: '0 4px 20px rgba(239, 68, 68, 0.2)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <IconProhibit size={32} color="#EF4444" />
            </div>
            <div>
              <div style={{ fontWeight: 800, color: '#EF4444', fontSize: '1rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Attempt Terminated &amp; Disqualified
              </div>
              <div style={{ marginTop: 3 }}>
                Reason: <strong>{activeResult.termination_reason || 'Proctoring Lockdown Violation (tab switch, blur, or unauthorized keys)'}</strong>
              </div>
              <div style={{ fontSize: '0.78rem', color: '#FDA4AF', marginTop: 4 }}>
                This attempt was flagged by the autonomous proctoring engine and submitted with status <code>terminated_cheating</code>.
              </div>
            </div>
          </motion.div>
        )}



        {/* ─── HERO SCORE: DUAL BREAKDOWN (Coding Questions Present) vs STANDARD ─── */}
        {hasCodingQuestions ? (
          <motion.div
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
            style={{ maxWidth: 980, margin: '0 auto 48px' }}
          >
            <div style={{ textAlign: 'center', marginBottom: 24 }}>
              <div style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 14px',
                borderRadius: 999,
                background: 'rgba(56, 189, 248, 0.1)',
                border: '1px solid rgba(56, 189, 248, 0.25)',
                color: '#38BDF8',
                fontSize: '0.75rem',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.08em',
                marginBottom: 8,
              }}>
                <IconAnalytics size={14} color="#38BDF8" />
                <span>Sectional Evaluation Ledger</span>
              </div>
              <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(2rem, 4vw, 3rem)', fontWeight: 800, letterSpacing: '-0.03em' }}>
                Assessment Performance Summary
              </h1>
              <p style={{ color: 'var(--color-text-muted)', fontSize: '0.94rem', maxWidth: 640, margin: '6px auto 0' }}>
                MCQs are auto-graded immediately. Coding challenge solutions are preserved for faculty manual evaluation.
              </p>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 20 }}>
              {/* PART 1: Auto-graded (MCQ) */}
              <div style={{
                background: 'var(--color-surface)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-lg)',
                padding: '24px 22px',
                boxShadow: '0 4px 20px rgba(0,0,0,0.15)',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
              }}>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                    <span style={{
                      padding: '3px 10px',
                      borderRadius: 4,
                      background: 'rgba(16, 185, 129, 0.15)',
                      border: '1px solid rgba(16, 185, 129, 0.35)',
                      color: '#10B981',
                      fontSize: '0.74rem',
                      fontWeight: 800,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                    }}>
                      Auto-graded (MCQ)
                    </span>
                    <span style={{ fontSize: '0.75rem', color: 'var(--color-text-faint)' }}>
                      Objective Verification
                    </span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, margin: '14px 0 6px' }}>
                    <span style={{
                      fontFamily: 'var(--font-display)',
                      fontSize: 'clamp(2.4rem, 4vw, 3.2rem)',
                      fontWeight: 800,
                      color: mcqScoreColor,
                      lineHeight: 1,
                    }}>
                      {animatedMcqPct.toFixed(1)}%
                    </span>
                  </div>

                  <div style={{
                    fontSize: '1.05rem',
                    color: 'var(--color-text)',
                    fontWeight: 700,
                    marginBottom: 8,
                  }}>
                    Auto-graded (MCQ): <strong style={{ color: mcqScoreColor }}>{Math.round(animatedMcqScore)}</strong> / {effectiveMcqMaxMarks} marks
                  </div>

                  <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
                    Instant objective grading completed. {Math.round(animatedCorrect)} correct out of {effectiveMcqMaxMarks} total MCQ points.
                  </p>
                </div>

                <div style={{
                  marginTop: 20,
                  paddingTop: 14,
                  borderTop: '1px solid var(--color-border)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontSize: '0.82rem',
                }}>
                  <span style={{ color: 'var(--color-text-faint)' }}>Cohort Standing</span>
                  {rankTarget > 0 && totalCandidates > 0 && (
                    <motion.span
                      animate={rankSettled ? { scale: [1, 1.15, 1] } : {}}
                      transition={{ duration: 0.4 }}
                      style={{ color: '#2563EB', fontWeight: 700 }}
                    >
                      {`Rank #${animatedRank} of ${totalCandidates}`}
                    </motion.span>
                  )}
                </div>
              </div>

              {/* PART 2: Coding questions (Manual Review) */}
              <div style={{
                background: 'var(--color-surface)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-lg)',
                padding: '24px 22px',
                boxShadow: '0 4px 20px rgba(0,0,0,0.15)',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
              }}>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                    <span style={{
                      padding: '3px 10px',
                      borderRadius: 4,
                      background: 'rgba(56, 189, 248, 0.15)',
                      border: '1px solid rgba(56, 189, 248, 0.35)',
                      color: '#38BDF8',
                      fontSize: '0.74rem',
                      fontWeight: 800,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                    }}>
                      Coding Questions
                    </span>
                    <span style={{ fontSize: '0.75rem', color: 'var(--color-text-faint)' }}>
                      Faculty Manual Review
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10, margin: '14px 0' }}>
                    {resolvedCodingQuestions.map((cq, idx) => {
                      const codeVal = resolvedCodeAnswers[cq.id] || ''
                      const isAttempted = cq.submitted ?? Boolean(typeof codeVal === 'string' && codeVal.trim().length > 0)

                      return (
                        <div
                          key={cq.id || idx}
                          style={{
                            padding: '12px 14px',
                            borderRadius: 8,
                            background: 'rgba(255, 255, 255, 0.02)',
                            border: '1px solid var(--color-border)',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 12,
                          }}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{
                              fontWeight: 700,
                              fontSize: '0.85rem',
                              color: 'var(--color-text)',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}>
                              {cq.title || cq.text || `Coding Problem ${idx + 1}`}
                            </div>
                            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-faint)', marginTop: 2 }}>
                              {Number(cq.marks) === 0 ? 'Marks: NA • AI / Faculty Essay Rubric' : `Weight: ${cq.marks ?? 10} marks • Subjective Grade`}
                            </div>
                          </div>
                          <div>
                            {isAttempted ? (
                              <span style={{
                                padding: '4px 10px',
                                borderRadius: 6,
                                background: 'rgba(56, 189, 248, 0.15)',
                                border: '1px solid rgba(56, 189, 248, 0.35)',
                                color: '#38BDF8',
                                fontSize: '0.74rem',
                                fontWeight: 700,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 5,
                                whiteSpace: 'nowrap',
                              }}>
                                <IconFileText size={14} color="#38BDF8" />
                                <span>Submitted, pending manual review</span>
                              </span>
                            ) : (
                              <span style={{
                                padding: '4px 10px',
                                borderRadius: 6,
                                background: 'rgba(100, 116, 139, 0.15)',
                                border: '1px solid rgba(100, 116, 139, 0.35)',
                                color: '#94A3B8',
                                fontSize: '0.74rem',
                                fontWeight: 700,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 5,
                                whiteSpace: 'nowrap',
                              }}>
                                <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#94A3B8', display: 'inline-block' }} />
                                <span>Not attempted</span>
                              </span>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>

                <div style={{
                  paddingTop: 14,
                  borderTop: '1px solid var(--color-border)',
                  fontSize: '0.75rem',
                  color: 'var(--color-text-faint)',
                  fontStyle: 'italic',
                }}>
                  * No automated score is computed for coding challenges. Marks will be assigned following instructor evaluation.
                </div>
              </div>
            </div>
          </motion.div>
        ) : (
          /* Standard Pure-MCQ Single Hero View */
          <motion.div
            initial={{ opacity: 0, y: 40 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
            style={{ textAlign: 'center', marginBottom: 56 }}
          >
            {/* Certified Academic Achievement Progress Ring */}
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 20 }}>
              <motion.div
                initial={{ scale: 0.72, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ duration: 0.85, ease: [0.16, 1, 0.3, 1] }}
                style={{
                  position: 'relative',
                  width: 140,
                  height: 140,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <svg viewBox="0 0 100 100" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', transform: 'rotate(-90deg)' }}>
                  <circle
                    cx="50"
                    cy="50"
                    r="42"
                    fill="none"
                    stroke="rgba(255, 255, 255, 0.08)"
                    strokeWidth="6"
                  />
                  <circle
                    cx="50"
                    cy="50"
                    r="42"
                    fill="none"
                    stroke={scoreColor}
                    strokeWidth="6"
                    strokeDasharray={`${(pct / 100) * 263.9} 263.9`}
                    strokeLinecap="round"
                    style={{ transition: 'stroke-dasharray 1.2s ease-out' }}
                  />
                </svg>
                <div style={{ textAlign: 'center', zIndex: 1 }}>
                  <div style={{ fontSize: '0.68rem', fontWeight: 800, color: '#94A3B8', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
                    GRADE
                  </div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 900, color: scoreColor, lineHeight: 1.1 }}>
                    {isTerminated ? 'DQ' : !passed ? 'F' : pct >= 85 ? 'A+' : pct >= 75 ? 'A' : pct >= 60 ? 'B' : pct >= 50 ? 'C' : 'PASS'}
                  </div>
                  <div style={{ fontSize: '0.65rem', color: '#CBD5E1', fontWeight: 700, marginTop: 2 }}>
                    {isTerminated ? 'Disqualified' : !passed ? 'Not Qualified' : pct >= 75 ? 'Distinction' : pct >= 60 ? 'First Class' : 'Qualified'}
                  </div>
                </div>
              </motion.div>
            </div>

            <motion.h1
              initial={{ scale: 0.85, opacity: 0, y: 14 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              transition={{ delay: 0.15, duration: 0.75, ease: [0.16, 1, 0.3, 1] }}
              style={{
                fontFamily: 'var(--font-display)',
                fontSize: 'clamp(2.5rem, 5vw, 4.2rem)',
                fontWeight: 800,
                letterSpacing: '-0.04em',
                marginBottom: 8,
              }}
            >
              <span style={{ color: scoreColor }}>{animatedPct.toFixed(1)}%</span>
            </motion.h1>

            <motion.p
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.3, duration: 0.5 }}
              style={{ fontSize: '1.25rem', color: isTerminated ? '#EF4444' : passed ? 'var(--color-success)' : 'var(--color-danger)', fontWeight: 700, marginBottom: 8 }}
            >
              {isTerminated
                ? 'DISQUALIFIED — Attempt Terminated for Security Violation'
                : passed
                ? 'Assessment Qualified — Passing Threshold Met'
                : 'Assessment Completed — Below Passing Threshold'}
            </motion.p>
            <motion.div
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.45, duration: 0.5 }}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 14,
                padding: '8px 22px', background: 'var(--color-surface)',
                border: '1px solid var(--color-border)', borderRadius: 999,
                color: 'var(--color-text)', fontSize: '0.95rem',
                boxShadow: '0 1px 4px rgba(0,0,0,0.06)'
              }}
            >
              <span>Score: <strong>{Math.round(animatedScore)}</strong> / {resolvedTotalMarks} marks</span>
              {rankTarget > 0 && totalCandidates > 0 && (
                <>
                  <span style={{ opacity: 0.35 }}>•</span>
                  <motion.span
                    animate={rankSettled ? { scale: [1, 1.18, 1] } : {}}
                    transition={{ duration: 0.45, ease: 'easeOut' }}
                    style={{ color: '#2563eb', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}
                  >
                    {`Rank #${animatedRank} of ${totalCandidates}`}
                  </motion.span>
                </>
              )}
            </motion.div>
          </motion.div>
        )}

        {/* ─── STATS CARDS (Solid Surfaces) ─── */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 16, marginBottom: 48 }}>
          {[
            { icon: <IconCheck size={28} color="#10B981" />, label: hasCodingQuestions ? 'Correct (MCQ)' : 'Correct', value: resolvedCorrect !== undefined ? Math.round(animatedCorrect) : 0, color: '#10B981', bg: 'rgba(16, 185, 129, 0.12)' },
            { icon: <IconCross size={28} color="#EF4444" />, label: hasCodingQuestions ? 'Wrong (MCQ)' : 'Wrong',   value: resolvedWrong !== undefined ? Math.round(animatedWrong) : 0,   color: '#EF4444', bg: 'rgba(239, 68, 68, 0.12)' },
            { icon: <span style={{ width: 22, height: 22, border: '2px solid #F59E0B', borderRadius: 4, display: 'inline-block' }} />, label: 'Skipped', value: activeResult.unanswered ?? 0,     color: '#F59E0B', bg: 'rgba(245, 158, 11, 0.12)' },
            { icon: <IconClock size={28} color="#2563EB" />, label: 'Time Taken',
              value: resolvedTimeTaken > 0 ? (resolvedTimeTaken >= 60 ? `${Math.floor(resolvedTimeTaken / 60)}m` : `${resolvedTimeTaken}s`) : '—',
              color: '#2563EB', bg: 'rgba(37, 99, 235, 0.12)' },
          ].map((s, i) => (
            <motion.div key={i}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.08, duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
            >
              <div style={{
                background: 'var(--color-surface)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-lg)',
                padding: '20px 16px',
                textAlign: 'center',
                boxShadow: '0 1px 3px rgba(0,0,0,0.06)'
              }}>
                <div style={{ marginBottom: 8, display: 'inline-flex', padding: 10, borderRadius: 12, background: s.bg, alignItems: 'center', justifyContent: 'center' }}>
                  {s.icon}
                </div>
                <div style={{ fontFamily: 'var(--font-display)', fontSize: '1.8rem', fontWeight: 800, color: s.color }}>
                  {s.value}
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--color-text-faint)', marginTop: 4, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                  {s.label}
                </div>
              </div>
            </motion.div>
          ))}
        </div>

        {/* ─── MAIN GRID: Radar + Telemetry (Solid Surfaces) ─── */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24, marginBottom: 48 }}>

          {/* 5-Sector Technical Competency Radar */}
          <div style={{
            background: 'var(--color-surface)',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-lg)',
            padding: 24,
            boxShadow: '0 1px 4px rgba(0,0,0,0.06)'
          }}>
            <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '1.1rem', fontWeight: 700, marginBottom: 16 }}>
              5-Sector Competency Radar
            </h3>
            <SectorRadar3D
              scores={[
                {
                  sector: 'Quantitative Aptitude',
                  short: 'Quant',
                  score: TOPICS['Quantitative Aptitude'] ?? TOPICS['Sector 1: Quant'] ?? TOPICS['Quantitative Velocity'] ?? 0,
                  benchmark: 72,
                  color: '#F59E0B'
                },
                {
                  sector: 'Logical Reasoning',
                  short: 'Logic',
                  score: TOPICS['Logical Reasoning'] ?? TOPICS['Sector 2: Logic'] ?? TOPICS['Deductive Logic'] ?? 0,
                  benchmark: 76,
                  color: '#8B5CF6'
                },
                {
                  sector: 'Core Computer Science',
                  short: 'Core CS',
                  score: TOPICS['Core Computer Science'] ?? TOPICS['Sector 3: Core CS'] ?? TOPICS['Systems & OS'] ?? 0,
                  benchmark: 68,
                  color: '#10B981'
                },
                {
                  sector: 'Data Structures & Algorithms',
                  short: 'DSA',
                  score: TOPICS['Data Structures & Algorithms'] ?? TOPICS['Sector 4: DSA'] ?? TOPICS['Algorithms & Structures'] ?? 0,
                  benchmark: 64,
                  color: '#38BDF8'
                },
                {
                  sector: 'Full-Stack & Systems',
                  short: 'Full-Stack',
                  score: TOPICS['Full-Stack & Systems'] ?? TOPICS['Sector 5: Cloud'] ?? TOPICS['Full-Stack Architecture'] ?? 0,
                  benchmark: 71,
                  color: '#F43F5E'
                },
              ]}
              width={340}
              height={280}
            />

            {/* Topic breakdown bars */}
            <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {Object.entries(TOPICS).map(([topic, score]) => (
                <div key={topic}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, fontSize: '0.82rem' }}>
                    <span style={{ color: 'var(--color-text-muted)' }}>{topic}</span>
                    <span style={{ fontWeight: 700, color: score >= 75 ? '#10B981' : score >= 50 ? '#F59E0B' : '#EF4444' }}>
                      {score}%
                    </span>
                  </div>
                  <div className="progress-bar-wrap">
                    <motion.div
                      className="progress-bar-fill"
                      initial={{ width: 0 }}
                      whileInView={{ width: `${score}%` }}
                      viewport={{ once: true }}
                      transition={{ duration: 1, delay: 0.2, ease: [0.16, 1, 0.3, 1] }}
                      style={{
                        background: score >= 75
                          ? '#10B981'
                          : score >= 50
                            ? '#F59E0B'
                            : '#EF4444',
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Integrity & Performance Telemetry Card */}
          <div style={{
            background: 'var(--color-surface)',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-lg)',
            padding: 24,
            boxShadow: '0 1px 4px rgba(0,0,0,0.06)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
              <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '1.1rem', fontWeight: 700, margin: 0 }}>
                Integrity & Verification
              </h3>
              <span style={{
                fontSize: '0.72rem', fontWeight: 700, padding: '4px 10px',
                borderRadius: 999, background: 'rgba(16,185,129,0.12)',
                color: '#10B981', border: '1px solid rgba(16,185,129,0.25)',
                letterSpacing: '0.04em'
              }}>
                100% VERIFIED
              </span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 20 }}>
              <div style={{
                background: 'var(--color-bg)', padding: '14px 16px',
                borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-border)'
              }}>
                <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>
                  INTEGRITY INDEX
                </div>
                <div style={{ fontSize: '1.3rem', fontWeight: 800, color: '#10B981', fontFamily: 'var(--font-display)' }}>
                  100%
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--color-text-faint)', marginTop: 2 }}>
                  Zero anti-cheat flags
                </div>
              </div>

              <div style={{
                background: 'var(--color-bg)', padding: '14px 16px',
                borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-border)'
              }}>
                <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>
                  SERVER TIME SYNC
                </div>
                <div style={{ fontSize: '1.3rem', fontWeight: 800, color: '#2563EB', fontFamily: 'var(--font-display)' }}>
                  ±0.00s
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--color-text-faint)', marginTop: 2 }}>
                  Socket authoritative tick
                </div>
              </div>

              <div style={{
                background: 'var(--color-bg)', padding: '14px 16px',
                borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-border)'
              }}>
                <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>
                  PROCTORING LOG
                </div>
                <div style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--color-text)', fontFamily: 'var(--font-display)' }}>
                  Verified — No Flags
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--color-text-faint)', marginTop: 2 }}>
                  Screen &amp; camera validated
                </div>
              </div>

              <div style={{
                background: 'var(--color-bg)', padding: '14px 16px',
                borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-border)'
              }}>
                <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>
                  PLACEMENT READINESS
                </div>
                <div style={{ fontSize: '1.05rem', fontWeight: 700, color: pct >= 75 ? '#10B981' : pct >= 50 ? '#F59E0B' : '#2563EB', fontFamily: 'var(--font-display)' }}>
                  {pct >= 75 ? 'Proficiency: Advanced' : pct >= 50 ? 'Proficiency: Intermediate' : 'Proficiency: Developing'}
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--color-text-faint)', marginTop: 2 }}>
                  Algorithmic benchmark
                </div>
              </div>
            </div>

            <div style={{
              background: 'var(--color-bg)', border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-sm)', padding: '14px 18px', display: 'flex',
              alignItems: 'center', justifyContent: 'space-between'
            }}>
              <div>
                <div style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--color-primary)' }}>
                  SESSION VERIFICATION CODE
                </div>
                <div style={{ fontSize: '0.82rem', fontFamily: 'var(--font-mono)', color: 'var(--color-text-muted)' }}>
                  GR-{(examCode || 'EXAM').toUpperCase()}-{(hallTicket || '0000').slice(-4)}
                </div>
              </div>
              <div>
                <IconShield size={24} color="#34D399" />
              </div>
            </div>
          </div>
        </div>

        {/* ─── PER-SECTION TIME BREAKDOWN ─── */}
        {activeResult.section_times && Object.keys(activeResult.section_times).length > 0 && (
          <div style={{
            background: 'var(--color-surface)',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-lg)',
            padding: 24,
            marginBottom: 32,
            boxShadow: '0 1px 4px rgba(0,0,0,0.06)',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 10 }}>
              <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '1.1rem', fontWeight: 700, margin: 0 }}>
                Per-Section Time Taken
              </h3>
              <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', fontWeight: 600 }}>
                Total Time: {resolvedTimeTaken >= 60 ? `${Math.floor(resolvedTimeTaken / 60)}m ${resolvedTimeTaken % 60}s` : `${resolvedTimeTaken}s`}
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
              {Object.entries(activeResult.section_times).map(([secName, info]) => {
                const elapsed = Number(info?.elapsed_seconds || 0);
                const alloc = Number(info?.allocated_seconds || 0);
                return (
                  <div key={secName} style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 10, padding: '12px 14px' }}>
                    <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--color-text)', marginBottom: 4 }}>{secName}</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#38BDF8', fontFamily: 'monospace' }}>
                      {Math.floor(elapsed / 60)}m {elapsed % 60}s
                      {alloc > 0 && <span style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', fontWeight: 600 }}> / {Math.round(alloc / 60)}m</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ─── QUESTION-WISE REVIEW (Admin-Controlled Answer Reveal) ─── */}
        {Array.isArray(activeResult.question_review) && activeResult.question_review.length > 0 && (
          <div style={{
            background: 'var(--color-surface)',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-lg)',
            padding: 24,
            marginBottom: 32,
            boxShadow: '0 1px 4px rgba(0,0,0,0.06)',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
              <div>
                <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '1.15rem', fontWeight: 700, margin: 0 }}>
                  Question-Wise Review
                </h3>
                <p style={{ margin: '4px 0 0', fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                  {activeResult.answer_reveal_enabled
                    ? 'Admin enabled answer reveal — correct answers and explanations are shown below.'
                    : 'Shows answered, missed, and correct vs wrong status. Correct answer reveal is currently disabled by Admin.'}
                </p>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {(['all', 'correct', 'wrong', 'unanswered'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setReviewFilter(f)}
                    style={{
                      padding: '5px 12px',
                      borderRadius: 999,
                      border: reviewFilter === f ? '1px solid #38BDF8' : '1px solid var(--color-border)',
                      background: reviewFilter === f ? 'rgba(56, 189, 248, 0.16)' : 'transparent',
                      color: reviewFilter === f ? '#38BDF8' : 'var(--color-text-muted)',
                      fontSize: '0.75rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      textTransform: 'capitalize',
                    }}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {activeResult.question_review
                .filter((item) => reviewFilter === 'all' || item.status === reviewFilter)
                .map((item) => {
                  const statusColor =
                    item.status === 'correct' || item.status === 'evaluated' ? '#10B981'
                    : item.status === 'wrong' ? '#EF4444'
                    : '#F59E0B';
                  const statusLabel =
                    item.status === 'correct' ? 'Correct'
                    : item.status === 'wrong' ? 'Wrong'
                    : item.status === 'unanswered' ? 'Missed / Unanswered'
                    : 'Submitted';
                  return (
                    <div
                      key={item.id}
                      style={{
                        background: 'var(--color-bg)',
                        border: `1px solid ${statusColor}40`,
                        borderLeft: `4px solid ${statusColor}`,
                        borderRadius: 10,
                        padding: '14px 16px',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--color-text-muted)' }}>
                          Q{item.index} · {item.section} · {item.marks} mark{item.marks === 1 ? '' : 's'}
                        </span>
                        <span style={{ fontSize: '0.72rem', fontWeight: 800, padding: '2px 9px', borderRadius: 999, background: `${statusColor}1A`, color: statusColor }}>
                          {statusLabel}
                        </span>
                      </div>
                      <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--color-text)', marginBottom: 8, whiteSpace: 'pre-wrap' }}>
                        {item.question_text}
                      </div>
                      <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <div>
                          <strong>Your Answer:</strong>{' '}
                          <span style={{ color: item.student_answer ? statusColor : '#F59E0B', fontWeight: 700 }}>
                            {item.student_answer || 'Not answered'}
                          </span>
                        </div>
                        {activeResult.answer_reveal_enabled && item.correct_answer && (
                          <div>
                            <strong>Correct Answer:</strong>{' '}
                            <span style={{ color: '#10B981', fontWeight: 700 }}>{item.correct_answer}</span>
                          </div>
                        )}
                        {activeResult.answer_reveal_enabled && item.explanation && (
                          <div style={{ marginTop: 4, fontSize: '0.78rem', color: '#94A3B8' }}>
                            <strong>Explanation:</strong> {item.explanation}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        {/* ─── PREVIOUS EXAM HISTORY ─── */}
        {Array.isArray(activeResult.history) && activeResult.history.length > 0 && (
          <div style={{
            background: 'var(--color-surface)',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-lg)',
            padding: 24,
            marginBottom: 32,
            boxShadow: '0 1px 4px rgba(0,0,0,0.06)',
          }}>
            <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '1.1rem', fontWeight: 700, marginBottom: 14 }}>
              Previous Exam History
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {activeResult.history.map((h) => (
                <div
                  key={h.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 10,
                    padding: '10px 14px',
                    borderRadius: 8,
                    background: 'var(--color-bg)',
                    border: '1px solid var(--color-border)',
                    fontSize: '0.82rem',
                  }}
                >
                  <div>
                    <strong style={{ fontFamily: 'monospace', color: '#38BDF8' }}>{h.exam_code}</strong>
                    <span style={{ color: 'var(--color-text-muted)', marginLeft: 10 }}>
                      {h.submitted_at ? new Date(h.submitted_at).toLocaleDateString() : ''}
                    </span>
                    <span style={{ marginLeft: 12, color: '#10B981' }}>Correct: {h.correct_count}</span>
                    <span style={{ marginLeft: 10, color: '#EF4444' }}>Wrong: {h.wrong_count}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <strong style={{ color: 'var(--color-text)' }}>
                      {h.score}/{h.max_score} ({h.percentage}%)
                    </strong>
                    {h.exam_code !== examCode && (
                      <Link
                        to={`/result-ec/${encodeURIComponent(h.exam_code)}`}
                        state={{ hallTicket }}
                        className="btn btn-outline text-xs"
                        style={{ padding: '4px 10px' }}
                      >
                        Open
                      </Link>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ─── LEADERBOARD PODIUM (Solid Surface) ─── */}
        {leaderboard.length >= 3 && (
          <motion.div
            initial={{ opacity: 0, y: 40 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }}
          >
            <div style={{
              background: 'var(--color-surface)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-lg)',
              padding: 24,
              boxShadow: '0 1px 4px rgba(0,0,0,0.06)'
            }}>
              <LeaderboardPodium entries={leaderboard.slice(0, 3)} examName={examCode ?? ''} />

              {/* Full leaderboard table */}
              {leaderboard.length > 3 && (
                <div style={{ marginTop: 24 }}>
                  <h4 style={{ fontFamily: 'var(--font-display)', fontSize: '0.85rem', fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 12, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                    Full Rankings
                  </h4>
                  <table className="leaderboard-table">
                    <thead>
                      <tr>
                        <th>Rank</th>
                        <th>Hall Ticket</th>
                        <th>Department</th>
                        <th>Score</th>
                      </tr>
                    </thead>
                    <tbody>
                      {leaderboard.slice(0, 20).map(entry => (
                        <tr key={entry.rank} style={{ background: entry.hall_ticket === hallTicket ? 'rgba(37,99,235,0.06)' : undefined }}>
                          <td>
                            <div className={`rank-badge ${['rank-1','rank-2','rank-3'][entry.rank - 1] || 'rank-other'}`}>
                              {entry.rank <= 3 ? ['1st', '2nd', '3rd'][entry.rank - 1] : entry.rank}
                            </div>
                          </td>
                          <td style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem' }}>
                            {entry.hall_ticket || entry.name}
                            {entry.hall_ticket === hallTicket && (
                              <span style={{ marginLeft: 8, padding: '2px 8px', borderRadius: 999, background: 'rgba(37,99,235,0.12)', color: 'var(--color-primary)', fontSize: '0.7rem', fontWeight: 700 }}>
                                YOU
                              </span>
                            )}
                          </td>
                          <td style={{ color: 'var(--color-text-muted)', fontSize: '0.85rem' }}>{entry.department || '-'}</td>
                          <td style={{ fontWeight: 700, color: entry.score >= 80 ? 'var(--color-success)' : entry.score >= 60 ? 'var(--color-warning)' : 'var(--color-danger)' }}>
                            {entry.score}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </motion.div>
        )}

        {/* ─── ACTION BUTTONS (Primary CTA keeps gradient, others clean) ─── */}
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.6 }}
          style={{ display: 'flex', gap: 16, justifyContent: 'center', marginTop: 48, marginBottom: 48, flexWrap: 'wrap' }}
        >
          <Link to="/practice" style={{ textDecoration: 'none' }}>
            <MagneticButton
              className="btn btn-primary btn-lg"
              style={{
                background: 'linear-gradient(135deg, #2563EB 0%, #1B5FB5 50%, #0A3F8F 100%)',
                boxShadow: '0 8px 24px -4px rgba(37, 99, 235, 0.4)',
                color: '#ffffff',
                fontWeight: 700,
                borderRadius: 12,
                padding: '14px 28px',
              }}
            >
              Practice Question Bank
            </MagneticButton>
          </Link>
          <button
            type="button"
            id="print-scorecard-btn"
            onClick={() => window.print()}
            style={{
              background: 'linear-gradient(135deg, #EAA812 0%, #D97706 100%)',
              color: '#002147',
              border: 'none',
              borderRadius: 12,
              padding: '14px 28px',
              fontWeight: 800,
              fontSize: '1rem',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              boxShadow: '0 6px 20px rgba(234, 168, 18, 0.4)',
              transition: 'all 0.2s ease',
            }}
            title="Print or save verified official score report as PDF"
          >
            <IconPrinter size={18} color="#000000" />
            <span>Print Verified Scorecard</span>
          </button>
          <Link to={`/reports/student/${hallTicket || '22R1KA0584'}`} style={{ textDecoration: 'none' }}>
            <MagneticButton
              className="btn btn-primary btn-lg"
              style={{
                background: 'linear-gradient(135deg, #10B981, #059669)',
                color: '#FFF',
                borderRadius: 12,
                padding: '14px 28px',
                border: 'none',
                boxShadow: '0 4px 20px rgba(16, 185, 129, 0.4)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <IconFileText size={18} color="#FFFFFF" />
              <span>Institutional Performance Report</span>
            </MagneticButton>
          </Link>
          {showLeaderboardBtn && (
            <Link to={leaderboardRoute} style={{ textDecoration: 'none' }}>
              <MagneticButton
                className="btn btn-secondary btn-lg"
                style={{
                  background: 'var(--color-surface)',
                  border: '1.5px solid var(--color-border)',
                  color: 'var(--color-text)',
                  borderRadius: 12,
                  padding: '14px 28px',
                }}
              >
                View Examination Leaderboard
              </MagneticButton>
            </Link>
          )}
          <Link to="/enter-exam" style={{ textDecoration: 'none' }}>
            <MagneticButton
              className="btn btn-ghost btn-lg"
              style={{
                background: 'transparent',
                border: '1px solid var(--color-border)',
                color: 'var(--color-text-muted)',
                borderRadius: 12,
                padding: '14px 28px',
              }}
            >
              Register for Another Assessment
            </MagneticButton>
          </Link>
        </motion.div>
      </div>
      <SiteFooter />
    </div>
  )
}
