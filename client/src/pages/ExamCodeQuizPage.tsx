import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react'
import { useParams, useNavigate, useLocation } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import axios from 'axios'
import { io as connectSocket, Socket } from 'socket.io-client'
import { API_BASE_URL, SOCKET_URL } from '../lib/config'
import { getClientDeviceId, getClientTabId, setStoredTabToken } from '../lib/deviceIdentity'
import { supabase } from '../lib/supabaseClient'
import ExamQuestionCard from '../components/exam/ExamQuestionCard'
import ExamTimerProgress from '../components/exam/ExamTimerProgress'

const ExamCodeEditor = lazy(() => import('../components/exam/ExamCodeEditor'))
const ExamFaceMonitor = lazy(() => import('../components/exam/ExamFaceMonitor'))
import BrandLogo from '../components/BrandLogo'
import ThemeToggle from '../components/ui/ThemeToggle'
import LogicWhileLiRELoader from '../components/LogicWhileLiRELoader'
import FullscreenEnforcementOverlay from '../components/exam/FullscreenEnforcementOverlay'
import ScreenShareWarningOverlay from '../components/exam/ScreenShareWarningOverlay'
import {
  bufferAnswer,
  getPendingAnswers,
  getAllCachedAnswers,
  markAnswersSynced,
  clearAnswerBuffer,
} from '../lib/offlineAnswerStore'
import HoloProctorDeskModal, { type ProctorCommsMessage } from '../components/HoloProctorDeskModal'
import AntiLeakWatermark from '../components/AntiLeakWatermark'
import { soundFx } from '../lib/synthAudio'
import {
  IconClock,
  IconShield,
  IconAlert,
  IconTerminal,
  IconLaunch,
  IconCheck,
  IconCross,
  IconRadio,
  IconChat,
  IconSearch,
  IconStop,
  IconRefresh,
  IconFileText,
} from '../components/icons/HumanIcons'

/* ── Types ── */
interface ExamQuestion {
  id: string
  text: string
  options?: string[]
  option_ids?: string[]
  option_items?: Array<{ id: string; text: string }>
  type: 'mcq' | 'code' | 'aptitude' | 'essay' | 'diagram'
  marks?: number
  time_limit?: number
  word_limit_min?: number
  word_limit_max?: number
  difficulty?: string
  topic?: string
  section?: string
  module_name?: string
  starter_code?: string
  code?: string
  diagram_url?: string
  image_url?: string
  test_cases?: Array<{ id: string; input_text: string; expected_output?: string; is_hidden: boolean; marks?: number }>
}

interface ExamSectionSummaryItem {
  name: string
  title: string
  type: 'coding' | 'mcq' | 'aptitude' | 'essay' | 'hybrid'
  total_questions: number
  mcq_count: number
  coding_count: number
  aptitude_count: number
  essay_count?: number
  duration_minutes?: number
  total_marks: number
  instructions?: string
}

interface ExamSession {
  candidateId: string
  candidateName?: string
  examName: string
  examCode: string
  subject?: string
  branch?: string
  targetSections?: string[]
  collegeCode?: string
  collegeName?: string
  instructions?: string
  sectionSummary?: ExamSectionSummaryItem[]
  totalMarks: number
  duration: number   // seconds
  questions: ExamQuestion[]
  proctoringMode?: 'webcam' | 'screen' | 'dual'
  proctoringEnabled?: boolean
  fullscreenLock?: boolean
  tabSwitchDetection?: boolean
  endTimeMs?: number
  violationThreshold?: number
  watermarkOpacity?: number
  watermarkShowExamCode?: boolean
  cameraPersistenceSeconds?: number
  violationAction?: 'terminate' | 'auto_submit' | 'warn'
  proctoringConfig?: {
    proctoring_enabled: boolean
    detect_no_face?: boolean
    detect_multiple_faces?: boolean
    detect_camera_off?: boolean
    max_violation_points: number
    no_face_points: number
    no_face_seconds: number
    multi_face_points: number
    look_away_warnings_per_violation: number
    look_away_points: number
    camera_off_suspend_seconds: number
    grace_period_seconds: number
  }
}

type FaceStatus = 'ok' | 'no_face' | 'face_cover' | 'multiple' | 'looking_away' | 'camera_movement' | 'camera_covered' | 'camera_disabled' | 'detector_error' | 'loading'

const BASE = API_BASE_URL

const ALLOWED_MCQ_KEYS = new Set([
  'Tab', 'Space', 'Enter', ' ',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  '1', '2', '3', '4',
  'Backspace',
])

function shuffleForStudent<T>(array: T[], seed: string): T[] {
  let s = 0
  for (let i = 0; i < seed.length; i++) {
    s = (s * 31 + seed.charCodeAt(i)) >>> 0
  }
  const result = [...array]
  for (let i = result.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0
    const j = s % (i + 1)
      ;[result[i], result[j]] = [result[j], result[i]]
  }
  if (result.length >= 2 && result.every((item, idx) => item === array[idx])) {
    return [...result.slice(1), result[0]]
  }
  return result
}

function normalizeExamApiQuestions(rawList: unknown[], hallTicket: string, isServerShuffled: boolean): ExamQuestion[] {
  const mapped: ExamQuestion[] = (rawList || []).map((raw: unknown) => {
    const q = (raw || {}) as Record<string, unknown>
    const rawT = String(q.question_type || q.type || 'mcq').toLowerCase()
    const normalizedType: ExamQuestion['type'] =
      rawT === 'coding' || rawT === 'code'
        ? 'code'
        : rawT === 'essay' || rawT === 'writing'
        ? 'essay'
        : rawT === 'diagram'
        ? 'diagram'
        : rawT === 'aptitude'
        ? 'aptitude'
        : 'mcq'
    const tags = Array.isArray(q.tags) ? q.tags.map(String) : []
    const tagDiagram = tags.find(t => t.startsWith('diagram:'))?.slice(8)
    const diagramUrl = (q.diagram_url || q.image_url || tagDiagram) as string | undefined
    return {
      id: String(q.id),
      text: (q.question_text || q.text || q.question) as string,
      options: normalizedType === 'essay' ? [] : ((q.options as string[]) || [q.option_a, q.option_b, q.option_c, q.option_d].filter(Boolean) as string[]),
      option_ids: Array.isArray(q.option_ids) ? (q.option_ids as string[]) : undefined,
      option_items: Array.isArray(q.option_items) ? (q.option_items as Array<{ id: string; text: string }>) : undefined,
      type: normalizedType,
      marks: normalizedType === 'essay' ? 0 : ((q.marks as number) || 1),
      word_limit_min: typeof q.word_limit_min === 'number' ? q.word_limit_min : undefined,
      word_limit_max: typeof q.word_limit_max === 'number' ? q.word_limit_max : undefined,
      difficulty: (q.difficulty as string) || 'Medium',
      topic: (q.topic as string) || 'General',
      section: (q.section as string) || (q.module_name as string) || (q.topic as string) || 'General',
      module_name: (q.module_name as string) || undefined,
      starter_code: (q.starter_code || q.code) as string | undefined,
      code: (q.code || q.starter_code) as string | undefined,
      diagram_url: diagramUrl,
      image_url: diagramUrl,
      test_cases: (q.test_cases as ExamQuestion['test_cases']) || [],
    }
  })

  if (isServerShuffled) return mapped
  // Fallback when server_shuffled is not set: swap questions within each section AND swap MCQ options deterministically
  const sectionGroups = new Map<string, ExamQuestion[]>()
  for (const q of mapped) {
    const secKey = String(q.section || q.module_name || q.topic || 'General').trim() || 'General'
    if (!sectionGroups.has(secKey)) sectionGroups.set(secKey, [])
    sectionGroups.get(secKey)!.push(q)
    }
  const clientShuffled: ExamQuestion[] = []
  for (const [secKey, secList] of sectionGroups.entries()) {
    const reordered = secList.length > 1 ? shuffleForStudent(secList, `${hallTicket}_${secKey}_qorder`) : secList
    for (const q of reordered) {
      if (Array.isArray(q.option_ids) && q.option_ids.length === (q.options?.length || 0) && q.option_ids.length > 0) {
        clientShuffled.push(q)
      } else if (q.options && q.options.length > 1 && q.type !== 'code' && q.type !== 'essay') {
        clientShuffled.push({
        ...q,
        options: shuffleForStudent(q.options, `${hallTicket}_${q.id}_opts`),
  })
      } else {
        clientShuffled.push(q)
      }
    }
  }
  return clientShuffled
}

