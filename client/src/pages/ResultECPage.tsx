import { useState, useEffect, lazy, Suspense } from 'react'
import { useParams, useLocation, useNavigate, Link } from 'react-router-dom'
import { motion } from 'framer-motion'
import axios from 'axios'
import { ResponsiveContainer, PieChart, Pie, Cell, Tooltip, Legend, BarChart, Bar, XAxis, YAxis, CartesianGrid } from 'recharts'
import { API_BASE_URL } from '../lib/config'
import { getStaffSessionUser, hasStaffToken, getActivePortalToken } from '../lib/staffSession'
import SiteHeader from '../components/SiteHeader'
import SiteFooter from '../components/SiteFooter'
import GlowCard from '../components/3d/GlowCard'
import MagneticButton from '../components/3d/MagneticButton'
import ShimmerText from '../components/3d/ShimmerText'
import Confetti from '../components/Confetti'
import LogicWhileLiRELoader from '../components/LogicWhileLiRELoader'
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
  results_published?: boolean
  essay_rating?: string | null
  essay_eval_status?: string | null
  essay_rubric_reasons?: Record<string, string> | string[] | null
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
  section_times?: Record<string, { elapsed_seconds: number; allocated_seconds: number; status: string; order?: number }>
  violation_timeline?: Array<{
    id: string
    strike: number
    type: string
    label: string
    details?: string
    timestamp?: string | null
    is_false_positive?: boolean
  }>
  violation_summary?: {
    camera: { no_face: number; multiple_faces: number; camera_disabled: number; camera_covered: number; looking_away: number; total: number }
    screen: { fullscreen_exit: number; tab_switch: number; window_minimize: number; restricted_shortcut: number; total: number }
  }
  answer_reveal_enabled?: boolean
  highlights?: {
    caliber_band?: string
    accuracy_pct?: number
    attempted_count?: number
    strongest_section?: string | null
    weakest_section?: string | null
    sections?: Array<{
      section: string
      total: number
      correct: number
      wrong: number
      unanswered: number
      score: number
      max_score: number
      accuracy_pct: number
    }>
  }
  question_review?: Array<{
    id: string
    index: number
    section: string
    question_type: string
    question_text: string
    starter_code?: string | null
    code_snippet?: string | null
    diagram_url?: string | null
    image_url?: string | null
    options?: Record<string, string> | null
    marks: number
    earned_marks?: number
    student_answer: string | null
    student_answer_text?: string | null
    student_answer_key?: string | null
    correct_answer?: string | null
    correct_answer_text?: string | null
    correct_answer_key?: string | null
    explanation?: string | null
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
  const fallbackStuHt = (() => {
    try {
      const su = JSON.parse(localStorage.getItem('student_user') || 'null')
      const att = JSON.parse(localStorage.getItem('logicwhilelire_attempt') || 'null')
      return String(su?.hall_ticket || su?.roll_number || att?.hallTicket || '').trim()
    } catch { return '' }
  })()
  const hallTicket = rawState?.hallTicket || (examCode ? localStorage.getItem(`hallTicket_${examCode}`) : '') || fallbackStuHt || ''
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
  const [reviewFilter, setReviewFilter] = useState<'all' | 'correct' | 'wrong' | 'unanswered'>('all')
  const [sectionFilter, setSectionFilter] = useState<string>('ALL')
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 })
  const staffUser = getStaffSessionUser()
  const isLeaderboardStaff = hasStaffToken() && String(staffUser.role || '').toLowerCase() === 'inspector'
  const leaderboardRoute = examCode ? `/leaderboard/${examCode}` : '/leaderboard'
  const showLeaderboardBtn = Boolean(examCode && isLeaderboardStaff)
  const isStaffViewer = hasStaffToken()
  const isResultsPendingPublish = Boolean(result && result.results_published !== true && !isStaffViewer)
  void lbPublished

  // Auto-poll briefly when essay AI evaluation is still queued ('pending')
  useEffect(() => {
    if (!examCode || !String(hallTicket || '').trim()) return;
    if (isResultsPendingPublish) return;
    if (result?.essay_eval_status !== 'pending') return;

    let cancelled = false;
    let attempts = 0;
    const poll = async () => {
      if (cancelled || attempts >= 6) return;
      attempts += 1;
      try {
        const tabSessionToken = sessionStorage.getItem(`lw_tab_token_${examCode.toUpperCase()}`) || undefined;
        const authTok = getActivePortalToken(isStaffViewer);
        const r = await axios.get(`${BASE}/api/exam-code/${examCode}/result`, {
          params: { hallTicket, ...(tabSessionToken ? { session_token: tabSessionToken } : {}) },
          withCredentials: true,
          headers: authTok ? { Authorization: `Bearer ${authTok}` } : undefined,
        });
        const apiData = r.data?.data || r.data?.result || null;
        if (!cancelled && apiData && apiData.essay_eval_status && apiData.essay_eval_status !== 'pending') {
          setResult((prev) => (prev ? { ...prev, ...apiData } : apiData));
          return;
        }
      } catch { }
      if (!cancelled && attempts < 6) {
        setTimeout(poll, 2500);
      }
    };
    const tId = setTimeout(poll, 2200);
    return () => {
      cancelled = true;
      clearTimeout(tId);
    };
  }, [examCode, hallTicket, isResultsPendingPublish, result?.essay_eval_status, isStaffViewer]);

  useEffect(() => {
    if (examCode && !result) {
      if (!String(hallTicket || '').trim()) {
        setLoading(false)
      } else {
        const tabSessionToken = sessionStorage.getItem(`lw_tab_token_${examCode.toUpperCase()}`) || undefined
        const authTok = getActivePortalToken(isStaffViewer)
        axios.get(`${BASE}/api/exam-code/${examCode}/result`, {
          params: { hallTicket, ...(tabSessionToken ? { session_token: tabSessionToken } : {}) },
          withCredentials: true,
          headers: authTok ? { Authorization: `Bearer ${authTok}` } : undefined,
        })
          .then(r => {
            const apiData = r.data?.data || r.data?.result || (r.data?.score !== undefined ? r.data : null)
            if (apiData) setResult(prev => (prev ? { ...prev, ...apiData } : apiData))
            setLoading(false)
          })
          .catch(() => setLoading(false))
      }
    }

    // Leaderboard is strictly restricted to Inspector login (backend-enforced)
    if (examCode && isLeaderboardStaff) {
      const staffTok = localStorage.getItem('inspector_token') || sessionStorage.getItem('inspector_token') || ''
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
  }, [examCode, hallTicket, result, isLeaderboardStaff, isStaffViewer])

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
      <LogicWhileLiRELoader size="lg" message="Computing LogicWhile LiRE authoritative score & sector analytics..." />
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

  return (
    <div className="print-scorecard-root" style={{ minHeight: '100vh', background: 'var(--color-bg)', position: 'relative', overflow: 'hidden' }}>
      <style>{`
        @media print {
          .print-scorecard-root { overflow: visible !important; }
          .print-scorecard-root .page-content { padding-top: 8px !important; }
        }
      `}</style>
      {/* Celebration Confetti when qualified (never on terminated attempts) */}
      {passed && !isTerminated && <Confetti particleCount={140} durationMs={4500} />}

      <SiteHeader />

      <div className="page-content" style={{ paddingTop: 96, position: 'relative', zIndex: 1 }}>
        {isResultsPendingPublish && (
          <div style={{ maxWidth: 680, margin: '40px auto', padding: '32px 28px', background: 'var(--color-surface)', border: '1.5px solid rgba(255,180,0,0.45)', borderRadius: 16, textAlign: 'center' }}>
            <div style={{ display: 'inline-flex', padding: '6px 14px', borderRadius: 999, background: 'rgba(255,180,0,0.14)', color: '#FFB400', fontWeight: 800, fontSize: '0.78rem', marginBottom: 14 }}>
              RESULTS PENDING PUBLICATION
            </div>
            <h2 style={{ fontSize: '1.5rem', fontWeight: 800, marginBottom: 10 }}>
              Submission Recorded Safely
            </h2>
            <p style={{ color: 'var(--color-text-muted)', fontSize: '0.94rem', lineHeight: 1.65, marginBottom: 20 }}>
              Your responses for <strong>{examCode}</strong> have been saved and locked. Your complete closing scorecard (marks, accuracy, section times, integrity, and essay rating) will appear here as soon as the administrator publishes results.
            </p>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 16, flexWrap: 'wrap', fontSize: '0.84rem', color: 'var(--color-text-faint)', marginBottom: 22 }}>
              <span>Status: <strong>{isTerminated ? 'Terminated' : 'Submitted'}</strong></span>
              <span>&bull;</span>
              <span>Recorded Violations: <strong>{Number((activeResult as any).violation_count ?? (activeResult as any).violations ?? 0)}</strong></span>
              {resolvedTimeTaken > 0 && (
                <>
                  <span>&bull;</span>
                  <span>Time Taken: <strong>{Math.floor(resolvedTimeTaken / 60)}m {resolvedTimeTaken % 60}s</strong></span>
                </>
              )}
            </div>
            <button type="button" onClick={() => navigate('/student/dashboard')} className="btn btn-primary">
              Back to Student Dashboard
            </button>
          </div>
        )}
        {!isResultsPendingPublish && !isStaffViewer && (() => {
          const cVal = Number(resolvedCorrect ?? 0)
          const wVal = Number(resolvedWrong ?? 0)
          const uVal = Number(activeResult.unanswered ?? 0)
          const pieData = [
            { name: 'Correct', value: cVal, color: '#10B981' },
            { name: 'Wrong', value: wVal, color: '#EF4444' },
            { name: 'Skipped', value: uVal, color: '#F59E0B' },
          ].filter(d => d.value > 0)
          const secHighlights = Array.isArray(activeResult.highlights?.sections) ? activeResult.highlights!.sections : []
          const barData = secHighlights.map((s) => ({
            section: s.section.length > 16 ? `${s.section.slice(0, 15)}…` : s.section,
            Score: Number(s.score || 0),
            MaxMarks: Number(s.max_score || 0),
          }))
          const vCount = Number((activeResult as any).violation_count ?? (activeResult as any).violations ?? 0)
          const vTimeline = Array.isArray(activeResult.violation_timeline) ? activeResult.violation_timeline : []

          return (
          <div style={{ maxWidth: 940, margin: '28px auto 56px', padding: '0 16px' }}>
            {isTerminated && (
              <div
                style={{
                  marginBottom: 20,
                  padding: '14px 18px',
                  background: 'rgba(239, 68, 68, 0.12)',
                  border: '1.5px solid #EF4444',
                  borderRadius: 12,
                  color: '#FCA5A5',
                  fontSize: '0.9rem',
                  textAlign: 'center',
                }}
              >
                <strong>Attempt Terminated &amp; Disqualified</strong> — {activeResult.termination_reason || 'Maximum proctoring violations reached'}
              </div>
            )}

            {/* Score, Correct Answers, Percentage & Ranking Summary (View-Only, Zero Downloads / Zero Keys) */}
            <div
              data-testid="student-score-only-card"
              style={{
                background: 'var(--color-surface)',
                border: '1.5px solid var(--color-border)',
                borderRadius: 18,
                padding: '28px 24px',
                textAlign: 'center',
                boxShadow: '0 12px 32px rgba(0,0,0,0.18)',
                marginBottom: 24,
              }}
            >
              <div style={{ fontSize: '0.78rem', fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#FFB400', marginBottom: 6 }}>
                Official Assessment Score · {examCode}
              </div>
              <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(2.4rem, 5vw, 3.4rem)', fontWeight: 900, color: scoreColor, margin: '6px 0 4px' }}>
                {animatedPct.toFixed(1)}%
              </h1>
              <p style={{ fontSize: '1rem', fontWeight: 700, color: isTerminated ? '#EF4444' : passed ? 'var(--color-success)' : 'var(--color-danger)', margin: '0 0 22px' }}>
                {isTerminated ? 'Disqualified' : passed ? 'Assessment Qualified' : 'Assessment Completed'}
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
                <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: '14px 10px' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>
                    Total Marks
                  </div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--color-text)' }}>
                    {Math.round(animatedScore)} / {resolvedTotalMarks}
                  </div>
                </div>
                <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: '14px 10px' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>
                    Correct Answers
                  </div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#10B981' }}>
                    {resolvedCorrect !== undefined ? Math.round(animatedCorrect) : 0}
                  </div>
                </div>
                <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: '14px 10px' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>
                    Percentage
                  </div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: scoreColor }}>
                    {animatedPct.toFixed(1)}%
                  </div>
                </div>
                {rankTarget > 0 && totalCandidates > 0 && (
                  <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: '14px 10px' }}>
                    <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>
                      Rank Standing
                    </div>
                    <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#2563EB' }}>
                      #{animatedRank} / {totalCandidates}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Section-Wise Scores + Highlights (NO Questions / Answers / Answer Key) */}
            {secHighlights.length > 0 && (
              <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 16, padding: '20px 22px', marginBottom: 22 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-text)' }}>
                    Section-Wise Score &amp; Performance Highlights
                  </h3>
                  {activeResult.highlights?.caliber_band && (
                    <span style={{ fontSize: '0.75rem', fontWeight: 800, color: '#FFB400', padding: '4px 10px', borderRadius: 999, background: 'rgba(255,180,0,0.14)', border: '1px solid rgba(255,180,0,0.35)' }}>
                      {activeResult.highlights.caliber_band}
                    </span>
                  )}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
                  {[...secHighlights]
                    .sort((a: any, b: any) => {
                      const oa = Number.isFinite(Number(a?.order)) ? Number(a.order) : Number.MAX_SAFE_INTEGER
                      const ob = Number.isFinite(Number(b?.order)) ? Number(b.order) : Number.MAX_SAFE_INTEGER
                      if (oa !== ob) return oa - ob
                      return String(a.section).localeCompare(String(b.section), undefined, { numeric: true, sensitivity: 'base' })
                    })
                    .map((sec) => (
                      <div key={sec.section} style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 10, padding: '10px 12px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', fontWeight: 700, marginBottom: 6 }}>
                          <span>{sec.section}</span>
                          <span style={{ color: 'var(--lw-gold-text, #FFB400)' }}>
                            {sec.max_score > 0 ? `${sec.score} / ${sec.max_score}` : 'Essay / NA'}
                          </span>
                        </div>
                        <div style={{ height: 6, borderRadius: 999, background: 'rgba(148,163,184,0.2)', overflow: 'hidden', marginBottom: 6 }}>
                          <div style={{ width: `${Math.max(4, sec.accuracy_pct)}%`, height: '100%', background: sec.accuracy_pct >= 70 ? '#10B981' : sec.accuracy_pct >= 45 ? '#F59E0B' : '#EF4444' }} />
                        </div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
                          {sec.correct} correct ({sec.accuracy_pct}% accuracy)
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            )}

            {/* Small Pie Chart & Visual Score Graph */}
            {(pieData.length > 0 || barData.length > 0) && (
              <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 16, padding: '20px 22px', marginBottom: 22 }}>
                <h3 style={{ margin: '0 0 14px', fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-text)' }}>
                  Visual Score &amp; Section Chart
                </h3>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 18 }}>
                  {pieData.length > 0 && (
                    <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: 12 }}>
                      <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 6, textAlign: 'center' }}>
                        Score Response Pie
                      </div>
                      <div style={{ width: '100%', height: 210 }}>
                        <ResponsiveContainer width="100%" height={210}>
                          <PieChart>
                            <Pie data={pieData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={42} outerRadius={72} paddingAngle={3}>
                              {pieData.map((entry, idx) => (
                                <Cell key={idx} fill={entry.color} />
                              ))}
                            </Pie>
                            <Tooltip />
                            <Legend />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}
                  {barData.length > 0 && (
                    <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: 12 }}>
                      <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 6, textAlign: 'center' }}>
                        Section Marks
                      </div>
                      <div style={{ width: '100%', height: 210 }}>
                        <ResponsiveContainer width="100%" height={210}>
                          <BarChart data={barData} margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                            <XAxis dataKey="section" tick={{ fill: '#94A3B8', fontSize: 10 }} />
                            <YAxis tick={{ fill: '#94A3B8', fontSize: 10 }} />
                            <Tooltip />
                            <Legend />
                            <Bar dataKey="Score" fill="#FF7A00" radius={[4, 4, 0, 0]} />
                            <Bar dataKey="MaxMarks" fill="#2563EB" radius={[4, 4, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Recorded Proctoring Violations (Each Violation Listed) */}
            <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 16, padding: '18px 22px', marginBottom: 24 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: vTimeline.length > 0 ? 12 : 0 }}>
                <span style={{ fontSize: '0.95rem', fontWeight: 800, color: 'var(--color-text)' }}>
                  Proctoring Violations Recorded
                </span>
                <span style={{
                  fontSize: '0.74rem',
                  fontWeight: 800,
                  padding: '3px 10px',
                  borderRadius: 999,
                  background: vCount > 0 ? 'rgba(239,68,68,0.14)' : 'rgba(16,185,129,0.14)',
                  color: vCount > 0 ? '#EF4444' : '#10B981',
                }}>
                  {vCount} / 3 Violations
                </span>
              </div>
              {vTimeline.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {vTimeline.map((vt, vIdx) => (
                    <div
                      key={vt.id || vIdx}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '8px 12px',
                        borderRadius: 8,
                        background: 'var(--color-bg)',
                        border: '1px solid var(--color-border)',
                        fontSize: '0.78rem',
                      }}
                    >
                      <div>
                        <strong style={{ color: 'var(--color-text)' }}>{vt.label}</strong>
                        {vt.details && <div style={{ color: 'var(--color-text-muted)', marginTop: 2 }}>{vt.details}</div>}
                      </div>
                      {vt.timestamp && (
                        <span style={{ color: 'var(--color-text-faint)', fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap' }}>
                          {new Date(vt.timestamp).toLocaleTimeString()}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'center', gap: 14, flexWrap: 'wrap' }}>
              <Link to="/student/dashboard" style={{ textDecoration: 'none' }}>
                <MagneticButton
                  className="btn btn-primary btn-lg"
                  style={{
                    background: 'linear-gradient(135deg, #2563EB 0%, #1B5FB5 100%)',
                    color: '#ffffff',
                    fontWeight: 700,
                    borderRadius: 12,
                    padding: '12px 26px',
                  }}
                >
                  Back to Student Dashboard
                </MagneticButton>
              </Link>
              <Link to={`/reports/student/${hallTicket || '22R1KA0584'}?examCode=${encodeURIComponent(examCode || '')}`} style={{ textDecoration: 'none' }}>
                <MagneticButton
                  className="btn btn-outline btn-lg"
                  style={{
                    background: 'var(--color-surface)',
                    border: '1.5px solid var(--color-border)',
                    color: 'var(--color-text)',
                    fontWeight: 700,
                    borderRadius: 12,
                    padding: '12px 24px',
                  }}
                >
                  View Performance Report (View-Only)
                </MagneticButton>
              </Link>
            </div>
          </div>
          )
        })()}
        {!isResultsPendingPublish && isStaffViewer && (
        <>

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
                background: 'rgba(255, 180, 0, 0.12)',
                border: '1px solid rgba(255, 180, 0, 0.35)',
                color: '#FFB400',
                fontSize: '0.75rem',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.08em',
                marginBottom: 8,
              }}>
                <IconAnalytics size={14} color="#FFB400" />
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
                      background: 'rgba(255, 180, 0, 0.14)',
                      border: '1px solid rgba(255, 180, 0, 0.35)',
                      color: '#FFB400',
                      fontSize: '0.74rem',
                      fontWeight: 800,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                    }}>
                      {resolvedCodingQuestions.every((cq) => Number(cq.marks) === 0)
                        ? 'Essay / Writing'
                        : resolvedCodingQuestions.some((cq) => Number(cq.marks) === 0)
                          ? 'Essay & Coding Review'
                          : 'Coding Questions'}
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
                              {isStaffViewer ? (cq.title || cq.text || `Coding Problem ${idx + 1}`) : (Number(cq.marks) === 0 ? `Essay Writing Task ${idx + 1}` : `Coding Problem ${idx + 1}`)}
                            </div>
                            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-faint)', marginTop: 2 }}>
                              {Number(cq.marks) === 0 ? 'Marks: NA • AI / Faculty Essay Rubric' : `Weight: ${cq.marks ?? 10} marks • Subjective Grade`}
                            </div>
                          </div>
                          <div>
                            {Number(cq.marks) === 0 && activeResult.essay_rating ? (
                              <span style={{
                                padding: '4px 10px',
                                borderRadius: 6,
                                background: 'rgba(16, 185, 129, 0.16)',
                                border: '1px solid rgba(16, 185, 129, 0.45)',
                                color: '#34D399',
                                fontSize: '0.74rem',
                                fontWeight: 800,
                                whiteSpace: 'nowrap',
                              }}>
                                Essay Rating: {activeResult.essay_rating}
                              </span>
                            ) : isAttempted ? (
                              <span style={{
                                padding: '4px 10px',
                                borderRadius: 6,
                                background: 'rgba(255, 180, 0, 0.14)',
                                border: '1px solid rgba(255, 180, 0, 0.35)',
                                color: '#FFB400',
                                fontSize: '0.74rem',
                                fontWeight: 700,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 5,
                                whiteSpace: 'nowrap',
                              }}>
                                <IconFileText size={14} color="#FFB400" />
                                <span>{Number(cq.marks) === 0 ? 'Pending evaluation' : 'Submitted, pending manual review'}</span>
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
              value: resolvedTimeTaken > 0
                ? (resolvedTimeTaken >= 60
                    ? `${Math.floor(resolvedTimeTaken / 60)}m${resolvedTimeTaken % 60 > 0 ? ` ${resolvedTimeTaken % 60}s` : ''}`
                    : `${resolvedTimeTaken}s`)
                : '—',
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

        {/* ─── MAIN GRID: Integrity & Verification Telemetry ─── */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 24, marginBottom: 48 }}>

          {/* Integrity & Performance Telemetry Card (real server violation counts) */}
          {(() => {
            const vCount = Number((activeResult as any).violation_count ?? (activeResult as any).violations ?? 0)
            const isTerm = isTerminated || String(activeResult.status || '').includes('terminated')
            const integrityScore = isTerm ? 0 : Math.max(0, 100 - vCount * 20)
            const badgeColor = isTerm ? '#EF4444' : vCount > 0 ? '#F59E0B' : '#10B981'
            const badgeBg = isTerm ? 'rgba(239,68,68,0.14)' : vCount > 0 ? 'rgba(245,158,11,0.14)' : 'rgba(16,185,129,0.12)'
            const badgeLabel = isTerm ? 'TERMINATED' : vCount > 0 ? `${vCount} VIOLATION${vCount === 1 ? '' : 'S'}` : 'VERIFIED'
            const logLabel = isTerm ? `Terminated (${vCount} flag${vCount === 1 ? '' : 's'})` : vCount > 0 ? `${vCount} Recorded Flag${vCount === 1 ? '' : 's'}` : 'No Violations Recorded'
            return (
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
                borderRadius: 999, background: badgeBg,
                color: badgeColor, border: `1px solid ${badgeColor}44`,
                letterSpacing: '0.04em'
              }}>
                {badgeLabel}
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
                <div style={{ fontSize: '1.3rem', fontWeight: 800, color: badgeColor, fontFamily: 'var(--font-display)' }}>
                  {integrityScore}%
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--color-text-faint)', marginTop: 2 }}>
                  {vCount === 0 && !isTerm ? 'Zero anti-cheat flags' : `${vCount} violation event${vCount === 1 ? '' : 's'} logged`}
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
                  Authoritative
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--color-text-faint)', marginTop: 2 }}>
                  Server-enforced timing
                </div>
              </div>

              <div style={{
                background: 'var(--color-bg)', padding: '14px 16px',
                borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-border)'
              }}>
                <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginBottom: 4 }}>
                  PROCTORING LOG
                </div>
                <div style={{ fontSize: '1.05rem', fontWeight: 700, color: badgeColor, fontFamily: 'var(--font-display)' }}>
                  {logLabel}
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--color-text-faint)', marginTop: 2 }}>
                  Screen &amp; camera telemetry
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
                <IconShield size={24} color={badgeColor} />
              </div>
            </div>

            {/* Camera vs Screen Violation Categorization Summary */}
            {activeResult.violation_summary && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginTop: 14 }}>
                <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', padding: '12px 14px' }}>
                  <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#F59E0B', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>
                    Camera Violations ({activeResult.violation_summary.camera.total})
                  </div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <div>No Person Detected: <strong style={{ color: 'var(--color-text)' }}>{activeResult.violation_summary.camera.no_face}</strong></div>
                    <div>Multiple Faces Detected: <strong style={{ color: 'var(--color-text)' }}>{activeResult.violation_summary.camera.multiple_faces}</strong></div>
                    <div>Camera Off / Covered: <strong style={{ color: 'var(--color-text)' }}>{activeResult.violation_summary.camera.camera_disabled + activeResult.violation_summary.camera.camera_covered}</strong></div>
                    <div>Looking Away Advisories: <strong style={{ color: 'var(--color-text)' }}>{activeResult.violation_summary.camera.looking_away}</strong></div>
                  </div>
                </div>
                <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', padding: '12px 14px' }}>
                  <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#38BDF8', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>
                    Screen &amp; Focus Violations ({activeResult.violation_summary.screen.total})
                  </div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <div>Out of Screen / Fullscreen Exit: <strong style={{ color: 'var(--color-text)' }}>{activeResult.violation_summary.screen.fullscreen_exit}</strong></div>
                    <div>Tab / Window Switch: <strong style={{ color: 'var(--color-text)' }}>{activeResult.violation_summary.screen.tab_switch}</strong></div>
                    <div>Window Minimized: <strong style={{ color: 'var(--color-text)' }}>{activeResult.violation_summary.screen.window_minimize}</strong></div>
                    <div>Restricted Shortcuts: <strong style={{ color: 'var(--color-text)' }}>{activeResult.violation_summary.screen.restricted_shortcut}</strong></div>
                  </div>
                </div>
              </div>
            )}

            {Array.isArray(activeResult.violation_timeline) && activeResult.violation_timeline.length > 0 && (
              <div style={{
                marginTop: 14,
                background: 'var(--color-bg)',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-sm)',
                padding: '14px 16px',
              }}>
                <div style={{ fontSize: '0.75rem', fontWeight: 800, color: badgeColor, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 10 }}>
                  Proctoring Violation &amp; Incident Record ({activeResult.violation_timeline.length})
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {activeResult.violation_timeline.map((vt, vIdx) => (
                    <div
                      key={vt.id || vIdx}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: 10,
                        padding: '8px 10px',
                        borderRadius: 8,
                        background: vt.is_false_positive ? 'rgba(16,185,129,0.08)' : 'rgba(239,68,68,0.08)',
                        border: `1px solid ${vt.is_false_positive ? 'rgba(16,185,129,0.28)' : 'rgba(239,68,68,0.28)'}`,
                        fontSize: '0.78rem',
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 700, color: 'var(--color-text)' }}>
                          #{vt.strike || vIdx + 1} · {vt.label}
                          {vt.is_false_positive && (
                            <span style={{ marginLeft: 8, fontSize: '0.68rem', color: '#34D399', fontWeight: 800 }}>
                              (DISMISSED BY ADMIN)
                            </span>
                          )}
                        </div>
                        {vt.details && (
                          <div style={{ fontSize: '0.73rem', color: 'var(--color-text-muted)', marginTop: 2 }}>
                            {vt.details}
                          </div>
                        )}
                      </div>
                      {vt.timestamp && (
                        <div style={{ fontSize: '0.7rem', color: 'var(--color-text-faint)', whiteSpace: 'nowrap', fontFamily: 'var(--font-mono)' }}>
                          {new Date(vt.timestamp).toLocaleTimeString()}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          )
          })()}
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
              {Object.entries(activeResult.section_times)
                .sort(([nameA, a], [nameB, b]) => {
                  const oa = Number.isFinite(Number(a?.order)) ? Number(a.order) : Number.MAX_SAFE_INTEGER;
                  const ob = Number.isFinite(Number(b?.order)) ? Number(b.order) : Number.MAX_SAFE_INTEGER;
                  if (oa !== ob) return oa - ob;
                  return String(nameA).localeCompare(String(nameB), undefined, { numeric: true, sensitivity: 'base' });
                })
                .map(([secName, info], secIdx) => {
                const elapsed = Number(info?.elapsed_seconds || 0);
                const alloc = Number(info?.allocated_seconds || 0);
                const usedPct = alloc > 0 ? Math.min(100, Math.round((elapsed / alloc) * 100)) : 0;
                const stLabel = String(info?.status || 'completed').toUpperCase();
                return (
                  <div key={secName} style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: '0.68rem', fontWeight: 800, color: '#38BDF8', letterSpacing: '0.04em' }}>
                        SECTION {secIdx + 1}
                      </span>
                      <span style={{ fontSize: '0.64rem', fontWeight: 800, color: stLabel === 'COMPLETED' ? '#10B981' : '#FBBF24', padding: '1px 6px', borderRadius: 999, background: stLabel === 'COMPLETED' ? 'rgba(16,185,129,0.12)' : 'rgba(245,158,11,0.12)' }}>
                        {stLabel}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--color-text)' }}>{secName}</div>
                    <div style={{ fontSize: '1.12rem', fontWeight: 800, color: '#FFB400', fontFamily: 'monospace' }}>
                      {Math.floor(elapsed / 60)}m {elapsed % 60}s
                      {alloc > 0 && <span style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', fontWeight: 600 }}> / {Math.round(alloc / 60)}m</span>}
                    </div>
                    {alloc > 0 && (
                      <div style={{ height: 4, borderRadius: 999, background: 'rgba(148,163,184,0.2)', overflow: 'hidden' }}>
                        <div style={{ width: `${usedPct}%`, height: '100%', background: 'linear-gradient(90deg, #FF7A00, #FFB400)' }} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ─── INTERACTIVE PIE CHART & SECTION BAR GRAPH ANALYTICS ─── */}
        {(() => {
          const cVal = Number(resolvedCorrect ?? 0)
          const wVal = Number(resolvedWrong ?? 0)
          const uVal = Number(activeResult.unanswered ?? 0)
          const pieData = [
            { name: 'Correct', value: cVal, color: '#10B981' },
            { name: 'Wrong', value: wVal, color: '#EF4444' },
            { name: 'Skipped', value: uVal, color: '#F59E0B' },
          ].filter(d => d.value > 0)
          const barData = (!isResultsPendingPublish && Array.isArray(activeResult.highlights?.sections) ? activeResult.highlights!.sections : [])
            .map((s) => ({
              section: s.section.length > 16 ? `${s.section.slice(0, 15)}…` : s.section,
              Score: Number(s.score || 0),
              MaxMarks: Number(s.max_score || 0),
              Accuracy: Number(s.accuracy_pct || 0),
            }))
          if (pieData.length === 0 && barData.length === 0) return null
          return (
            <div style={{
              background: 'var(--color-surface)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-lg)',
              padding: 24,
              marginBottom: 32,
              boxShadow: '0 1px 4px rgba(0,0,0,0.06)',
            }}>
              <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '1.1rem', fontWeight: 700, marginBottom: 16 }}>
                Visual Score Graphs &amp; Response Pie Chart
              </h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: 20 }}>
                {pieData.length > 0 && (
                  <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: 14 }}>
                    <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 8, textAlign: 'center' }}>
                      Question Response Breakdown
                    </div>
                    <div style={{ width: '100%', height: 240 }}>
                      <ResponsiveContainer width="100%" height={240}>
                        <PieChart>
                          <Pie data={pieData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={48} outerRadius={82} paddingAngle={3}>
                            {pieData.map((entry, idx) => (
                              <Cell key={idx} fill={entry.color} />
                            ))}
                          </Pie>
                          <Tooltip />
                          <Legend />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}
                {barData.length > 0 && (
                  <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: 14 }}>
                    <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 8, textAlign: 'center' }}>
                      Section Marks vs Max Marks
                    </div>
                    <div style={{ width: '100%', height: 240 }}>
                      <ResponsiveContainer width="100%" height={240}>
                        <BarChart data={barData} margin={{ top: 10, right: 16, left: 0, bottom: 10 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                          <XAxis dataKey="section" tick={{ fill: '#94A3B8', fontSize: 11 }} />
                          <YAxis tick={{ fill: '#94A3B8', fontSize: 11 }} />
                          <Tooltip />
                          <Legend />
                          <Bar dataKey="Score" fill="#FF7A00" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="MaxMarks" fill="#2563EB" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )
        })()}

        {/* ─── PERFORMANCE HIGHLIGHTS & CALIBER BREAKDOWN ─── */}
        {!isResultsPendingPublish && activeResult.highlights && Array.isArray(activeResult.highlights.sections) && activeResult.highlights.sections.length > 0 && (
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
                Performance Highlights &amp; Caliber Analysis
              </h3>
              <span style={{ fontSize: '0.78rem', fontWeight: 800, color: '#FFB400', padding: '4px 10px', borderRadius: 999, background: 'rgba(255,180,0,0.14)', border: '1px solid rgba(255,180,0,0.35)' }}>
                {activeResult.highlights.caliber_band || 'Caliber Recorded'} &bull; Accuracy {activeResult.highlights.accuracy_pct ?? 0}%
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, marginBottom: 16 }}>
              {activeResult.highlights.strongest_section && (
                <div style={{ padding: '12px 14px', borderRadius: 10, background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.3)' }}>
                  <div style={{ fontSize: '0.7rem', color: 'var(--lw-emerald-text, #6EE7B7)', fontWeight: 800, textTransform: 'uppercase' }}>Strongest Section</div>
                  <div style={{ fontSize: '0.95rem', fontWeight: 800, marginTop: 4 }}>{activeResult.highlights.strongest_section}</div>
                </div>
              )}
              {activeResult.highlights.weakest_section && (
                <div style={{ padding: '12px 14px', borderRadius: 10, background: 'rgba(245,158,11,0.1)', border: '1px solid rgba(245,158,11,0.3)' }}>
                  <div style={{ fontSize: '0.7rem', color: 'var(--lw-gold-text, #FDE047)', fontWeight: 800, textTransform: 'uppercase' }}>Needs Focus</div>
                  <div style={{ fontSize: '0.95rem', fontWeight: 800, marginTop: 4 }}>{activeResult.highlights.weakest_section}</div>
                </div>
              )}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
              {[...activeResult.highlights.sections]
                .sort((a: any, b: any) => {
                  const oa = Number.isFinite(Number(a?.order)) ? Number(a.order) : Number.MAX_SAFE_INTEGER
                  const ob = Number.isFinite(Number(b?.order)) ? Number(b.order) : Number.MAX_SAFE_INTEGER
                  if (oa !== ob) return oa - ob
                  return String(a.section).localeCompare(String(b.section), undefined, { numeric: true, sensitivity: 'base' })
                })
                .map((sec) => (
                <div key={sec.section} style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 10, padding: '10px 12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', fontWeight: 700, marginBottom: 6 }}>
                    <span>{sec.section}</span>
                    <span style={{ color: 'var(--lw-gold-text, #FFB400)' }}>{sec.max_score > 0 ? `${sec.score}/${sec.max_score}` : 'Essay / NA'}</span>
                  </div>
                  <div style={{ height: 6, borderRadius: 999, background: 'rgba(148,163,184,0.2)', overflow: 'hidden', marginBottom: 6 }}>
                    <div style={{ width: `${Math.max(4, sec.accuracy_pct)}%`, height: '100%', background: sec.accuracy_pct >= 70 ? '#10B981' : sec.accuracy_pct >= 45 ? '#F59E0B' : '#EF4444' }} />
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
                    {sec.correct} correct &bull; {sec.wrong} wrong &bull; {sec.unanswered} skipped ({sec.accuracy_pct}% acc)
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ─── ANSWER SHEET & OFFICIAL EXAM KEY (Staff-Only Audit View; Hidden from Students) ─── */}
        {isStaffViewer && !isResultsPendingPublish && Array.isArray(activeResult.question_review) && activeResult.question_review.length > 0 && (() => {
          const allQs = activeResult.question_review || []
          const availableSections = Array.from(new Set(allQs.map((q) => String(q.section || 'General'))))
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
          const filteredQs = allQs.filter((q) => {
            if (reviewFilter !== 'all' && q.status !== reviewFilter) return false
            if (sectionFilter !== 'ALL' && String(q.section || 'General') !== sectionFilter) return false
            return true
          })
          return (
            <div id="answer-sheet" style={{
              background: 'var(--color-surface)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-lg)',
              padding: 24,
              marginBottom: 32,
              boxShadow: '0 1px 4px rgba(0,0,0,0.06)',
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '1.1rem', fontWeight: 700, margin: 0 }}>
                    Complete Answer Sheet &amp; Official Exam Key
                  </h3>
                  <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', marginTop: 2 }}>
                    Question-by-question breakdown comparing your selected response against the verified answer key
                  </div>
                </div>
                <div className="print-hide" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  {availableSections.length > 1 && (
                    <select
                      aria-label="Filter by Section"
                      value={sectionFilter}
                      onChange={(e) => setSectionFilter(e.target.value)}
                      style={{
                        padding: '5px 10px',
                        borderRadius: 999,
                        fontSize: '0.75rem',
                        fontWeight: 700,
                        border: '1px solid var(--color-border)',
                        background: 'var(--color-bg)',
                        color: 'var(--color-text)',
                      }}
                    >
                      <option value="ALL">All Sections ({availableSections.length})</option>
                      {availableSections.map((sec) => (
                        <option key={sec} value={sec}>{sec}</option>
                      ))}
                    </select>
                  )}
                  {(['all', 'correct', 'wrong', 'unanswered'] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setReviewFilter(tab)}
                      style={{
                        padding: '5px 12px',
                        borderRadius: 999,
                        fontSize: '0.75rem',
                        fontWeight: 700,
                        border: reviewFilter === tab ? '1.5px solid var(--lw-gold-text, #FFB400)' : '1px solid var(--color-border)',
                        background: reviewFilter === tab ? 'rgba(255,180,0,0.16)' : 'transparent',
                        color: reviewFilter === tab ? 'var(--lw-gold-text, #FFB400)' : 'var(--color-text-muted)',
                        cursor: 'pointer',
                        textTransform: 'capitalize',
                      }}
                    >
                      {tab} ({tab === 'all' ? allQs.length : allQs.filter((q) => q.status === tab).length})
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {filteredQs.map((qr) => {
                  const statusColor = qr.status === 'correct' ? '#10B981' : qr.status === 'wrong' ? '#EF4444' : qr.status === 'evaluated' ? '#38BDF8' : '#F59E0B'
                  const optEntries = qr.options && typeof qr.options === 'object' ? Object.entries(qr.options) : []
                  return (
                    <div key={qr.id} style={{ background: 'var(--color-bg)', border: `1px solid ${statusColor}44`, borderRadius: 12, padding: '14px 16px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                        <span style={{ fontSize: '0.76rem', fontWeight: 800, color: '#FFB400' }}>
                          Q{qr.index} &bull; {qr.section}
                        </span>
                        <span style={{ fontSize: '0.72rem', fontWeight: 800, color: statusColor, padding: '2px 8px', borderRadius: 999, background: `${statusColor}18`, border: `1px solid ${statusColor}44`, textTransform: 'uppercase' }}>
                          {qr.status} ({qr.earned_marks}/{qr.marks} marks)
                        </span>
                      </div>
                      <pre style={{ margin: '0 0 10px', whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: '0.9rem', fontWeight: 600, color: 'var(--color-text)' }}>
                        {qr.question_text}
                      </pre>
                      {(qr.diagram_url || qr.image_url) && (
                        <div style={{ margin: '0 0 12px', padding: 10, borderRadius: 10, background: '#FFFFFF', border: '1px solid rgba(56,189,248,0.35)', textAlign: 'center' }}>
                          <img
                            src={qr.diagram_url || qr.image_url || ''}
                            alt={`Diagram for Question ${qr.index}`}
                            style={{ maxWidth: '100%', maxHeight: 240, objectFit: 'contain', display: 'block', margin: '0 auto', borderRadius: 6 }}
                          />
                        </div>
                      )}
                      {(qr.starter_code || qr.code_snippet) && (
                        <div style={{ margin: '0 0 12px', borderRadius: 10, background: '#070B14', border: '1px solid rgba(255,180,0,0.32)', overflow: 'hidden' }}>
                          <div style={{ padding: '6px 12px', background: 'rgba(255,180,0,0.1)', borderBottom: '1px solid rgba(255,180,0,0.2)', fontSize: '0.7rem', fontWeight: 800, color: '#FFB400', letterSpacing: '0.05em', textTransform: 'uppercase' }}>
                            {qr.question_type === 'code' ? 'Problem Code / Reference' : 'Pseudocode / Code Snippet'}
                          </div>
                          <div style={{ padding: '10px 0', overflowX: 'auto', maxHeight: 340, overflowY: 'auto' }}>
                            {String(qr.starter_code || qr.code_snippet || '').split('\n').map((cLine, cIdx) => (
                              <div key={cIdx} style={{ display: 'flex', alignItems: 'baseline', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '0.82rem', lineHeight: 1.6 }}>
                                <span style={{ width: 38, paddingRight: 10, textAlign: 'right', color: '#64748B', borderRight: '1px solid rgba(255,255,255,0.08)', flexShrink: 0, userSelect: 'none' }}>
                                  {cIdx + 1}
                                </span>
                                <pre className="lw-code-pre" style={{ margin: 0, padding: '0 14px', color: '#F1F5F9', whiteSpace: 'pre', fontFamily: 'inherit' }}>
                                  {cLine || ' '}
                                </pre>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      {optEntries.length > 0 ? (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8, marginBottom: 8 }}>
                          {optEntries.map(([optKey, optText]) => {
                            const isStudentPick = qr.student_answer === optKey
                            const isRightKey = qr.correct_answer === optKey
                            const optBg = isRightKey
                              ? 'rgba(16,185,129,0.14)'
                              : isStudentPick
                                ? 'rgba(239,68,68,0.14)'
                                : 'rgba(255,255,255,0.03)'
                            const optBorder = isRightKey
                              ? '1px solid rgba(16,185,129,0.55)'
                              : isStudentPick
                                ? '1px solid rgba(239,68,68,0.55)'
                                : '1px solid var(--color-border)'
                            return (
                              <div key={optKey} style={{ padding: '8px 10px', borderRadius: 8, background: optBg, border: optBorder, fontSize: '0.82rem', display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                                <span><strong>{optKey}.</strong> {optText}</span>
                                <span style={{ fontSize: '0.68rem', fontWeight: 800, whiteSpace: 'nowrap', color: isRightKey ? '#10B981' : isStudentPick ? '#EF4444' : 'transparent' }}>
                                  {isRightKey && isStudentPick ? '✓ YOURS (KEY)' : isRightKey ? '✓ ANSWER KEY' : isStudentPick ? '✗ YOUR PICK' : ''}
                                </span>
                              </div>
                            )
                          })}
                        </div>
                      ) : (
                        <div style={{ fontSize: '0.82rem', padding: '10px 12px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--color-border)', marginBottom: 8 }}>
                          <div style={{ fontWeight: 800, marginBottom: 6, color: '#38BDF8' }}>Your Submitted Code / Response:</div>
                          <pre className="lw-code-pre" style={{ margin: 0, padding: '10px 12px', borderRadius: 8, background: '#070B14', color: '#F1F5F9', whiteSpace: 'pre-wrap', overflowX: 'auto', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '0.8rem', lineHeight: 1.55 }}>
                            {qr.student_answer_text || qr.student_answer || 'No response submitted'}
                          </pre>
                        </div>
                      )}
                      {qr.explanation && (
                        <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', marginTop: 6 }}>
                          <strong>Explanation:</strong> {qr.explanation}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })()}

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
                    <strong style={{ fontFamily: 'monospace', color: '#FFB400' }}>{h.exam_code}</strong>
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

        {/* Leaderboard intentionally removed from Student Result Page (§13: Admin & Inspector only) */}

        {/* ─── ACTION BUTTONS (Primary CTA keeps gradient, others clean) ─── */}
        <motion.div
          className="print-hide"
          initial={{ opacity: 0, y: 24 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.6 }}
          style={{ display: 'flex', gap: 16, justifyContent: 'center', marginTop: 48, marginBottom: 48, flexWrap: 'wrap' }}
        >
          <Link to="/student/dashboard" style={{ textDecoration: 'none' }}>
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
              Back to Student Dashboard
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
        {!isResultsPendingPublish && !isStaffViewer && (() => {
          const cVal = Number(resolvedCorrect ?? 0)
          const wVal = Number(resolvedWrong ?? 0)
          const uVal = Number(activeResult.unanswered ?? 0)
          const pieData = [
            { name: 'Correct', value: cVal, color: '#10B981' },
            { name: 'Wrong', value: wVal, color: '#EF4444' },
            { name: 'Skipped', value: uVal, color: '#F59E0B' },
          ].filter(d => d.value > 0)
          const secHighlights = Array.isArray(activeResult.highlights?.sections) ? activeResult.highlights!.sections : []
          const barData = secHighlights.map((s) => ({
            section: s.section.length > 16 ? `${s.section.slice(0, 15)}…` : s.section,
            Score: Number(s.score || 0),
            MaxMarks: Number(s.max_score || 0),
          }))
          const vCount = Number((activeResult as any).violation_count ?? (activeResult as any).violations ?? 0)
          const vTimeline = Array.isArray(activeResult.violation_timeline) ? activeResult.violation_timeline : []

          return (
          <div style={{ maxWidth: 940, margin: '28px auto 56px', padding: '0 16px' }}>
            {isTerminated && (
              <div
                style={{
                  marginBottom: 20,
                  padding: '14px 18px',
                  background: 'rgba(239, 68, 68, 0.12)',
                  border: '1.5px solid #EF4444',
                  borderRadius: 12,
                  color: '#FCA5A5',
                  fontSize: '0.9rem',
                  textAlign: 'center',
                }}
              >
                <strong>Attempt Terminated &amp; Disqualified</strong> — {activeResult.termination_reason || 'Maximum proctoring violations reached'}
              </div>
            )}

            {/* Score, Correct Answers, Percentage & Ranking Summary (View-Only, Zero Downloads / Zero Keys) */}
            <div
              data-testid="student-score-only-card"
              style={{
                background: 'var(--color-surface)',
                border: '1.5px solid var(--color-border)',
                borderRadius: 18,
                padding: '28px 24px',
                textAlign: 'center',
                boxShadow: '0 12px 32px rgba(0,0,0,0.18)',
                marginBottom: 24,
              }}
            >
              <div style={{ fontSize: '0.78rem', fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#FFB400', marginBottom: 6 }}>
                Official Assessment Score · {examCode}
              </div>
              <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(2.4rem, 5vw, 3.4rem)', fontWeight: 900, color: scoreColor, margin: '6px 0 4px' }}>
                {animatedPct.toFixed(1)}%
              </h1>
              <p style={{ fontSize: '1rem', fontWeight: 700, color: isTerminated ? '#EF4444' : passed ? 'var(--color-success)' : 'var(--color-danger)', margin: '0 0 22px' }}>
                {isTerminated ? 'Disqualified' : passed ? 'Assessment Qualified' : 'Assessment Completed'}
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
                <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: '14px 10px' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>
                    Total Marks
                  </div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--color-text)' }}>
                    {Math.round(animatedScore)} / {resolvedTotalMarks}
                  </div>
                </div>
                <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: '14px 10px' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>
                    Correct Answers
                  </div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#10B981' }}>
                    {resolvedCorrect !== undefined ? Math.round(animatedCorrect) : 0}
                  </div>
                </div>
                <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: '14px 10px' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>
                    Percentage
                  </div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: scoreColor }}>
                    {animatedPct.toFixed(1)}%
                  </div>
                </div>
                {rankTarget > 0 && totalCandidates > 0 && (
                  <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: '14px 10px' }}>
                    <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>
                      Rank Standing
                    </div>
                    <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#2563EB' }}>
                      #{animatedRank} / {totalCandidates}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Section-Wise Scores + Highlights (NO Questions / Answers / Answer Key) */}
            {secHighlights.length > 0 && (
              <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 16, padding: '20px 22px', marginBottom: 22 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-text)' }}>
                    Section-Wise Score &amp; Performance Highlights
                  </h3>
                  {activeResult.highlights?.caliber_band && (
                    <span style={{ fontSize: '0.75rem', fontWeight: 800, color: '#FFB400', padding: '4px 10px', borderRadius: 999, background: 'rgba(255,180,0,0.14)', border: '1px solid rgba(255,180,0,0.35)' }}>
                      {activeResult.highlights.caliber_band}
                    </span>
                  )}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
                  {[...secHighlights]
                    .sort((a: any, b: any) => {
                      const oa = Number.isFinite(Number(a?.order)) ? Number(a.order) : Number.MAX_SAFE_INTEGER
                      const ob = Number.isFinite(Number(b?.order)) ? Number(b.order) : Number.MAX_SAFE_INTEGER
                      if (oa !== ob) return oa - ob
                      return String(a.section).localeCompare(String(b.section), undefined, { numeric: true, sensitivity: 'base' })
                    })
                    .map((sec) => (
                      <div key={sec.section} style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 10, padding: '10px 12px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', fontWeight: 700, marginBottom: 6 }}>
                          <span>{sec.section}</span>
                          <span style={{ color: 'var(--lw-gold-text, #FFB400)' }}>
                            {sec.max_score > 0 ? `${sec.score} / ${sec.max_score}` : 'Essay / NA'}
                          </span>
                        </div>
                        <div style={{ height: 6, borderRadius: 999, background: 'rgba(148,163,184,0.2)', overflow: 'hidden', marginBottom: 6 }}>
                          <div style={{ width: `${Math.max(4, sec.accuracy_pct)}%`, height: '100%', background: sec.accuracy_pct >= 70 ? '#10B981' : sec.accuracy_pct >= 45 ? '#F59E0B' : '#EF4444' }} />
                        </div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
                          {sec.correct} correct ({sec.accuracy_pct}% accuracy)
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            )}

            {/* Small Pie Chart & Visual Score Graph */}
            {(pieData.length > 0 || barData.length > 0) && (
              <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 16, padding: '20px 22px', marginBottom: 22 }}>
                <h3 style={{ margin: '0 0 14px', fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-text)' }}>
                  Visual Score &amp; Section Chart
                </h3>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 18 }}>
                  {pieData.length > 0 && (
                    <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: 12 }}>
                      <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 6, textAlign: 'center' }}>
                        Score Response Pie
                      </div>
                      <div style={{ width: '100%', height: 210 }}>
                        <ResponsiveContainer width="100%" height={210}>
                          <PieChart>
                            <Pie data={pieData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={42} outerRadius={72} paddingAngle={3}>
                              {pieData.map((entry, idx) => (
                                <Cell key={idx} fill={entry.color} />
                              ))}
                            </Pie>
                            <Tooltip />
                            <Legend />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}
                  {barData.length > 0 && (
                    <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: 12 }}>
                      <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 6, textAlign: 'center' }}>
                        Section Marks
                      </div>
                      <div style={{ width: '100%', height: 210 }}>
                        <ResponsiveContainer width="100%" height={210}>
                          <BarChart data={barData} margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                            <XAxis dataKey="section" tick={{ fill: '#94A3B8', fontSize: 10 }} />
                            <YAxis tick={{ fill: '#94A3B8', fontSize: 10 }} />
                            <Tooltip />
                            <Legend />
                            <Bar dataKey="Score" fill="#FF7A00" radius={[4, 4, 0, 0]} />
                            <Bar dataKey="MaxMarks" fill="#2563EB" radius={[4, 4, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Recorded Proctoring Violations (Each Violation Listed) */}
            <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 16, padding: '18px 22px', marginBottom: 24 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: vTimeline.length > 0 ? 12 : 0 }}>
                <span style={{ fontSize: '0.95rem', fontWeight: 800, color: 'var(--color-text)' }}>
                  Proctoring Violations Recorded
                </span>
                <span style={{
                  fontSize: '0.74rem',
                  fontWeight: 800,
                  padding: '3px 10px',
                  borderRadius: 999,
                  background: vCount > 0 ? 'rgba(239,68,68,0.14)' : 'rgba(16,185,129,0.14)',
                  color: vCount > 0 ? '#EF4444' : '#10B981',
                }}>
                  {vCount} / 3 Violations
                </span>
              </div>
              {vTimeline.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {vTimeline.map((vt, vIdx) => (
                    <div
                      key={vt.id || vIdx}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '8px 12px',
                        borderRadius: 8,
                        background: 'var(--color-bg)',
                        border: '1px solid var(--color-border)',
                        fontSize: '0.78rem',
                      }}
                    >
                      <div>
                        <strong style={{ color: 'var(--color-text)' }}>{vt.label}</strong>
                        {vt.details && <div style={{ color: 'var(--color-text-muted)', marginTop: 2 }}>{vt.details}</div>}
                      </div>
                      {vt.timestamp && (
                        <span style={{ color: 'var(--color-text-faint)', fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap' }}>
                          {new Date(vt.timestamp).toLocaleTimeString()}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'center', gap: 14, flexWrap: 'wrap' }}>
              <Link to="/student/dashboard" style={{ textDecoration: 'none' }}>
                <MagneticButton
                  className="btn btn-primary btn-lg"
                  style={{
                    background: 'linear-gradient(135deg, #2563EB 0%, #1B5FB5 100%)',
                    color: '#ffffff',
                    fontWeight: 700,
                    borderRadius: 12,
                    padding: '12px 26px',
                  }}
                >
                  Back to Student Dashboard
                </MagneticButton>
              </Link>
              <Link to={`/reports/student/${hallTicket || '22R1KA0584'}?examCode=${encodeURIComponent(examCode || '')}`} style={{ textDecoration: 'none' }}>
                <MagneticButton
                  className="btn btn-outline btn-lg"
                  style={{
                    background: 'var(--color-surface)',
                    border: '1.5px solid var(--color-border)',
                    color: 'var(--color-text)',
                    fontWeight: 700,
                    borderRadius: 12,
                    padding: '12px 24px',
                  }}
                >
                  View Performance Report (View-Only)
                </MagneticButton>
              </Link>
            </div>
          </div>
          )
        })()}
        {!isResultsPendingPublish && isStaffViewer && (activeResult.essay_rating || activeResult.essay_eval_status === 'pending' || (activeResult.essay_rubric_reasons && typeof activeResult.essay_rubric_reasons === 'object')) && (() => {
          const ratingStr = String(activeResult.essay_rating || (activeResult.essay_eval_status === 'pending' ? 'Pending evaluation' : 'Evaluated'))
          const ratingLower = ratingStr.toLowerCase()
          const ratingColor = ratingLower === 'excellent'
            ? '#10B981'
            : ratingLower === 'very good'
              ? '#38BDF8'
              : ratingLower === 'good'
                ? '#FFB400'
                : ratingLower === 'average'
                  ? '#FF7A00'
                  : ratingLower === 'poor'
                    ? '#EF4444'
                    : '#94A3B8'
          const rubricObj = (activeResult.essay_rubric_reasons && typeof activeResult.essay_rubric_reasons === 'object')
            ? activeResult.essay_rubric_reasons
            : null
          const essayPromptFeedback = (activeResult as any).essay_evaluation?.feedback || null

          return (
            <div
              data-testid="ai-essay-scorecard"
              style={{
                maxWidth: 920,
                margin: '0 auto 32px',
                padding: '22px 24px',
                background: 'var(--color-surface)',
                border: `1.5px solid ${ratingColor}55`,
                borderRadius: 16,
                backdropFilter: 'blur(14px)',
                boxShadow: '0 8px 28px rgba(0,0,0,0.18)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 14 }}>
                <div>
                  <div style={{ fontSize: '0.72rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.07em', color: '#FFB400' }}>
                    AI Essay Rubric Evaluation
                  </div>
                  <h3 style={{ margin: '2px 0 0', fontSize: '1.12rem', fontWeight: 800, color: 'var(--color-text)' }}>
                    Writing Assessment Breakdown &bull; Marks: NA
                  </h3>
                </div>
                <span
                  style={{
                    padding: '6px 14px',
                    borderRadius: 999,
                    fontSize: '0.84rem',
                    fontWeight: 800,
                    background: `${ratingColor}20`,
                    border: `1.5px solid ${ratingColor}66`,
                    color: ratingColor,
                  }}
                >
                  {ratingStr}
                </span>
              </div>

              {essayPromptFeedback && (
                <p style={{ margin: '0 0 14px', fontSize: '0.84rem', lineHeight: 1.55, color: 'var(--color-text-muted)' }}>
                  {essayPromptFeedback}
                </p>
              )}

              {rubricObj && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10, fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                  {Object.entries(rubricObj).map(([k, v]) => (
                    <div key={k} style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--color-border)' }}>
                      <div style={{ fontWeight: 800, fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: '#38BDF8', marginBottom: 4 }}>
                        {k.replace(/_/g, ' ')}
                      </div>
                      <div style={{ lineHeight: 1.45, color: 'var(--color-text)' }}>{String(v)}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })()}
        </>
        )}
      </div>
      <SiteFooter />
    </div>
  )
}
