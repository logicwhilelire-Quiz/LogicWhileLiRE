import { useState, useEffect, useRef } from 'react'
import { useParams, useLocation, useNavigate, Link } from 'react-router-dom'
import axios from 'axios'
import { ResponsiveContainer, PieChart, Pie, Cell, Tooltip, Legend, BarChart, Bar, XAxis, YAxis, CartesianGrid } from 'recharts'
import { API_BASE_URL } from '../lib/config'
import { getStaffSessionUser, hasStaffToken, getActivePortalToken } from '../lib/staffSession'
import SiteHeader from '../components/SiteHeader'
import SiteFooter from '../components/SiteFooter'
import MagneticButton from '../components/3d/MagneticButton'
import Confetti from '../components/Confetti'
import LogicWhileLiRELoader from '../components/LogicWhileLiRELoader'
import { IconClipboard } from '../components/icons/HumanIcons'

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
  correctAnswers?: number
  correct_count?: number
  wrongAnswers?: number
  wrong_count?: number
  unanswered?: number
  violation_count?: number
  violations?: number
  max_violations?: number
  mcqScore?: number
  mcq_score?: number
  mcqMaxMarks?: number
  mcq_max_score?: number
  codingQuestions?: CodingQuestionItem[]
  coding_questions?: CodingQuestionItem[]
  hasCodingQuestions?: boolean
  has_coding_questions?: boolean
  violation_timeline?: Array<{
    id: string
    strike: number
    type: string
    label: string
    details?: string
    timestamp?: string | null
  }>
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
      order?: number
    }>
  }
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
  const [loading, setLoading] = useState(!result)
  const hydratedFullResultRef = useRef(false)
  const staffUser = getStaffSessionUser()
  const hasStudentSession = Boolean(
    localStorage.getItem('student_token') ||
    sessionStorage.getItem('student_token') ||
    localStorage.getItem('student_user') ||
    rawState?.hallTicket
  )
  const isStaffViewer = hasStaffToken() && !hasStudentSession
  const isLeaderboardStaff = isStaffViewer && ['inspector', 'admin', 'super_admin'].includes(String(staffUser.role || '').toLowerCase())
  const leaderboardRoute = examCode ? `/leaderboard/${examCode}` : '/leaderboard'
  const showLeaderboardBtn = Boolean(examCode && isLeaderboardStaff)
  const isExplicitlyUnpublished = Boolean(result && result.results_published === false)
  const hasRedactedNullScore = Boolean(
    result &&
    result.results_published !== true &&
    (result.score === null || result.score === undefined)
  )
  const isResultsPendingPublish = Boolean(
    result &&
    (isExplicitlyUnpublished ? (!isStaffViewer || hasRedactedNullScore) : hasRedactedNullScore)
  )

  // Auto-poll briefly when essay AI evaluation is still queued ('pending')
  useEffect(() => {
    if (!examCode || !String(hallTicket || '').trim()) return
    if (isResultsPendingPublish) return
    if (result?.essay_eval_status !== 'pending') return

    let cancelled = false
    let attempts = 0
    const poll = async () => {
      if (cancelled || attempts >= 10) return
      attempts += 1
      try {
        const tabSessionToken = sessionStorage.getItem(`lw_tab_token_${examCode.toUpperCase()}`) || undefined
        const authTok = getActivePortalToken(isStaffViewer)
        const r = await axios.get(`${BASE}/api/exam-code/${examCode}/result`, {
          params: { hallTicket, ...(tabSessionToken ? { session_token: tabSessionToken } : {}) },
          withCredentials: true,
          headers: authTok ? { Authorization: `Bearer ${authTok}` } : undefined,
        })
        const apiData = r.data?.data || r.data?.result || null
        if (
          !cancelled &&
          apiData &&
          (apiData.essay_rating || (apiData.essay_eval_status && apiData.essay_eval_status !== 'pending'))
        ) {
          setResult((prev) => (prev ? { ...prev, ...apiData } : apiData))
          return
        }
      } catch { }
      if (!cancelled && attempts < 10) {
        setTimeout(poll, 2000)
      }
    }
    const tId = setTimeout(poll, 1800)
    return () => {
      cancelled = true
      clearTimeout(tId)
    }
  }, [examCode, hallTicket, isResultsPendingPublish, result?.essay_eval_status, isStaffViewer])

  useEffect(() => {
    const needsFullHydrate = Boolean(
      examCode &&
      String(hallTicket || '').trim() &&
      (!result || (!hydratedFullResultRef.current && (
        (isStaffViewer && result.results_published !== true && (result.score === null || result.score === undefined)) ||
        (!isResultsPendingPublish && (!result.highlights?.sections || result.highlights.sections.length === 0))
      )))
    )
    if (!examCode) return
    if (!String(hallTicket || '').trim()) {
      setLoading(false)
      return
    }
    if (!needsFullHydrate) return
    hydratedFullResultRef.current = true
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
  }, [examCode, hallTicket, result, isStaffViewer, isResultsPendingPublish])

  const activeResult: ResultData = result || {
    score: 0,
    totalMarks: 0,
    percentage: 0,
    rank: 0,
    totalCandidates: 0,
    correctAnswers: 0,
    wrongAnswers: 0,
    unanswered: 0,
  }

  const resolvedTotalMarks = activeResult.totalMarks ?? activeResult.max_score ?? 0
  const resolvedCorrect = activeResult.correctAnswers ?? activeResult.correct_count ?? 0
  const resolvedWrong = activeResult.wrongAnswers ?? activeResult.wrong_count ?? 0
  const resolvedSkipped = activeResult.unanswered ?? 0
  const resolvedRank = (activeResult.rank && activeResult.rank > 0) ? activeResult.rank : 0
  const resolvedTotalCandidates = (activeResult.totalCandidates && activeResult.totalCandidates > 0) ? activeResult.totalCandidates : 0
  const pct = activeResult.percentage ?? (resolvedTotalMarks > 0 ? Math.round(((activeResult.score ?? 0) / resolvedTotalMarks) * 100) : 0)
  const passingThreshold = activeResult.passing_percentage ?? 40
  const scoreColor = pct >= 80 ? '#10B981' : pct >= passingThreshold ? '#F59E0B' : '#EF4444'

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
  const codingMarksTotal = initialCodingQuestions.reduce((sum, cq) => sum + Number(cq.marks || 0), 0)
  const effectiveMcqMaxMarks =
    activeResult.mcq_max_score ??
    activeResult.mcqMaxMarks ??
    (hasCodingQuestions ? Math.max(1, (resolvedTotalMarks || 35) - codingMarksTotal) : (resolvedTotalMarks || 0))
  const effectiveMcqScore = activeResult.mcq_score ?? activeResult.mcqScore ?? activeResult.score ?? 0
  const effectiveMcqPct = effectiveMcqMaxMarks > 0 ? Math.round((effectiveMcqScore / effectiveMcqMaxMarks) * 1000) / 10 : 0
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
  const { rank: animatedRank } = useRankCounter(resolvedRank, Math.max(1, resolvedTotalCandidates), 1500)
  const animatedCorrect = useAnimatedCounter(resolvedCorrect, 1000)
  const animatedWrong = useAnimatedCounter(resolvedWrong, 1000)
  const animatedSkipped = useAnimatedCounter(resolvedSkipped, 1000)

  if (loading) {
    return (
      <div className="page-center" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <LogicWhileLiRELoader size="lg" message="Computing LogicWhile LiRE authoritative score..." />
      </div>
    )
  }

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
                <button type="button" onClick={() => navigate(leaderboardRoute)} className="btn btn-secondary btn-full">
                  View Examination Leaderboard
                </button>
              )}
              <button type="button" onClick={() => navigate('/login')} className="btn btn-primary btn-full">
                Go to Candidate Portal
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const cVal = Number(resolvedCorrect)
  const wVal = Number(resolvedWrong)
  const uVal = Number(resolvedSkipped)
  const pieData = [
    { name: 'Correct', value: cVal, color: '#10B981' },
    { name: 'Wrong', value: wVal, color: '#EF4444' },
    { name: 'Skipped', value: uVal, color: '#F59E0B' },
  ].filter(d => d.value > 0)
  const secHighlights = Array.isArray(activeResult.highlights?.sections) ? activeResult.highlights!.sections : []
  const barData = secHighlights
    .filter((s) => Number(s.max_score || 0) > 0)
    .map((s) => ({
      section: s.section.length > 16 ? `${s.section.slice(0, 15)}…` : s.section,
      Score: Number(s.score || 0),
      MaxMarks: Number(s.max_score || 0),
    }))
  const vCount = Number(activeResult.violation_count ?? activeResult.violations ?? 0)
  const maxViol = Number(activeResult.max_violations ?? 3)
  const vTimeline = Array.isArray(activeResult.violation_timeline) ? activeResult.violation_timeline : []

  const hasEssayCard = Boolean(
    activeResult.essay_rating ||
    activeResult.essay_eval_status === 'pending' ||
    (activeResult.essay_rubric_reasons && typeof activeResult.essay_rubric_reasons === 'object')
  )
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
    <div className="print-scorecard-root" style={{ minHeight: '100vh', background: 'var(--color-bg)', position: 'relative', overflow: 'hidden' }}>
      <style>{`
        @media print {
          .print-scorecard-root { overflow: visible !important; }
          .print-scorecard-root .page-content { padding-top: 8px !important; }
        }
      `}</style>
      {!isResultsPendingPublish && passed && !isTerminated && <Confetti particleCount={140} durationMs={4500} />}

      <SiteHeader />

      <div className="page-content" style={{ paddingTop: 96, position: 'relative', zIndex: 1 }}>
        {isResultsPendingPublish ? (
          <div style={{ maxWidth: 680, margin: '40px auto', padding: '32px 28px', background: 'var(--color-surface)', border: '1.5px solid rgba(255,180,0,0.45)', borderRadius: 16, textAlign: 'center' }}>
            <div style={{ display: 'inline-flex', padding: '6px 14px', borderRadius: 999, background: 'rgba(255,180,0,0.14)', color: '#FFB400', fontWeight: 800, fontSize: '0.78rem', marginBottom: 14 }}>
              RESULTS PENDING PUBLICATION
            </div>
            <h2 style={{ fontSize: '1.5rem', fontWeight: 800, marginBottom: 10 }}>
              Submission Recorded Safely
            </h2>
            <p style={{ color: 'var(--color-text-muted)', fontSize: '0.94rem', lineHeight: 1.65, marginBottom: 20 }}>
              Your responses for <strong>{examCode}</strong> have been saved and locked. Your score, section marks, and accuracy will appear here as soon as the administrator releases the results.
            </p>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 16, flexWrap: 'wrap', fontSize: '0.84rem', color: 'var(--color-text-faint)', marginBottom: 22 }}>
              <span>Exam Code: <strong style={{ fontFamily: 'monospace' }}>{examCode}</strong></span>
              <span>&bull;</span>
              <span>Status: <strong>{isTerminated ? 'Terminated' : 'Submitted'}</strong></span>
              <span>&bull;</span>
              <span>Violations: <strong>{vCount} / {maxViol}</strong></span>
            </div>
            <button type="button" onClick={() => navigate('/student/dashboard')} className="btn btn-primary">
              Back to Student Dashboard
            </button>
          </div>
        ) : (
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

            {/* Unified Score-Only Card (Exam Code, Score, Correct, Wrong, Skipped, Percentage & Section Marks — Zero Answer Keys / Zero Time Taken) */}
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
              <div style={{ fontSize: '0.82rem', fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#FFB400', marginBottom: 6 }}>
                Exam Code · <span style={{ fontFamily: 'monospace' }}>{examCode}</span>
              </div>
              <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(2.4rem, 5vw, 3.4rem)', fontWeight: 900, color: scoreColor, margin: '6px 0 4px' }}>
                {animatedPct.toFixed(1)}%
              </h1>
              <p style={{ fontSize: '1rem', fontWeight: 700, color: isTerminated ? '#EF4444' : passed ? 'var(--color-success)' : 'var(--color-danger)', margin: '0 0 22px' }}>
                {isTerminated ? 'Disqualified' : passed ? 'Assessment Qualified' : 'Assessment Completed'}
              </p>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: 12 }}>
                <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: '14px 10px' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>
                    Score
                  </div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--color-text)' }}>
                    {Math.round(animatedScore)} / {resolvedTotalMarks}
                  </div>
                </div>
                <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: '14px 10px' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>
                    Correct
                  </div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#10B981' }}>
                    {Math.round(animatedCorrect)}
                  </div>
                </div>
                <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: '14px 10px' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>
                    Wrong
                  </div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#EF4444' }}>
                    {Math.round(animatedWrong)}
                  </div>
                </div>
                <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: '14px 10px' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>
                    Skipped
                  </div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#F59E0B' }}>
                    {Math.round(animatedSkipped)}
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
                {resolvedRank > 0 && resolvedTotalCandidates > 0 && (
                  <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: '14px 10px' }}>
                    <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>
                      Rank
                    </div>
                    <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#2563EB' }}>
                      #{animatedRank} / {resolvedTotalCandidates}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Section-Wise Scores (NO Questions / Answers / Time Taken) */}
            {secHighlights.length > 0 && (
              <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 16, padding: '20px 22px', marginBottom: 22 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: 'var(--color-text)' }}>
                    Section-Wise Score &amp; Performance Report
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
                          <div style={{ width: `${sec.max_score > 0 ? Math.max(4, sec.accuracy_pct) : (sec.total > sec.unanswered ? 100 : 8)}%`, height: '100%', background: sec.max_score > 0 ? (sec.accuracy_pct >= 70 ? '#10B981' : sec.accuracy_pct >= 45 ? '#F59E0B' : '#EF4444') : '#38BDF8' }} />
                        </div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
                          {sec.max_score > 0
                            ? `${sec.correct} correct \u2022 ${sec.wrong} wrong \u2022 ${sec.unanswered} skipped`
                            : `${Math.max(0, sec.total - sec.unanswered)} / ${sec.total} submitted \u2022 AI Rubric Evaluated`}
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            )}

            {/* Pie Chart & Section Score Bar Chart */}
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

            {/* AI Essay Rubric Evaluation (kept when Essay present) */}
            {hasEssayCard && (
              <div
                data-testid="ai-essay-scorecard"
                style={{
                  marginBottom: 22,
                  padding: '22px 24px',
                  background: 'var(--color-surface)',
                  border: `1.5px solid ${ratingColor}55`,
                  borderRadius: 16,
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
            )}

            {/* Recorded Proctoring Violations (Each Violation Listed) */}
            <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 16, padding: '18px 22px', marginBottom: 24 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: vTimeline.length > 0 ? 12 : 0 }}>
                <span style={{ fontSize: '0.95rem', fontWeight: 800, color: 'var(--color-text)' }}>
                  Proctoring Violations Recorded
                </span>
                <span
                  style={{
                    fontSize: '0.74rem',
                    fontWeight: 800,
                    padding: '3px 10px',
                    borderRadius: 999,
                    background: vCount > 0 ? 'rgba(239,68,68,0.14)' : 'rgba(16,185,129,0.14)',
                    color: vCount > 0 ? '#EF4444' : '#10B981',
                  }}
                >
                  {vCount} / {maxViol} Violations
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
              {showLeaderboardBtn && (
                <button type="button" onClick={() => navigate(leaderboardRoute)} className="btn btn-outline btn-lg" style={{ borderRadius: 12, padding: '12px 24px', fontWeight: 700 }}>
                  View Leaderboard
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      <SiteFooter />
    </div>
  )
}