export default function QuizPage() {
  const { examCode } = useParams<{ examCode: string }>()
  const navigate = useNavigate()
  const location = useLocation()
  const stateHt = (location.state as { hallTicket?: string } | null)?.hallTicket
  const storedHt = (() => {
    try {
      const raw = localStorage.getItem('logicwhilelire_attempt') || localStorage.getItem('growthran_attempt') || localStorage.getItem('lw_attempt') || '{}'
      return JSON.parse(raw)?.hallTicket
    } catch { return '' }
  })()
  const hallTicket: string = stateHt || storedHt || ''

  // Sprint 2 item 3: read server_start_time from router state (set by WaitingLobbyPage on EXAM_STARTED)
  // This is the single source of truth for computing correct remaining time for late joiners.
  const routerServerStartTime: number | undefined = (location.state as any)?.serverStartTime
  const routerDurationSeconds: number | undefined = (location.state as any)?.durationSeconds

  /* ── State ── */
  const [session, setSession] = useState<ExamSession | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [isInWaitingList, setIsInWaitingList] = useState(false)
  const [waitingExamData, setWaitingExamData] = useState<{
    exam_name?: string
    duration_minutes?: number
    total_questions?: number
  }>({})
  const [waitingLaunchStarting, setWaitingLaunchStarting] = useState(false)
  const [currentQ, setCurrentQ] = useState(0)
  const [questionElapsedSec, setQuestionElapsedSec] = useState(0)
  const hasManualNavRef = useRef(false)
  const [answers, setAnswers] = useState<Record<string, number | string>>({})
  const answersRef = useRef<Record<string, number | string>>(answers)
  answersRef.current = answers
  const [codeAnswers, setCodeAnswers] = useState<Record<string, string>>({})
  const codeAnswersRef = useRef<Record<string, string>>(codeAnswers)
  codeAnswersRef.current = codeAnswers
  const [flagged, setFlagged] = useState<Set<string>>(new Set())
  const [timeLeft, setTimeLeft] = useState(0)
  const timeLeftRef = useRef(0)
  timeLeftRef.current = timeLeft
  const [submitting, setSubmitting] = useState(false)
  const [showSubmitModal, setShowSubmitModal] = useState(false)
  const [violationCount, setViolationCount] = useState(0)
  const [cameraWarningCount, setCameraWarningCount] = useState(0)
  const cameraWarningCountRef = useRef(0)
  const [showViolationModal, setShowViolationModal] = useState(false)
  const [violationMsg, setViolationMsg] = useState('')
  const [faceStatus, setFaceStatus] = useState<FaceStatus>('loading')
  const faceStatusRef = useRef<FaceStatus>('loading')
  const [cameraPermissionRevoked, setCameraPermissionRevoked] = useState(false)
  const [cameraBlockedSticky, setCameraBlockedSticky] = useState(false)
  const cameraBlockedStickyRef = useRef(false)
  cameraBlockedStickyRef.current = cameraBlockedSticky
  const faceAnomalyStartRef = useRef<{ status: FaceStatus; startedAt: number; lastLoggedAt: number } | null>(null)
  const faceIncidentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latestLogViolationRef = useRef<((type: string, msg: string, opts?: { countAsStrike?: boolean }) => void) | null>(null)
  const [showProctoringAlert, setShowProctoringAlert] = useState(false)
  const proctorAlertTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const securityNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const violationModalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const adminWarningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const whisperTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const broadcastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sectionPreviewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const triggerBriefProctorAlert = useCallback(() => {
    setShowProctoringAlert(true)
    if (proctorAlertTimerRef.current) clearTimeout(proctorAlertTimerRef.current)
    proctorAlertTimerRef.current = setTimeout(() => setShowProctoringAlert(false), 3000)
  }, [])

  const triggerSecurityNotice = useCallback((text: string) => {
    setSecurityBlockNotice(text)
    if (securityNoticeTimerRef.current) clearTimeout(securityNoticeTimerRef.current)
    securityNoticeTimerRef.current = setTimeout(() => setSecurityBlockNotice(''), 3000)
  }, [])
  const [adminWarningMsg, setAdminWarningMsg] = useState('')
  const [showAdminWarning, setShowAdminWarning] = useState(false)
  const [_runResult, setRunResult] = useState<{ output: string; error?: string } | null>(null)
  const [showFullscreenOverlay, setShowFullscreenOverlay] = useState(false)
  const [fullscreenExitCount, setFullscreenExitCount] = useState(0)
  const fullscreenExitCountRef = useRef(0)
  const exitTimestampRef = useRef<number | null>(null)
  const violationRef = useRef(0)

  /* ── Strict Integrity Auto-Termination State ── */
  const [isTerminated, setIsTerminated] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() =>
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false
  )
  const [terminationReason, setTerminationReason] = useState('')
  const hasTerminatedRef = useRef(false)
  const isUnloadingRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  const sessionIdRef = useRef<string | undefined>(undefined)
  const attemptIdRef = useRef<string | undefined>(undefined)
  const sessionTokenRef = useRef<string | undefined>(undefined)
  const sessionRef = useRef<ExamSession | null>(null)
  sessionRef.current = session
  const activeExamSocketRef = useRef<Socket | null>(null)
  const realtimeChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null)
  const serverClockOffsetRef = useRef<number>(0)
  const endTimeMsRef = useRef<number>(0)
  const sectionDeadlineMsRef = useRef<Record<string, number>>({})
  const lastPauseAnchorMsRef = useRef<number | null>(null)
  const sectionHoldAnchorMsRef = useRef<number | null>(null)
  const studentExtendedSecondsRef = useRef<number>(0)
  const lastExtensionEventAtRef = useRef<number>(0)
  const sessionStartedAtRef = useRef<number>(0)
  const debounceSyncTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const currentQRef = useRef<number>(0)
  const [hasExitedExam, setHasExitedExam] = useState(false)
  const [camRetryKey, setCamRetryKey] = useState(0)
  const lastEscapeAtRef = useRef<number>(0)
  const lastDevtoolsAtRef = useRef<number>(0)
  const lastFocusViolationAtRef = useRef<number>(0)
  const wasFocusedOrVisibleRef = useRef<boolean>(true)
  const cameraWasVerifiedRef = useRef<boolean>(false)

  const stopAllMediaStreams = useCallback(() => {
    setHasExitedExam(true)
    if (screenStreamRef.current) {
      try { screenStreamRef.current.getTracks().forEach(t => t.stop()) } catch { }
      screenStreamRef.current = null
    }
    try {
      document.querySelectorAll('video').forEach((v) => {
        const mediaStream = (v as HTMLVideoElement).srcObject as MediaStream | null
        if (mediaStream && typeof mediaStream.getTracks === 'function') {
          mediaStream.getTracks().forEach((t) => {
            try { t.stop() } catch { }
          })
          ;(v as HTMLVideoElement).srcObject = null
        }
      })
    } catch { }
  }, [])

  useEffect(() => {
    // Reset exited flag on mount (prevents React 18 StrictMode double-mount cleanup from permanently killing camera)
    setHasExitedExam(false)
    // Track all global video/audio tracks across the page so nothing stays running on exit
    const stopAllTracksOnHide = () => {
      try {
        document.querySelectorAll('video, audio').forEach((el) => {
          const ms = (el as HTMLMediaElement).srcObject as MediaStream | null
          if (ms && typeof ms.getTracks === 'function') {
            ms.getTracks().forEach((t) => { try { t.stop() } catch { } })
            ;(el as HTMLMediaElement).srcObject = null
          }
        })
      } catch { }
    }
    return () => {
      stopAllTracksOnHide()
      if (screenStreamRef.current) {
        try { screenStreamRef.current.getTracks().forEach(t => t.stop()) } catch { }
        screenStreamRef.current = null
      }
    }
  }, [])

  /* ── Inspector Remote Actions & Integrity State ── */
  const [broadcastBanner, setBroadcastBanner] = useState('')
  const [whisperNotice, setWhisperNotice] = useState<{ message: string; inspectorName?: string } | null>(null)
  const [isExamPaused, setIsExamPaused] = useState(false)
  const isExamPausedRef = useRef(false)
  const [proctorDeskDefaultTab, setProctorDeskDefaultTab] = useState<'comms' | 'raise_hand' | 'telemetry'>('comms')
  const [isRetryingSubmit, setIsRetryingSubmit] = useState(false)
  const [submitRetryCount, setSubmitRetryCount] = useState(0)
  const [submitNetworkErrorNotice, setSubmitNetworkErrorNotice] = useState('')
  const [timeExtensionNotice, setTimeExtensionNotice] = useState('')
  const [securityBlockNotice, setSecurityBlockNotice] = useState('')
  const [showProctorDesk, setShowProctorDesk] = useState(false)
  const [proctorCommsLog, setProctorCommsLog] = useState<ProctorCommsMessage[]>([])
  const [unreadCommsCount, setUnreadCommsCount] = useState(0)
  const [soundEnabled, setSoundEnabled] = useState(true)

  /* ── Enhanced Candidate Controls & Telemetry ── */
  const [fontSizeScale] = useState<'normal' | 'large' | 'xl'>('large')
  const [paletteFilter, setPaletteFilter] = useState<'all' | 'answered' | 'unanswered' | 'flagged'>('all')
  const [paletteScope, setPaletteScope] = useState<'section' | 'all'>('section')
  const [sectionTimers, setSectionTimers] = useState<Record<string, { remaining: number; total: number; expired: boolean; status?: 'pending' | 'active' | 'locked' | 'completed' }>>({})
  const sectionTimersRef = useRef<Record<string, { remaining: number; total: number; expired: boolean; status?: 'pending' | 'active' | 'locked' | 'completed' }>>({})
  const sectionEpochRef = useRef(0)
  const [sectionLockNotice, setSectionLockNotice] = useState('')
  const [sectionTransitionBanner, setSectionTransitionBanner] = useState<{
    phase: 'completed' | 'starting';
    completedSection?: string;
    nextSection: string;
    questionCount: number;
    marks: number;
    durationMinutes: number;
  } | null>(null)
  const [pendingAdvanceSection, setPendingAdvanceSection] = useState<string | null>(null)
  const sectionAdvancingRef = useRef(false)
  const [lastAutoSavedAt, setLastAutoSavedAt] = useState<string>('')
  const [batteryLevel, setBatteryLevel] = useState<number | null>(null)

  useEffect(() => {
    let mounted = true
    if (typeof navigator !== 'undefined' && 'getBattery' in navigator) {
      (navigator as any).getBattery?.().then((b: any) => {
        if (!mounted) return
        setBatteryLevel(Math.round(b.level * 100))
        b.addEventListener('levelchange', () => {
          if (mounted) setBatteryLevel(Math.round(b.level * 100))
        })
      }).catch(() => { })
    }
    return () => { mounted = false }
  }, [])

  /* ── 1.4 Offline Resilience & Sync Queue ── */
  const [isOffline, setIsOffline] = useState(!navigator.onLine)
  const [showReconnectedAlert, setShowReconnectedAlert] = useState(false)
  const [pendingSyncCount, setPendingSyncCount] = useState(0)

  const syncRetryCountRef = useRef(0)
  const syncRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const syncPendingAnswers = useCallback(async () => {
    if (!examCode || !hallTicket) return
    try {
      const pending = await getPendingAnswers(examCode, hallTicket)
      setPendingSyncCount(pending.length)
      if (pending.length === 0 || !navigator.onLine) {
        return
      }
      const items = pending.map(p => ({
        question_id: p.questionId,
        answer: p.answer,
        type: p.type,
      }))
      const { data } = await axios.post(`${BASE}/api/exam-code/${examCode}/save-answer`, {
        examCode,
        candidateId: hallTicket,
        attemptId: attemptIdRef.current,
        session_token: sessionTokenRef.current,
        current_question_index: currentQRef.current,
        items,
      }, { timeout: 12000 })
      if (data?.success) {
        syncRetryCountRef.current = 0
        await markAnswersSynced(pending.map(p => p.id))
        setPendingSyncCount(0)
        setLastAutoSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }))
      }
    } catch (err: any) {
      if (err?.response?.data?.code === 'SESSION_EVICTED' || err?.response?.data?.code === 'CONCURRENT_DEVICE_ACTIVE' || (err?.response?.status === 409 && err?.response?.data?.error?.includes('device'))) {
        hasTerminatedRef.current = true
        stopAllMediaStreams()
        setTerminationReason('Your exam session was opened on another device or browser tab. Only one active device/session is permitted.')
        setIsTerminated(true)
        return
      }
      // Exponential backoff auto-retry so queued answers never stay stuck after transient network drops
      const nextRetry = syncRetryCountRef.current + 1
      if (nextRetry <= 4 && navigator.onLine) {
        syncRetryCountRef.current = nextRetry
        if (syncRetryTimerRef.current) clearTimeout(syncRetryTimerRef.current)
        const delayMs = Math.min(15000, 1200 * Math.pow(2, nextRetry - 1))
        syncRetryTimerRef.current = setTimeout(() => {
          syncPendingAnswers().catch(() => { })
        }, delayMs)
      }
      console.warn('[SyncQueue] Sync deferred (queued safely offline):', err?.message || err)
    }
  }, [examCode, hallTicket, navigate])

  /* ── Load session ── */
  const init = useCallback(async () => {
    if (!examCode || !hallTicket) {
      navigate('/enter-exam')
      return
    }
    setLoading(true)
    setError('')
    try {
      let existingToken = sessionTokenRef.current
      if (!existingToken) {
        try {
          existingToken = sessionStorage.getItem(`lw_tab_token_${examCode.toUpperCase()}`) || undefined
          if (!existingToken) {
            const prevAtt = JSON.parse(localStorage.getItem('logicwhilelire_attempt') || '{}')
            if (prevAtt?.examCode === examCode.toUpperCase() && prevAtt?.session_token) {
              existingToken = String(prevAtt.session_token)
            }
          }
        } catch { }
      }
      const devId = getClientDeviceId()
      const tabId = getClientTabId()
      const [{ data }, cached] = await Promise.all([
        axios.get(`${BASE}/api/exam-code/${examCode}/start`, {
          params: {
            hallTicket,
            device_id: devId,
            tab_id: tabId,
            ...(existingToken ? { session_token: existingToken } : {}),
          },
          headers: { 'x-device-id': devId, 'x-tab-id': tabId },
          timeout: 20000,
        }),
        getAllCachedAnswers(examCode, hallTicket).catch(() => ({} as Record<string, any>)),
      ])
      if (!data.success) throw new Error(data.message)
      if (data.session_token) {
        setStoredTabToken(examCode, String(data.session_token))
        try {
          const prev = JSON.parse(localStorage.getItem('logicwhilelire_attempt') || '{}')
          localStorage.setItem('logicwhilelire_attempt', JSON.stringify({
            ...prev,
            examCode: examCode.toUpperCase(),
            attemptId: data.attempt_id || prev.attemptId,
            session_token: data.session_token,
          }))
        } catch { }
      }
      const exam = data.exam || data.data
      const isServerShuffled = Boolean(data.server_shuffled || data.questions_shuffled || (data as any).options_shuffled)
      const randomizedQuestions = normalizeExamApiQuestions(data.questions || [], hallTicket, isServerShuffled)

      if (data.server_time) {
        serverClockOffsetRef.current = Number(data.server_time) - Date.now()
      }

      sessionIdRef.current = data.sessionId || data.session_id
      if (data.attempt_id) attemptIdRef.current = String(data.attempt_id)
      if (data.session_token) sessionTokenRef.current = String(data.session_token)
      const requiresFullscreen = exam?.fullscreen_lock !== false
      const fsActiveNow = Boolean(document.fullscreenElement) || !requiresFullscreen
      setIsFullscreen(fsActiveNow)
      if (!fsActiveNow && requiresFullscreen) {
        if (document.documentElement.requestFullscreen) {
          // Do not block initial F5 render waiting on fullscreen permission promise
          document.documentElement.requestFullscreen()
            .then(() => { setIsFullscreen(true); setShowFullscreenOverlay(false) })
            .catch(() => setShowFullscreenOverlay(true))
        } else {
          setShowFullscreenOverlay(true)
        }
      }
      const proctoringMode: 'webcam' | 'screen' | 'dual' = exam?.proctoring_mode || 'webcam'
      const fullDuration = (exam?.duration_minutes || 60) * 60
      const serverRemaining = Number((data as any).remaining_seconds ?? data.time_left_seconds ?? exam?.time_left_seconds)
      let initialTimeLeft: number
      const nowSynced = Date.now() + serverClockOffsetRef.current
      const serverClock = (data as any).server_clock
      if (data.paused || serverClock?.paused) {
        setIsExamPaused(true)
        isExamPausedRef.current = true
      }

      if (!Number.isNaN(serverRemaining) && serverRemaining > 0) {
        // Single source of truth from server clock
        initialTimeLeft = Math.min(fullDuration, Math.max(1, Math.floor(serverRemaining)))
      } else if (routerServerStartTime && routerDurationSeconds) {
        const elapsed = Math.floor((nowSynced - routerServerStartTime) / 1000)
        initialTimeLeft = elapsed >= 0 && elapsed < routerDurationSeconds
          ? Math.max(1, routerDurationSeconds - elapsed)
          : fullDuration
      } else if (exam?.started_at) {
        const startedAtMs = new Date(exam.started_at).getTime()
        const elapsed = Math.floor((nowSynced - startedAtMs) / 1000)
        initialTimeLeft = !Number.isNaN(startedAtMs) && elapsed >= 0 && elapsed < fullDuration
          ? Math.max(1, fullDuration - elapsed)
          : fullDuration
      } else {
        // Standard full duration for this exam attempt
        initialTimeLeft = fullDuration
      }

      // Clear any stale 'stopped' flag from an earlier test run before launching active quiz
      try {
        const stKeyUpper = `admin_exam_state_${examCode.toUpperCase()}`
        const stKeyRaw = `admin_exam_state_${examCode}`
        if (localStorage.getItem(stKeyUpper) === 'stopped') localStorage.removeItem(stKeyUpper)
        if (localStorage.getItem(stKeyRaw) === 'stopped') localStorage.removeItem(stKeyRaw)
      } catch { }

      sessionStartedAtRef.current = Date.now()
      const computedEndTimeMs =
        typeof (data as any).adjusted_end_time_ms === 'number' && Number((data as any).adjusted_end_time_ms) > 0
          ? Number((data as any).adjusted_end_time_ms)
          : nowSynced + (initialTimeLeft * 1000)
      endTimeMsRef.current = computedEndTimeMs

      const portalRules = (() => {
        try {
          const raw = localStorage.getItem('lw_portal_rules')
          return raw ? JSON.parse(raw) : null
        } catch { return null }
      })()
      const adminTabLimit = portalRules?.maxTabSwitchesAllowed ? Number(portalRules.maxTabSwitchesAllowed) : undefined

      const candidateDisplayName = (() => {
        try {
          const su = JSON.parse(localStorage.getItem('student_user') || 'null')
          const att = JSON.parse(localStorage.getItem('logicwhilelire_attempt') || 'null')
          return (location.state as any)?.studentName || (data as any)?.student_name || (data as any)?.attempt?.student_name || su?.name || att?.candidateName || att?.studentName || 'Candidate'
        } catch { return 'Candidate' }
      })()

      setSession({
        candidateId: data.candidateId || hallTicket,
        candidateName: candidateDisplayName,
        examName: exam?.exam_name || exam?.name || 'Exam',
        examCode: exam?.exam_code || examCode.toUpperCase(),
        subject: exam?.subject || 'General Assessment',
        branch: exam?.branch || 'All Branches',
        targetSections: Array.isArray(exam?.section_ids) && exam.section_ids.length > 0
          ? exam.section_ids.map(String)
          : exam?.section_id
            ? [String(exam.section_id)]
            : [],
        collegeCode: exam?.college_code || '',
        collegeName: exam?.college_name || '',
        instructions: exam?.instructions || '',
        sectionSummary: Array.isArray(exam?.section_summary) ? exam.section_summary : [],
        totalMarks: exam?.total_marks || randomizedQuestions.reduce((acc, q) => acc + (q.type === 'essay' ? 0 : (Number(q.marks) || 1)), 0) || 75,
        duration: fullDuration,
        questions: randomizedQuestions,
        proctoringMode,
        proctoringEnabled: exam?.proctoring_enabled !== false,
        fullscreenLock: exam?.fullscreen_lock !== false,
        tabSwitchDetection: exam?.tab_switch_detection !== false,
        endTimeMs: computedEndTimeMs,
        violationThreshold: Number(exam?.max_violations) || Number(exam?.violation_threshold) || adminTabLimit || 3,
        watermarkOpacity: Number(exam?.watermark_opacity) > 0 ? Number(exam.watermark_opacity) : 0.08,
        watermarkShowExamCode: exam?.watermark_show_exam_code !== false,
        cameraPersistenceSeconds: Number(exam?.camera_persistence_seconds) >= 2 ? Number(exam.camera_persistence_seconds) : 3,
        violationAction: (exam?.violation_action || 'terminate') as 'terminate' | 'auto_submit' | 'warn',
        proctoringConfig: (exam as any)?.proctoring_config || undefined,
      })

      if (typeof data.time_extended_seconds === 'number') {
        studentExtendedSecondsRef.current = Math.max(0, Number(data.time_extended_seconds))
      }
      setTimeLeft(initialTimeLeft)
      timeLeftRef.current = initialTimeLeft

      // Initialize per-section timers strictly from server section_timers (fall back to exam section_summary)
      const builtTimers: Record<string, { remaining: number; total: number; expired: boolean; status?: 'pending' | 'active' | 'locked' | 'completed' }> = {}
      const initNowSynced = Date.now() + serverClockOffsetRef.current
      const nextDeadlinesInit: Record<string, number> = {}
      try {
        const serverSecMap = data.section_timers?.sections
        const secGroupsInit = new Map<string, number>()
        randomizedQuestions.forEach((q) => {
          const sl = (q.section || q.module_name || q.topic || 'General').trim() || 'General'
          secGroupsInit.set(sl, (secGroupsInit.get(sl) || 0) + 1)
        })
        const metaDurMap = new Map<string, number>()
        if (Array.isArray(exam?.section_summary)) {
          for (const sm of exam.section_summary) {
            const k = String(sm?.name || sm?.title || '').trim().toLowerCase()
            if (k && Number(sm?.duration_minutes) > 0) {
              metaDurMap.set(k, Math.round(Number(sm.duration_minutes) * 60))
            }
          }
        }
        const secEntriesInit: Array<[string, number]> = serverSecMap && Object.keys(serverSecMap).length > 0
          ? Object.entries(serverSecMap)
              .sort(([, a]: any, [, b]: any) => Number(a?.order ?? 999) - Number(b?.order ?? 999))
              .map(([secName]) => [secName, secGroupsInit.get(secName) || 1])
          : Array.from(secGroupsInit.entries())
        const totalQ = randomizedQuestions.length || 1
        secEntriesInit.forEach(([secName, qCount], secIdx) => {
          const srv = serverSecMap?.[secName]
          if (srv && typeof srv.duration_seconds === 'number') {
            const st = srv.status as 'pending' | 'active' | 'locked' | 'completed'
            const exp = st === 'locked' || st === 'completed' || Number(srv.remaining_seconds) <= 0
            const remSecs = Math.max(0, Number(srv.remaining_seconds ?? srv.duration_seconds))
            builtTimers[secName] = {
              remaining: remSecs,
              total: Number(srv.duration_seconds),
              expired: exp,
              status: st,
            }
            if (!exp && st === 'active') {
              nextDeadlinesInit[secName] =
                secEntriesInit.length === 1 && endTimeMsRef.current > 0
                  ? endTimeMsRef.current
                  : (endTimeMsRef.current > 0
                    ? Math.min(initNowSynced + remSecs * 1000, endTimeMsRef.current)
                    : initNowSynced + remSecs * 1000)
            }
          } else {
            const explicitSecs = metaDurMap.get(secName.toLowerCase())
            const allocSecs = explicitSecs || (secEntriesInit.length === 1
              ? initialTimeLeft
              : Math.max(60, Math.round((qCount / totalQ) * fullDuration)))
            builtTimers[secName] = {
              remaining: allocSecs,
              total: allocSecs,
              expired: false,
              status: secIdx === 0 ? 'active' : 'pending',
            }
            if (secIdx === 0) {
              nextDeadlinesInit[secName] =
                secEntriesInit.length === 1 && endTimeMsRef.current > 0
                  ? endTimeMsRef.current
                  : (endTimeMsRef.current > 0
                    ? Math.min(initNowSynced + allocSecs * 1000, endTimeMsRef.current)
                    : initNowSynced + allocSecs * 1000)
            }
          }
        })
        sectionTimersRef.current = builtTimers
        sectionDeadlineMsRef.current = nextDeadlinesInit
        setSectionTimers(builtTimers)
        const serverActiveSec = String(data.section_timers?.active_section || data.active_section || '').trim().toLowerCase()
        const firstActiveIdx = randomizedQuestions.findIndex((q) => {
          const sl = (q.section || q.module_name || q.topic || 'General').trim() || 'General'
          if (serverActiveSec) return sl.toLowerCase() === serverActiveSec
          return !builtTimers[sl]?.expired && builtTimers[sl]?.status !== 'pending'
        })
        if (firstActiveIdx >= 0) {
          currentQRef.current = firstActiveIdx
          setCurrentQ(firstActiveIdx)
        }
        const activeSecKey = Object.keys(builtTimers).find((sn) => builtTimers[sn]?.status === 'active') || secEntriesInit[0]?.[0]
        if (activeSecKey) {
          const activeQsInSec = randomizedQuestions.filter(
            (q) => ((q.section || q.module_name || q.topic || 'General').trim() || 'General') === activeSecKey
          )
          const secMarks = activeQsInSec.reduce((s, q) => s + (q.type === 'essay' ? 0 : (Number(q.marks) || 1)), 0)
          const secDurMin = Math.max(1, Math.round((builtTimers[activeSecKey]?.total || initialTimeLeft) / 60))
          setSectionTransitionBanner({
            phase: 'starting',
            nextSection: activeSecKey,
            questionCount: activeQsInSec.length || (secGroupsInit.get(activeSecKey) || 0),
            marks: secMarks,
            durationMinutes: secDurMin,
          })
          if (sectionPreviewTimerRef.current) clearTimeout(sectionPreviewTimerRef.current)
          sectionPreviewTimerRef.current = setTimeout(() => setSectionTransitionBanner(null), 3000)
        }
      } catch { }

      // ── 1.4 Offline answer restoration & exact question index recovery ──
      try {
        const restoredAnswers: Record<string, number | string> = {}
        const restoredCode: Record<string, string> = {}
        let resumedQuestionIdx: number | null = null

        let resumeData: any = (data as any)?.resume_state || null
        if (!resumeData) {
          try {
            const resResume = await axios.get(`${BASE}/api/exam-code/${examCode}/resume-state`, {
              params: {
                candidateId: hallTicket,
                attemptId: attemptIdRef.current,
                session_token: sessionTokenRef.current,
              },
              timeout: 8000,
            })
            resumeData = resResume.data
          } catch { }
        }
        try {
          if (resumeData?.partial_answers) {
            for (const [qid, val] of Object.entries(resumeData.partial_answers)) {
              const strVal = String(val ?? '')
              const qMeta = randomizedQuestions.find(q => String(q.id) === String(qid))
              if (qMeta && (qMeta.type === 'code' || qMeta.type === 'essay')) {
                restoredCode[qid] = strVal
              } else {
                restoredAnswers[qid] = val as string
              }
            }
          }
          if (resumeData?.code_answers && typeof resumeData.code_answers === 'object') {
            for (const [qid, val] of Object.entries(resumeData.code_answers)) {
              if (val !== undefined && val !== null) restoredCode[qid] = String(val)
            }
          }
          if (resumeData?.section_timers?.sections) {
            const resumedMap: Record<string, { remaining: number; total: number; expired: boolean; status?: 'pending' | 'active' | 'locked' | 'completed' }> = {}
            const resumeSyncedNow = Date.now() + serverClockOffsetRef.current
            const nextResumeDeadlines: Record<string, number> = {}
            const resumeSecKeys = Object.keys(resumeData.section_timers.sections)
            const singleResumeSec = resumeSecKeys.length === 1
            for (const [secName, srv] of Object.entries(resumeData.section_timers.sections) as Array<[string, any]>) {
              const st = srv.status as 'pending' | 'active' | 'locked' | 'completed'
              const exp = st === 'locked' || st === 'completed' || Number(srv.remaining_seconds) <= 0
              const remSecs = Math.max(0, Number(srv.remaining_seconds ?? srv.duration_seconds))
              resumedMap[secName] = {
                remaining: remSecs,
                total: Number(srv.duration_seconds || 600),
                expired: exp,
                status: st,
              }
              if (!exp && st === 'active') {
                nextResumeDeadlines[secName] =
                  singleResumeSec && endTimeMsRef.current > 0
                    ? endTimeMsRef.current
                    : (endTimeMsRef.current > 0
                      ? Math.min(resumeSyncedNow + remSecs * 1000, endTimeMsRef.current)
                      : resumeSyncedNow + remSecs * 1000)
              }
            }
            sectionTimersRef.current = resumedMap
            sectionDeadlineMsRef.current = nextResumeDeadlines
            setSectionTimers(resumedMap)
          }
          if (typeof resumeData?.last_question_index === 'number' && Number.isInteger(resumeData.last_question_index)) {
            resumedQuestionIdx = resumeData.last_question_index
          }
          if (typeof resumeData?.violation_count === 'number' && resumeData.violation_count > 0) {
            violationRef.current = resumeData.violation_count
            setViolationCount(resumeData.violation_count)
          }
          if (typeof resumeData?.warnings_in_cycle === 'number') {
            cameraWarningCountRef.current = resumeData.warnings_in_cycle
            setCameraWarningCount(resumeData.warnings_in_cycle)
          }
          if (resumeData?.camera_blocked === true && exam?.proctoring_enabled !== false) {
            cameraBlockedStickyRef.current = true
            setCameraBlockedSticky(true)
          }
          if (typeof resumeData?.fullscreen_exits === 'number' && resumeData.fullscreen_exits > 0) {
            fullscreenExitCountRef.current = resumeData.fullscreen_exits
            setFullscreenExitCount(resumeData.fullscreen_exits)
          }
        } catch { }

        if (
          !hasManualNavRef.current &&
          resumedQuestionIdx !== null &&
          resumedQuestionIdx >= 0 &&
          resumedQuestionIdx < randomizedQuestions.length
        ) {
          const rSec = getSectionLabelForQuestion(randomizedQuestions[resumedQuestionIdx])
          const rTimer = sectionTimersRef.current[rSec]
          if (rTimer && !rTimer.expired && rTimer.status !== 'pending' && rTimer.status !== 'locked' && rTimer.status !== 'completed') {
            currentQRef.current = resumedQuestionIdx
            setCurrentQ(resumedQuestionIdx)
          } else {
            const activeIdx = randomizedQuestions.findIndex((q) => {
              const sl = getSectionLabelForQuestion(q)
              return sectionTimersRef.current[sl]?.status === 'active'
            })
            if (activeIdx >= 0) {
              currentQRef.current = activeIdx
              setCurrentQ(activeIdx)
            }
          }
        }

        for (const [qid, entry] of Object.entries(cached)) {
          if (entry.type === 'code' || entry.type === 'essay') {
            restoredCode[qid] = String(entry.answer ?? '')
          } else if (entry.answer === null) {
            delete restoredAnswers[qid]
          } else {
            restoredAnswers[qid] = entry.answer
          }
        }

        if (Object.keys(restoredAnswers).length > 0) setAnswers(prev => ({ ...prev, ...restoredAnswers }))
        if (Object.keys(restoredCode).length > 0) setCodeAnswers(prev => ({ ...prev, ...restoredCode }))
      } catch (restoreErr) {
        console.warn('[OfflineDB] Could not restore cached answers:', restoreErr)
      }
    } catch (e) {
      const isNotStarted =
        (e as any)?.response?.data?.code === 'EXAM_NOT_STARTED_BY_INSPECTOR' ||
        (e as any)?.response?.data?.waiting_list === true ||
        (e as any)?.response?.data?.error?.toLowerCase().includes('not started') ||
        (e as any)?.response?.data?.error?.toLowerCase().includes('waiting lobby')

      if (isNotStarted) {
        // Single unified waiting lobby: never render a second waiting screen inside ExamCodeQuizPage.
        setError('')
        navigate(`/waiting-lobby/${encodeURIComponent(examCode)}`, {
          replace: true,
          state: {
            hallTicket,
            examCode,
            examName: (e as any)?.response?.data?.exam_name || examCode,
          },
        })
        return
      }

      const errCode = (e as any)?.response?.data?.code
      if (errCode === 'CONCURRENT_DEVICE_ACTIVE' || errCode === 'SESSION_EVICTED') {
        hasTerminatedRef.current = true
        stopAllMediaStreams()
        setTerminationReason(
          (e as any)?.response?.data?.error ||
            'This exam is already open on another device. Only one device can write the exam at a time.'
        )
        setIsTerminated(true)
        return
      }

      const rawApiErr = String((e as any)?.response?.data?.error || (e as any)?.response?.data?.message || (e instanceof Error ? e.message : ''))
      const sanitizedErr =
        /(\b141\b|ECONN|ETIMEDOUT|ENOTFOUND|Network Error|timeout|PGRST|status code 5\d\d)/i.test(rawApiErr)
          ? 'Connection hiccup while syncing your exam session. Your local buffer is active — click Retry below.'
          : rawApiErr || 'Unable to load your exam session. Please retry or inform the invigilator.'
      setError(sanitizedErr)
    } finally {
      setLoading(false)
    }
  }, [examCode, hallTicket, navigate, routerServerStartTime, routerDurationSeconds])

  useEffect(() => {
    init()
  }, [init])

  /* ── Waiting List Real-time Listener (Single Page Flow) ── */
  useEffect(() => {
    if (!isInWaitingList || !examCode) return

    let socket: Socket | null = null
    let pollInterval: ReturnType<typeof setInterval> | null = null
    let bc: BroadcastChannel | null = null
    let hasLaunched = false

    const triggerLaunch = () => {
      if (hasLaunched) return
      hasLaunched = true
      setWaitingLaunchStarting(true)
      try { soundFx.playProctorBroadcastChime() } catch { }
      setTimeout(() => {
        setIsInWaitingList(false)
        setWaitingLaunchStarting(false)
        init()
      }, 1000)
    }

    try {
      socket = connectSocket(SOCKET_URL, {
        transports: ['websocket', 'polling'],
        timeout: 10000,
      })

      socket.on('connect', () => {
        let stuName = hallTicket
        let stuSec = 'A'
        try {
          const raw = localStorage.getItem('logicwhilelire_student') || localStorage.getItem('student_user')
          if (raw) {
            const parsed = JSON.parse(raw)
            if (parsed.name) stuName = parsed.name
            if (parsed.section) stuSec = parsed.section
          }
        } catch { }
        socket?.emit('lobby:join', { examCode: examCode.toUpperCase(), hallTicket, studentName: stuName, section: stuSec })
        socket?.emit('join_lobby', { examCode: examCode.toUpperCase(), hallTicket })
        socket?.emit('join_room', `lobby:${examCode.toUpperCase()}`)
      })

      socket.on('EXAM_STARTED', () => {
        triggerLaunch()
      })

      socket.on('exam:config', (data: any) => {
        if (data?.maxViolations) {
          setSession((prev) => prev ? { ...prev, violationThreshold: Number(data.maxViolations) } : prev)
        }
      })

      socket.on('lobby:stats', (data: any) => {
        if (data?.exam_started) triggerLaunch()
      })
    } catch { }

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        bc = new BroadcastChannel('logicwhilelire_admin_exam_commands')
        bc.onmessage = (ev) => {
          if (
            ev.data?.examCode?.toUpperCase() === examCode.toUpperCase() &&
            ev.data?.state === 'started'
          ) {
            triggerLaunch()
          }
        }
      } catch { }
    }

    const checkStorage = () => {
      const state =
        localStorage.getItem(`admin_exam_state_${examCode}`) ||
        localStorage.getItem(`admin_exam_state_${examCode.toUpperCase()}`)
      if (state === 'started') triggerLaunch()
    }
    window.addEventListener('storage', checkStorage)
    checkStorage()

    pollInterval = setInterval(async () => {
      try {
        const { data } = await axios.get(`${BASE}/api/exam-code/${examCode}/start`, {
          params: { hallTicket }
        })
        if (data && data.success) {
          triggerLaunch()
        }
      } catch { }
    }, 2500)

    return () => {
      if (socket) socket.disconnect()
      if (bc) bc.close()
      if (pollInterval) clearInterval(pollInterval)
      window.removeEventListener('storage', checkStorage)
    }
  }, [isInWaitingList, examCode, hallTicket, init])

  /* ── Submit Handler with Network Drop Retry Queue & Synchronous Double-Submit Guard ── */
  const isSubmittingRef = useRef(false)
  const isCameraBlockedRef = useRef(false)
  const handleSubmit = useCallback(async (submitOpts?: { autoExpired?: boolean } | any) => {
    const isAutoExpired = Boolean(submitOpts && typeof submitOpts === 'object' && submitOpts.autoExpired === true)
    if (isCameraBlockedRef.current && !isAutoExpired) {
      setSubmitNetworkErrorNotice('Camera is off, blocked, covered, or permission removed. Restore live video before submitting.')
      return
    }
    if (isSubmittingRef.current || (submitting && !isRetryingSubmit)) return
    isSubmittingRef.current = true
    setSubmitting(true)
    if (timerRef.current) clearInterval(timerRef.current)

    try {
      const curAnswers = answersRef.current || {}
      const curCodeAnswers = codeAnswersRef.current || {}
      const payload = {
        sessionId: sessionIdRef.current,
        attemptId: attemptIdRef.current,
        session_token: sessionTokenRef.current,
        examCode,
        hallTicket,
        answers: { ...curAnswers },
        codeAnswers: { ...curCodeAnswers },
        timeTakenSeconds: sessionStartedAtRef.current > 0
          ? Math.max(1, Math.round((Date.now() - sessionStartedAtRef.current) / 1000))
          : 1,
      }

      // Flush any buffered offline answers best-effort in background; /submit payload carries full final answers
      void syncPendingAnswers().catch(() => { })

      // Retry queue only for transient network/5xx faults (never stall 10-15s on 4xx or already-submitted)
      let attempt = 0
      const maxRetries = 4
      let submitSuccess = false
      let responseData: any = null

      while (attempt < maxRetries && !submitSuccess) {
        try {
          if (attempt > 0) {
            setIsRetryingSubmit(true)
            setSubmitRetryCount(attempt)
          }
          const { data } = await axios.post(`${BASE}/api/exam-code/${examCode}/submit`, payload, {
            timeout: 20000,
          })
          responseData = data
          submitSuccess = true
          setIsRetryingSubmit(false)
          setSubmitNetworkErrorNotice('')
        } catch (submitErr: any) {
          const status = submitErr?.response?.status
          const errMsgLower = String(submitErr?.response?.data?.error || '').toLowerCase()
          if (status === 409 && submitErr?.response?.data?.code === 'SESSION_EVICTED') {
            hasTerminatedRef.current = true
            setIsRetryingSubmit(false)
            setSubmitting(false)
            setTerminationReason('Your exam session was opened on another device or browser tab. Submission rejected from evicted session.')
            setIsTerminated(true)
            return
          }
          if (status === 409 && errMsgLower.includes('already submitted')) {
            responseData = submitErr?.response?.data || { success: true, alreadySubmitted: true }
            submitSuccess = true
            setIsRetryingSubmit(false)
            setSubmitNetworkErrorNotice('')
            break
          }
          if (status === 403 && submitErr?.response?.data?.code === 'CAMERA_BLOCKED') {
            isSubmittingRef.current = false
            setIsRetryingSubmit(false)
            setSubmitting(false)
            cameraBlockedStickyRef.current = true
            setCameraBlockedSticky(true)
            setSubmitNetworkErrorNotice(
              submitErr?.response?.data?.error || 'Camera is off, blocked, or covered. Restore live video before submitting.'
            )
            return
          }
          if (status === 409 && submitErr?.response?.data?.code === 'SECTION_TIMER_ACTIVE' && attempt < maxRetries - 1) {
            attempt++
            await axios.get(`${BASE}/api/exam-code/${examCode}/resume-state`, { params: { candidateId: hallTicket, attemptId: attemptIdRef.current, session_token: sessionTokenRef.current }, timeout: 3000 }).catch(() => { })
            await new Promise(res => setTimeout(res, 1500))
            continue
          }
          if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) {
            isSubmittingRef.current = false
            setIsRetryingSubmit(false)
            setSubmitting(false)
            setSubmitNetworkErrorNotice(
              submitErr?.response?.data?.error || 'Could not finalize submission. Check your session or contact the invigilator.'
            )
            return
          }
          attempt++
          if (attempt >= maxRetries) {
            isSubmittingRef.current = false
            setIsRetryingSubmit(false)
            setSubmitting(false)
            setSubmitNetworkErrorNotice(`Connection lost after ${maxRetries} automatic retry attempts. All your answers are safely protected in local offline storage. Please verify your network and click 'Retry Submission Now'.`)
            return
          }
          await new Promise(res => setTimeout(res, Math.min(4000, 1000 * attempt)))
        }
      }

      stopAllMediaStreams()
      setShowFullscreenOverlay(false)
      try {
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => { })
        }
      } catch { }

      if (examCode && hallTicket) {
        void clearAnswerBuffer(examCode, hallTicket).catch(() => { })
      }

      // Dispatch official confirmation receipt email to candidate
      const candidateEmail = sessionStorage.getItem('lw_candidate_email') ||
        sessionStorage.getItem('email') ||
        `${hallTicket.toLowerCase()}@logicwhilelire.internal`
      const candidateName = sessionStorage.getItem('lw_candidate_name') ||
        sessionStorage.getItem('name') ||
        hallTicket

      const curAnswersSubmit = answersRef.current || {}
      const curCodeSubmit = codeAnswersRef.current || {}
      const curSessionSubmit = sessionRef.current
      const submitResult = responseData?.result || responseData
      axios.post(`${BASE}/api/v1/inspector/send-receipt`, {
        examCode,
        candidateName,
        candidateEmail,
        hallTicket,
        session_token: sessionTokenRef.current,
        score: submitResult?.results_published === true ? (submitResult?.score ?? 0) : null,
        totalMarks: submitResult?.totalMarks || 100,
        questionsAttempted: Object.keys(curAnswersSubmit).length + Object.keys(curCodeSubmit).length,
      }).catch(() => { })

      soundFx.playExamSubmittedFanfare()
      const codingQState = (curSessionSubmit?.questions || [])
        .filter(q => q.type === 'code' || q.type === 'essay')
        .map(q => ({
          id: q.id,
          title: q.text,
          marks: q.type === 'essay' ? 0 : q.marks,
          submitted: Boolean(curCodeSubmit[q.id] && curCodeSubmit[q.id].trim().length > 0),
        }))

      const submitResultObj = responseData?.result || responseData
      const essayEvalObj = submitResultObj?.essay_evaluation
      const enrichedResult = submitResultObj && typeof submitResultObj === 'object'
        ? {
            ...submitResultObj,
            essay_rating: submitResultObj.essay_rating ?? (essayEvalObj?.rating && essayEvalObj.rating !== 'Pending evaluation' ? essayEvalObj.rating : null),
            essay_eval_status: submitResultObj.essay_eval_status ?? essayEvalObj?.status ?? null,
            essay_rubric_reasons: submitResultObj.essay_rubric_reasons ?? essayEvalObj?.rubric_reasons ?? null,
          }
        : responseData

      navigate(`/result-ec/${examCode}`, {
        state: {
          result: enrichedResult,
          hallTicket,
          codeAnswers: curCodeSubmit,
          codingQuestions: codingQState,
        },
      })
    } catch {
      isSubmittingRef.current = false
      navigate(`/result-ec/${examCode}`, { state: { hallTicket, error: true } })
    }
  }, [submitting, isRetryingSubmit, examCode, hallTicket, navigate, syncPendingAnswers])

  /* ── Strict Integrity Auto-Termination / Suspension Handler ── */
  const handleForceTermination = useCallback(async (reason: string, opts?: { skipServerSubmit?: boolean }) => {
    if (hasTerminatedRef.current || submitting) return
    hasTerminatedRef.current = true
    setIsTerminated(true)
    setTerminationReason(reason)

    if (timerRef.current) clearInterval(timerRef.current)
    stopAllMediaStreams()
    soundFx.playSecurityAlertTone()

    if (!opts?.skipServerSubmit) {
      // 1. Send immediate Realtime broadcast for invigilator alert
      if (realtimeChannelRef.current) {
        realtimeChannelRef.current.send({
          type: 'broadcast',
          event: 'student_violation',
          payload: {
            hallTicket,
            eventType: 'EXAM_FORCE_TERMINATED_BREACH',
            message: reason,
            violationCount: (violationRef.current || 0) + 1,
            timestamp: Date.now(),
          },
        })
      }

      // 2. Beacon/Post violation
      const violationPayload = JSON.stringify({
        candidateId: hallTicket,
        examCode,
        violationType: 'EXAM_FORCE_TERMINATED_BREACH',
        notes: reason,
        is_terminated: true,
        auto_submitted: true,
      })
      if (navigator.sendBeacon) {
        navigator.sendBeacon(`${BASE}/api/exam-code/${examCode}/violation`, new Blob([violationPayload], { type: 'application/json' }))
      } else {
        axios.post(`${BASE}/api/exam-code/${examCode}/violation`, JSON.parse(violationPayload)).catch(() => { })
      }

      // 3. Log critical security incident to inspector console
      try {
        await axios.post(`${BASE}/api/v1/inspector/report-issue`, {
          examCode,
          hallTicket,
          candidateName: session?.candidateId || hallTicket,
          issueType: 'lockdown_auto_termination',
          severity: 'critical',
          description: `EXAM AUTO-TERMINATED: ${reason} at ${new Date().toLocaleTimeString()}`,
        })
      } catch { }

      // 4. Submit attempt with Terminated - violation status
      try {
        await axios.post(`${BASE}/api/exam-code/${examCode}/submit`, {
          sessionId: sessionIdRef.current,
          attemptId: attemptIdRef.current,
          session_token: sessionTokenRef.current,
          examCode,
          hallTicket,
          answers: { ...answers },
          codeAnswers: { ...codeAnswers },
          status: 'terminated',
          termination_reason: reason,
        })
        if (examCode && hallTicket) {
          await clearAnswerBuffer(examCode, hallTicket).catch(() => { })
        }
      } catch { }
    }

    // 5. Purge storage (Auto Logout)
    try {
      localStorage.removeItem('logicwhilelire_attempt')
      localStorage.removeItem('growthran_attempt')
      localStorage.removeItem('lw_attempt')
      localStorage.removeItem('student_token')
      localStorage.removeItem('student_user')
      sessionStorage.clear()
    } catch { }
  }, [examCode, hallTicket, session, answers, codeAnswers, submitting])

  /* ── Forensic Violation Logger (Server is the ONLY source of truth!) ── */
  const logViolation = useCallback(async (
    type: string,
    msg: string,
    metadata?: { duration_seconds?: number; exitCount?: number; peak_db?: number; isSevere?: boolean; countAsStrike?: boolean }
  ) => {
    if (hasTerminatedRef.current || isTerminated || submitting || isUnloadingRef.current) return

    const countAsStrike = metadata?.countAsStrike !== false && type !== 'looking_away'

    // Capture low-res snapshot thumbnail for audit evidence (prefer active proctor video, fallback to proctor canvas)
    let snapshotThumb: string | null = null
    try {
      const proctorVideos = Array.from(document.querySelectorAll('video[data-proctor-video="true"], video')) as HTMLVideoElement[]
      const videoEl = proctorVideos.find((v) => v.readyState >= 2 && v.videoWidth > 0) || null
      const canvasEl = !videoEl ? (document.querySelector('canvas[data-proctor-canvas="true"]') as HTMLCanvasElement | null) : null
      if (videoEl || (canvasEl && canvasEl.width > 0 && canvasEl.height > 0)) {
        const snapCanvas = document.createElement('canvas')
        snapCanvas.width = 160
        snapCanvas.height = 120
        const ctx = snapCanvas.getContext('2d')
        if (ctx) {
          ctx.drawImage((videoEl || canvasEl)!, 0, 0, 160, 120)
          snapshotThumb = snapCanvas.toDataURL('image/jpeg', 0.5)
        }
      }
    } catch { /* ignore capture error */ }

    const idempotencyKey = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
    const violationPayload = {
      candidateId: session?.candidateId || hallTicket,
      examCode,
      violationType: type,
      notes: msg,
      count_as_strike: countAsStrike,
      idempotency_key: idempotencyKey,
      snapshot_thumb: snapshotThumb,
      answers: answersRef.current,
      codeAnswers: codeAnswersRef.current,
      duration_seconds: metadata?.duration_seconds,
      exitCount: metadata?.exitCount,
      peak_db: metadata?.peak_db,
    }

    let serverData: any = null
    try {
      const res = await axios.post(`${BASE}/api/exam-code/${examCode}/violation`, violationPayload)
      serverData = res?.data
    } catch {
      // Offline / transient 5xx: queue with idempotency_key to flush ONCE on reconnect.
      // NEVER invent a local strike or locally terminate without server confirmation.
      try {
        const qKey = `lw_pending_violations_${String(examCode || '').toUpperCase()}_${String(hallTicket || '').toUpperCase()}`
        const prevQ = JSON.parse(localStorage.getItem(qKey) || '[]')
        const nextQ = Array.isArray(prevQ) ? [...prevQ.slice(-19), violationPayload] : [violationPayload]
        localStorage.setItem(qKey, JSON.stringify(nextQ))
      } catch { }
      setSecurityBlockNotice(`Network issue while syncing proctoring alert (${msg}). Queued for automatic sync on reconnect.`)
      setTimeout(() => setSecurityBlockNotice(''), 4000)
      return
    }

    if (!serverData || serverData.success === false) {
      return
    }

    const serverCount = Number(serverData.violation_count ?? serverData.count ?? violationRef.current)
    const maxStrikes = Number(serverData.max_violations ?? session?.violationThreshold ?? 3)
    const remainingPts = Number(serverData.remaining_points ?? Math.max(0, maxStrikes - serverCount))
    const serverSuspended = serverData.suspended === true
    const serverTerminated = serverData.terminated === true
    const serverAutoSubmitted = serverData.auto_submitted === true
    const warnCount = Number(serverData.warning_count ?? 0)
    const warnPerViol = Number(serverData.look_away_warnings_per_violation ?? session?.proctoringConfig?.look_away_warnings_per_violation ?? 3)
    const cycleWarn = typeof serverData.warnings_in_cycle === 'number'
      ? serverData.warnings_in_cycle
      : (serverData.points_added === 0 ? warnCount % warnPerViol : 0)

    violationRef.current = serverCount
    setViolationCount(serverCount)
    cameraWarningCountRef.current = cycleWarn
    setCameraWarningCount(cycleWarn)

    // Broadcast authoritative server count over Realtime WebSocket for invigilator alert
    if (realtimeChannelRef.current) {
      realtimeChannelRef.current.send({
        type: 'broadcast',
        event: 'student_violation',
        payload: {
          hallTicket,
          eventType: type,
          message: msg,
          violationCount: serverCount,
          snapshotThumb,
          metadata,
          timestamp: Date.now(),
        },
      })
    }

    if (serverSuspended) {
      try {
        if (examCode && hallTicket) {
          localStorage.removeItem(`lw_pending_violations_${String(examCode || '').toUpperCase()}_${String(hallTicket || '').toUpperCase()}`)
        }
      } catch { }
      handleForceTermination(
        serverData.message || 'Exam suspended immediately: Camera covered, turned off, or disconnected (>3s).',
        { skipServerSubmit: true }
      )
      return
    }

    if (serverAutoSubmitted) {
      hasTerminatedRef.current = true
      if (timerRef.current) clearInterval(timerRef.current)
      stopAllMediaStreams()
      try {
        if (examCode && hallTicket) {
          localStorage.removeItem(`lw_pending_violations_${String(examCode || '').toUpperCase()}_${String(hallTicket || '').toUpperCase()}`)
        }
      } catch { }
      try {
        if (document.fullscreenElement) await document.exitFullscreen()
      } catch { }
      if (examCode && hallTicket) {
        clearAnswerBuffer(examCode, hallTicket).catch(() => { })
      }
      navigate(`/result-ec/${examCode}`, {
        state: { hallTicket, autoSubmittedViolation: true },
      })
      return
    }

    if (serverTerminated) {
      try {
        if (examCode && hallTicket) {
          localStorage.removeItem(`lw_pending_violations_${String(examCode || '').toUpperCase()}_${String(hallTicket || '').toUpperCase()}`)
        }
      } catch { }
      handleForceTermination(
        serverData.message || `Integrity limit reached (${serverCount}/${maxStrikes} points): ${msg}. Exam closed.`,
        { skipServerSubmit: true }
      )
      return
    }

    if (serverData.manual_review) {
      triggerSecurityNotice(`Mask / Face cover flagged (Manual review)`)
      return
    }

    if (serverData.points_added === 0 && !serverData.ignored_camera_off) {
      const warnStep = cycleWarn > 0 ? cycleWarn : (warnCount > 0 ? ((warnCount - 1) % warnPerViol) + 1 : 1)
      const shortWarn = type === 'no_face' ? 'No face' : type === 'looking_away' ? 'Looking away' : msg
      const warnBanner = `${shortWarn} (${warnStep}/${warnPerViol} warn • Violations: ${serverCount}/${maxStrikes})`
      triggerSecurityNotice(warnBanner)
      setViolationMsg(warnBanner)
      setShowViolationModal(true)
      soundFx.playSecurityAlertTone()
      if (violationModalTimerRef.current) clearTimeout(violationModalTimerRef.current)
      violationModalTimerRef.current = setTimeout(() => setShowViolationModal(false), 3000)
      return
    }

    if (serverData.ignored_camera_off || !countAsStrike) {
      triggerSecurityNotice(`${msg} (${remainingPts}/${maxStrikes} left)`)
      return
    }

    // Non-terminal violation point confirmed by server (CAM-6: show short label + remaining limit)
    triggerSecurityNotice(`${msg} (${serverCount}/${maxStrikes})`)
    setViolationMsg(`${msg} • Violations: ${serverCount}/${maxStrikes} (${remainingPts} left)`)
    setShowViolationModal(true)
    soundFx.playSecurityAlertTone()
    if (violationModalTimerRef.current) clearTimeout(violationModalTimerRef.current)
    violationModalTimerRef.current = setTimeout(() => setShowViolationModal(false), 3000)
  }, [session, examCode, hallTicket, isTerminated, submitting, handleForceTermination, handleSubmit, triggerSecurityNotice])
  latestLogViolationRef.current = logViolation

  /* ── Strict Exam Security Listeners (Phase 1 Comprehensive Lockdown) ── */
  useEffect(() => {
    if (!session || isTerminated || submitting) return

    const triggerFocusMinimizeViolation = (violType: string, violMsg: string) => {
      if (hasTerminatedRef.current || isTerminated || submitting || isUnloadingRef.current) return
      const nowMs = Date.now()
      if (nowMs - lastFocusViolationAtRef.current < 2500) return
      lastFocusViolationAtRef.current = nowMs
      if (!document.fullscreenElement) {
        setIsFullscreen(false)
        setShowFullscreenOverlay(true)
      }
      logViolation(violType, violMsg, { isSevere: false })
    }

    // 1. Detect tab switch / Win+D minimize / hiding exam window (Strike-based enforcement)
    const handleVisibilityChange = () => {
      if (isUnloadingRef.current) return
      if (session.tabSwitchDetection === false) return
      if (document.hidden) {
        wasFocusedOrVisibleRef.current = false
        setShowFullscreenOverlay(true)
        triggerFocusMinimizeViolation('window_minimize', 'Window minimized')
      } else if (!document.fullscreenElement) {
        setIsFullscreen(false)
        setShowFullscreenOverlay(true)
      }
    }

    // 2. Detect window blur / sliding away to another app or Windows Desktop (Win+D)
    const handleWindowBlur = () => {
      if (isUnloadingRef.current) return
      if (session.tabSwitchDetection === false) return
      wasFocusedOrVisibleRef.current = false
      if (!document.fullscreenElement) {
        setIsFullscreen(false)
        setShowFullscreenOverlay(true)
      }
      triggerFocusMinimizeViolation('window_blur', 'Tab switched')
    }

    // 3. Detect window resize / OS minimize (Win+D / Restore Down)
    const handleResize = () => {
      if (isUnloadingRef.current) return
      if (session.fullscreenLock === false && session.tabSwitchDetection === false) return
      const isMinimizedBounds =
        window.outerWidth < 650 ||
        window.outerHeight < 450 ||
        window.innerHeight < 320 ||
        window.screenTop < -100 ||
        window.screenX < -100
      if (isMinimizedBounds) {
        setIsFullscreen(false)
        setShowFullscreenOverlay(true)
        triggerFocusMinimizeViolation('window_minimize', 'Window minimized')
      }
    }

    // 4. Block right-click context menu
    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault()
      logViolation('right_click', 'Right-click blocked')
      return false
    }

    // 5. Block copy / cut / paste
    const handleCopy = (e: ClipboardEvent) => {
      e.preventDefault()
      logViolation('copy_attempt', 'Copy blocked')
      return false
    }
    const handleCut = (e: ClipboardEvent) => {
      e.preventDefault()
      logViolation('cut_attempt', 'Cut blocked')
      return false
    }
    const handlePaste = (e: ClipboardEvent) => {
      e.preventDefault()
      logViolation('paste_attempt', 'Paste blocked')
      return false
    }

    // 6. Block text selection outside code editor
    const handleSelectStart = (e: Event) => {
      const target = e.target as HTMLElement | null
      const isInsideCode = target?.closest('textarea, .monaco-editor')
      if (!isInsideCode) {
        e.preventDefault()
      }
    }

    // 7. Block drag & drop
    const handleDragStart = (e: DragEvent) => {
      e.preventDefault()
    }

    // 8. Strict keyboard detector
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const isInput = target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable || target.closest('.monaco-editor'))

      if (e.repeat) {
        e.preventDefault()
        return
      }

      // Detect Escape key — block default and record violation within admin-set strike limit
      if (e.key === 'Escape' || e.code === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        const nowEsc = Date.now()
        if (nowEsc - lastEscapeAtRef.current > 1500 && !document.fullscreenElement) {
          lastEscapeAtRef.current = nowEsc
          logViolation('escape_key', 'Escape pressed', { isSevere: false })
        }
        return
      }

      // Detect F12 and DevTools shortcuts (counts against admin-configured violation limit).
      // Laptop function/media keys F1-F11 (e.g. volume/brightness F8) are blocked quietly without burning strikes.
      const isFKey = e.key.startsWith('F') && e.key.length <= 3 && !isNaN(Number(e.key.slice(1)))
      const isF12 = e.key === 'F12' || e.code === 'F12'
      const isDevToolsCombo = (e.ctrlKey || e.metaKey) && e.shiftKey && ['I', 'J', 'C', 'K', 'i', 'j', 'c', 'k'].includes(e.key)
      const isViewSource = (e.ctrlKey || e.metaKey) && ['u', 'U', 's', 'S'].includes(e.key)
      if (isF12 || isDevToolsCombo || isViewSource) {
        e.preventDefault()
        e.stopPropagation()
        const nowDt = Date.now()
        if (nowDt - lastDevtoolsAtRef.current > 2500) {
          lastDevtoolsAtRef.current = nowDt
          logViolation('devtools_shortcut', 'DevTools shortcut', { isSevere: false })
        }
        return
      }
      if (isFKey) {
        e.preventDefault()
        e.stopPropagation()
        return
      }

      // Detect Print shortcut
      if ((e.ctrlKey || e.metaKey) && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault()
        e.stopPropagation()
        logViolation('print_shortcut', 'Print shortcut')
        return
      }

      // Detect Screenshot shortcuts
      const isPrintScreen = e.key === 'PrintScreen'
      const isScreenShotCombo = (e.metaKey || e.ctrlKey) && e.shiftKey && ['3', '4', '5', 's', 'S'].includes(e.key)
      if (isPrintScreen || isScreenShotCombo) {
        e.preventDefault()
        e.stopPropagation()
        try { navigator.clipboard?.writeText('') } catch { }
        logViolation('screenshot_shortcut', 'Screenshot shortcut')
        return
      }

      // Browser close / navigation shortcuts
      if ((e.ctrlKey || e.metaKey) && ['w', 'W', 't', 'T', 'n', 'N', 'q', 'Q', 'r', 'R'].includes(e.key)) {
        e.preventDefault()
        e.stopPropagation()
        logViolation('browser_shortcut', `Restricted shortcut (${e.key})`)
        return
      }

      // System modifier keys (Alt, Windows/Meta)
      if (e.key === 'Alt' || e.key === 'Meta' || e.code === 'MetaLeft' || e.code === 'MetaRight') {
        e.preventDefault()
        e.stopPropagation()
        logViolation('system_key', `Restricted key (${e.key})`)
        return
      }

      // If user is focused on a valid code/text input: standard typing allowed
      if (isInput) return

      // In MCQ mode: only allowed navigation keys permitted. Any stray non-mouse key triggers an advisory reminder without burning a strike.
      if (!ALLOWED_MCQ_KEYS.has(e.key)) {
        e.preventDefault()
        logViolation('unauthorized_key', `Use mouse/navigation (${e.key})`, { countAsStrike: false })
        return
      }
    }

    // 9. Fullscreen change detection (hides questions immediately & enforces admin-configured limit)
    const handleFullscreenChange = () => {
      if (session.fullscreenLock === false) return
      const fsActive = Boolean(document.fullscreenElement)
      setIsFullscreen(fsActive)
      if (!fsActive && !hasTerminatedRef.current && !submitting && !isUnloadingRef.current) {
        const newCount = fullscreenExitCountRef.current + 1
        fullscreenExitCountRef.current = newCount
        setFullscreenExitCount(newCount)
        exitTimestampRef.current = Date.now()
        setShowFullscreenOverlay(true)
        logViolation('fullscreen_exit', 'Fullscreen exited', { exitCount: newCount, isSevere: false })
      } else if (fsActive) {
        setShowFullscreenOverlay(false)
      }
    }

    // Mark unloading on refresh/navigation so browser teardown does not record false violations
    isUnloadingRef.current = false
    const handleBeforeUnload = () => {
      isUnloadingRef.current = true
      stopAllMediaStreams()
    }
    const handlePageShow = () => {
      isUnloadingRef.current = false
    }

    window.addEventListener('beforeunload', handleBeforeUnload)
    window.addEventListener('pagehide', handleBeforeUnload)
    window.addEventListener('pageshow', handlePageShow)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('blur', handleWindowBlur)
    window.addEventListener('resize', handleResize)
    document.addEventListener('contextmenu', handleContextMenu)
    document.addEventListener('copy', handleCopy)
    document.addEventListener('cut', handleCut)
    document.addEventListener('paste', handlePaste)
    document.addEventListener('selectstart', handleSelectStart)
    document.addEventListener('dragstart', handleDragStart)
    window.addEventListener('keydown', handleKeyDown, true)
    document.addEventListener('fullscreenchange', handleFullscreenChange)
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange)
    document.addEventListener('mozfullscreenchange', handleFullscreenChange)
    document.addEventListener('msfullscreenchange', handleFullscreenChange)

    // Watchdog every 1s to catch Win+D minimize or OS focus loss even if browser suppresses blur/fullscreen events
    const focusMinimizeWatchdog = setInterval(() => {
      if (hasTerminatedRef.current || isTerminated || submitting || isUnloadingRef.current || isInWaitingList || isExamPaused) return
      const isFocusedNow = !document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus())
      if (!isFocusedNow && wasFocusedOrVisibleRef.current) {
        wasFocusedOrVisibleRef.current = false
        if (!document.fullscreenElement) {
          setIsFullscreen(false)
          setShowFullscreenOverlay(true)
        }
        triggerFocusMinimizeViolation('window_minimize', 'Window minimized')
      } else if (isFocusedNow) {
        wasFocusedOrVisibleRef.current = true
      }
    }, 1000)

    return () => {
      clearInterval(focusMinimizeWatchdog)
      window.removeEventListener('beforeunload', handleBeforeUnload)
      window.removeEventListener('pagehide', handleBeforeUnload)
      window.removeEventListener('pageshow', handlePageShow)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('blur', handleWindowBlur)
      window.removeEventListener('resize', handleResize)
      document.removeEventListener('contextmenu', handleContextMenu)
      document.removeEventListener('copy', handleCopy)
      document.removeEventListener('cut', handleCut)
      document.removeEventListener('paste', handlePaste)
      document.removeEventListener('selectstart', handleSelectStart)
      document.removeEventListener('dragstart', handleDragStart)
      window.removeEventListener('keydown', handleKeyDown, true)
      document.removeEventListener('fullscreenchange', handleFullscreenChange)
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange)
      document.removeEventListener('mozfullscreenchange', handleFullscreenChange)
      document.removeEventListener('msfullscreenchange', handleFullscreenChange)
    }
  }, [session, isTerminated, submitting, logViolation, fullscreenExitCountRef])


  /* ── 1.4 Background Sync & Network Listeners ── */
  useEffect(() => {
    if (!session || submitting) return
    const syncInterval = setInterval(() => {
      syncPendingAnswers()
    }, 5000)
    return () => clearInterval(syncInterval)
  }, [session, submitting, syncPendingAnswers])

  useEffect(() => {
    const onOnline = () => {
      setIsOffline(false)
      syncPendingAnswers().then(() => {
        setShowReconnectedAlert(true)
        setTimeout(() => setShowReconnectedAlert(false), 3500)
      })
    }
    const onOffline = () => {
      setIsOffline(true)
    }

    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [syncPendingAnswers])


  const latestHeartbeatProgressRef = useRef<{ currentQ: number; answeredCount: number }>({
    currentQ: 0,
    answeredCount: 0,
  })
  latestHeartbeatProgressRef.current = {
    currentQ: currentQ + 1,
    answeredCount: Object.keys(answers).length + Object.keys(codeAnswers).length,
  }
  const latestHandleSubmitRef = useRef<(opts?: { autoExpired?: boolean }) => void>(() => { })
  latestHandleSubmitRef.current = handleSubmit

  /* ── Supabase Realtime Telemetry Broadcast & Inspector Remote Controls ── */
  useEffect(() => {
    if (!examCode || !hallTicket) return

    const channel = supabase.channel(`realtime:monitor-${examCode}`)

    channel
      .on('broadcast', { event: 'admin_warning' }, payload => {
        const data = payload.payload as { hallTicket?: string; message?: string }
        if (!data?.hallTicket || data.hallTicket === hallTicket) {
          setAdminWarningMsg(data?.message || 'Proctor Warning: Unusual activity detected on your terminal.')
          setShowAdminWarning(true)
          soundFx.playSecurityAlertTone()
          if (adminWarningTimerRef.current) clearTimeout(adminWarningTimerRef.current)
          adminWarningTimerRef.current = setTimeout(() => setShowAdminWarning(false), 3000)
        }
      })
      .on('broadcast', { event: 'admin_terminate' }, payload => {
        const data = payload.payload as { hallTicket?: string }
        if (!data?.hallTicket || data.hallTicket === hallTicket) {
          latestHandleSubmitRef.current()
        }
      })
      .on('broadcast', { event: 'admin_broadcast' }, payload => {
        const data = payload.payload as { message?: string }
        if (data?.message) {
          setBroadcastBanner(data.message)
          soundFx.playProctorBroadcastChime()
          setProctorCommsLog(prev => [{
            id: `bc-${Date.now()}`,
            type: 'broadcast',
            title: 'Room Announcement',
            message: data.message || '',
            timestamp: new Date().toISOString(),
          }, ...prev])
          setUnreadCommsCount(prev => prev + 1)
          if (broadcastTimerRef.current) clearTimeout(broadcastTimerRef.current)
          broadcastTimerRef.current = setTimeout(() => setBroadcastBanner(''), 3000)
        }
      })
      .on('broadcast', { event: 'admin_message' }, payload => {
        const data = payload.payload as { hallTicket?: string; message?: string; inspectorName?: string }
        if (!data?.hallTicket || String(data.hallTicket).toUpperCase() === String(hallTicket).toUpperCase()) {
          if (data?.message) {
            setWhisperNotice({ message: data.message, inspectorName: data.inspectorName || 'Exam Invigilator' })
            soundFx.playProctorBroadcastChime()
            if (whisperTimerRef.current) clearTimeout(whisperTimerRef.current)
            whisperTimerRef.current = setTimeout(() => setWhisperNotice(null), 3000)
            setProctorCommsLog(prev => [{
              id: `wh-${Date.now()}`,
              type: 'whisper',
              title: `Direct Notice from ${data.inspectorName || 'Exam Invigilator'}`,
              message: data.message || '',
              timestamp: new Date().toISOString(),
            }, ...prev])
            setUnreadCommsCount(prev => prev + 1)
          }
        }
      })
      .on('broadcast', { event: 'admin_pause' }, payload => {
        const data = payload.payload as { hallTicket?: string }
        if (!data?.hallTicket || data.hallTicket === hallTicket) {
          setIsExamPaused(true)
          isExamPausedRef.current = true
        }
      })
      .on('broadcast', { event: 'admin_resume' }, payload => {
        const data = payload.payload as { hallTicket?: string }
        if (!data?.hallTicket || data.hallTicket === hallTicket) {
          setIsExamPaused(false)
          isExamPausedRef.current = false
        }
      })
      .on('broadcast', { event: 'admin_extend_time' }, payload => {
        const data = payload.payload as { hallTicket?: string; seconds?: number; total_extended_seconds?: number; section_timers?: any }
        const targetHt = String(data?.hallTicket || '').toUpperCase().trim()
        const myHt = String(hallTicket || '').toUpperCase().trim()
        if (!targetHt || !myHt || targetHt === myHt) {
          const nowMs = Date.now()
          if (nowMs - lastExtensionEventAtRef.current < 1500) return
          lastExtensionEventAtRef.current = nowMs
          const addSecs = Math.max(60, Number(data?.seconds || 300))
          const prevExt = studentExtendedSecondsRef.current
          const nextExt = typeof data?.total_extended_seconds === 'number'
            ? Math.max(prevExt, Number(data.total_extended_seconds))
            : prevExt + addSecs
          const appliedDelta = Math.max(0, nextExt - prevExt) || addSecs
          studentExtendedSecondsRef.current = nextExt

          setSession(prev => prev && prev.endTimeMs ? { ...prev, endTimeMs: prev.endTimeMs + appliedDelta * 1000 } : prev)
          setTimeLeft(prev => prev + appliedDelta)
          if (data?.section_timers?.sections) {
            const nextMap: Record<string, { remaining: number; total: number; expired: boolean; status?: 'pending' | 'active' | 'locked' | 'completed' }> = {}
            for (const [sn, srv] of Object.entries(data.section_timers.sections) as Array<[string, any]>) {
              const st = srv.status as 'pending' | 'active' | 'locked' | 'completed'
              nextMap[sn] = {
                remaining: Math.max(0, Number(srv.remaining_seconds ?? srv.duration_seconds)),
                total: Number(srv.duration_seconds || 600),
                expired: st === 'locked' || st === 'completed' || Number(srv.remaining_seconds) <= 0,
                status: st,
              }
            }
            sectionTimersRef.current = nextMap
            setSectionTimers(nextMap)
          } else {
            const nextSecTimers = { ...sectionTimersRef.current }
            const curSecKey = Object.keys(nextSecTimers).find(k => nextSecTimers[k]?.status === 'active' || !nextSecTimers[k]?.expired)
            if (curSecKey && nextSecTimers[curSecKey]) {
              nextSecTimers[curSecKey] = {
                ...nextSecTimers[curSecKey],
                remaining: nextSecTimers[curSecKey].remaining + appliedDelta,
                total: nextSecTimers[curSecKey].total + appliedDelta,
              }
              sectionTimersRef.current = nextSecTimers
              setSectionTimers(nextSecTimers)
            }
          }
          setTimeExtensionNotice(`⏱️ +${Math.round(appliedDelta / 60)} minutes extended by Exam Invigilator!`)
          soundFx.playTimeExtensionChime()
          setProctorCommsLog(prev => [{
            id: `ex-${nowMs}`,
            type: 'extension',
            title: `Time Extension Granted (+${Math.round(appliedDelta / 60)} mins)`,
            message: `The invigilator granted an extra ${Math.round(appliedDelta / 60)} minutes to your session.`,
            timestamp: new Date().toISOString(),
          }, ...prev])
          setUnreadCommsCount(prev => prev + 1)
          setTimeout(() => setTimeExtensionNotice(''), 6000)
        }
      })
      .subscribe()

    realtimeChannelRef.current = channel

    // Periodic Heartbeat every 15s + random jitter so 300 clients spread evenly
    let heartbeatInterval: ReturnType<typeof setInterval> | null = null
    const startDelay = setTimeout(() => {
      heartbeatInterval = setInterval(() => {
        const { currentQ: qNum, answeredCount } = latestHeartbeatProgressRef.current
        channel.send({
          type: 'broadcast',
          event: 'student_heartbeat',
          payload: {
            hallTicket,
            currentQuestion: qNum,
            answeredCount,
            timestamp: Date.now(),
          },
        })
      }, 15000)
    }, Math.floor(Math.random() * 4000))

    return () => {
      clearTimeout(startDelay)
      if (heartbeatInterval) clearInterval(heartbeatInterval)
      supabase.removeChannel(channel)
    }
  }, [examCode, hallTicket])

  // ── Server-Authoritative Timer & Lifecycle Synchronizer (Pause, Resume, Stop, Refresh & Disconnect) ──
  useEffect(() => {
    if (!examCode || !session || isInWaitingList || isTerminated || submitting) return

    const syncFromServerClock = async () => {
      try {
        const devId = getClientDeviceId()
        const tabId = getClientTabId()
        const reqStartMs = Date.now()
        const reqSectionEpoch = sectionEpochRef.current
        const { data: ts } = await axios.get(`${BASE}/api/exam-code/${encodeURIComponent(examCode)}/timer-state`, {
          params: {
            attemptId: attemptIdRef.current || undefined,
            hallTicket: hallTicket || undefined,
            session_token: sessionTokenRef.current || undefined,
            device_id: devId,
            tab_id: tabId,
          },
          headers: { 'x-device-id': devId, 'x-tab-id': tabId },
          timeout: 6000,
        })
        const reqEndMs = Date.now()
        const rttMs = Math.max(0, reqEndMs - reqStartMs)
        if (!ts?.success) return

        if (ts.evicted || ts.code === 'SESSION_EVICTED' || ts.code === 'CONCURRENT_DEVICE_ACTIVE') {
          if (!hasTerminatedRef.current && !submitting) {
            hasTerminatedRef.current = true
            stopAllMediaStreams()
            setTerminationReason(
              ts.message || 'Your exam session was opened on another device or browser tab. Only one active device is allowed.'
            )
            setIsTerminated(true)
          }
          return
        }

        if (ts.stopped || ts.control_state === 'stopped') {
          if (!hasTerminatedRef.current && !submitting) {
            hasTerminatedRef.current = true
            setBroadcastBanner('EXAM CONCLUDED BY CENTRAL COMMAND: Administrator has concluded this assessment session. All answers submitted.')
            latestHandleSubmitRef.current()
          }
          return
        }

        const srvPaused = Boolean(ts.paused || ts.control_state === 'paused')
        if (srvPaused !== isExamPausedRef.current) {
          setIsExamPaused(srvPaused)
          isExamPausedRef.current = srvPaused
          if (srvPaused) {
            lastPauseAnchorMsRef.current = reqEndMs
            soundFx.playSecurityAlertTone()
          } else {
            lastPauseAnchorMsRef.current = null
          }
        }

        if (typeof ts.time_extended_seconds === 'number') {
          studentExtendedSecondsRef.current = Math.max(0, Number(ts.time_extended_seconds))
        }

        if (typeof ts.server_now_ms === 'number' && rttMs <= 1500) {
          serverClockOffsetRef.current = ts.server_now_ms + Math.round(rttMs / 2) - reqEndMs
        }
        const nowSynced = reqEndMs + serverClockOffsetRef.current

        if (typeof ts.remaining_seconds === 'number' && !sectionAdvancingRef.current) {
          const srvRem = Math.max(0, Number(ts.remaining_seconds))
          const prevDisplayed = timeLeftRef.current
          if (!prevDisplayed || endTimeMsRef.current <= 0 || srvPaused || srvRem === 0 || Math.abs(prevDisplayed - srvRem) >= 2) {
            if (typeof ts.adjusted_end_time_ms === 'number' && Number(ts.adjusted_end_time_ms) > 0) {
              endTimeMsRef.current = Number(ts.adjusted_end_time_ms)
            } else {
              endTimeMsRef.current = nowSynced + srvRem * 1000
            }
            setTimeLeft(srvRem)
            timeLeftRef.current = srvRem
          }
          if (srvRem === 0 && !srvPaused && !hasTerminatedRef.current && !submitting) {
            latestHandleSubmitRef.current()
          }
        }

        if (ts.section_timers?.sections && !sectionAdvancingRef.current && reqSectionEpoch === sectionEpochRef.current) {
          const nextMap: Record<string, { remaining: number; total: number; expired: boolean; status?: 'pending' | 'active' | 'locked' | 'completed' }> = {}
          const nextDeadlines: Record<string, number> = { ...sectionDeadlineMsRef.current }
          let sectionChanged = false
          const secKeysList = Object.keys(ts.section_timers.sections)
          const singleSec = secKeysList.length === 1
          const globalClockRem = typeof ts.remaining_seconds === 'number' ? Math.max(0, Number(ts.remaining_seconds)) : null
          for (const [sn, srv] of Object.entries(ts.section_timers.sections) as Array<[string, any]>) {
            const st = srv.status as 'pending' | 'active' | 'locked' | 'completed'
            const exp = st === 'locked' || st === 'completed' || Number(srv.remaining_seconds) <= 0
            let srvSecRem = Math.max(0, Number(srv.remaining_seconds ?? srv.duration_seconds))
            if (globalClockRem !== null && st === 'active' && !exp) {
              srvSecRem = singleSec ? globalClockRem : Math.min(srvSecRem, globalClockRem)
            }
            const prevSec = sectionTimersRef.current[sn]
            const statusChanged = !prevSec || prevSec.status !== st || prevSec.expired !== exp
            const driftSecs = prevSec ? Math.abs(prevSec.remaining - srvSecRem) : 99
            if (statusChanged || driftSecs >= 2 || srvPaused || srvSecRem === 0 || !nextDeadlines[sn]) {
              sectionChanged = true
              nextMap[sn] = {
                remaining: srvSecRem,
                total: Number(srv.duration_seconds || 600),
                expired: exp,
                status: st,
              }
              if (!exp && st === 'active') {
                nextDeadlines[sn] = singleSec && endTimeMsRef.current > 0 ? endTimeMsRef.current : (nowSynced + srvSecRem * 1000)
              } else {
                delete nextDeadlines[sn]
              }
            } else {
              nextMap[sn] = prevSec
            }
          }
          sectionDeadlineMsRef.current = nextDeadlines
          if (sectionChanged) {
            sectionTimersRef.current = nextMap
            setSectionTimers(nextMap)
          }
        }
      } catch {
        // Offline / transient error: local interval holds display while offline queue buffers answers
      }
    }

    syncFromServerClock()
    // Socket.IO handles real-time ticks; HTTP fallback runs every 15s (paused when tab is hidden)
    // to cut live-exam server load by ~80% for 1,000+ concurrent candidates.
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      syncFromServerClock()
    }, 15000)
    const handleNetworkOrFocus = () => { syncFromServerClock() }
    window.addEventListener('online', handleNetworkOrFocus)
    window.addEventListener('focus', handleNetworkOrFocus)

    // Live Socket.IO listener during active exam for instant Pause / Resume / Stop, Single-Device Lock & Live Cam Push
    let activeSocket: Socket | null = null
    let snapshotSeq = 0
    const emitCameraSnapshot = (forceHttp = false) => {
      if (hasTerminatedRef.current || submitting) return
      try {
        snapshotSeq += 1
        const latestSess = sessionRef.current || session
        const curQ = latestSess?.questions?.[currentQRef.current]
        const currentSec = String(curQ?.section || curQ?.module_name || curQ?.topic || 'General')
        const faceEl = document.querySelector('[data-face-status]')
        const fStatus = faceEl?.getAttribute('data-face-status') || 'ok'
        const proctorVideos = Array.from(document.querySelectorAll('video[data-proctor-video="true"], video')) as HTMLVideoElement[]
        const videoEl = proctorVideos.find((v) => v.readyState >= 2 && v.videoWidth > 0) || null
        let dataUrl = ''
        let hasCam = false
        if (videoEl) {
          const c = document.createElement('canvas')
          c.width = 192
          c.height = 144
          const ctx = c.getContext('2d')
          if (ctx) {
            ctx.drawImage(videoEl, 0, 0, 192, 144)
            dataUrl = c.toDataURL('image/jpeg', 0.45)
            hasCam = dataUrl.startsWith('data:image/jpeg;base64,')
          }
        } else {
          const canvasEl = document.querySelector('canvas[data-proctor-canvas="true"]') as HTMLCanvasElement | null
          if (canvasEl && canvasEl.width > 0 && canvasEl.height > 0) {
            const c = document.createElement('canvas')
            c.width = 192
            c.height = 144
            const ctx = c.getContext('2d')
            if (ctx) {
              ctx.drawImage(canvasEl, 0, 0, 192, 144)
              dataUrl = c.toDataURL('image/jpeg', 0.45)
              hasCam = dataUrl.startsWith('data:image/jpeg;base64,')
            }
          }
        }
        const proctorCamRequired =
          latestSess?.proctoringEnabled !== false &&
          (latestSess as any)?.proctoring_enabled !== false &&
          (latestSess as any)?.require_camera !== false
        const snapPayload = {
          examCode: examCode.toUpperCase(),
          hallTicket: String(hallTicket || '').toUpperCase(),
          studentName: latestSess?.candidateName || hallTicket,
          attemptId: attemptIdRef.current || (latestSess as any)?.attemptId,
          session_token: sessionTokenRef.current,
          device_id: getClientDeviceId(),
          tab_id: getClientTabId(),
          currentSection: currentSec,
          faceStatus: proctorCamRequired
            ? (hasCam ? fStatus : (fStatus === 'ok' ? 'camera_disabled' : fStatus))
            : 'camera_off_mode',
          hasCamera: hasCam,
          violationCount: violationRef.current || 0,
          dataUrl,
        }
        if (activeSocket?.connected) {
          activeSocket.emit('cam:snapshot', snapPayload)
        }
        // Dual-transport HTTP RAM fallback only on warm-up frames, offline socket, explicit request, or 14s heartbeat
        if (
          snapPayload.attemptId &&
          snapPayload.session_token &&
          (forceHttp || !activeSocket?.connected || snapshotSeq <= 2 || snapshotSeq % 8 === 0)
        ) {
          axios.post(`${BASE}/api/exam-code/${encodeURIComponent(examCode)}/cam-snapshot`, snapPayload, { withCredentials: true, timeout: 6000 }).catch(() => { })
        }
      } catch { }
    }

    try {
      activeSocket = connectSocket(SOCKET_URL, {
        transports: ['websocket', 'polling'],
        reconnection: true,
        timeout: 10000,
      })
      activeExamSocketRef.current = activeSocket
      activeSocket.on('connect', () => {
        activeSocket?.emit('exam:join', {
          attemptId: attemptIdRef.current || `att_${examCode}_${hallTicket}`,
          examCode: examCode.toUpperCase(),
          hallTicket: String(hallTicket || '').toUpperCase(),
          sessionToken: sessionTokenRef.current,
          deviceId: getClientDeviceId(),
          tabId: getClientTabId(),
        })
        syncFromServerClock()
        setTimeout(() => emitCameraSnapshot(false), 600)
        // Flush any offline-queued violations ONCE on reconnect (deduplicated via idempotency_key on server)
        try {
          const qKey = `lw_pending_violations_${String(examCode || '').toUpperCase()}_${String(hallTicket || '').toUpperCase()}`
          const rawQ = localStorage.getItem(qKey)
          if (rawQ) {
            const list = JSON.parse(rawQ)
            if (Array.isArray(list) && list.length > 0) {
              localStorage.removeItem(qKey)
              ;(async () => {
                for (const vPayload of list) {
                  try {
                    const r = await axios.post(`${BASE}/api/exam-code/${examCode}/violation`, vPayload)
                    if (r?.data?.violation_count !== undefined) {
                      violationRef.current = Number(r.data.violation_count)
                      setViolationCount(Number(r.data.violation_count))
                    }
                    if (r?.data?.terminated === true) {
                      handleForceTermination(r.data.message || 'Exam terminated after syncing offline violations.')
                      break
                    }
                  } catch {
                    // Re-queue remaining failed item
                    try {
                      const cur = JSON.parse(localStorage.getItem(qKey) || '[]')
                      localStorage.setItem(qKey, JSON.stringify([...(Array.isArray(cur) ? cur : []), vPayload]))
                    } catch { }
                  }
                }
              })()
            }
          }
        } catch { }
      })
      activeSocket.on('EXAM_PAUSED', (evt: any) => {
        if (!isExamPausedRef.current) {
          setIsExamPaused(true)
          isExamPausedRef.current = true
          soundFx.playSecurityAlertTone()
        }
        if (typeof evt?.remaining_seconds === 'number') {
          setTimeLeft(Math.max(0, Number(evt.remaining_seconds)))
        }
        syncFromServerClock()
      })
      activeSocket.on('EXAM_RESUMED', (evt: any) => {
        if (isExamPausedRef.current) {
          setIsExamPaused(false)
          isExamPausedRef.current = false
        }
        if (typeof evt?.remaining_seconds === 'number') {
          setTimeLeft(Math.max(0, Number(evt.remaining_seconds)))
        }
        syncFromServerClock()
      })
      activeSocket.on('SESSION_EVICTED', (evt: any) => {
        if (!hasTerminatedRef.current && !submitting) {
          hasTerminatedRef.current = true
          stopAllMediaStreams()
          setTerminationReason(
            evt?.message || 'Your exam session was opened on another device or browser tab. Only one active device is permitted.'
          )
          setIsTerminated(true)
        }
      })
      activeSocket.on('monitor:request_snapshots', () => {
        emitCameraSnapshot(true)
      })
      activeSocket.on('admin_warning', (data: any) => {
        const targetHt = String(data?.hallTicket || '').toUpperCase().trim()
        const myHt = String(hallTicket || '').toUpperCase().trim()
        if (!targetHt || !myHt || targetHt === myHt) {
          setAdminWarningMsg(data?.message || 'Proctor Warning: Unusual activity detected on your terminal.')
          setShowAdminWarning(true)
          soundFx.playSecurityAlertTone()
          if (adminWarningTimerRef.current) clearTimeout(adminWarningTimerRef.current)
          adminWarningTimerRef.current = setTimeout(() => setShowAdminWarning(false), 3000)
        }
      })
      activeSocket.on('admin_message', (data: any) => {
        const targetHt = String(data?.hallTicket || '').toUpperCase().trim()
        const myHt = String(hallTicket || '').toUpperCase().trim()
        if ((!targetHt || !myHt || targetHt === myHt) && data?.message) {
          setWhisperNotice({ message: data.message, inspectorName: data.inspectorName || 'Exam Invigilator' })
          soundFx.playProctorBroadcastChime()
          if (whisperTimerRef.current) clearTimeout(whisperTimerRef.current)
          whisperTimerRef.current = setTimeout(() => setWhisperNotice(null), 3000)
        }
      })
      activeSocket.on('admin_broadcast', (data: any) => {
        if (data?.message) {
          setBroadcastBanner(data.message)
          soundFx.playProctorBroadcastChime()
          if (broadcastTimerRef.current) clearTimeout(broadcastTimerRef.current)
          broadcastTimerRef.current = setTimeout(() => setBroadcastBanner(''), 3000)
        }
      })
      activeSocket.on('EXAM_STOPPED', () => {
        if (!hasTerminatedRef.current && !submitting) {
          hasTerminatedRef.current = true
          setBroadcastBanner('EXAM CONCLUDED BY CENTRAL COMMAND: Administrator has concluded this assessment session. All answers submitted.')
          latestHandleSubmitRef.current()
        }
      })
      activeSocket.on('EXAM_TIME_EXTENDED', (evt: any) => {
        const targetHt = String(evt?.hallTicket || '').toUpperCase().trim()
        const myHt = String(hallTicket || '').toUpperCase().trim()
        if (targetHt && myHt && targetHt !== myHt) return
        const nowMs = Date.now()
        if (nowMs - lastExtensionEventAtRef.current < 1500) return
        lastExtensionEventAtRef.current = nowMs
        const addSecs = Math.max(60, Number(evt?.added_seconds || 300))
        const prevExt = studentExtendedSecondsRef.current
        const nextExt = typeof evt?.total_extended_seconds === 'number'
          ? Math.max(prevExt, Number(evt.total_extended_seconds))
          : prevExt + addSecs
        const appliedDelta = Math.max(0, nextExt - prevExt) || addSecs
        studentExtendedSecondsRef.current = nextExt
        const nextExtEndMs = endTimeMsRef.current > 0 ? endTimeMsRef.current + appliedDelta * 1000 : 0
        if (nextExtEndMs > 0) endTimeMsRef.current = nextExtEndMs
        setTimeLeft(prev => {
          const nextVal = prev + appliedDelta
          timeLeftRef.current = nextVal
          return nextVal
        })
        if (evt?.section_timers?.sections) {
          const nowExtSynced = Date.now() + serverClockOffsetRef.current
          const nextMap: Record<string, { remaining: number; total: number; expired: boolean; status?: 'pending' | 'active' | 'locked' | 'completed' }> = {}
          const nextDeadlines: Record<string, number> = {}
          for (const [sn, srv] of Object.entries(evt.section_timers.sections) as Array<[string, any]>) {
            const st = srv.status as 'pending' | 'active' | 'locked' | 'completed'
            const remSecs = Math.max(0, Number(srv.remaining_seconds ?? srv.duration_seconds))
            const exp = st === 'locked' || st === 'completed' || Number(srv.remaining_seconds) <= 0
            nextMap[sn] = {
              remaining: remSecs,
              total: Number(srv.duration_seconds || 600),
              expired: exp,
              status: st,
            }
            if (!exp && st === 'active') nextDeadlines[sn] = nowExtSynced + remSecs * 1000
          }
          sectionTimersRef.current = nextMap
          sectionDeadlineMsRef.current = nextDeadlines
          setSectionTimers(nextMap)
        } else {
          const nextSecTimers = { ...sectionTimersRef.current }
          const curSecKey = Object.keys(nextSecTimers).find(k => nextSecTimers[k]?.status === 'active' || !nextSecTimers[k]?.expired)
          if (curSecKey && nextSecTimers[curSecKey]) {
            const updatedRem = nextSecTimers[curSecKey].remaining + appliedDelta
            nextSecTimers[curSecKey] = {
              ...nextSecTimers[curSecKey],
              remaining: updatedRem,
              total: nextSecTimers[curSecKey].total + appliedDelta,
            }
            sectionDeadlineMsRef.current[curSecKey] = Date.now() + serverClockOffsetRef.current + updatedRem * 1000
            sectionTimersRef.current = nextSecTimers
            setSectionTimers(nextSecTimers)
          }
        }
        setTimeExtensionNotice(`⏱️ +${Math.round(appliedDelta / 60)} minutes extended by Exam Invigilator!`)
        soundFx.playTimeExtensionChime()
        setTimeout(() => setTimeExtensionNotice(''), 6000)
        syncFromServerClock()
      })
      activeSocket.on('timer:tick', (tick: any) => {
        if (typeof tick?.paused === 'boolean') {
          setIsExamPaused(tick.paused)
          isExamPausedRef.current = tick.paused
        }
        if (tick?.stopped && !hasTerminatedRef.current && !submitting) {
          hasTerminatedRef.current = true
          latestHandleSubmitRef.current()
          return
        }
        if (typeof tick?.remaining_seconds === 'number' && !attemptIdRef.current && endTimeMsRef.current <= 0) {
          const srvRem = Math.max(0, Number(tick.remaining_seconds) + studentExtendedSecondsRef.current)
          if (typeof tick?.adjusted_end_time_ms === 'number' && Number(tick.adjusted_end_time_ms) > 0) {
            endTimeMsRef.current = Number(tick.adjusted_end_time_ms) + studentExtendedSecondsRef.current * 1000
          }
          setTimeLeft((prev) => {
            if (Math.abs(prev - srvRem) >= 5 || srvRem === 0 || Boolean(tick?.paused)) {
              timeLeftRef.current = srvRem
              return srvRem
            }
            return prev
          })
        }
      })
    } catch { }

      // Periodic ephemeral camera snapshot (192x144 JPEG at 0.35s, 1.5s warm-up & every 1.8s over WebSocket — zero recording stored anywhere)
      const initialSnapTimer = setTimeout(() => emitCameraSnapshot(true), 350)
      const warmupSnapTimer = setTimeout(() => emitCameraSnapshot(true), 1500)
      const camSnapTimer = setInterval(() => emitCameraSnapshot(false), 1800)

    return () => {
      clearInterval(interval)
      clearTimeout(initialSnapTimer)
      clearTimeout(warmupSnapTimer)
      clearInterval(camSnapTimer)
      window.removeEventListener('online', handleNetworkOrFocus)
      window.removeEventListener('focus', handleNetworkOrFocus)
      if (activeSocket) {
        try {
          activeSocket.emit('exam:leave', { examCode: examCode.toUpperCase(), hallTicket: String(hallTicket || '').toUpperCase() })
        } catch { }
        activeSocket.disconnect()
      }
    }
  }, [examCode, hallTicket, session?.examCode, isInWaitingList, isTerminated, submitting])

  // ── Dual-Layer Continuous Answer Auto-Save Vault ──
  useEffect(() => {
    if (!examCode || !hallTicket) return
    try {
      const backupData = {
        examCode,
        hallTicket,
        answers,
        codeAnswers,
        timestamp: Date.now(),
      }
      localStorage.setItem(`logicwhilelire_exam_backup_${examCode}_${hallTicket}`, JSON.stringify(backupData))
    } catch { }
  }, [examCode, hallTicket, answers, codeAnswers])

  useEffect(() => {
    setQuestionElapsedSec(0)
    // Pre-decode upcoming question diagram images so Next/Previous switching has zero image load lag
    const qs = session?.questions
    if (!Array.isArray(qs) || qs.length === 0) return
    for (const offset of [0, 1, 2, -1]) {
      const target = qs[currentQ + offset]
      const url = target?.diagram_url || target?.image_url
      if (url && typeof url === 'string') {
        const pre = new Image()
        pre.decoding = 'async'
        pre.src = url
      }
    }
  }, [currentQ, session?.questions])

  /* ── Timer (Wall-clock anchored global + active per-section countdown — never tears down on clicks/syncs) ── */
  const hasActiveSession = Boolean(session)
  useEffect(() => {
    if (!hasActiveSession || isInWaitingList) return
    let lastTickWholeSec = Math.floor(Date.now() / 1000)
    timerRef.current = setInterval(() => {
      const nowClientMs = Date.now()
      if (isExamPausedRef.current) {
        if (!lastPauseAnchorMsRef.current) lastPauseAnchorMsRef.current = nowClientMs
        return // Timer freezes while exam is paused by inspector!
      }
      if (lastPauseAnchorMsRef.current) {
        const pausedDeltaMs = Math.max(0, nowClientMs - lastPauseAnchorMsRef.current)
        lastPauseAnchorMsRef.current = null
        if (endTimeMsRef.current > 0) endTimeMsRef.current += pausedDeltaMs
        for (const k of Object.keys(sectionDeadlineMsRef.current)) {
          sectionDeadlineMsRef.current[k] += pausedDeltaMs
        }
      }
      // Hold main exam timer cleanly during the 3-second section preview gap so Main & Section timers never drift apart
      if (sectionAdvancingRef.current) {
        if (!sectionHoldAnchorMsRef.current) sectionHoldAnchorMsRef.current = nowClientMs
        return
      }
      if (sectionHoldAnchorMsRef.current) {
        const heldDeltaMs = Math.max(0, nowClientMs - sectionHoldAnchorMsRef.current)
        sectionHoldAnchorMsRef.current = null
        if (endTimeMsRef.current > 0) endTimeMsRef.current += heldDeltaMs
        for (const k of Object.keys(sectionDeadlineMsRef.current)) {
          sectionDeadlineMsRef.current[k] += heldDeltaMs
        }
      }

      const wholeSec = Math.floor(nowClientMs / 1000)
      if (wholeSec !== lastTickWholeSec) {
        lastTickWholeSec = wholeSec
        setQuestionElapsedSec(prev => prev + 1)
      }

      const nowSynced = nowClientMs + serverClockOffsetRef.current
      const activeEndMs = endTimeMsRef.current || sessionRef.current?.endTimeMs || 0
      const computedRem = activeEndMs > 0
        ? Math.max(0, Math.ceil((activeEndMs - nowSynced) / 1000))
        : Math.max(0, timeLeftRef.current)

      if (computedRem !== timeLeftRef.current) {
        timeLeftRef.current = computedRem
        setTimeLeft(computedRem)
      }

      if (computedRem <= 0) {
        sectionAdvancingRef.current = false
        setPendingAdvanceSection(null)
        setShowSubmitModal(false)
        setShowFullscreenOverlay(false)
        latestHandleSubmitRef.current({ autoExpired: true })
        return
      }

      // Tick active section from wall-clock deadline & lock on server when 00:00 is reached
      const curSess = sessionRef.current
      const activeIdxNow = currentQRef.current
      const currQObj = curSess?.questions?.[activeIdxNow]
      if (curSess && currQObj) {
        const curSec = (currQObj.section || currQObj.module_name || currQObj.topic || 'General').trim() || 'General'
        const prevMap = sectionTimersRef.current
        const curEntry = prevMap[curSec]
        if (curEntry) {
          const isSingleSectionExam = Object.keys(prevMap).length === 1
          if (!curEntry.expired && !sectionDeadlineMsRef.current[curSec]) {
            const rawInitDeadline = nowSynced + curEntry.remaining * 1000
            sectionDeadlineMsRef.current[curSec] = isSingleSectionExam && activeEndMs > 0
              ? activeEndMs
              : (activeEndMs > 0 ? Math.min(rawInitDeadline, activeEndMs) : rawInitDeadline)
          }
          const deadlineMs = isSingleSectionExam && activeEndMs > 0
            ? activeEndMs
            : (sectionDeadlineMsRef.current[curSec] && activeEndMs > 0
              ? Math.min(sectionDeadlineMsRef.current[curSec], activeEndMs)
              : sectionDeadlineMsRef.current[curSec])
          const rawNextRem = curEntry.expired
            ? 0
            : deadlineMs
            ? Math.max(0, Math.ceil((deadlineMs - nowSynced) / 1000))
            : Math.max(0, curEntry.remaining)
          const nextRem = curEntry.expired ? 0 : (isSingleSectionExam ? computedRem : Math.min(rawNextRem, computedRem))
          const nowExpired = nextRem <= 0
          const updatedMap = curEntry.expired
            ? prevMap
            : {
                ...prevMap,
                [curSec]: {
                  ...curEntry,
                  remaining: nextRem,
                  expired: nowExpired,
                  status: (nowExpired ? 'locked' : 'active') as 'pending' | 'active' | 'locked' | 'completed',
                },
              }
          if (!curEntry.expired && nextRem !== curEntry.remaining) {
            sectionTimersRef.current = updatedMap
            setSectionTimers(updatedMap)
          }

          // Auto-advance whenever timer reaches 00:00 (and retry if still stuck on an expired section)
          if (nowExpired && !sectionAdvancingRef.current) {
            sectionAdvancingRef.current = true
            sectionEpochRef.current += 1
            const transitionStartAt = Date.now()
            setSectionTransitionBanner({
              phase: 'completed',
              completedSection: curSec,
              nextSection: 'Next Section',
              questionCount: 0,
              marks: 0,
              durationMinutes: 0,
            })

              ; (async () => {
                const latestSess = sessionRef.current || curSess
                let targetNextIdx = -1
                let nextBannerMeta: {
                  phase: 'starting';
                  completedSection: string;
                  nextSection: string;
                  questionCount: number;
                  marks: number;
                  durationMinutes: number;
                } | null = null
                try {
                  // Bound answer flush to 1.2s so slow/flaky sync NEVER stalls next-section loading
                  await Promise.race([
                    syncPendingAnswers().catch(() => { }),
                    new Promise((r) => setTimeout(r, 1200)),
                  ])
                  const { data: advData } = await axios.post(`${BASE}/api/exam-code/${examCode}/section-advance`, {
                    attemptId: attemptIdRef.current,
                    candidateId: hallTicket,
                    session_token: sessionTokenRef.current,
                    fromSection: curSec,
                    answers: answersRef.current,
                    codeAnswers: codeAnswersRef.current,
                  }, { timeout: 4000 })
                  if (typeof advData?.time_extended_seconds === 'number') {
                    studentExtendedSecondsRef.current = Math.max(0, Number(advData.time_extended_seconds))
                  }
                  if (typeof advData?.server_now_ms === 'number') {
                    serverClockOffsetRef.current = Number(advData.server_now_ms) - Date.now()
                  }
                  if (typeof advData?.adjusted_end_time_ms === 'number' && Number(advData.adjusted_end_time_ms) > 0) {
                    endTimeMsRef.current = Number(advData.adjusted_end_time_ms)
                  }
                  if (advData?.section_timers?.sections) {
                    const advNowSynced = Date.now() + serverClockOffsetRef.current
                    const syncedMap: Record<string, { remaining: number; total: number; expired: boolean; status?: 'pending' | 'active' | 'locked' | 'completed' }> = {}
                    const nextAdvDeadlines: Record<string, number> = {}
                    for (const [sn, srv] of Object.entries(advData.section_timers.sections) as Array<[string, any]>) {
                      const st = srv.status as 'pending' | 'active' | 'locked' | 'completed'
                      const remSecs = Math.max(0, Number(srv.remaining_seconds ?? srv.duration_seconds))
                      const exp = st === 'locked' || st === 'completed' || Number(srv.remaining_seconds) <= 0
                      syncedMap[sn] = {
                        remaining: remSecs,
                        total: Number(srv.duration_seconds || 600),
                        expired: exp,
                        status: st,
                      }
                      if (!exp && st === 'active') {
                        const secKeys = Object.keys(advData.section_timers.sections)
                        nextAdvDeadlines[sn] = secKeys.length === 1 && endTimeMsRef.current > 0
                          ? endTimeMsRef.current
                          : (endTimeMsRef.current > 0
                            ? Math.min(advNowSynced + remSecs * 1000, endTimeMsRef.current)
                            : advNowSynced + remSecs * 1000)
                      }
                    }
                    sectionTimersRef.current = syncedMap
                    sectionDeadlineMsRef.current = nextAdvDeadlines
                    setSectionTimers(syncedMap)
                    if (advData.all_expired) {
                      setSectionTransitionBanner(null)
                      latestHandleSubmitRef.current({ autoExpired: true })
                      return
                    }
                    let mergedQuestions = latestSess.questions
                    if (Array.isArray(advData.questions) && advData.questions.length > 0) {
                      const incoming = normalizeExamApiQuestions(advData.questions, hallTicket, true)
                      const seenIds = new Set(incoming.map((q) => String(q.id)))
                      mergedQuestions = [...mergedQuestions.filter((q) => !seenIds.has(String(q.id))), ...incoming]
                      const nextSess = { ...latestSess, questions: mergedQuestions }
                      sessionRef.current = nextSess
                      setSession(nextSess)
                    }
                    const targetActive = String(advData.active_section || '').trim().toLowerCase()
                    if (targetActive && targetActive !== curSec.toLowerCase()) {
                      targetNextIdx = mergedQuestions.findIndex((q) => {
                        const sl = ((q.section || q.module_name || q.topic || 'General').trim() || 'General').toLowerCase()
                        return sl === targetActive
                      })
                      if (targetNextIdx >= 0) {
                        const nextQObj = mergedQuestions[targetNextIdx]
                        const canonNext = (nextQObj.section || nextQObj.module_name || nextQObj.topic || 'General').trim() || 'General'
                        const nextSecQs = mergedQuestions.filter(
                          (q) => ((q.section || q.module_name || q.topic || 'General').trim() || 'General') === canonNext
                        )
                        nextBannerMeta = {
                          phase: 'starting',
                          completedSection: curSec,
                          nextSection: canonNext,
                          questionCount: nextSecQs.length,
                          marks: nextSecQs.reduce((s, q) => s + (q.type === 'essay' ? 0 : (Number(q.marks) || 1)), 0),
                          durationMinutes: Math.max(1, Math.round((syncedMap[canonNext]?.total || 600) / 60)),
                        }
                      }
                    }
                  }
                } catch { /* fallback to local advance so student is never stuck at 00:00 */ }

                if (targetNextIdx < 0) {
                  const fallbackIdx = latestSess.questions.findIndex((q) => {
                    const sl = (q.section || q.module_name || q.topic || 'General').trim() || 'General'
                    return sl !== curSec && !updatedMap[sl]?.expired
                  })
                  if (fallbackIdx >= 0) {
                    targetNextIdx = fallbackIdx
                    const nextQ = latestSess.questions[fallbackIdx]
                    const nextSecName = (nextQ.section || nextQ.module_name || nextQ.topic || 'General').trim() || 'General'
                    const remFallback = updatedMap[nextSecName]?.remaining || 600
                    const rawNextDeadline = Date.now() + serverClockOffsetRef.current + remFallback * 1000
                    sectionDeadlineMsRef.current[nextSecName] = activeEndMs > 0 ? Math.min(rawNextDeadline, activeEndMs) : rawNextDeadline
                    const nextSecQs = latestSess.questions.filter(
                      (q) => ((q.section || q.module_name || q.topic || 'General').trim() || 'General') === nextSecName
                    )
                    nextBannerMeta = {
                      phase: 'starting',
                      completedSection: curSec,
                      nextSection: nextSecName,
                      questionCount: nextSecQs.length,
                      marks: nextSecQs.reduce((s, q) => s + (q.type === 'essay' ? 0 : (Number(q.marks) || 1)), 0),
                      durationMinutes: Math.max(1, Math.round((updatedMap[nextSecName]?.total || 600) / 60)),
                    }
                  } else {
                    setSectionTransitionBanner(null)
                    latestHandleSubmitRef.current({ autoExpired: true })
                    return
                  }
                }

                // Hold total transition up to 3s while displaying Next Section preview banner, then switch cleanly to the next question
                if (nextBannerMeta) {
                  setSectionTransitionBanner(nextBannerMeta)
                }
                const elapsedMs = Date.now() - transitionStartAt
                const waitMs = Math.max(0, 3000 - elapsedMs)
                if (waitMs > 0) {
                  await new Promise((r) => setTimeout(r, waitMs))
                }
                currentQRef.current = targetNextIdx
                setCurrentQ(targetNextIdx)
                if (sectionPreviewTimerRef.current) clearTimeout(sectionPreviewTimerRef.current)
                sectionPreviewTimerRef.current = setTimeout(() => setSectionTransitionBanner(null), 1200)
              })().finally(() => {
                sectionAdvancingRef.current = false
              })
          }
        }
      }
    }, 500)
    return () => clearInterval(timerRef.current)
  }, [hasActiveSession, isInWaitingList, examCode, hallTicket])

  /* ── Essay & Code 10-Second Continuous Autosave Interval ── */
  useEffect(() => {
    if (!session || isInWaitingList || submitting) return
    const autosaveInterval = setInterval(() => {
      const qObj = session.questions[currentQ]
      if (qObj && (qObj.type === 'essay' || qObj.type === 'code')) {
        const val = codeAnswers[qObj.id]
        if (val !== undefined && examCode && hallTicket) {
          bufferAnswer(examCode, hallTicket, qObj.id, val, qObj.type === 'essay' ? 'essay' : 'code')
        }
      }
      if (examCode && hallTicket) {
        syncPendingAnswers().catch(() => { })
      }
    }, 10000)
    return () => clearInterval(autosaveInterval)
  }, [session, isInWaitingList, submitting, currentQ, codeAnswers, examCode, hallTicket, syncPendingAnswers])




  useEffect(() => {
    return () => {
      if (faceIncidentTimerRef.current) clearTimeout(faceIncidentTimerRef.current)
    }
  }, [])

  /* ── Face proctoring (Continuous 3s no_face -> repeating 1 warning each 3s; 3 warnings -> 1 violation; multiple_faces <=2s -> 1 violation; camera block hides exam & syncs server) ── */
  const handleFaceStatus = useCallback((status: FaceStatus) => {
    setTimeout(() => {
      faceStatusRef.current = status
      setFaceStatus(status)
      const clearAnomalyTimer = () => {
        if (faceIncidentTimerRef.current) {
          clearTimeout(faceIncidentTimerRef.current)
          faceIncidentTimerRef.current = null
        }
      }
      if (status === 'camera_covered' || status === 'camera_disabled' || status === 'detector_error') {
        cameraBlockedStickyRef.current = true
        setCameraBlockedSticky(true)
        clearAnomalyTimer()
        faceAnomalyStartRef.current = null
        return
      }
      if (status === 'loading') {
        clearAnomalyTimer()
        faceAnomalyStartRef.current = null
        return
      }
      if (!cameraPermissionRevoked) {
        cameraBlockedStickyRef.current = false
        setCameraBlockedSticky(false)
      }
      if (status === 'ok') {
        cameraWasVerifiedRef.current = true
        clearAnomalyTimer()
        faceAnomalyStartRef.current = null
        setShowProctoringAlert(false)
        return
      }

      const now = Date.now()
      const cfg = sessionRef.current?.proctoringConfig
      if (sessionRef.current?.proctoringEnabled === false || cfg?.proctoring_enabled === false || isExamPausedRef.current) {
        clearAnomalyTimer()
        faceAnomalyStartRef.current = null
        setShowProctoringAlert(false)
        return
      }
      // Respect Admin-configured per-detector toggles cleanly on client
      if (
        (status === 'no_face' && cfg?.detect_no_face === false) ||
        (status === 'multiple' && cfg?.detect_multiple_faces === false)
      ) {
        clearAnomalyTimer()
        faceAnomalyStartRef.current = null
        setShowProctoringAlert(false)
        return
      }
      // Respect opening Grace Time before flashing violation warnings or firing strikes
      const graceSec = Number(cfg?.grace_period_seconds ?? 0)
      if (graceSec > 0 && sessionStartedAtRef.current > 0 && now - sessionStartedAtRef.current < graceSec * 1000) {
        clearAnomalyTimer()
        faceAnomalyStartRef.current = null
        setShowProctoringAlert(false)
        return
      }

      const noFaceMs = Math.max(1000, Number(cfg?.no_face_seconds ?? 3) * 1000)
      const persistMs =
        status === 'camera_movement'
          ? 1800
          : status === 'multiple'
          ? 600
          : status === 'face_cover'
          ? 1500
          : status === 'no_face'
          ? noFaceMs
          : status === 'looking_away'
          ? 1500
          : 3000

      const dispatchContinuousIncident = (st: FaceStatus) => {
        if (hasTerminatedRef.current || isSubmittingRef.current || isExamPausedRef.current) return
        if (faceStatusRef.current !== st) return
        const anchor = faceAnomalyStartRef.current
        if (!anchor || anchor.status !== st) return
        if (st !== 'no_face' && anchor.lastLoggedAt > 0) return
        faceAnomalyStartRef.current = { ...anchor, lastLoggedAt: Date.now() }
        const dispatchLog = latestLogViolationRef.current || logViolation
        if (st === 'camera_movement') {
          dispatchLog('camera_movement', 'Camera movement', { countAsStrike: false })
          triggerBriefProctorAlert()
        } else if (st === 'face_cover') {
          dispatchLog('face_cover', 'Mask / Face cover (Manual review)', { countAsStrike: false })
        } else if (st === 'multiple') {
          dispatchLog('multiple_faces', 'Multiple faces')
          triggerBriefProctorAlert()
        } else if (st === 'no_face') {
          dispatchLog('no_face', 'No face')
          triggerBriefProctorAlert()
          clearAnomalyTimer()
          faceIncidentTimerRef.current = setTimeout(() => {
            faceIncidentTimerRef.current = null
            dispatchContinuousIncident('no_face')
          }, noFaceMs)
        } else if (st === 'looking_away') {
          dispatchLog('looking_away', 'Looking away')
          triggerBriefProctorAlert()
        }
      }

      const prev = faceAnomalyStartRef.current
      if (!prev || prev.status !== status) {
        clearAnomalyTimer()
        faceAnomalyStartRef.current = { status, startedAt: now, lastLoggedAt: 0 }
        if (
          status === 'multiple' ||
          status === 'no_face' ||
          status === 'looking_away' ||
          status === 'camera_movement'
        ) {
          triggerBriefProctorAlert()
        }
        if (persistMs > 0) {
          faceIncidentTimerRef.current = setTimeout(() => {
            faceIncidentTimerRef.current = null
            dispatchContinuousIncident(status)
          }, persistMs)
          return
        }
      }
    }, 0)
  }, [logViolation, triggerBriefProctorAlert, cameraPermissionRevoked])

  const isProctoringActive = Boolean(
    session &&
    session.proctoringEnabled !== false &&
    session.proctoringConfig?.proctoring_enabled !== false
  )
  const isCameraBlocked = Boolean(
    isProctoringActive &&
    (cameraPermissionRevoked ||
      cameraBlockedSticky ||
      faceStatus === 'camera_covered' ||
      faceStatus === 'camera_disabled' ||
      faceStatus === 'detector_error')
  )
  isCameraBlockedRef.current = isCameraBlocked

  useEffect(() => {
    if (!isProctoringActive || !examCode) return
    let permObj: PermissionStatus | null = null
    const syncPerm = () => {
      if (permObj && permObj.state === 'denied') {
        setCameraPermissionRevoked(true)
        cameraBlockedStickyRef.current = true
        setCameraBlockedSticky(true)
      } else if (permObj && permObj.state === 'granted') {
        setCameraPermissionRevoked(false)
      }
    }
    try {
      if (navigator.permissions && navigator.permissions.query) {
        navigator.permissions.query({ name: 'camera' as PermissionName }).then((ps) => {
          permObj = ps
          syncPerm()
          ps.onchange = syncPerm
        }).catch(() => { })
      }
    } catch { }
    return () => {
      if (permObj) {
        try { permObj.onchange = null } catch { }
      }
    }
  }, [isProctoringActive, examCode])

  useEffect(() => {
    if (!isProctoringActive || !examCode || !attemptIdRef.current || !sessionTokenRef.current) return
    if (hasTerminatedRef.current || submitting || hasExitedExam) return
    if (faceStatus === 'loading' && !cameraBlockedSticky && !cameraPermissionRevoked) return
    const hasLive = !isCameraBlocked && !cameraPermissionRevoked && (faceStatus === 'ok' || faceStatus === 'no_face' || faceStatus === 'face_cover' || faceStatus === 'looking_away' || faceStatus === 'multiple' || faceStatus === 'camera_movement')
    axios.post(`${BASE}/api/exam-code/${examCode}/camera-status`, {
      attemptId: attemptIdRef.current,
      session_token: sessionTokenRef.current,
      hallTicket,
      blocked: isCameraBlocked,
      reason: cameraPermissionRevoked ? 'permission_denied' : faceStatus,
      hasLiveVideo: hasLive,
    }, { timeout: 5000 }).catch(() => { })
  }, [isProctoringActive, isCameraBlocked, cameraPermissionRevoked, cameraBlockedSticky, faceStatus, examCode, hallTicket, submitting, hasExitedExam])

  const handleReturnToFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen()
      }
      if (document.fullscreenElement) {
        setIsFullscreen(true)
        setShowFullscreenOverlay(false)
      }
    } catch { }
  }, [])

  /* ── 1.2 Screen Share Proctoring ── */
  const [screenShareActive, setScreenShareActive] = useState(false)
  const [showScreenWarning, setShowScreenWarning] = useState(false)
  const screenStreamRef = useRef<MediaStream | null>(null)
  const screenCaptureIntervalRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined)

  const startScreenShare = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'monitor' },
        audio: false,
      })
      screenStreamRef.current = stream
      setScreenShareActive(true)
      setShowScreenWarning(false)

      const track = stream.getVideoTracks()[0]
      if (track) {
        track.onended = () => {
          setScreenShareActive(false)
          setShowScreenWarning(true)
          logViolation('screen_share_stopped', 'Candidate stopped sharing screen')
        }
      }
    } catch {
      setScreenShareActive(false)
      setShowScreenWarning(true)
      logViolation('screen_share_denied', 'Candidate refused or closed screen share dialog')
    }
  }, [logViolation])

  // Periodic 30-second screen capture to server & realtime channel
  useEffect(() => {
    if (!screenShareActive || !examCode || !hallTicket) return

    screenCaptureIntervalRef.current = setInterval(() => {
      try {
        const stream = screenStreamRef.current
        if (!stream || !stream.active) return
        const videoTrack = stream.getVideoTracks()[0]
        if (!videoTrack) return

        const offscreenVideo = document.createElement('video')
        offscreenVideo.srcObject = stream
        offscreenVideo.muted = true
        offscreenVideo.play().then(() => {
          const canvas = document.createElement('canvas')
          canvas.width = 240
          canvas.height = 135
          const ctx = canvas.getContext('2d')
          if (ctx) {
            ctx.drawImage(offscreenVideo, 0, 0, 240, 135)
            const thumb = canvas.toDataURL('image/jpeg', 0.45)
            axios.post(`${BASE}/api/exam-code/${examCode}/screen-thumbnail`, {
              examCode,
              candidateId: hallTicket,
              thumbnail: thumb,
              timestamp: new Date().toISOString(),
            }).catch(() => { })

            if (realtimeChannelRef.current) {
              realtimeChannelRef.current.send({
                type: 'broadcast',
                event: 'screen_thumbnail',
                payload: { hallTicket, thumbnail: thumb, timestamp: Date.now() },
              })
            }
          }
          offscreenVideo.pause()
          offscreenVideo.srcObject = null
        }).catch(() => { })
      } catch {
        /* Non-blocking capture */
      }
    }, 30000)

    return () => {
      if (screenCaptureIntervalRef.current) clearInterval(screenCaptureIntervalRef.current)
    }
  }, [screenShareActive, examCode, hallTicket])

  /* ── Helpers ── */
  const currentQuestion = session?.questions[currentQ]
  const isQuestionAnswered = (q: ExamQuestion) =>
    q.type === 'code' || q.type === 'essay'
      ? Boolean((codeAnswers[q.id] || '').trim())
      : answers[q.id] !== undefined
  const answeredCount = session ? session.questions.filter(isQuestionAnswered).length : 0

  const formatTime = (secs: number) => {
    const h = Math.floor(secs / 3600)
    const m = Math.floor((secs % 3600) / 60)
    const s = secs % 60
    return h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }

  const timerPct = session ? timeLeft / session.duration : 1
  const timerStatus = timerPct > 0.6 ? 'ok' : timerPct > 0.3 ? 'warning' : 'critical'
  const timerColor = timerStatus === 'ok' ? '#10B981' : timerStatus === 'warning' ? '#F59E0B' : '#EF4444'

  const handleAnswer = (optionIdx: number) => {
    if (!currentQuestion) return
    if (isCameraBlockedRef.current) {
      setSectionLockNotice('Camera is off, blocked, or covered. Restore live video to answer questions.')
      return
    }
    const secLabel = (currentQuestion.section || currentQuestion.module_name || currentQuestion.topic || 'General').trim() || 'General'
    const secLabelLow = secLabel.toLowerCase()
    const secState =
      sectionTimersRef.current[secLabel] ||
      Object.entries(sectionTimersRef.current).find(([k]) => k.trim().toLowerCase() === secLabelLow)?.[1]
    if (secState?.expired || secState?.status === 'locked' || secState?.status === 'completed') {
      setSectionLockNotice(`Section "${secLabel}" is locked and cannot be edited.`)
      return
    }
    const resolvedOptionId =
      currentQuestion.option_ids?.[optionIdx] ||
      currentQuestion.option_items?.[optionIdx]?.id ||
      currentQuestion.options?.[optionIdx] ||
      ['A', 'B', 'C', 'D'][optionIdx] ||
      String(optionIdx)
    hasManualNavRef.current = true
    setAnswers(prev => ({ ...prev, [currentQuestion.id]: resolvedOptionId }))
    if (examCode && hallTicket) {
      bufferAnswer(examCode, hallTicket, currentQuestion.id, resolvedOptionId, 'mcq')
      // High-velocity debounced sync: dispatch within 800ms to preserve instantaneous responsiveness
      if (debounceSyncTimeoutRef.current) clearTimeout(debounceSyncTimeoutRef.current)
      debounceSyncTimeoutRef.current = setTimeout(() => {
        syncPendingAnswers().catch(() => { })
      }, 800)
    }
  }

  const handleCodeAnswer = (code: string) => {
    if (!currentQuestion) return
    if (isCameraBlockedRef.current) {
      setSectionLockNotice('Camera is off, blocked, or covered. Restore live video to edit responses.')
      return
    }
    const secLabel = (currentQuestion.section || currentQuestion.module_name || currentQuestion.topic || 'General').trim() || 'General'
    if (sectionTimersRef.current[secLabel]?.expired) {
      setSectionLockNotice(`Section "${secLabel}" time has expired — answers are locked.`)
      return
    }
    hasManualNavRef.current = true
    setCodeAnswers(prev => ({ ...prev, [currentQuestion.id]: code }))
    if (examCode && hallTicket) {
      bufferAnswer(examCode, hallTicket, currentQuestion.id, code, currentQuestion.type === 'essay' ? 'essay' : 'code')
      if (debounceSyncTimeoutRef.current) clearTimeout(debounceSyncTimeoutRef.current)
      debounceSyncTimeoutRef.current = setTimeout(() => {
        syncPendingAnswers().catch(() => { })
      }, 1200)
    }
  }

  const getSectionLabelForQuestion = (q: ExamQuestion) =>
    (q.section || q.module_name || q.topic || 'General').trim() || 'General'

  const navigateToQuestion = (targetIdx: number) => {
    if (!session || targetIdx < 0 || targetIdx >= session.questions.length) return
    const targetQ = session.questions[targetIdx]
    const targetSec = getSectionLabelForQuestion(targetQ)
    const tTimer = sectionTimersRef.current[targetSec]
    if (tTimer?.expired || tTimer?.status === 'locked' || tTimer?.status === 'completed') {
      setSectionLockNotice(`Blocked: Section "${targetSec}" is locked and cannot be reopened.`)
      setTimeout(() => setSectionLockNotice(''), 4000)
      return
    }
    if (tTimer?.status === 'pending') {
      setSectionLockNotice(`Complete the active section first before opening "${targetSec}".`)
      setTimeout(() => setSectionLockNotice(''), 4000)
      return
    }
    hasManualNavRef.current = true
    currentQRef.current = targetIdx
    setCurrentQ(targetIdx)
    syncPendingAnswers().catch(() => { })
  }

  const navigateToQuestionById = (qId: string) => {
    if (!session) return
    const exactIdx = session.questions.findIndex((item) => String(item.id) === String(qId))
    if (exactIdx >= 0) navigateToQuestion(exactIdx)
  }

  const handleCompleteAndNextSection = () => {
    if (!session || !currentQuestion || sectionAdvancingRef.current) return
    const curSec = getSectionLabelForQuestion(currentQuestion)
    setPendingAdvanceSection(curSec)
  }

  const confirmCompleteAndNextSection = async () => {
    if (!session || !pendingAdvanceSection || sectionAdvancingRef.current) return
    if (isCameraBlockedRef.current) {
      setPendingAdvanceSection(null)
      setSectionLockNotice('Restore live camera video before advancing sections.')
      return
    }
    const curSec = pendingAdvanceSection
    setPendingAdvanceSection(null)
    sectionAdvancingRef.current = true
    sectionEpochRef.current += 1
    try {
      await syncPendingAnswers().catch(() => { })
      const { data: advData } = await axios.post(`${BASE}/api/exam-code/${examCode}/section-advance`, {
        attemptId: attemptIdRef.current,
        candidateId: hallTicket,
        session_token: sessionTokenRef.current,
        fromSection: curSec,
        answers,
        codeAnswers,
      })
      if (advData?.section_timers?.sections) {
        const manAdvNow = Date.now() + serverClockOffsetRef.current
        const syncedMap: Record<string, { remaining: number; total: number; expired: boolean; status?: 'pending' | 'active' | 'locked' | 'completed' }> = {}
        const nextManDeadlines: Record<string, number> = {}
        for (const [sn, srv] of Object.entries(advData.section_timers.sections) as Array<[string, any]>) {
          const st = srv.status as 'pending' | 'active' | 'locked' | 'completed'
          const remSecs = Math.max(0, Number(srv.remaining_seconds ?? srv.duration_seconds))
          const exp = st === 'locked' || st === 'completed' || Number(srv.remaining_seconds) <= 0
          syncedMap[sn] = {
            remaining: remSecs,
            total: Number(srv.duration_seconds || 600),
            expired: exp,
            status: st,
          }
          if (!exp && st === 'active') nextManDeadlines[sn] = manAdvNow + remSecs * 1000
        }
        sectionTimersRef.current = syncedMap
        sectionDeadlineMsRef.current = nextManDeadlines
        setSectionTimers(syncedMap)
        if (advData.all_expired) {
          setShowSubmitModal(true)
          return
        }
        let nextQuestions = session.questions
        if (Array.isArray(advData.questions) && advData.questions.length > 0) {
          const incoming = normalizeExamApiQuestions(advData.questions, hallTicket, true)
          const seenIds = new Set(incoming.map((q) => String(q.id)))
          nextQuestions = [...nextQuestions.filter((q) => !seenIds.has(String(q.id))), ...incoming]
          const nextSess = { ...session, questions: nextQuestions }
          sessionRef.current = nextSess
          setSession(nextSess)
        }
        const targetActive = String(advData.active_section || '').trim().toLowerCase()
        const nextIdx = nextQuestions.findIndex((q) => getSectionLabelForQuestion(q).trim().toLowerCase() === targetActive)
        if (nextIdx >= 0) {
          const canonNext = getSectionLabelForQuestion(nextQuestions[nextIdx])
          const nextSecQs = nextQuestions.filter((q) => getSectionLabelForQuestion(q) === canonNext)
          setSectionTransitionBanner({
            phase: 'starting',
            completedSection: curSec,
            nextSection: canonNext,
            questionCount: nextSecQs.length,
            marks: nextSecQs.reduce((s, q) => s + (q.type === 'essay' ? 0 : (Number(q.marks) || 1)), 0),
            durationMinutes: Math.max(1, Math.round((syncedMap[canonNext]?.total || 600) / 60)),
          })
          await new Promise((r) => setTimeout(r, 3000))
          currentQRef.current = nextIdx
          setCurrentQ(nextIdx)
          if (sectionPreviewTimerRef.current) clearTimeout(sectionPreviewTimerRef.current)
          sectionPreviewTimerRef.current = setTimeout(() => setSectionTransitionBanner(null), 1200)
        }
      }
    } catch {
      setSectionLockNotice('Network issue while advancing section — answers remain buffered locally.')
    } finally {
      sectionAdvancingRef.current = false
    }
  }

  const toggleFlag = () => {
    if (!currentQuestion) return
    setFlagged(prev => {
      const next = new Set(prev)
      if (next.has(currentQuestion.id)) {
        next.delete(currentQuestion.id)
      } else {
        next.add(currentQuestion.id)
      }
      return next
    })
  }

  const handleClearAnswer = () => {
    if (!currentQuestion) return
    if (isCameraBlockedRef.current) {
      setSectionLockNotice('Camera is off, blocked, or covered. Restore live video to modify answers.')
      return
    }
    const secLabel = getSectionLabelForQuestion(currentQuestion)
    const secState = sectionTimersRef.current[secLabel]
    if (secState?.expired || secState?.status === 'locked' || secState?.status === 'completed') {
      setSectionLockNotice(`Section "${secLabel}" is locked and cannot be cleared.`)
      return
    }
    hasManualNavRef.current = true
    setAnswers(prev => {
      const next = { ...prev }
      delete next[currentQuestion.id]
      return next
    })
    if (examCode && hallTicket) {
      bufferAnswer(examCode, hallTicket, currentQuestion.id, null, 'mcq')
      if (debounceSyncTimeoutRef.current) clearTimeout(debounceSyncTimeoutRef.current)
      debounceSyncTimeoutRef.current = setTimeout(() => {
        syncPendingAnswers().catch(() => { })
      }, 600)
    }
  }

  const handleMarkAndNext = () => {
    if (!currentQuestion) return
    const activeSec = getSectionLabelForQuestion(currentQuestion)
    setFlagged(prev => {
      const next = new Set(prev)
      next.add(currentQuestion.id)
      return next
    })
    if (session && currentQ < session.questions.length - 1) {
      // Advance ONLY within the currently active accessible section
      for (let idx = currentQ + 1; idx < session.questions.length; idx++) {
        const sec = getSectionLabelForQuestion(session.questions[idx])
        const secSt = sectionTimersRef.current[sec]
        if (sec === activeSec && !secSt?.expired && secSt?.status !== 'pending' && secSt?.status !== 'locked' && secSt?.status !== 'completed') {
          hasManualNavRef.current = true
          currentQRef.current = idx
          setCurrentQ(idx)
          break
        }
      }
    }
  }

  const getSectorForQuestion = (q: ExamQuestion | undefined, _idx: number) => {
    const label = String(q?.section || q?.module_name || q?.topic || 'General').trim() || 'General'
    return { name: label, color: '#38BDF8' }
  }

  /* ── Render states ── */
  if (loading && !isInWaitingList) return (
    <div className="page-center" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <LogicWhileLiRELoader size="lg" message="Loading secure LogicWhile LiRE exam session & question manifest..." />
    </div>
  )

  /* ── Examination Waiting List Screen (Single Page Execution) ── */
  if (isInWaitingList) {
    return (
      <div
        style={{
          minHeight: '100vh',
          background: 'radial-gradient(ellipse at top, #0A1128 0%, #030712 100%)',
          color: '#F8FAFC',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          position: 'relative',
          overflow: 'hidden',
          fontFamily: 'var(--font-sans, "Inter", sans-serif)',
        }}
      >
        <div
          style={{
            position: 'absolute',
            inset: 0,
            opacity: 0.04,
            backgroundImage: 'linear-gradient(#38BDF8 1px, transparent 1px), linear-gradient(90deg, #38BDF8 1px, transparent 1px)',
            backgroundSize: '40px 40px',
            pointerEvents: 'none',
          }}
        />

        <motion.div
          initial={{ opacity: 0, scale: 0.96, y: 14 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
          style={{
            maxWidth: 640,
            width: '100%',
            background: 'rgba(15, 23, 42, 0.88)',
            border: '1px solid rgba(56, 189, 248, 0.28)',
            borderRadius: 20,
            padding: '36px 32px',
            backdropFilter: 'blur(24px)',
            boxShadow: '0 20px 50px rgba(0, 0, 0, 0.6), 0 0 35px rgba(56, 189, 248, 0.12)',
            position: 'relative',
            zIndex: 10,
          }}
        >
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
            <BrandLogo size="md" variant="standard" showTagline={false} />
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 14px',
                borderRadius: 999,
                background: 'rgba(16, 185, 129, 0.12)',
                border: '1px solid rgba(16, 185, 129, 0.35)',
                color: '#34D399',
                fontSize: '0.78rem',
                fontWeight: 700,
                letterSpacing: '0.04em',
              }}
            >
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#10B981', boxShadow: '0 0 10px #10B981' }} />
              <span>TERMINAL READY • IN WAITING LIST</span>
            </div>
          </div>

          {/* Status Alert Banner */}
          <div
            style={{
              background: waitingLaunchStarting ? 'rgba(16, 185, 129, 0.12)' : 'rgba(56, 189, 248, 0.08)',
              border: waitingLaunchStarting ? '1px solid rgba(16, 185, 129, 0.4)' : '1px solid rgba(56, 189, 248, 0.25)',
              borderRadius: 14,
              padding: '22px 20px',
              textAlign: 'center',
              marginBottom: 24,
              transition: 'all 0.3s ease',
            }}
          >
            <div style={{ marginBottom: 12, display: 'inline-flex', padding: 16, background: 'rgba(56, 189, 248, 0.12)', borderRadius: 20 }}>
              {waitingLaunchStarting ? <IconLaunch size={36} color="#38BDF8" /> : <IconClock size={36} color="#F59E0B" />}
            </div>
            <h2 style={{ fontSize: '1.38rem', fontWeight: 800, color: '#F1F5F9', marginBottom: 6 }}>
              {waitingLaunchStarting
                ? 'Examination Started by Administrator!'
                : 'Waiting for Administrator to Start Exam'}
            </h2>
            <p style={{ fontSize: '0.86rem', color: '#94A3B8', margin: 0, lineHeight: 1.55 }}>
              {waitingLaunchStarting
                ? 'Authorization confirmed. Initializing question manifest and synchronized timer...'
                : 'Your examination terminal is locked and verified in the waiting list. The admin has the option to start the exam from the admin portal. Once launched, this screen will immediately begin your test.'}
            </p>
          </div>

          {/* Details Grid */}
          <div
            style={{
              background: 'rgba(0, 0, 0, 0.38)',
              border: '1px solid rgba(255, 255, 255, 0.08)',
              borderRadius: 12,
              padding: '18px 20px',
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 16,
              marginBottom: 24,
              fontSize: '0.84rem',
            }}
          >
            <div>
              <span style={{ color: '#64748B', display: 'block', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 2 }}>
                Candidate Hall Ticket
              </span>
              <strong style={{ color: '#38BDF8', fontFamily: 'monospace', fontSize: '1.05rem' }}>
                {hallTicket}
              </strong>
            </div>

            <div>
              <span style={{ color: '#64748B', display: 'block', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 2 }}>
                Exam Code
              </span>
              <strong style={{ color: '#F8FAFC', fontFamily: 'monospace', fontSize: '1.05rem' }}>
                {examCode?.toUpperCase()}
              </strong>
            </div>

            <div>
              <span style={{ color: '#64748B', display: 'block', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 2 }}>
                Assessment Name
              </span>
              <strong style={{ color: '#E2E8F0' }}>
                {waitingExamData.exam_name || examCode}
              </strong>
            </div>

            <div>
              <span style={{ color: '#64748B', display: 'block', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 2 }}>
                Duration
              </span>
              <strong style={{ color: '#E2E8F0' }}>
                {waitingExamData.duration_minutes || 60} Minutes
              </strong>
            </div>
          </div>

          {/* Live Sync Bar */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '12px 18px',
              background: 'rgba(255, 255, 255, 0.04)',
              borderRadius: 10,
              fontSize: '0.78rem',
              color: '#94A3B8',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="btn-spinner" style={{ width: 14, height: 14, borderWidth: 2 }} />
              <span>Real-time channel active • Waiting for admin dispatch...</span>
            </div>
            <span style={{ color: '#38BDF8', fontWeight: 700 }}>
              Live In Waiting List
            </span>
          </div>
        </motion.div>
      </div>
    );
  }

  if (error) return (
    <div className="page-center">
      <div className="card" style={{ maxWidth: 460, textAlign: 'center' }}>
        <div style={{ marginBottom: 16, display: 'inline-flex', padding: 14, background: 'rgba(245, 158, 11, 0.15)', borderRadius: 16 }}>
          <IconAlert size={36} color="#F59E0B" />
        </div>
        <h2 style={{ fontFamily: 'var(--font-display)', marginBottom: 8 }}>Exam Load Error</h2>
        <p style={{ color: 'var(--color-text-muted)', marginBottom: 24 }}>{error}</p>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
          <button type="button" id="retry-exam-load-btn" className="btn btn-primary" onClick={() => init()}>
            Retry Now
          </button>
          <button type="button" className="btn btn-outline" onClick={() => navigate('/enter-exam')}>
            Back to Exam Entry
          </button>
        </div>
      </div>
    </div>
  )

  /* ── Strict Integrity Auto-Termination Screen ── */
  if (isTerminated) {
    return (
      <div
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 999999,
          background: 'radial-gradient(ellipse at center, #1e0b0e 0%, #0a0405 100%)',
          color: '#ffffff',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          fontFamily: 'var(--font-sans)',
        }}
      >
        <motion.div
          initial={{ scale: 0.9, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.3 }}
          style={{
            maxWidth: 620,
            width: '100%',
            background: 'rgba(239, 68, 68, 0.06)',
            border: '2px solid rgba(239, 68, 68, 0.4)',
            boxShadow: '0 0 50px rgba(239, 68, 68, 0.25)',
            borderRadius: 20,
            padding: '40px 32px',
            textAlign: 'center',
            backdropFilter: 'blur(20px)',
          }}
        >
          <div style={{ marginBottom: 16, display: 'inline-flex', padding: 16, background: 'rgba(239, 68, 68, 0.2)', borderRadius: 20 }}>
            <IconStop size={42} color="#EF4444" />
          </div>
          <span
            style={{
              display: 'inline-block',
              background: 'rgba(239, 68, 68, 0.2)',
              color: '#F87171',
              border: '1px solid rgba(239, 68, 68, 0.4)',
              padding: '4px 14px',
              borderRadius: 9999,
              fontSize: '0.8rem',
              fontWeight: 800,
              letterSpacing: '0.1em',
              textTransform: 'uppercase',
              marginBottom: 16,
            }}
          >
            INTEGRITY VIOLATION LOCKDOWN
          </span>
          <h1
            style={{
              fontSize: '1.8rem',
              fontWeight: 800,
              fontFamily: 'var(--font-display)',
              color: '#ffffff',
              marginBottom: 12,
            }}
          >
            Exam Terminated &amp; Session Shut Down
          </h1>
          <p
            style={{
              color: 'rgba(255, 255, 255, 0.85)',
              fontSize: '0.98rem',
              lineHeight: 1.6,
              marginBottom: 20,
            }}
          >
            Your examination terminal has been immediately disqualified and terminated due to an unauthorized action:
          </p>

          <div
            style={{
              background: 'rgba(0, 0, 0, 0.5)',
              border: '1px solid rgba(239, 68, 68, 0.3)',
              borderRadius: 10,
              padding: '14px 18px',
              color: '#FCA5A5',
              fontWeight: 600,
              fontSize: '0.9rem',
              marginBottom: 24,
              fontFamily: 'monospace',
              textAlign: 'left',
              wordBreak: 'break-word',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <IconAlert size={16} color="#EF4444" />
            <span>Violation: {terminationReason || 'Window minimized, tab switched, or restricted system shortcut triggered.'}</span>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              textAlign: 'left',
              fontSize: '0.8rem',
              color: '#9CA3AF',
              background: 'rgba(255, 255, 255, 0.03)',
              padding: 16,
              borderRadius: 10,
              marginBottom: 28,
            }}
          >
            <div>• Candidate: <strong style={{ color: '#fff' }}>{hallTicket}</strong></div>
            <div>• Exam Code: <strong style={{ color: '#fff' }}>{examCode}</strong></div>
            <div>• Incident Timestamp: <strong style={{ color: '#fff' }}>{new Date().toLocaleString()}</strong></div>
            <div>• Recorded Status: <strong style={{ color: '#EF4444' }}>Terminated - violation</strong></div>
            <div>• Security Reason: <strong style={{ color: '#FCA5A5' }}>{terminationReason}</strong></div>
            <div>• Enforcement: Server invalidated session token, saved answers so far, logged student out, and recorded security audit event.</div>
          </div>

          <button
            onClick={() => {
              navigate('/enter-exam')
            }}
            className="btn"
            style={{
              width: '100%',
              background: '#EF4444',
              color: '#ffffff',
              fontWeight: 700,
              padding: '14px 24px',
              borderRadius: 12,
              border: 'none',
              cursor: 'pointer',
              fontSize: '0.95rem',
            }}
          >
            Return to Exam Portal
          </button>
        </motion.div>
      </div>
    )
  }

  if (!session || !currentQuestion) {
    return (
      <div className="page-center" style={{ minHeight: '100vh', padding: 24 }}>
        <div className="card" style={{ maxWidth: 480, textAlign: 'center', padding: '32px 24px' }}>
          <div style={{ marginBottom: 16, display: 'inline-flex', padding: 14, background: 'rgba(245, 158, 11, 0.15)', borderRadius: 16 }}>
            <IconAlert size={36} color="#F59E0B" />
          </div>
          <h2 style={{ fontFamily: 'var(--font-display)', marginBottom: 8 }}>
            {session && session.questions.length === 0 ? 'Question Paper Not Ready Yet' : 'Initializing Exam Display'}
          </h2>
          <p style={{ color: 'var(--color-text-muted)', marginBottom: 22, fontSize: '0.92rem', lineHeight: 1.55 }}>
            {session && session.questions.length === 0
              ? `Exam "${session.examName}" (${examCode}) is active, but no questions are published for display yet. Ask your exam administrator or click Reload Questions once uploaded.`
              : `Synchronizing examination questions for ${examCode || 'this assessment'}. Please click Reload to fetch the question display.`}
          </p>
          <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setLoading(true)
                init()
              }}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}
            >
              <IconRefresh size={16} />
              <span>Reload Questions</span>
            </button>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => navigate('/enter-exam')}
            >
              Return to Exam Portal
            </button>
          </div>
        </div>
      </div>
    )
  }

  const isCode = currentQuestion.type === 'code'
  const isEssay = currentQuestion.type === 'essay'
  const answered = isQuestionAnswered(currentQuestion)
  const isFlagged = flagged.has(currentQuestion.id)

  // Shared Section Grouping + Details Helpers (consistent across MCQ & Coding sections)
  const sectionGroups = (() => {
    const secMap = new Map<string, { indices: number[]; marks: number; mcq: number; code: number; apt: number; essay: number }>()
    for (const sm of session.sectionSummary || []) {
      const secLabel = String(sm.name || sm.title || '').trim()
      if (secLabel && !secMap.has(secLabel)) {
        secMap.set(secLabel, {
          indices: [],
          marks: Number(sm.total_marks || 0),
          mcq: String(sm.type || '').toLowerCase() === 'mcq' ? Number(sm.total_questions || 0) : 0,
          code: String(sm.type || '').toLowerCase() === 'code' ? Number(sm.total_questions || 0) : 0,
          apt: String(sm.type || '').toLowerCase() === 'aptitude' ? Number(sm.total_questions || 0) : 0,
          essay: String(sm.type || '').toLowerCase() === 'essay' ? Number(sm.total_questions || 0) : 0,
        })
      }
    }
    session.questions.forEach((q, idx) => {
      const secLabel = (q.section || q.module_name || q.topic || 'General').trim() || 'General'
      if (!secMap.has(secLabel)) {
        secMap.set(secLabel, { indices: [], marks: 0, mcq: 0, code: 0, apt: 0, essay: 0 })
      }
      const bucket = secMap.get(secLabel)!
      if (bucket.indices.length === 0 && bucket.marks > 0 && (session.sectionSummary || []).some((sm) => String(sm.name || sm.title || '').trim() === secLabel)) {
        // Keep metadata counts clean without double-counting when populating indices
        bucket.mcq = 0
        bucket.code = 0
        bucket.apt = 0
        bucket.essay = 0
        bucket.marks = 0
      }
      bucket.indices.push(idx)
      bucket.marks += q.type === 'essay' ? 0 : (Number(q.marks) || 1)
      if (q.type === 'code') bucket.code += 1
      else if (q.type === 'essay') bucket.essay += 1
      else if (q.type === 'aptitude') bucket.apt += 1
      else bucket.mcq += 1
    })

    const metaByName = new Map<string, ExamSectionSummaryItem>()
    for (const sm of session.sectionSummary || []) {
      const k = String(sm.name || sm.title || '').trim().toLowerCase()
      if (k) metaByName.set(k, sm)
    }

    return {
      entries: Array.from(secMap.entries()),
      metaByName,
      activeSec: (currentQuestion.section || currentQuestion.module_name || currentQuestion.topic || 'General').trim() || 'General',
      totalCoding: session.questions.filter(q => q.type === 'code').length,
      totalEssay: session.questions.filter(q => q.type === 'essay').length,
      totalMcq: session.questions.filter(q => q.type !== 'code' && q.type !== 'essay').length,
    }
  })()

  const renderSectionTabsBar = () => {
    const { entries, metaByName, activeSec } = sectionGroups
    return (
      <div
        data-testid="exam-section-tabs"
        style={{
          position: 'relative',
          zIndex: 2,
          maxWidth: 1480,
          width: '100%',
          margin: '4px auto 0',
          padding: '6px 14px',
          boxSizing: 'border-box',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          overflowX: 'auto',
          flexShrink: 0,
          background: 'rgba(10, 20, 48, 0.45)',
          backdropFilter: 'blur(16px)',
          WebkitBackdropFilter: 'blur(16px)',
          borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
        }}
      >
        <span style={{ fontSize: '0.66rem', fontWeight: 800, color: '#FFB400', textTransform: 'uppercase', letterSpacing: '0.08em', whiteSpace: 'nowrap', flexShrink: 0 }}>
          Sections ({entries.length}):
        </span>
        {entries.map(([label, bucket]) => {
          const doneInSec = bucket.indices.filter((i) => isQuestionAnswered(session.questions[i])).length
          const isCurrSec = activeSec === label
          const meta = metaByName.get(label.toLowerCase())
          const secTimer = sectionTimers[label]
          const isSecCompleted = secTimer?.status === 'completed'
          const isSecLocked = Boolean(secTimer?.expired || secTimer?.status === 'locked' || isSecCompleted)
          const isSecPending = secTimer?.status === 'pending' && entries.length > 1 && !isCurrSec
          const kindCount = (bucket.code > 0 ? 1 : 0) + (bucket.mcq > 0 ? 1 : 0) + (bucket.apt > 0 ? 1 : 0) + (bucket.essay > 0 ? 1 : 0)
          const secBadge = kindCount > 1 ? 'MIX' : bucket.code > 0 ? 'CODE' : bucket.essay > 0 ? 'WRITING' : bucket.apt > 0 ? 'APT' : 'MCQ'
          const badgeColor = secBadge === 'CODE' ? '#38BDF8' : secBadge === 'WRITING' ? '#EC4899' : secBadge === 'MIX' ? '#FBBF24' : secBadge === 'APT' ? '#A78BFA' : '#34D399'
          return (
            <button
              key={label}
              type="button"
              disabled={isSecLocked || isSecPending}
              onClick={() => navigateToQuestion(bucket.indices[0])}
              title={
                isSecCompleted
                  ? `Completed & Locked: ${label}`
                  : isSecLocked
                    ? `Locked: ${label} time is over`
                    : isSecPending
                      ? `Upcoming section: complete active section first`
                      : (meta?.instructions || `Active: ${label} (${bucket.essay > 0 && bucket.marks === 0 ? 'NA' : `${bucket.marks} marks`})`)
              }
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 7,
                padding: '5px 11px',
                borderRadius: 8,
                background: isSecCompleted
                  ? 'rgba(16, 185, 129, 0.12)'
                  : isSecLocked
                    ? 'rgba(239, 68, 68, 0.12)'
                    : isCurrSec
                      ? 'rgba(234, 168, 18, 0.16)'
                      : 'rgba(15, 23, 42, 0.78)',
                border: isSecCompleted
                  ? '1px solid rgba(16, 185, 129, 0.4)'
                  : isSecLocked
                    ? '1px solid rgba(239, 68, 68, 0.35)'
                    : isCurrSec
                      ? '1.5px solid #EAA812'
                      : '1px solid rgba(255, 255, 255, 0.12)',
                color: isSecCompleted ? '#6EE7B7' : isSecLocked ? '#94A3B8' : isCurrSec ? '#FDE047' : '#94A3B8',
                opacity: isSecLocked || isSecPending ? 0.7 : 1,
                fontSize: '0.73rem',
                fontWeight: 700,
                cursor: isSecLocked || isSecPending ? 'not-allowed' : 'pointer',
                whiteSpace: 'nowrap',
                flexShrink: 0,
                transition: 'all 0.15s ease',
              }}
            >
              <span>
                {isSecCompleted ? `✓ ${label}` : isSecLocked ? `🔒 ${label}` : isSecPending ? `⏳ ${label}` : `▶ ${label}`}
              </span>
              <span style={{ fontSize: '0.6rem', fontWeight: 800, color: badgeColor, border: `1px solid ${badgeColor}55`, padding: '0 4px', borderRadius: 4 }}>
                {secBadge}
              </span>
              <span style={{ fontFamily: 'monospace', fontSize: '0.68rem', color: isSecCompleted ? '#34D399' : isSecLocked ? '#F87171' : doneInSec === bucket.indices.length ? '#34D399' : '#CBD5E1' }}>
                {doneInSec}/{bucket.indices.length} • {isSecCompleted ? 'COMPLETED' : isSecLocked ? 'LOCKED' : isSecPending ? 'NEXT' : secTimer ? formatTime(secTimer.remaining) : (bucket.essay > 0 && bucket.marks === 0 ? 'NA' : `${bucket.marks}m`)}
              </span>
            </button>
          )
        })}
      </div>
    )
  }

  const renderExamDetailsCard = (compact = false) => {
    const { totalMcq, totalCoding, totalEssay } = sectionGroups
    const mixParts = [
      totalMcq > 0 ? `${totalMcq} MCQ` : '',
      totalCoding > 0 ? `${totalCoding} Code` : '',
      totalEssay > 0 ? `${totalEssay} Essay` : '',
    ].filter(Boolean)
    return (
      <div className="glow-card" style={{ padding: compact ? '9px 11px' : '10px 12px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5, gap: 6 }}>
          <span style={{ fontSize: '0.68rem', fontWeight: 800, color: '#FBBF24', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
            Exam Details
          </span>
          <span style={{ fontFamily: 'monospace', fontSize: '0.68rem', fontWeight: 800, color: '#38BDF8', background: 'rgba(56, 189, 248, 0.12)', border: '1px solid rgba(56, 189, 248, 0.3)', padding: '1px 6px', borderRadius: 4 }}>
            {session.examCode}
          </span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 8px', fontSize: '0.7rem', color: '#CBD5E1' }}>
          <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <span style={{ color: '#64748B' }}>Branch:</span>{' '}
            <strong style={{ color: '#F8FAFC' }}>{session.branch || 'All'}</strong>
          </div>
          <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <span style={{ color: '#64748B' }}>Section:</span>{' '}
            <strong style={{ color: '#F8FAFC' }}>
              {session.targetSections && session.targetSections.length > 0 ? session.targetSections.join(', ') : 'All'}
            </strong>
          </div>
          <div>
            <span style={{ color: '#64748B' }}>Marks:</span>{' '}
            <strong style={{ color: '#34D399' }}>{session.totalMarks} Total</strong>
          </div>
          <div>
            <span style={{ color: '#64748B' }}>Mix:</span>{' '}
            <strong style={{ color: '#E2E8F0' }}>
              {mixParts.join(' + ') || '0 Qs'}
            </strong>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="exam-viewport-shell" style={{ cursor: 'default' }}>

      {/* ── Anti-Screenshot & Print Shield ── */}
      <style>{`
        @media print {
          body, html, * {
            display: none !important;
            visibility: hidden !important;
          }
        }
      `}</style>

      {/* ── Repeated Faint Diagonal Watermark Behind All Exam Content (MCQ & Coding) ── */}
      <AntiLeakWatermark
        candidateName={session.candidateName}
        examCode={session.examCode || examCode}
        hallTicket={hallTicket || session.candidateId}
        opacity={session.watermarkOpacity}
        showExamCode={session.watermarkShowExamCode !== false}
      />

      {/* ─── EXAM HEADER (SINGLE COMPACT LINE: TITLE + TIMER + STATUS + SUBMIT) ─── */}
      <div
        className="exam-header"
        style={{
          zIndex: 100,
          background: 'rgba(7, 16, 36, 0.78)',
          backdropFilter: 'blur(20px) saturate(140%)',
          borderBottom: '1px solid rgba(56, 189, 248, 0.24)',
          boxShadow: '0 8px 32px rgba(0, 0, 0, 0.42)',
          padding: '6px 14px',
          minHeight: 74,
          gap: 12,
          flexWrap: 'nowrap',
          overflowX: 'auto',
        }}
      >
        {/* Left: Compact Brand + Exam Info (protected external link with confirmation) */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 'fit-content', flex: '0 0 auto', overflow: 'visible' }}>
          <button
            type="button"
            onClick={() => {
              const ok = window.confirm(
                'Your LogicWhile LiRE exam is currently in progress. Switching away from this window may trigger a proctoring violation. Open https://logicwhile.com in a new tab anyway?'
              );
              if (ok) {
                window.open('https://logicwhile.com', '_blank', 'noopener,noreferrer');
              }
            }}
            aria-label="LogicWhile (exam protected)"
            title="LogicWhile — confirmation required during live exam"
            style={{
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              background: 'none',
              border: 'none',
              padding: '2px 6px 2px 2px',
              overflow: 'visible',
              cursor: 'pointer',
              filter: 'drop-shadow(0 0 6px rgba(255, 180, 0, 0.35))',
            }}
          >
            <BrandLogo size="xs" showTagline={false} />
          </button>
          <div style={{ height: 22, width: 1, background: 'rgba(255, 255, 255, 0.16)', flexShrink: 0 }} />
          <div style={{ minWidth: 0, flexShrink: 1 }}>
            <div
              className="exam-title"
              title={session.examName}
              style={{
                fontSize: '0.86rem',
                lineHeight: 1.18,
                maxWidth: 165,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {session.examName}
            </div>
            <div style={{ fontSize: '0.68rem', color: 'var(--color-text-faint)', marginTop: 1, display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
              <span>{hallTicket} • {answeredCount}/{session.questions.length} Ans</span>
            </div>
          </div>
        </div>

        {/* Center: Timer + Clean Bordered Live Camera + Compact Status Box */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'nowrap' }}>
          <motion.div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '4px 11px',
              background: 'rgba(8, 16, 34, 0.78)',
              backdropFilter: 'blur(12px)',
              border: `1.8px solid ${timerColor}`,
              borderRadius: 10,
              boxShadow: `0 2px 12px ${timerColor}30`,
            }}
            animate={timerStatus === 'critical' ? {
              boxShadow: [`0 0 12px ${timerColor}30`, `0 0 24px ${timerColor}60`, `0 0 12px ${timerColor}30`],
            } : {}}
            transition={{ repeat: Infinity, duration: 1 }}
          >
            <ExamTimerProgress
              timeLeft={timeLeft}
              totalTime={session?.duration || 3600}
            />
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 5 }}>
              <div
                id="quiz-timer-display"
                style={{
                  fontFamily: 'var(--font-mono, monospace)',
                  fontVariantNumeric: 'tabular-nums',
                  fontSize: '1.46rem',
                  fontWeight: 900,
                  color: timerStatus === 'ok' ? '#6EE7B7' : timerStatus === 'warning' ? '#FDE047' : '#FCA5A5',
                  letterSpacing: '0.04em',
                  lineHeight: 1,
                }}
              >
                {formatTime(timeLeft)}
              </div>
              <span style={{ fontSize: '0.64rem', color: '#E2E8F0', textTransform: 'uppercase', letterSpacing: '0.07em', fontWeight: 800 }}>
                LEFT
              </span>
            </div>
          </motion.div>

          {/* Clean full-frame camera preview when proctoring is enabled; Camera-Off pill otherwise */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
            {session?.proctoringEnabled !== false ? (
              <>
                <Suspense fallback={<div style={{ width: 168, height: 78, borderRadius: 10, background: 'rgba(15, 23, 42, 0.85)', border: '2px solid rgba(56, 189, 248, 0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.66rem', color: '#94A3B8' }}>Cam loading…</div>}>
                  <ExamFaceMonitor onStatusChange={handleFaceStatus} shape="card" width={168} height={78} active={!isTerminated && !submitting && !hasExitedExam} retryKey={camRetryKey} />
                </Suspense>
                <span
                  style={{
                    fontSize: '0.6rem',
                    fontWeight: 800,
                    letterSpacing: '0.03em',
                    color:
                      faceStatus === 'ok'
                        ? '#34D399'
                        : faceStatus === 'camera_disabled' || faceStatus === 'camera_covered' || faceStatus === 'multiple'
                        ? '#FCA5A5'
                        : '#FDE047',
                  }}
                >
                  {faceStatus === 'ok'
                    ? 'CAMERA OK · 1 FACE'
                    : faceStatus === 'face_cover'
                    ? 'MASK / COVER (REVIEW)'
                    : faceStatus === 'no_face'
                    ? 'NO FACE'
                    : faceStatus === 'looking_away'
                    ? 'LOOKING AWAY'
                    : faceStatus === 'camera_movement'
                    ? 'CAMERA MOVEMENT'
                    : faceStatus === 'multiple'
                    ? 'MULTIPLE FACES'
                    : faceStatus === 'camera_covered'
                    ? 'CAMERA COVERED'
                    : faceStatus === 'camera_disabled'
                    ? 'CAMERA OFF'
                    : faceStatus === 'detector_error'
                    ? 'DETECTOR ERROR'
                    : 'CAMERA STARTING'}
                </span>
              </>
            ) : (
              <div
                data-testid="camera-off-mode-pill"
                style={{
                  padding: '6px 10px',
                  borderRadius: 8,
                  background: 'rgba(148, 163, 184, 0.12)',
                  border: '1px solid rgba(148, 163, 184, 0.3)',
                  color: '#CBD5E1',
                  fontSize: '0.68rem',
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                }}
              >
                CAMERA OFF (PER EXAM)
              </div>
            )}
          </div>

          {/* Unified Compact Status Box: Strikes + Auto-Save + Active Section Timer */}
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: '6px 12px',
              borderRadius: 10,
              background: violationCount > 0
                ? 'rgba(127, 29, 29, 0.55)'
                : cameraWarningCount > 0
                ? 'rgba(120, 53, 15, 0.55)'
                : 'rgba(15, 23, 42, 0.78)',
              backdropFilter: 'blur(12px)',
              border: violationCount > 0
                ? '1.5px solid rgba(248, 113, 113, 0.7)'
                : cameraWarningCount > 0
                ? '1.5px solid rgba(251, 191, 36, 0.7)'
                : '1.5px solid rgba(56, 189, 248, 0.35)',
              boxShadow: violationCount > 0
                ? '0 0 14px rgba(239, 68, 68, 0.28)'
                : cameraWarningCount > 0
                ? '0 0 14px rgba(245, 158, 11, 0.25)'
                : 'none',
              whiteSpace: 'nowrap',
            }}
          >
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: '0.69rem',
                fontWeight: 800,
                color: violationCount > 0 ? '#FCA5A5' : '#7DD3FC',
                fontFamily: 'monospace',
              }}
              title="Digit 1: Camera screen-focus warnings; Digit 2: Proctoring violations (multi-face, no-face >3s, screen exit, camera covered/off)"
            >
              {violationCount > 0 ? <IconAlert size={11} color="#F87171" /> : <IconShield size={11} color="#38BDF8" />}
              <span data-testid="camera-warning-digit" style={{ color: cameraWarningCount > 0 ? '#FDE047' : '#94A3B8' }}>
                Warn: {cameraWarningCount}/{session?.proctoringConfig?.look_away_warnings_per_violation || 3}
              </span>
              <span style={{ color: 'rgba(148, 163, 184, 0.4)' }}>&bull;</span>
              <span data-testid="camera-violation-digit">
                Violations: {violationCount}/{session?.violationThreshold || 3}
              </span>
            </span>

            <span style={{ color: 'rgba(148, 163, 184, 0.35)', fontSize: '0.7rem' }}>|</span>

            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                color: '#34D399',
                fontSize: '0.68rem',
                fontWeight: 700,
              }}
              title="Real-time answer auto-save active"
            >
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#10B981', boxShadow: '0 0 6px #10B981' }} />
              <span>{lastAutoSavedAt ? `Saved ${lastAutoSavedAt}` : 'Auto-Save'}</span>
            </span>

            {sectionTimers[sectionGroups.activeSec] && (() => {
              const secT = sectionTimers[sectionGroups.activeSec]
              // Priority 1 #3: Section timers only (per-question timer pill disabled)
              return (
                <>
                  <span style={{ color: 'rgba(148, 163, 184, 0.35)', fontSize: '0.7rem' }}>|</span>
                  <span
                    data-testid="active-section-timer"
                    style={{
                      color: secT.remaining <= 60 ? '#FCA5A5' : '#FDE047',
                      fontSize: '0.74rem',
                      fontWeight: 800,
                      fontFamily: 'monospace',
                      padding: '1px 6px',
                      borderRadius: 5,
                      background: secT.remaining <= 60 ? 'rgba(239, 68, 68, 0.16)' : 'rgba(250, 204, 21, 0.12)',
                      border: secT.remaining <= 60 ? '1px solid rgba(239, 68, 68, 0.38)' : '1px solid rgba(250, 204, 21, 0.3)',
                    }}
                    title={`Section timer for ${sectionGroups.activeSec} — auto-advances at 00:00`}
                  >
                    Sec {formatTime(secT.remaining)}
                  </span>
                </>
              )
            })()}
          </div>

          {session?.proctoringEnabled !== false ? (
            <div
              data-testid="live-camera-badge"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '4px 9px',
                borderRadius: 999,
                fontSize: '0.68rem',
                fontWeight: 800,
                letterSpacing: '0.06em',
                background: 'rgba(239, 68, 68, 0.16)',
                border: '1px solid rgba(239, 68, 68, 0.45)',
                color: '#FCA5A5',
                whiteSpace: 'nowrap',
              }}
              title="Live camera proctoring is active (not continuously recorded)"
            >
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#EF4444', boxShadow: '0 0 6px #EF4444' }} />
              <span>LIVE</span>
            </div>
          ) : null}
          {session?.proctoringMode !== 'webcam' && (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 9px',
                borderRadius: 8,
                fontSize: '0.7rem',
                fontWeight: 700,
                background: screenShareActive ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                border: `1px solid ${screenShareActive ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)'}`,
                color: screenShareActive ? '#10B981' : '#EF4444',
                whiteSpace: 'nowrap',
              }}
            >
              <span>{screenShareActive ? 'Screen Live' : 'Screen Off'}</span>
            </div>
          )}
          {isOffline ? (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 9px',
                borderRadius: 8,
                fontSize: '0.7rem',
                fontWeight: 700,
                background: 'rgba(234, 88, 12, 0.15)',
                border: '1px solid rgba(234, 88, 12, 0.4)',
                color: '#FB923C',
                whiteSpace: 'nowrap',
              }}
            >
              <span>Offline (Buffered)</span>
            </div>
          ) : pendingSyncCount > 0 ? (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 9px',
                borderRadius: 8,
                fontSize: '0.7rem',
                fontWeight: 700,
                background: 'rgba(168, 85, 247, 0.15)',
                border: '1px solid rgba(168, 85, 247, 0.4)',
                color: '#C084FC',
                whiteSpace: 'nowrap',
              }}
            >
              <IconRefresh size={12} color="#C084FC" />
              <span>Syncing ({pendingSyncCount})</span>
            </div>
          ) : null}
        </div>

        {/* Right: Theme + Proctor Desk + Sound + Wider Submit Exam */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'nowrap', flexShrink: 0 }}>
          <ThemeToggle compact />

          {batteryLevel !== null && batteryLevel <= 25 && (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '4px 8px',
                borderRadius: 8,
                background: 'rgba(239, 68, 68, 0.15)',
                border: '1px solid rgba(239, 68, 68, 0.4)',
                color: '#F87171',
                fontSize: '0.7rem',
                fontWeight: 700,
              }}
              title={`Low Battery Warning: ${batteryLevel}%`}
            >
              <span>LOW BAT {batteryLevel}%</span>
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              setShowProctorDesk(true)
              setUnreadCommsCount(0)
            }}
            style={{
              background: unreadCommsCount > 0 ? 'rgba(56, 189, 248, 0.2)' : 'rgba(255, 255, 255, 0.06)',
              border: unreadCommsCount > 0 ? '1px solid #38BDF8' : '1px solid rgba(255, 255, 255, 0.15)',
              color: unreadCommsCount > 0 ? '#38BDF8' : 'var(--color-text-muted)',
              borderRadius: 7,
              padding: '4px 8px',
              fontSize: '0.7rem',
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              whiteSpace: 'nowrap',
            }}
            title="Open Proctor Communication Desk"
          >
            <IconChat size={12} color={unreadCommsCount > 0 ? '#38BDF8' : 'var(--color-text-muted)'} />
            <span>Proctor</span>
            {unreadCommsCount > 0 && (
              <span
                style={{
                  background: '#EF4444',
                  color: '#FFF',
                  borderRadius: 10,
                  fontSize: '0.62rem',
                  fontWeight: 800,
                  padding: '1px 5px',
                }}
              >
                {unreadCommsCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !soundEnabled
              setSoundEnabled(next)
              soundFx.setEnabled(next)
            }}
            style={{
              background: 'rgba(255, 255, 255, 0.06)',
              border: '1px solid rgba(255, 255, 255, 0.15)',
              color: soundEnabled ? '#34D399' : 'var(--color-text-faint)',
              borderRadius: 7,
              padding: '4px 8px',
              fontSize: '0.7rem',
              fontWeight: 700,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
            title={soundEnabled ? 'Mute Proctor Chimes' : 'Unmute Proctor Chimes'}
          >
            {soundEnabled ? 'Sound On' : 'Muted'}
          </button>

          {(() => {
            const activeSecTimer = sectionTimers[sectionGroups.activeSec]
            const anySectionPending = Object.values(sectionTimers).some((st) => st && !st.expired && st.remaining > 0)
            const lockedEarly = Boolean((activeSecTimer && activeSecTimer.remaining > 0) || anySectionPending)
            return (
              <button
                id="open-submit-modal-btn"
                className="btn btn-primary btn-sm"
                disabled={lockedEarly}
                onClick={() => { if (!lockedEarly) setShowSubmitModal(true) }}
                title={lockedEarly ? 'Submission unlocks after the current section timer reaches 00:00' : 'Submit Exam'}
                style={{
                  fontWeight: 800,
                  padding: '7px 22px',
                  minWidth: 126,
                  fontSize: '0.82rem',
                  whiteSpace: 'nowrap',
                  opacity: lockedEarly ? 0.5 : 1,
                  cursor: lockedEarly ? 'not-allowed' : 'pointer',
                  boxShadow: lockedEarly ? 'none' : '0 4px 16px rgba(255, 122, 0, 0.35)',
                }}
              >
                {lockedEarly && activeSecTimer ? `Locked (${formatTime(activeSecTimer.remaining)})` : 'Submit Exam'}
              </button>
            )
          })()}
        </div>
      </div>

      {/* ─── VIOLATION / WARNING BANNER ─── */}
      <AnimatePresence>
        {showViolationModal && (() => {
          const isWarnBanner = /WARNING/i.test(violationMsg) && !/^VIOLATION\s*#/i.test(violationMsg)
          return (
            <motion.div
              initial={{ opacity: 0, y: -24 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -24 }}
              style={{
                position: 'fixed', top: 80, left: '50%', transform: 'translateX(-50%)',
                zIndex: 200,
                background: isWarnBanner ? 'rgba(217,119,6,0.96)' : 'rgba(239,68,68,0.96)',
                backdropFilter: 'blur(8px)',
                border: isWarnBanner ? '1px solid rgba(251,191,36,0.7)' : '1px solid rgba(239,68,68,0.5)',
                borderRadius: 'var(--radius-md)',
                padding: '10px 20px', display: 'flex', alignItems: 'center', gap: 10,
                boxShadow: isWarnBanner ? '0 0 28px rgba(245,158,11,0.35)' : '0 0 32px rgba(239,68,68,0.35)',
                maxWidth: 520, fontSize: '0.9rem', fontWeight: 700, color: '#fff',
              }}
            >
              <IconAlert size={16} color="#fff" />
              <span>{isWarnBanner || /^VIOLATION\s*#/i.test(violationMsg) ? violationMsg : `VIOLATION #${violationCount}: ${violationMsg}`}</span>
            </motion.div>
          )
        })()}
      </AnimatePresence>

      {/* ─── FACE DETECTOR LOAD FAILURE SHIELD (FAIL-CLOSED: NEVER REPORT OK) ─── */}
      {faceStatus === 'detector_error' && !isTerminated && !submitting && (
        <div
          data-testid="detector-error-shield"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 99999,
            background: 'rgba(10, 14, 28, 0.96)',
            backdropFilter: 'blur(12px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
          }}
        >
          <div
            style={{
              maxWidth: 480,
              width: '100%',
              borderRadius: 16,
              border: '2px solid rgba(239, 68, 68, 0.6)',
              background: '#0F172A',
              padding: 28,
              textAlign: 'center',
              boxShadow: '0 24px 64px rgba(0,0,0,0.55)',
            }}
          >
            <div style={{ fontSize: '0.72rem', fontWeight: 800, letterSpacing: '0.08em', color: '#FCA5A5', textTransform: 'uppercase', marginBottom: 8 }}>
              Proctoring Required
            </div>
            <h2 style={{ fontSize: '1.35rem', fontWeight: 800, color: '#FFFFFF', marginBottom: 10 }}>
              Face Detection Could Not Load
            </h2>
            <p style={{ fontSize: '0.9rem', color: '#CBD5E1', lineHeight: 1.55, marginBottom: 20 }}>
              The exam cannot start or continue until face detection initializes successfully. Disable ad/script blockers if active, ensure WebAssembly is enabled in Chrome/Edge, and reload the page.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                background: '#EF4444',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: 10,
                padding: '11px 22px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Reload &amp; Retry
            </button>
          </div>
        </div>
      )}

      {/* ─── CAMERA BLOCKING SHIELD (COVERED, OFF, BLOCKED, OR PERMISSION REMOVED) ─── */}
      {isCameraBlocked && !isTerminated && !submitting && (
        <div
          id="camera-block-overlay"
          data-testid="camera-block-overlay"
          style={{
            position: 'fixed',
            top: 86,
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 9200,
            background: 'rgba(6, 9, 20, 0.96)',
            backdropFilter: 'blur(14px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
          }}
        >
          <div
            style={{
              maxWidth: 480,
              width: '100%',
              background: '#0F172A',
              border: '2px solid rgba(239, 68, 68, 0.75)',
              borderRadius: 16,
              padding: '28px 24px',
              textAlign: 'center',
              color: '#F8FAFC',
              boxShadow: '0 24px 64px rgba(0,0,0,0.75)',
            }}
          >
            <div style={{ display: 'inline-flex', padding: 14, borderRadius: '50%', background: 'rgba(239, 68, 68, 0.16)', marginBottom: 14 }}>
              <IconAlert size={36} color="#EF4444" />
            </div>
            <h2 style={{ margin: '0 0 10px', fontSize: '1.25rem', fontWeight: 800, color: '#FCA5A5' }}>
              {faceStatus === 'camera_covered'
                ? 'Camera Lens Covered — Questions Hidden'
                : 'Camera Off / Permission Removed — Questions Hidden'}
            </h2>
            <p style={{ margin: '0 0 16px', fontSize: '0.88rem', lineHeight: 1.55, color: '#CBD5E1' }}>
              {faceStatus === 'camera_covered'
                ? 'Your webcam feed appears blocked or too dark. Uncover the lens so live video resumes. Answering and submission are blocked until live video returns.'
                : 'Your camera is turned off, disconnected, or browser permission was removed. Your exam timer continues running while answering and submission are blocked. Enable live webcam video to resume.'}
            </p>
            <div style={{ fontSize: '0.78rem', color: '#FDE68A', fontWeight: 700, padding: '8px 12px', borderRadius: 8, background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.35)', marginBottom: 14 }}>
              Timer Continues Running: {formatTime(timeLeft)} left • Warn: {cameraWarningCount}/3 • Violations: {violationCount}/{session?.violationThreshold || 3}
            </div>
            <button
              type="button"
              onClick={async () => {
                try {
                  if (navigator?.mediaDevices?.getUserMedia) {
                    const testS = await navigator.mediaDevices.getUserMedia({ video: true, audio: false })
                    testS.getTracks().forEach((t) => t.stop())
                    setCameraPermissionRevoked(false)
                    setCamRetryKey((k) => k + 1)
                    setFaceStatus('loading')
                  }
                } catch {
                  setCameraPermissionRevoked(true)
                }
              }}
              style={{
                padding: '9px 18px',
                borderRadius: 10,
                border: 'none',
                background: 'linear-gradient(135deg, #FF7A00 0%, #EA580C 100%)',
                color: '#fff',
                fontWeight: 800,
                fontSize: '0.82rem',
                cursor: 'pointer',
              }}
            >
              Re-Check Camera &amp; Resume Exam
            </button>
          </div>
        </div>
      )}

      {/* ─── PROCTORING ALERT (AUTO-DISMISSES AFTER 3 SECONDS, NON-BLOCKING) ─── */}
      <AnimatePresence>
        {(session?.proctoringEnabled !== false && showProctoringAlert) && !isTerminated && !submitting && !hasExitedExam && (
          <motion.div
            initial={{ opacity: 0, x: 24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 24 }}
            style={{
              position: 'fixed', bottom: 20, right: 24, zIndex: 200, pointerEvents: 'none',
              background:
                faceStatus === 'multiple' ||
                faceStatus === 'camera_movement' ||
                faceStatus === 'camera_covered' ||
                faceStatus === 'camera_disabled'
                  ? 'rgba(239,68,68,0.95)'
                  : 'rgba(245,158,11,0.95)',
              borderRadius: 'var(--radius-md)', padding: '12px 18px',
              fontSize: '0.86rem', fontWeight: 700, color: '#fff',
              boxShadow: '0 6px 24px rgba(239,68,68,0.34)',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              maxWidth: 440,
            }}
          >
            <IconAlert size={18} color="#fff" />
            <span>
              {faceStatus === 'camera_covered'
                ? 'WARNING: Camera lens appears covered! Uncover your webcam immediately or exam will auto-suspend.'
                : faceStatus === 'camera_disabled'
                  ? 'WARNING: Camera disconnected or turned off! Restore camera immediately or exam will auto-suspend.'
                  : faceStatus === 'multiple'
                    ? `MULTIPLE FACES DETECTED: Counts as 1 violation (${violationCount}/${session?.violationThreshold || 3})`
                    : faceStatus === 'camera_movement'
                      ? `WARNING: Excessive camera/head movement detected! Keep camera steady (Violations: ${violationCount}/${session?.violationThreshold || 3})`
                      : faceStatus === 'no_face'
                        ? `Face not visible — 3s continuous triggers 1 warning (Warn: ${cameraWarningCount}/${session?.proctoringConfig?.look_away_warnings_per_violation || 3}, Violations: ${violationCount}/${session?.violationThreshold || 3})`
                        : `Look-away warning — ${session?.proctoringConfig?.look_away_warnings_per_violation || 3} warnings = 1 violation (Warn: ${cameraWarningCount}/${session?.proctoringConfig?.look_away_warnings_per_violation || 3})`}
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ─── OFFLINE RESILIENCE BANNER ─── */}
      <AnimatePresence>
        {isOffline && (
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            style={{
              position: 'fixed', top: 76, left: '50%', transform: 'translateX(-50%)',
              zIndex: 350, maxWidth: 540, width: '92%',
              background: 'rgba(234, 88, 12, 0.98)', backdropFilter: 'blur(12px)',
              border: '1px solid rgba(254, 215, 170, 0.6)', borderRadius: 'var(--radius-md)',
              padding: '12px 20px', display: 'flex', alignItems: 'center', gap: 12,
              boxShadow: '0 8px 32px rgba(234, 88, 12, 0.4)',
              color: '#fff', fontSize: '0.88rem', fontWeight: 600,
            }}
          >
            <IconAlert size={24} color="#fff" />
            <div>
              <div style={{ fontWeight: 800 }}>Network Disconnected</div>
              <div style={{ fontSize: '0.78rem', opacity: 0.95 }}>
                Your answers are safely buffered locally. Do not close or refresh this tab.
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ─── RECONNECTED BANNER ─── */}
      <AnimatePresence>
        {showReconnectedAlert && (
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            style={{
              position: 'fixed', top: 76, left: '50%', transform: 'translateX(-50%)',
              zIndex: 350,
              background: 'rgba(16, 185, 129, 0.96)', backdropFilter: 'blur(12px)',
              border: '1px solid rgba(167, 243, 208, 0.6)', borderRadius: 'var(--radius-md)',
              padding: '10px 20px', display: 'flex', alignItems: 'center', gap: 8,
              boxShadow: '0 8px 32px rgba(16, 185, 129, 0.35)',
              color: '#fff', fontSize: '0.86rem', fontWeight: 700,
            }}
          >
            <IconCheck size={18} color="#fff" />
            <span>Reconnected. All local answers synchronized with server.</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ─── LIVE INVIGILATOR WARNING OVERLAY ─── */}
      <AnimatePresence>
        {showAdminWarning && (
          <motion.div
            initial={{ opacity: 0, scale: 0.9, y: -20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.9, y: -20 }}
            style={{
              position: 'fixed', top: 80, left: '50%', transform: 'translateX(-50%)',
              zIndex: 300, maxWidth: 540, width: '90%',
              background: 'rgba(239,68,68,0.98)', backdropFilter: 'blur(16px)',
              border: '2px solid #fff', borderRadius: 'var(--radius-lg)',
              padding: '16px 24px', boxShadow: '0 0 40px rgba(239,68,68,0.7)',
              color: '#fff', textAlign: 'center',
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: '1.2rem', fontWeight: 800, marginBottom: 4 }}>
              <IconShield size={22} color="#fff" /> OFFICIAL PROCTOR NOTICE
            </div>
            <div style={{ fontSize: '1rem', fontWeight: 800, letterSpacing: '-0.01em', marginBottom: 8 }}>
              {adminWarningMsg}
            </div>
            <div style={{ fontSize: '0.78rem', opacity: 0.9, marginBottom: 12 }}>
              Your session is being monitored in real time. Continued infractions will result in immediate disqualification.
            </div>
            <button
              className="btn btn-sm"
              style={{ background: '#fff', color: '#EF4444', fontWeight: 800 }}
              onClick={() => setShowAdminWarning(false)}
            >
              I Understand &amp; Acknowledge
            </button>
          </motion.div>
        )}
      </AnimatePresence>


      {/* ─── MAIN CONTENT (HIDDEN WHENEVER FULLSCREEN IS INACTIVE OR CAMERA IS BLOCKED) ─── */}
      {isFullscreen && !isCameraBlocked ? (
        <>
          {renderSectionTabsBar()}
          <AnimatePresence>
            {sectionTransitionBanner && (
              <motion.div
                data-testid="section-transition-banner"
                initial={{ opacity: 0, y: -12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                style={{
                  position: 'relative',
                  zIndex: 30,
                  maxWidth: 1480,
                  width: 'calc(100% - 36px)',
                  margin: '6px auto 4px',
                  padding: '12px 18px',
                  borderRadius: 12,
                  background: sectionTransitionBanner.phase === 'completed'
                    ? 'linear-gradient(90deg, rgba(217, 119, 6, 0.94), rgba(234, 88, 12, 0.94))'
                    : 'linear-gradient(90deg, rgba(15, 23, 42, 0.96), rgba(30, 58, 138, 0.95))',
                  border: sectionTransitionBanner.phase === 'completed'
                    ? '1.5px solid rgba(253, 224, 71, 0.7)'
                    : '1.5px solid rgba(56, 189, 248, 0.65)',
                  boxShadow: '0 8px 28px rgba(0, 0, 0, 0.35)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 10,
                  color: '#FFFFFF',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <IconShield size={18} color="#FDE047" />
                  <div>
                    <div style={{ fontSize: '0.72rem', fontWeight: 800, letterSpacing: '0.07em', textTransform: 'uppercase', color: '#FDE047' }}>
                      {sectionTransitionBanner.phase === 'completed'
                        ? `Section Completed & Saved — ${sectionTransitionBanner.completedSection}`
                        : sectionTransitionBanner.completedSection
                        ? `Section "${sectionTransitionBanner.completedSection}" Finished • Starting Next Section`
                        : 'Now Starting Exam Section'}
                    </div>
                    <div style={{ fontSize: '0.95rem', fontWeight: 800 }}>
                      {sectionTransitionBanner.phase === 'completed'
                        ? 'Saving answers and loading next section details (3s preview)...'
                        : `${sectionTransitionBanner.nextSection} · ${sectionTransitionBanner.questionCount} Questions · ${sectionTransitionBanner.marks} Marks · ${sectionTransitionBanner.durationMinutes} Min`}
                    </div>
                  </div>
                </div>
                <span
                  style={{
                    fontSize: '0.74rem',
                    fontWeight: 800,
                    padding: '4px 10px',
                    borderRadius: 999,
                    background: 'rgba(255, 255, 255, 0.16)',
                    border: '1px solid rgba(255, 255, 255, 0.3)',
                  }}
                >
                  3s Section Preview
                </span>
              </motion.div>
            )}
          </AnimatePresence>
          {sectionLockNotice && (
            <div
              style={{
                position: 'relative',
                zIndex: 5,
                maxWidth: 1480,
                width: 'calc(100% - 36px)',
                margin: '4px auto 0',
                padding: '7px 14px',
                borderRadius: 8,
                background: 'rgba(239, 68, 68, 0.16)',
                border: '1px solid rgba(239, 68, 68, 0.45)',
                color: '#FCA5A5',
                fontSize: '0.78rem',
                fontWeight: 700,
              }}
            >
              {sectionLockNotice}
            </div>
          )}
          <div className={`exam-main-grid ${isCode ? 'exam-main-grid--code' : ''}`}>

            {/* ── Left Column: Question & Answer Viewport (Occupies maximum space) ── */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minHeight: 0, minWidth: 0, maxWidth: '100%', height: '100%', overflowY: 'auto', paddingRight: 4, paddingBottom: 10 }}>
              <ExamQuestionCard
                key={currentQuestion.id}
                question={currentQuestion}
                questionIndex={currentQ}
                selectedOption={(() => {
                  const saved = answers[currentQuestion.id]
                  if (saved === undefined || saved === null) return null
                  if (typeof saved === 'number') return saved
                  if (currentQuestion.option_ids) {
                    const idx = currentQuestion.option_ids.indexOf(String(saved))
                    if (idx >= 0) return idx
                  }
                  if (currentQuestion.options) {
                    const idx = currentQuestion.options.indexOf(String(saved))
                    if (idx >= 0) return idx
                  }
                  return null
                })()}
                onOptionSelect={handleAnswer}
                onClearSelection={handleClearAnswer}
                essayValue={isEssay ? (codeAnswers[currentQuestion.id] || '') : undefined}
                onEssayChange={isEssay ? handleCodeAnswer : undefined}
                sector={(() => {
                  const secTitle = (currentQuestion.section || currentQuestion.module_name || currentQuestion.topic || '').trim()
                  if (secTitle && secTitle !== 'General') {
                    return {
                      name: secTitle,
                      color: currentQuestion.type === 'code' ? '#38BDF8' : currentQuestion.type === 'essay' ? '#EC4899' : currentQuestion.type === 'aptitude' ? '#A78BFA' : '#10B981',
                    }
                  }
                  return getSectorForQuestion(currentQuestion, currentQ)
                })()}
                fontSizeScale={fontSizeScale}
              />

              {/* When in MCQ mode, compact navigation sits immediately below options */}
              {!isCode && (
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  marginTop: 2,
                  padding: '10px 14px',
                  background: 'rgba(15, 23, 42, 0.85)',
                  border: '1px solid rgba(234, 168, 18, 0.25)',
                  borderRadius: 12,
                  backdropFilter: 'blur(16px)',
                  boxShadow: '0 6px 18px rgba(0, 0, 0, 0.3)',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {(() => {
                      const curSecNorm = getSectionLabelForQuestion(currentQuestion).trim().toLowerCase()
                      let prevIdx = -1
                      for (let idx = currentQ - 1; idx >= 0; idx--) {
                        const sec = getSectionLabelForQuestion(session.questions[idx])
                        const secTimer = sectionTimers[sec]
                        if (sec.trim().toLowerCase() === curSecNorm && !secTimer?.expired) {
                          prevIdx = idx
                          break
                        }
                      }
                      if (prevIdx < 0 && currentQ > 0) {
                        const fallbackSec = getSectionLabelForQuestion(session.questions[currentQ - 1])
                        if (!sectionTimers[fallbackSec]?.expired && sectionTimers[fallbackSec]?.status !== 'pending') {
                          prevIdx = currentQ - 1
                        }
                      }
                      return (
                        <button
                          className="btn btn-secondary"
                          disabled={prevIdx < 0}
                          onClick={() => prevIdx >= 0 && navigateToQuestion(prevIdx)}
                          style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}
                          title="Go to previous question in this section"
                        >
                          ← Previous
                        </button>
                      )
                    })()}
                    {answered && (
                      <button
                        type="button"
                        onClick={handleClearAnswer}
                        style={{
                          background: 'rgba(239, 68, 68, 0.14)',
                          border: '1px solid rgba(239, 68, 68, 0.4)',
                          color: '#FCA5A5',
                          padding: '8px 14px',
                          borderRadius: 8,
                          fontSize: '0.82rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          transition: 'all 0.15s ease',
                        }}
                        title="Clear selected option for this question"
                      >
                        <IconCross size={11} color="#F87171" />
                        <span>Clear Response</span>
                      </button>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                    <button
                      className={`btn ${isFlagged ? 'btn-warning' : 'btn-ghost'}`}
                      style={{ color: isFlagged ? '#F59E0B' : undefined, fontWeight: 700 }}
                      onClick={toggleFlag}
                      title="Mark this question for review (Shortcut: F)"
                    >
                      {isFlagged ? 'Marked for Review' : 'Mark for Review'}
                    </button>

                    {currentQ < session.questions.length - 1 && (
                      <button
                        type="button"
                        onClick={handleMarkAndNext}
                        style={{
                          background: 'rgba(245, 158, 11, 0.14)',
                          border: '1px solid rgba(245, 158, 11, 0.4)',
                          color: '#FBBF24',
                          padding: '8px 14px',
                          borderRadius: 8,
                          fontSize: '0.82rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                        }}
                        title="Mark for review and advance to next question"
                      >
                        <span>Review &amp; Next</span>
                      </button>
                    )}

                    {(() => {
                      const curSecNorm = getSectionLabelForQuestion(currentQuestion).trim().toLowerCase()
                      const nextSameSecIdx = session.questions.findIndex(
                        (q, idx) => idx > currentQ && getSectionLabelForQuestion(q).trim().toLowerCase() === curSecNorm
                      )
                      const hasNextSection = Boolean(sectionGroups.entries.some(([lbl]) => sectionTimers[lbl]?.status === 'pending'))
                      if (nextSameSecIdx >= 0) {
                        return (
                          <button
                            className="btn btn-primary"
                            onClick={() => navigateToQuestion(nextSameSecIdx)}
                            style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, padding: '8px 20px' }}
                            title="Save & advance to next question in this section"
                          >
                            Save &amp; Next →
                          </button>
                        )
                      }
                      if (hasNextSection) {
                        const curRem = sectionTimers[sectionGroups.activeSec]?.remaining ?? 0
                        const secLocked = curRem > 0
                        return (
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={secLocked}
                            onClick={() => { if (!secLocked) handleCompleteAndNextSection() }}
                            style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, padding: '8px 18px', opacity: secLocked ? 0.55 : 1, cursor: secLocked ? 'not-allowed' : 'pointer' }}
                            title={secLocked ? `Locked until section timer reaches 00:00 (${formatTime(curRem)} left)` : 'Advance to next section'}
                          >
                            {secLocked ? `Next Section in ${formatTime(curRem)}` : 'Complete Section & Next →'}
                          </button>
                        )
                      }
                      {
                        const curRem = sectionTimers[sectionGroups.activeSec]?.remaining ?? 0
                        const submitLocked = curRem > 0
                        return (
                          <button
                            className="btn btn-success"
                            disabled={submitLocked}
                            onClick={() => { if (!submitLocked) setShowSubmitModal(true) }}
                            style={{ fontWeight: 800, padding: '8px 22px', opacity: submitLocked ? 0.55 : 1, cursor: submitLocked ? 'not-allowed' : 'pointer' }}
                            title={submitLocked ? `Wait until final section timer reaches 00:00 (${formatTime(curRem)} left)` : 'Review & Submit'}
                          >
                            {submitLocked ? `Auto-Submits in ${formatTime(curRem)}` : 'Review & Submit'}
                          </button>
                        )
                      }
                    })()}
                  </div>
                </div>
              )}

              {/* In Coding mode: compact Exam Details + Small Question Palette below question card */}
              {isCode && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 'auto', alignItems: 'start' }}>
                  {renderExamDetailsCard(true)}
                  <div className="glow-card" style={{ padding: '9px 11px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <span style={{ fontSize: '0.68rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                        Question Palette
                      </span>
                      <span style={{ fontSize: '0.68rem', color: '#EAA812', fontWeight: 700 }}>
                        {answeredCount}/{session.questions.length}
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {session.questions.map((q, i) => {
                        const secName = getSectionLabelForQuestion(q)
                        if (secName !== sectionGroups.activeSec) return null
                        const isAns = isQuestionAnswered(q)
                        const isFlag = flagged.has(q.id)
                        const isCurr = String(currentQuestion?.id) === String(q.id)
                        return (
                          <button
                            key={q.id}
                            className={`q-nav-btn ${isCurr ? 'current' : isAns ? 'answered' : isFlag ? 'flagged' : ''}`}
                            onClick={() => navigateToQuestionById(String(q.id))}
                            style={{ width: 28, height: 28, fontSize: '0.72rem', position: 'relative' }}
                            title={`Q${i + 1}${isFlag ? ' (Flagged)' : ''}`}
                          >
                            {i + 1}
                            {isFlag && <span style={{ position: 'absolute', top: 2, right: 2, width: 5, height: 5, borderRadius: '50%', background: '#F59E0B' }} />}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* ── Right Column: Code Editor (in Code Mode) OR Question Palette (in MCQ Mode) ── */}
            {isCode ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0, height: '100%', overflowY: 'auto' }}>
                <div style={{
                  background: 'rgba(56, 189, 248, 0.08)',
                  border: '1px solid rgba(56, 189, 248, 0.25)',
                  borderRadius: 8,
                  padding: '8px 12px',
                  fontSize: '0.78rem',
                  color: '#38BDF8',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}>
                  <IconFileText size={15} color="#38BDF8" />
                  <span><strong>Manual Evaluation:</strong> Coding solutions are submitted for instructor manual review and are not included in the instant live MCQ auto-grade.</span>
                </div>
                <Suspense fallback={<div style={{ height: 405, borderRadius: 10, background: 'rgba(15, 23, 42, 0.8)', border: '1px solid rgba(56, 189, 248, 0.25)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94A3B8', fontSize: '0.85rem' }}>Loading code editor…</div>}>
                  <ExamCodeEditor
                    key={currentQuestion.id}
                    value={codeAnswers[currentQuestion.id] || ''}
                    onChange={handleCodeAnswer}
                    height={405}
                    questionId={String(currentQuestion.id)}
                    examCode={examCode}
                    sessionToken={sessionTokenRef.current}
                    testCases={currentQuestion.test_cases || []}
                    onRunComplete={result => {
                      setRunResult({ output: result.output, error: result.stderr })
                      if (result.passed && result.passed > 0) {
                        // Mark as answered
                        handleCodeAnswer(codeAnswers[currentQuestion.id] || '')
                      }
                    }}
                  />
                </Suspense>

                {/* Navigation for coding mode */}
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                  <button
                    className="btn btn-secondary"
                    disabled={currentQ === 0 || Boolean(currentQ > 0 && sectionTimers[getSectionLabelForQuestion(session.questions[currentQ - 1])]?.expired)}
                    onClick={() => navigateToQuestion(currentQ - 1)}
                  >
                    ← Previous
                  </button>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      className={`btn ${isFlagged ? 'btn-warning' : 'btn-ghost'}`}
                      style={{ color: isFlagged ? '#F59E0B' : undefined }}
                      onClick={toggleFlag}
                    >
                      {isFlagged ? 'Flagged' : 'Flag Question'}
                    </button>
                    {(() => {
                      const curSecNorm = getSectionLabelForQuestion(currentQuestion).trim().toLowerCase()
                      const nextSameSecIdx = session.questions.findIndex(
                        (q, idx) => idx > currentQ && getSectionLabelForQuestion(q).trim().toLowerCase() === curSecNorm
                      )
                      const hasNextSection = Boolean(sectionGroups.entries.some(([lbl]) => sectionTimers[lbl]?.status === 'pending'))
                      if (nextSameSecIdx >= 0) {
                        return (
                          <button
                            className="btn btn-primary"
                            onClick={() => navigateToQuestion(nextSameSecIdx)}
                          >
                            Next Question →
                          </button>
                        )
                      }
                      if (hasNextSection) {
                        const curRem = sectionTimers[sectionGroups.activeSec]?.remaining ?? 0
                        const secLocked = curRem > 0
                        return (
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={secLocked}
                            onClick={() => { if (!secLocked) handleCompleteAndNextSection() }}
                            style={{ opacity: secLocked ? 0.55 : 1, cursor: secLocked ? 'not-allowed' : 'pointer' }}
                          >
                            {secLocked ? `Next Section in ${formatTime(curRem)}` : 'Complete Section & Next →'}
                          </button>
                        )
                      }
                      const curRem = sectionTimers[sectionGroups.activeSec]?.remaining ?? 0
                      const submitLocked = curRem > 0
                      return (
                        <button
                          className="btn btn-success"
                          disabled={submitLocked}
                          onClick={() => { if (!submitLocked) setShowSubmitModal(true) }}
                          style={{ opacity: submitLocked ? 0.55 : 1, cursor: submitLocked ? 'not-allowed' : 'pointer' }}
                        >
                          {submitLocked ? `Auto-Submits in ${formatTime(curRem)}` : 'Submit Exam'}
                        </button>
                      )
                    })()}
                  </div>
                </div>
              </div>
            ) : (
              /* Right Column in MCQ Mode: Compact Exam Details + Small Question Palette */
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minHeight: 0, height: '100%', overflowY: 'auto' }}>
                {renderExamDetailsCard(false)}

                <div className="glow-card" style={{ padding: 13 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, gap: 6 }}>
                    <h4 style={{
                      fontFamily: 'var(--font-display)',
                      fontSize: '0.74rem', fontWeight: 700,
                      letterSpacing: '0.07em', textTransform: 'uppercase',
                      color: 'var(--color-text-muted)', margin: 0,
                    }}>
                      {paletteScope === 'section' ? 'Section Palette' : 'All Questions'}
                    </h4>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <button
                        type="button"
                        onClick={() => setPaletteScope((s) => (s === 'section' ? 'all' : 'section'))}
                        style={{
                          fontSize: '0.64rem',
                          fontWeight: 700,
                          padding: '2px 6px',
                          borderRadius: 5,
                          cursor: 'pointer',
                          border: '1px solid rgba(56, 189, 248, 0.35)',
                          background: 'rgba(56, 189, 248, 0.12)',
                          color: '#7DD3FC',
                        }}
                        title="Toggle between current section palette and full exam overview"
                      >
                        {paletteScope === 'section' ? 'All Secs' : 'This Sec'}
                      </button>
                      <span style={{ fontSize: '0.7rem', color: '#EAA812', fontWeight: 700 }}>
                        {(() => {
                          const scopeQs = paletteScope === 'section'
                            ? session.questions.filter((q) => getSectionLabelForQuestion(q) === sectionGroups.activeSec)
                            : session.questions
                          const scopeAns = scopeQs.filter(isQuestionAnswered).length
                          return `${scopeAns}/${scopeQs.length}`
                        })()}
                      </span>
                    </div>
                  </div>

                  {/* Interactive Palette Filter Tabs (scoped to Active Section when Section Palette active) */}
                  {(() => {
                    const scopeQs = paletteScope === 'section'
                      ? session.questions.filter((q) => getSectionLabelForQuestion(q) === sectionGroups.activeSec)
                      : session.questions
                    const scopeAns = scopeQs.filter(isQuestionAnswered).length
                    const scopeFlag = scopeQs.filter((q) => flagged.has(q.id)).length
                    return (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4, marginBottom: 12 }}>
                        {[
                          { id: 'all', label: 'All', count: scopeQs.length },
                          { id: 'answered', label: 'Ans', count: scopeAns, color: '#10B981' },
                          { id: 'unanswered', label: 'Left', count: scopeQs.length - scopeAns, color: '#94A3B8' },
                          { id: 'flagged', label: 'Flag', count: scopeFlag, color: '#F59E0B' },
                        ].map(f => {
                          const isActive = paletteFilter === f.id
                          return (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => setPaletteFilter(f.id as any)}
                              style={{
                                background: isActive ? 'rgba(234, 168, 18, 0.22)' : 'rgba(255, 255, 255, 0.04)',
                                border: isActive ? '1px solid #EAA812' : '1px solid rgba(255, 255, 255, 0.08)',
                                borderRadius: 6,
                                padding: '5px 2px',
                                color: isActive ? '#EAA812' : '#94A3B8',
                                fontSize: '0.68rem',
                                fontWeight: 700,
                                cursor: 'pointer',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                gap: 2,
                                transition: 'all 0.15s ease',
                              }}
                              title={`Filter by ${f.label}`}
                            >
                              <span>{f.label}</span>
                              <span style={{ color: f.color || (isActive ? '#EAA812' : '#CBD5E1'), fontWeight: 800 }}>
                                {f.count}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    )
                  })()}

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 240, overflowY: 'auto', paddingRight: 4 }}>
                    {session.questions.map((q, i) => {
                      const secLabel = getSectionLabelForQuestion(q)
                      if (paletteScope === 'section' && secLabel !== sectionGroups.activeSec) return null
                      const isSecExpired = Boolean(sectionTimers[secLabel]?.expired)
                      const isAns = isQuestionAnswered(q)
                      const isFlag = flagged.has(q.id)
                      const isCurr = String(currentQuestion?.id) === String(q.id)

                      // Filter logic
                      if (paletteFilter === 'answered' && !isAns) return null
                      if (paletteFilter === 'unanswered' && isAns) return null
                      if (paletteFilter === 'flagged' && !isFlag) return null

                      return (
                        <motion.button
                          key={q.id}
                          className={`q-nav-btn ${isCurr ? 'current' : isAns ? 'answered' : isFlag ? 'flagged' : ''}`}
                          disabled={isSecExpired}
                          onClick={() => navigateToQuestionById(String(q.id))}
                          whileHover={isSecExpired ? undefined : { scale: 1.12 }}
                          whileTap={isSecExpired ? undefined : { scale: 0.95 }}
                          style={isSecExpired ? { opacity: 0.4, cursor: 'not-allowed', position: 'relative' } : { position: 'relative' }}
                          title={isSecExpired ? `Q${i + 1} (Locked: Section expired)` : `Q${i + 1}${isAns ? ' (Answered)' : ' (Not Answered)'}${isFlag ? ' (Flagged)' : ''}`}
                        >
                          {isSecExpired ? '🔒' : i + 1}
                          {!isSecExpired && isFlag && (
                            <span style={{ position: 'absolute', top: 2, right: 2, width: 5, height: 5, borderRadius: '50%', background: '#F59E0B' }} />
                          )}
                        </motion.button>
                      )
                    })}
                  </div>

                  {/* Compact Single-Row Legend + Progress */}
                  <div style={{ marginTop: 14, display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                    {[
                      { color: 'var(--color-primary)', label: 'Current' },
                      { color: 'var(--color-success)', label: 'Done' },
                      { color: 'var(--color-warning)', label: 'Flag' },
                      { color: 'var(--color-border)', label: 'Left' },
                    ].map(({ color, label }) => (
                      <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: '0.7rem', color: 'var(--color-text-faint)' }}>
                        <div style={{ width: 9, height: 9, borderRadius: 2, background: color, flexShrink: 0 }} />
                        {label}
                      </div>
                    ))}
                  </div>
                  <div className="progress-bar-wrap" style={{ marginTop: 10 }}>
                    <div
                      className="progress-bar-fill"
                      style={{ width: `${(answeredCount / (session.questions.length || 1)) * 100}%` }}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </>
      ) : (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8', fontSize: '0.95rem', fontWeight: 700 }}>
          Questions are hidden until fullscreen mode is active.
        </div>
      )}

      {/* ─── ENHANCED PRE-SUBMISSION AUDIT DIALOG ─── */}
      <AnimatePresence>
        {showSubmitModal && (
          <div className="modal-overlay" onClick={() => setShowSubmitModal(false)}>
            <motion.div
              className="modal modal-warning"
              initial={{ opacity: 0, scale: 0.92, y: 24 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.92, y: 24 }}
              transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
              onClick={e => e.stopPropagation()}
              style={{
                maxWidth: 540,
                width: '100%',
                background: 'linear-gradient(145deg, #0B1120 0%, #060B1A 100%)',
                border: '1.5px solid rgba(234, 168, 18, 0.45)',
                borderRadius: 20,
                padding: '28px 24px',
                boxShadow: '0 25px 60px rgba(0, 0, 0, 0.8), 0 0 35px rgba(234, 168, 18, 0.25)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{ display: 'inline-flex', padding: 8, background: 'rgba(56, 189, 248, 0.15)', borderRadius: 10 }}>
                    <IconShield size={24} color="#38BDF8" />
                  </div>
                  <div>
                    <h3 style={{ margin: 0, fontSize: '1.3rem', fontWeight: 800, color: '#F0F4FC' }}>
                      Pre-Submission Audit
                    </h3>
                    <div style={{ fontSize: '0.76rem', color: '#94A3B8', marginTop: 2 }}>
                      {session.examName} • Time Left: <strong style={{ color: timerColor }}>{formatTime(timeLeft)}</strong>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowSubmitModal(false)}
                  style={{ background: 'transparent', border: 'none', color: '#94A3B8', cursor: 'pointer', padding: 4, display: 'inline-flex', alignItems: 'center' }}
                  aria-label="Close modal"
                >
                  <IconCross size={18} color="#94A3B8" />
                </button>
              </div>

              {/* Status Audit Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 20 }}>
                <div style={{ background: 'rgba(16, 185, 129, 0.12)', border: '1px solid rgba(16, 185, 129, 0.4)', borderRadius: 12, padding: '12px 10px', textAlign: 'center' }}>
                  <div style={{ fontSize: '1.5rem', fontWeight: 900, color: '#34D399' }}>{answeredCount}</div>
                  <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#A7F3D0', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Answered</div>
                </div>
                <div style={{ background: 'rgba(239, 68, 68, 0.12)', border: '1px solid rgba(239, 68, 68, 0.4)', borderRadius: 12, padding: '12px 10px', textAlign: 'center' }}>
                  <div style={{ fontSize: '1.5rem', fontWeight: 900, color: '#F87171' }}>{session.questions.length - answeredCount}</div>
                  <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#FECACA', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Unanswered</div>
                </div>
                <div style={{ background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.4)', borderRadius: 12, padding: '12px 10px', textAlign: 'center' }}>
                  <div style={{ fontSize: '1.5rem', fontWeight: 900, color: '#FBBF24' }}>{flagged.size}</div>
                  <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#FDE68A', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Flagged</div>
                </div>
              </div>

              {/* Essay min-word enforcement audit warning */}
              {(() => {
                const underMinEssays = session.questions
                  .map((q, idx) => {
                    if (q.type !== 'essay') return null
                    const txt = (codeAnswers[q.id] || '').trim()
                    const words = txt ? txt.split(/\s+/).filter(Boolean).length : 0
                    const minW = q.word_limit_min ?? 150
                    if (words > 0 && words < minW) {
                      return { idx, q, words, minW }
                    }
                    return null
                  })
                  .filter(Boolean) as Array<{ idx: number; q: ExamQuestion; words: number; minW: number }>

                if (underMinEssays.length === 0) return null
                const first = underMinEssays[0]
                const firstSec = getSectionLabelForQuestion(first.q)
                const locked = Boolean(sectionTimersRef.current[firstSec]?.expired)
                return (
                  <div style={{
                    background: 'rgba(239, 68, 68, 0.1)',
                    border: '1px solid rgba(239, 68, 68, 0.35)',
                    borderRadius: 12,
                    padding: '12px 16px',
                    marginBottom: 14,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}>
                    <div style={{ fontSize: '0.8rem', color: '#FCA5A5', lineHeight: 1.4 }}>
                      <strong>Essay Word Minimum Notice:</strong> Q{first.idx + 1} currently has {first.words}/{first.minW} minimum words.
                    </div>
                    {!locked && (
                      <button
                        type="button"
                        onClick={() => {
                          navigateToQuestion(first.idx)
                          setShowSubmitModal(false)
                        }}
                        style={{
                          background: 'rgba(239, 68, 68, 0.2)',
                          border: '1px solid rgba(239, 68, 68, 0.5)',
                          color: '#FECACA',
                          fontSize: '0.72rem',
                          fontWeight: 800,
                          padding: '5px 10px',
                          borderRadius: 7,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        Fix Essay
                      </button>
                    )}
                  </div>
                )
              })()}

              {/* Jump to first unanswered helper */}
              {session.questions.length - answeredCount > 0 && (
                <div style={{
                  background: 'rgba(245, 158, 11, 0.08)',
                  border: '1px solid rgba(245, 158, 11, 0.3)',
                  borderRadius: 12,
                  padding: '12px 16px',
                  marginBottom: 20,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                }}>
                  <div style={{ fontSize: '0.82rem', color: '#FCD34D', lineHeight: 1.4, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <IconAlert size={15} color="#FCD34D" />
                    <span>You still have <strong>{session.questions.length - answeredCount}</strong> unattempted question{session.questions.length - answeredCount > 1 ? 's' : ''}.</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const firstUnanswered = session.questions.findIndex((q) => {
                        const sl = getSectionLabelForQuestion(q)
                        if (sectionTimersRef.current[sl]?.expired) return false
                        return q.type === 'code' || q.type === 'essay' ? !(codeAnswers[q.id] || '').trim() : answers[q.id] === undefined
                      })
                      if (firstUnanswered !== -1) {
                        navigateToQuestion(firstUnanswered)
                      }
                      setShowSubmitModal(false)
                    }}
                    style={{
                      background: 'rgba(245, 158, 11, 0.22)',
                      border: '1px solid rgba(245, 158, 11, 0.55)',
                      color: '#FBBF24',
                      fontSize: '0.74rem',
                      fontWeight: 800,
                      padding: '6px 12px',
                      borderRadius: 8,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <IconSearch size={13} color="#FBBF24" />
                    <span>Review Unanswered</span>
                  </button>
                </div>
              )}

              {submitNetworkErrorNotice && (
                <div style={{
                  background: 'rgba(239, 68, 68, 0.12)',
                  border: '1px solid rgba(239, 68, 68, 0.35)',
                  borderRadius: 8,
                  padding: '12px 14px',
                  marginBottom: 16,
                  color: '#F87171',
                  fontSize: '0.85rem',
                  lineHeight: 1.5,
                  textAlign: 'left'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, marginBottom: 4 }}>
                    <IconAlert size={15} color="#F87171" />
                    <span>Submission Network Alert</span>
                  </div>
                  <p style={{ margin: 0, color: '#FECACA' }}>{submitNetworkErrorNotice}</p>
                </div>
              )}

              {isRetryingSubmit && (
                <div style={{
                  background: 'rgba(245, 158, 11, 0.12)',
                  border: '1px solid rgba(245, 158, 11, 0.35)',
                  borderRadius: 8,
                  padding: '10px 14px',
                  marginBottom: 16,
                  color: '#FBBF24',
                  fontSize: '0.83rem',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8
                }}>
                  <span className="btn-spinner" />
                  <span>Connecting to grading vault (Attempt {submitRetryCount}/5)...</span>
                </div>
              )}

              <p style={{ color: '#94A3B8', fontSize: '0.85rem', lineHeight: 1.5, margin: '0 0 20px', textAlign: 'center' }}>
                Are you sure you want to end your exam? Once confirmed, all your answers will be securely sealed and submitted for final evaluation.
              </p>

              <div style={{ display: 'flex', gap: 12 }}>
                <button
                  type="button"
                  className="btn btn-ghost w-full"
                  onClick={() => setShowSubmitModal(false)}
                  disabled={submitting}
                  style={{ fontWeight: 700 }}
                >
                  Return to Questions
                </button>
                <button
                  id="confirm-submit-exam-btn"
                  className="btn btn-success w-full"
                  onClick={handleSubmit}
                  disabled={submitting}
                  style={{
                    fontWeight: 800,
                    background: submitNetworkErrorNotice
                      ? 'linear-gradient(135deg, #F59E0B 0%, #D97706 100%)'
                      : 'linear-gradient(135deg, #10B981 0%, #059669 100%)',
                    boxShadow: submitNetworkErrorNotice
                      ? '0 4px 15px rgba(245, 158, 11, 0.4)'
                      : '0 4px 15px rgba(16, 185, 129, 0.4)',
                  }}
                >
                  {submitting ? (
                    <><span className="btn-spinner" /> Sealing Answers...</>
                  ) : submitNetworkErrorNotice ? (
                    'Retry Submission Now'
                  ) : (
                    'Confirm Final Submission'
                  )}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>



      {/* ─── SECTION LOCK CONFIRMATION MODAL (In-Page, preserves Fullscreen) ─── */}
      {pendingAdvanceSection && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 10050,
            background: 'rgba(6, 10, 22, 0.85)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
        >
          <div
            style={{
              maxWidth: 440,
              width: '100%',
              background: '#0F172A',
              border: '1.5px solid rgba(234, 168, 18, 0.45)',
              borderRadius: 16,
              padding: '22px 20px',
              color: '#F8FAFC',
              boxShadow: '0 24px 60px rgba(0,0,0,0.75)',
            }}
          >
            <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#FDE047', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 6 }}>
              Confirm Section Completion
            </div>
            <h3 style={{ margin: '0 0 8px', fontSize: '1.1rem', fontWeight: 800 }}>
              Complete &ldquo;{pendingAdvanceSection}&rdquo;?
            </h3>
            <p style={{ margin: '0 0 18px', fontSize: '0.84rem', color: '#CBD5E1', lineHeight: 1.5 }}>
              Once completed, this section will be locked and cannot be reopened. Unused time will not carry forward to the next section.
            </p>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setPendingAdvanceSection(null)}
                style={{ fontWeight: 700, padding: '8px 14px' }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={confirmCompleteAndNextSection}
                style={{ fontWeight: 800, padding: '8px 16px' }}
              >
                Lock Section &amp; Continue →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── FULLSCREEN ENFORCEMENT OVERLAY (1.1) ─── */}
      <FullscreenEnforcementOverlay
        isOpen={(!isFullscreen || showFullscreenOverlay) && !pendingAdvanceSection && !submitting && !isTerminated}
        exitCount={fullscreenExitCount}
        maxExits={session?.violationThreshold || 3}
        countdownSeconds={fullscreenExitCount > 0 ? 10 : 0}
        onReturnToFullscreen={handleReturnToFullscreen}
        onTimeoutSubmit={() => {
          // Do not terminate/submit before reaching violationThreshold; log fullscreen exit and let server decide
          logViolation('fullscreen_exit', 'Fullscreen exited', { exitCount: fullscreenExitCountRef.current });
        }}
      />

      {/* ─── SCREEN SHARE WARNING OVERLAY (1.2) ─── */}
      <ScreenShareWarningOverlay
        isOpen={showScreenWarning}
        onReconnect={startScreenShare}
      />

      {/* ─── INSPECTOR BROADCAST BANNER ─── */}
      <AnimatePresence>
        {broadcastBanner && (
          <motion.div
            initial={{ opacity: 0, y: -50 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -50 }}
            style={{
              position: 'fixed', top: 0, left: 0, right: 0, zIndex: 10000,
              background: 'linear-gradient(90deg, #1E3A8A, #2563EB, #1D4ED8)',
              color: '#FFFFFF', padding: '12px 24px', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              boxShadow: '0 4px 20px rgba(37,99,235,0.4)', borderBottom: '1px solid rgba(255,255,255,0.2)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <IconRadio size={22} color="#93C5FD" />
              <div>
                <div style={{ fontWeight: 800, fontSize: '0.74rem', textTransform: 'uppercase', letterSpacing: '0.08em', opacity: 0.9 }}>
                  Exam Invigilator Official Announcement
                </div>
                <div style={{ fontSize: '0.92rem', fontWeight: 600 }}>{broadcastBanner}</div>
              </div>
            </div>
            <button
              onClick={() => setBroadcastBanner('')}
              style={{ background: 'rgba(255,255,255,0.15)', border: 'none', color: '#FFF', borderRadius: 4, padding: '4px 10px', fontSize: '0.8rem', cursor: 'pointer' }}
            >
              Dismiss
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ─── EXAM PAUSED OVERLAY ─── */}
      <AnimatePresence>
        {isExamPaused && (
          <div style={{
            position: 'fixed', inset: 0, zIndex: 10001,
            background: 'rgba(7, 13, 24, 0.94)', backdropFilter: 'blur(12px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24,
          }}>
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              style={{
                maxWidth: 480, textAlign: 'center', background: '#0B1120',
                border: '1px solid rgba(245, 158, 11, 0.5)', borderRadius: 16, padding: 32,
                boxShadow: '0 20px 60px rgba(0,0,0,0.8), 0 0 40px rgba(245,158,11,0.2)',
              }}
            >
              <div style={{ marginBottom: 12, display: 'inline-flex', padding: 14, background: 'rgba(245, 158, 11, 0.15)', borderRadius: 16 }}>
                <IconClock size={36} color="#FBBF24" />
              </div>
              <h2 style={{ fontFamily: 'var(--font-display)', margin: '0 0 8px', color: '#FBBF24', fontSize: '1.4rem' }}>
                Examination Paused by Proctor
              </h2>
              <p style={{ color: 'var(--color-text-muted)', fontSize: '0.88rem', lineHeight: 1.5, margin: '0 0 20px' }}>
                The exam inspector has paused your session. Your questions and timer are frozen. Please remain seated and keep your webcam streaming until the proctor resumes your examination.
              </p>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '6px 14px', borderRadius: 20, background: 'rgba(245,158,11,0.1)', border: '1px solid rgba(245,158,11,0.25)', fontSize: '0.78rem', color: '#FCD34D' }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#F59E0B', display: 'inline-block' }} />
                Awaiting Invigilator Action...
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ─── WHISPER DIRECT NOTICE MODAL ─── */}
      <AnimatePresence>
        {whisperNotice && (
          <div style={{
            position: 'fixed', inset: 0, zIndex: 10002,
            background: 'rgba(5, 7, 15, 0.85)', backdropFilter: 'blur(8px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
          }}>
            <motion.div
              initial={{ scale: 0.9, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.9, opacity: 0, y: 20 }}
              style={{
                maxWidth: 480, width: '100%', background: '#0F172A',
                border: '1px solid rgba(59, 130, 246, 0.5)', borderRadius: 16, padding: 24,
                boxShadow: '0 20px 50px rgba(0,0,0,0.8)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                <IconChat size={24} color="#60A5FA" />
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', color: '#60A5FA' }}>
                    Official Notice from {whisperNotice.inspectorName || 'Exam Proctor'}
                  </h3>
                  <span style={{ fontSize: '0.72rem', color: 'var(--color-text-faint)' }}>Direct Candidate Communication</span>
                </div>
              </div>
              <div style={{
                background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.08)',
                borderRadius: 8, padding: 16, fontSize: '0.88rem', color: 'var(--color-text)',
                marginBottom: 20, lineHeight: 1.5,
              }}>
                "{whisperNotice.message}"
              </div>
              <button
                className="btn btn-primary w-full"
                onClick={() => setWhisperNotice(null)}
              >
                I Understand &amp; Acknowledge
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ─── TIME EXTENSION TOAST ─── */}
      <AnimatePresence>
        {timeExtensionNotice && (
          <motion.div
            initial={{ opacity: 0, x: 50, scale: 0.9 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: 50, scale: 0.9 }}
            style={{
              position: 'fixed', top: 72, right: 24, zIndex: 9999,
              background: '#064E3B', border: '1px solid #10B981', color: '#A7F3D0',
              padding: '10px 18px', borderRadius: 8, fontWeight: 700, fontSize: '0.84rem',
              boxShadow: '0 10px 30px rgba(16,185,129,0.3)', display: 'flex', alignItems: 'center', gap: 8,
            }}
          >
            <IconClock size={16} color="#A7F3D0" />
            <span>{timeExtensionNotice}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ─── SECURITY BLOCK TOAST ─── */}
      <AnimatePresence>
        {securityBlockNotice && (
          <motion.div
            initial={{ opacity: 0, y: 30, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 30, scale: 0.9 }}
            style={{
              position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)', zIndex: 9999, pointerEvents: 'none',
              background: '#7F1D1D', border: '1px solid #EF4444', color: '#FECACA',
              padding: '10px 20px', borderRadius: 30, fontWeight: 700, fontSize: '0.82rem',
              boxShadow: '0 10px 30px rgba(239,68,68,0.4)', display: 'flex', alignItems: 'center', gap: 8,
            }}
          >
            <IconShield size={16} color="#FECACA" />
            <span>{securityBlockNotice}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ─── INVIGILATOR DESK & AI SENTINEL MODAL ─── */}
      <HoloProctorDeskModal
        isOpen={showProctorDesk}
        onClose={() => setShowProctorDesk(false)}
        examCode={examCode || 'EXAM'}
        hallTicket={hallTicket}
        candidateName={session?.candidateId}
        commsLog={proctorCommsLog}
        initialTab={proctorDeskDefaultTab}
      />

      {/* ─── STRICT SECURITY FORCE-TERMINATION LOCKDOWN SCREEN ─── */}
      {isTerminated && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 999999,
          background: '#070A12',
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          padding: 24, textAlign: 'center', color: '#FFFFFF',
        }}>
          <div style={{
            maxWidth: 580, width: '100%',
            background: 'rgba(239, 68, 68, 0.1)',
            border: '2px solid #EF4444',
            borderRadius: 24,
            padding: '36px 28px',
            boxShadow: '0 25px 60px rgba(239, 68, 68, 0.35)',
            backdropFilter: 'blur(20px)',
          }}>
            <div style={{ marginBottom: 14, display: 'inline-flex', padding: 18, background: 'rgba(239, 68, 68, 0.2)', borderRadius: 24 }}>
              <IconStop size={48} color="#EF4444" />
            </div>
            <h2 style={{ fontSize: '1.85rem', fontWeight: 900, color: '#EF4444', margin: '0 0 10px 0' }}>
              EXAM TERMINATED
            </h2>
            <div style={{
              display: 'inline-block',
              background: 'rgba(239, 68, 68, 0.2)',
              border: '1px solid rgba(239, 68, 68, 0.5)',
              color: '#FCA5A5',
              fontSize: '0.78rem',
              fontWeight: 800,
              padding: '6px 14px',
              borderRadius: 999,
              marginBottom: 18,
              textTransform: 'uppercase',
              letterSpacing: '0.08em',
            }}>
              Zero-Tolerance Tamper Lockdown
            </div>
            <p style={{ color: '#E2E8F0', fontSize: '1rem', lineHeight: 1.6, marginBottom: 20 }}>
              {terminationReason || 'A critical security violation was detected. The exam has been immediately shut down.'}
            </p>
            <div style={{
              background: 'rgba(0, 0, 0, 0.45)',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              borderRadius: 12,
              padding: '16px 20px',
              textAlign: 'left',
              fontSize: '0.86rem',
              color: '#94A3B8',
              marginBottom: 24,
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 12,
            }}>
              <div><strong>Candidate:</strong> {hallTicket || 'N/A'}</div>
              <div><strong>Exam Code:</strong> {examCode || 'N/A'}</div>
              <div><strong>Status:</strong> <span style={{ color: '#EF4444', fontWeight: 700 }}>TERMINATED &amp; SUBMITTED</span></div>
              <div><strong>Session:</strong> Automatically Logged Out</div>
            </div>
            <button
              onClick={() => {
                navigate('/', { replace: true });
              }}
              style={{
                width: '100%',
                padding: '14px',
                background: 'linear-gradient(135deg, #EF4444 0%, #DC2626 100%)',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: 12,
                fontSize: '1rem',
                fontWeight: 800,
                cursor: 'pointer',
                boxShadow: '0 8px 24px rgba(239, 68, 68, 0.4)',
              }}
            >
              Exit to Portal Home
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
