import { useState, useEffect, useCallback, useRef } from 'react'
import { useParams, useNavigate, useLocation } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import axios from 'axios'
import { io as connectSocket, Socket } from 'socket.io-client'
import { API_BASE_URL, SOCKET_URL } from '../lib/config'
import { supabase } from '../lib/supabaseClient'
import ExamQuestionCard from '../components/exam/ExamQuestionCard'
import ExamCodeEditor from '../components/exam/ExamCodeEditor'
import ExamFaceMonitor from '../components/exam/ExamFaceMonitor'
import ExamTimerProgress from '../components/exam/ExamTimerProgress'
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
import AntiLeakWatermark from '../components/AntiLeakWatermark'
import HoloProctorDeskModal, { type ProctorCommsMessage } from '../components/HoloProctorDeskModal'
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
  type: 'mcq' | 'code' | 'aptitude'
  marks?: number
  time_limit?: number
  difficulty?: string
  topic?: string
  section?: string
  starter_code?: string
  code?: string
  diagram_url?: string
  image_url?: string
  test_cases?: Array<{ id: string; input_text: string; expected_output?: string; is_hidden: boolean; marks?: number }>
}

interface ExamSession {
  candidateId: string
  examName: string
  totalMarks: number
  duration: number   // seconds
  questions: ExamQuestion[]
  proctoringMode?: 'webcam' | 'screen' | 'dual'
  endTimeMs?: number
  violationThreshold?: number
}

type FaceStatus = 'ok' | 'no_face' | 'multiple' | 'looking_away' | 'loading'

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
  return result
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
  const isDemo = Boolean(examCode?.toUpperCase().includes('DEMO'))
  const hallTicket: string = stateHt || storedHt || (isDemo ? 'DEMO-CANDIDATE' : '')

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
  const [answers, setAnswers] = useState<Record<string, number | string>>({})
  const [codeAnswers, setCodeAnswers] = useState<Record<string, string>>({})
  const [flagged, setFlagged] = useState<Set<string>>(new Set())
  const [timeLeft, setTimeLeft] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const [showSubmitModal, setShowSubmitModal] = useState(false)
  const [violationCount, setViolationCount] = useState(0)
  const [showViolationModal, setShowViolationModal] = useState(false)
  const [violationMsg, setViolationMsg] = useState('')
  const [faceStatus, setFaceStatus] = useState<FaceStatus>('loading')
  const [showProctoringAlert, setShowProctoringAlert] = useState(false)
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
  const realtimeChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null)
  const serverClockOffsetRef = useRef<number>(0)
  const sessionStartedAtRef = useRef<number>(0)
  const debounceSyncTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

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
  const [fontSizeScale, setFontSizeScale] = useState<'normal' | 'large' | 'xl'>('normal')
  const [paletteFilter, setPaletteFilter] = useState<'all' | 'answered' | 'unanswered' | 'flagged'>('all')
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
        items,
      })
      if (data?.success) {
        await markAnswersSynced(pending.map(p => p.id))
        setPendingSyncCount(0)
      }
    } catch (err: any) {
      if (err?.response?.data?.code === 'SESSION_EVICTED' || (err?.response?.status === 409 && err?.response?.data?.error?.includes('device'))) {
        hasTerminatedRef.current = true
        setTerminationReason('Your exam session was opened on another device or browser tab. Only one active session is permitted.')
        setIsTerminated(true)
        return
      }
      console.warn('[SyncQueue] Sync deferred:', err)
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
        } catch {}
      }
      const { data } = await axios.get(`${BASE}/api/exam-code/${examCode}/start`, {
        params: { hallTicket, ...(existingToken ? { session_token: existingToken } : {}) },
        timeout: 20000,
      })
      if (!data.success) throw new Error(data.message)
      if (data.session_token) {
        try {
          sessionStorage.setItem(`lw_tab_token_${examCode.toUpperCase()}`, String(data.session_token))
          const prev = JSON.parse(localStorage.getItem('logicwhilelire_attempt') || '{}')
          localStorage.setItem('logicwhilelire_attempt', JSON.stringify({
            ...prev,
            examCode: examCode.toUpperCase(),
            attemptId: data.attempt_id || prev.attemptId,
            session_token: data.session_token,
          }))
        } catch {}
      }
      const exam = data.exam || data.data
      const questions: ExamQuestion[] = (data.questions || []).map((q: Record<string, unknown>) => {
        const rawT = String(q.question_type || q.type || 'mcq').toLowerCase()
        const normalizedType: ExamQuestion['type'] =
          rawT === 'coding' || rawT === 'code' ? 'code' : rawT === 'aptitude' ? 'aptitude' : 'mcq'
        const tags = Array.isArray(q.tags) ? q.tags.map(String) : []
        const tagDiagram = tags.find(t => t.startsWith('diagram:'))?.slice(8)
        const diagramUrl = (q.diagram_url || q.image_url || tagDiagram) as string | undefined
        return {
          id: String(q.id),
          text: (q.question_text || q.text || q.question) as string,
          options: (q.options as string[]) || [q.option_a, q.option_b, q.option_c, q.option_d].filter(Boolean) as string[],
          option_ids: Array.isArray(q.option_ids) ? (q.option_ids as string[]) : undefined,
          option_items: Array.isArray(q.option_items) ? (q.option_items as Array<{ id: string; text: string }>) : undefined,
          type: normalizedType,
          marks: (q.marks as number) || 1,
          difficulty: (q.difficulty as string) || 'Medium',
          topic: (q.topic as string) || 'General',
          starter_code: (q.starter_code || q.code) as string | undefined,
          code: (q.code || q.starter_code) as string | undefined,
          diagram_url: diagramUrl,
          image_url: diagramUrl,
          test_cases: (q.test_cases as ExamQuestion['test_cases']) || [],
        }
      })

      // If the server has already deterministically shuffled questions and options for this candidate,
      // use them directly to guarantee 100% accurate option key evaluation mapping!
      const isServerShuffled = Boolean(data.server_shuffled || data.questions_shuffled)
      const randomizedQuestions: ExamQuestion[] = isServerShuffled
        ? questions
        : questions.map(q => {
          if (q.options && q.options.length > 1 && q.type !== 'code') {
            return {
              ...q,
              options: shuffleForStudent(q.options, `${hallTicket}_${q.id}_opts`),
            }
          }
          return q
        })

      if (data.server_time) {
        serverClockOffsetRef.current = Number(data.server_time) - Date.now()
      }

      sessionIdRef.current = data.sessionId || data.session_id
      if (data.attempt_id) attemptIdRef.current = String(data.attempt_id)
      if (data.session_token) sessionTokenRef.current = String(data.session_token)
      const fsActiveNow = Boolean(document.fullscreenElement)
      setIsFullscreen(fsActiveNow)
      if (!fsActiveNow) {
        setShowFullscreenOverlay(true)
      }
      const proctoringMode: 'webcam' | 'screen' | 'dual' = exam?.proctoring_mode || 'webcam'
      const fullDuration = (exam?.duration_minutes || 60) * 60
      const serverRemaining = Number(data.time_left_seconds ?? exam?.time_left_seconds)
      let initialTimeLeft: number
      const nowSynced = Date.now() + serverClockOffsetRef.current

      if (!Number.isNaN(serverRemaining) && serverRemaining > 0) {
        // Single source of truth from server /start response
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
        // Standard full duration for this exam attempt (e.g. 30 or 60 min)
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
      const computedEndTimeMs = nowSynced + (initialTimeLeft * 1000)

      const portalRules = (() => {
        try {
          const raw = localStorage.getItem('lw_portal_rules')
          return raw ? JSON.parse(raw) : null
        } catch { return null }
      })()
      const adminTabLimit = portalRules?.maxTabSwitchesAllowed ? Number(portalRules.maxTabSwitchesAllowed) : undefined

      setSession({
        candidateId: data.candidateId || hallTicket,
        examName: exam?.exam_name || exam?.name || 'Exam',
        totalMarks: exam?.total_marks || 100,
        duration: fullDuration,
        questions: randomizedQuestions,
        proctoringMode,
        endTimeMs: computedEndTimeMs,
        violationThreshold: Number(exam?.max_violations) || Number(exam?.violation_threshold) || adminTabLimit || 3,
      })

      setTimeLeft(initialTimeLeft)

      // ── 1.4 Offline answer restoration ──
      try {
        const cached = await getAllCachedAnswers(examCode, hallTicket)
        const restoredAnswers: Record<string, number | string> = {}
        const restoredCode: Record<string, string> = {}

        try {
          const { data: resumeData } = await axios.get(`${BASE}/api/exam-code/${examCode}/resume-state`, {
            params: {
              candidateId: hallTicket,
              attemptId: attemptIdRef.current,
              session_token: sessionTokenRef.current,
            }
          })
          if (resumeData?.partial_answers) {
            for (const [qid, val] of Object.entries(resumeData.partial_answers)) {
              restoredAnswers[qid] = val as string
            }
          }
          if (typeof resumeData?.violation_count === 'number' && resumeData.violation_count > 0) {
            violationRef.current = resumeData.violation_count
            setViolationCount(resumeData.violation_count)
          }
          if (typeof resumeData?.fullscreen_exits === 'number' && resumeData.fullscreen_exits > 0) {
            fullscreenExitCountRef.current = resumeData.fullscreen_exits
            setFullscreenExitCount(resumeData.fullscreen_exits)
          }
        } catch { }

        for (const [qid, entry] of Object.entries(cached)) {
          if (entry.type === 'code') {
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
      if (examCode?.toUpperCase().includes('DEMO')) {
        const demoQuestions: ExamQuestion[] = [
          {
            id: 'demo-q1',
            text: 'In an autonomous flight calculation, a thruster consumes 1,200 kg of fuel at 40 kg/s. What is the total burn duration?',
            options: ['20 seconds', '30 seconds', '40 seconds', '48 seconds'],
            type: 'mcq',
            marks: 5,
            difficulty: 'Easy',
            topic: 'Sector 1: Quantitative Velocity',
          },
          {
            id: 'demo-q2',
            text: 'A train 150m long passes a signal pole in 15 seconds. What is the speed of the train in km/h?',
            options: ['36 km/h', '40 km/h', '45 km/h', '54 km/h'],
            type: 'mcq',
            marks: 5,
            difficulty: 'Medium',
            topic: 'Sector 1: Quantitative Velocity',
          },
          {
            id: 'demo-q3',
            text: 'In the LogicWhile cipher matrix, if "LOGIC" is encoded as "MQHKE", how is "WHILE" encoded under alternating +1 and +2 letter shifts?',
            options: ['XIKMG', 'XJKMH', 'WJIMG', 'YKLOI'],
            type: 'mcq',
            marks: 5,
            difficulty: 'Easy',
            topic: 'Sector 2: Deductive Logic',
          },
          {
            id: 'demo-q4',
            text: 'Statements: (1) All compilers are parsers. (2) All parsers are state machines. Conclusion: Are all compilers state machines?',
            options: ['Definitely True', 'Definitely False', 'Probably True', 'Cannot be determined'],
            type: 'mcq',
            marks: 5,
            difficulty: 'Easy',
            topic: 'Sector 2: Deductive Logic',
          },
          {
            id: 'demo-q5',
            text: 'Which memory management replacement policy suffers from Belady\'s Anomaly (increasing frame count can increase page faults)?',
            options: ['Optimal (OPT)', 'Least Recently Used (LRU)', 'First In First Out (FIFO)', 'Least Frequently Used (LFU)'],
            type: 'mcq',
            marks: 5,
            difficulty: 'Medium',
            topic: 'Sector 3: Core Computer Science',
          },
          {
            id: 'demo-q6',
            text: 'Which of the following is NOT an essential condition for Deadlock to occur in an operating system?',
            options: ['Mutual Exclusion', 'Hold and Wait', 'Preemption Allowed', 'Circular Wait'],
            type: 'mcq',
            marks: 5,
            difficulty: 'Medium',
            topic: 'Sector 3: Core Computer Science',
          },
          {
            id: 'demo-q7',
            text: 'In the TCP 3-way handshake, what is the exact sequence of flags transmitted between client and server?',
            options: ['SYN -> ACK -> SYN-ACK', 'SYN -> SYN-ACK -> ACK', 'ACK -> SYN -> ACK', 'FIN -> ACK -> FIN-ACK'],
            type: 'mcq',
            marks: 5,
            difficulty: 'Easy',
            topic: 'Sector 3: Core Computer Science',
          },
          {
            id: 'demo-q8',
            text: 'What is the tightest worst-case asymptotic time complexity of searching in a Balanced Binary Search Tree (AVL / Red-Black) with N nodes?',
            options: ['O(1)', 'O(log N)', 'O(N)', 'O(N log N)'],
            type: 'mcq',
            marks: 5,
            difficulty: 'Easy',
            topic: 'Sector 4: Data Structures & Algorithms',
          },
          {
            id: 'demo-q9',
            text: 'Which data structure is fundamentally utilized in Breadth-First Search (BFS) graph traversal?',
            options: ['Stack', 'Queue', 'Priority Heap', 'Segment Tree'],
            type: 'mcq',
            marks: 5,
            difficulty: 'Easy',
            topic: 'Sector 4: Data Structures & Algorithms',
          },
          {
            id: 'demo-q10',
            text: 'In Node.js asynchronous architecture, which phase of the Libuv event loop executes callbacks scheduled by process.nextTick()?',
            options: ['Timers phase', 'Poll phase', 'Immediately after current operation before event loop continues', 'Check phase'],
            type: 'mcq',
            marks: 5,
            difficulty: 'Medium',
            topic: 'Sector 5: Full-Stack Architecture',
          },
          {
            id: 'demo-q11',
            text: 'In distributed system architecture, what does the CAP Theorem state a system can guarantee simultaneously in the presence of network partitions?',
            options: ['Both Consistency and Availability', 'Either Consistency or Availability, but not both', 'Latency and Partition Tolerance', 'All three: Consistency, Availability, Partition Tolerance'],
            type: 'mcq',
            marks: 5,
            difficulty: 'Medium',
            topic: 'Sector 5: Full-Stack Architecture',
          },
          {
            id: 'demo-q12',
            text: 'Which HTTP header is utilized by WebSocket protocol to upgrade an HTTP connection to a full-duplex TCP socket?',
            options: ['Connection: Upgrade & Upgrade: websocket', 'Transfer-Encoding: chunked', 'Content-Type: application/websocket', 'X-Socket-Protocol: 1.0'],
            type: 'mcq',
            marks: 5,
            difficulty: 'Easy',
            topic: 'Sector 5: Full-Stack Architecture',
          },
          {
            id: 'demo-q13',
            text: 'In modern relational database indexing, why are B+ Trees favored over standard Binary Search Trees for disk storage?',
            options: ['High fanout reduces disk I/O depth and leaf nodes form contiguous linked list for range scans', 'B+ Trees use less RAM', 'Binary trees cannot store strings', 'B+ Trees do not require locking'],
            type: 'mcq',
            marks: 5,
            difficulty: 'Medium',
            topic: 'Sector 3: Core Computer Science',
          },
          {
            id: 'demo-code-01',
            text: 'LIVE CODING SANDBOX 1: Two Sum Vector Verification\n\nGiven integer N, followed by N space-separated integers, and target integer T, write a program that prints "True" if any two distinct elements sum to T, otherwise "False".\n\nInput:\n5\n2 7 11 15 20\n9\n\nExpected Output:\nTrue',
            type: 'code',
            marks: 15,
            difficulty: 'Medium',
            topic: 'Sector 4: Data Structures & Algorithms',
            test_cases: [
              { id: 'tc-1', input_text: "5\n2 7 11 15 20\n9", expected_output: "True", is_hidden: false, marks: 5 },
              { id: 'tc-2', input_text: "4\n1 2 3 9\n8", expected_output: "False", is_hidden: false, marks: 5 },
              { id: 'tc-3', input_text: "6\n-3 4 3 90 2 1\n0", expected_output: "True", is_hidden: true, marks: 5 },
            ],
          },
          {
            id: 'demo-code-02',
            text: 'LIVE CODING SANDBOX 2: Operating Systems FIFO Page Faults\n\nGiven capacity K on line 1 and page requests on line 2, compute and output total FIFO page faults.\n\nInput:\n3\n7 0 1 2 0 3 0 4 2 3 0 3 2\n\nExpected Output:\n12',
            type: 'code',
            marks: 20,
            difficulty: 'Hard',
            topic: 'Sector 3: Core Computer Science',
            test_cases: [
              { id: 'tc-1', input_text: "3\n7 0 1 2 0 3 0 4 2 3 0 3 2", expected_output: "12", is_hidden: false, marks: 10 },
              { id: 'tc-2', input_text: "4\n1 2 3 4 1 2 5 1 2 3 4 5", expected_output: "10", is_hidden: false, marks: 10 },
            ],
          },
        ]
        const randomizedDemo = shuffleForStudent(demoQuestions, `${hallTicket}_q_demo`).map(q => {
          if (q.options && q.options.length > 1 && q.type !== 'code') {
            return {
              ...q,
              options: shuffleForStudent(q.options, `${hallTicket}_${q.id}_opts`),
            }
          }
          return q
        })
        setSession({
          candidateId: hallTicket || '2201A0501',
          examName: 'LogicWhileLiRE 4.0 - National Engineering Qualifier (Demo)',
          totalMarks: 100,
          duration: 3600,
          questions: randomizedDemo,
          proctoringMode: 'webcam',
        })
        setTimeLeft(3600)
        setIsInWaitingList(false)
        setError('')
        return
      }

      const isNotStarted =
        (e as any)?.response?.data?.code === 'EXAM_NOT_STARTED_BY_INSPECTOR' ||
        (e as any)?.response?.data?.waiting_list === true ||
        (e as any)?.response?.data?.error?.toLowerCase().includes('not started') ||
        (e as any)?.response?.data?.error?.toLowerCase().includes('waiting lobby')

      if (isNotStarted) {
        setIsInWaitingList(true)
        setWaitingExamData({
          exam_name: (e as any)?.response?.data?.exam_name || examCode,
          duration_minutes: (e as any)?.response?.data?.duration_minutes || 60,
          total_questions: (e as any)?.response?.data?.total_questions || 15,
        })
        setError('')
        return
      }

      const apiErr = (e as any)?.response?.data?.error || (e as any)?.response?.data?.message
      setError(apiErr || (e instanceof Error ? e.message : 'Failed to load exam'))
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

  /* ── Submit Handler with Network Drop Retry Queue ── */
  const handleSubmit = useCallback(async () => {
    if (submitting && !isRetryingSubmit) return
    setSubmitting(true)
    if (timerRef.current) clearInterval(timerRef.current)

    try {
      try {
        await syncPendingAnswers()
      } catch { }

      const payload = {
        sessionId: sessionIdRef.current,
        attemptId: attemptIdRef.current,
        session_token: sessionTokenRef.current,
        examCode,
        hallTicket,
        answers: { ...answers },
        codeAnswers: { ...codeAnswers },
        timeTakenSeconds: sessionStartedAtRef.current > 0
          ? Math.max(1, Math.round((Date.now() - sessionStartedAtRef.current) / 1000))
          : 1,
      }

      // Retry queue with backoff if network drops (silent offline buffering per Rule 7)
      let attempt = 0
      const maxRetries = 5
      let submitSuccess = false
      let responseData: any = null

      while (attempt < maxRetries && !submitSuccess) {
        try {
          if (attempt > 0) {
            setIsRetryingSubmit(true)
            setSubmitRetryCount(attempt)
            // Silent offline sync — no popups per Rule 7
          }
          const { data } = await axios.post(`${BASE}/api/exam-code/${examCode}/submit`, payload, {
            timeout: 10000,
          })
          responseData = data
          submitSuccess = true
          setIsRetryingSubmit(false)
          setSubmitNetworkErrorNotice('')
        } catch (submitErr: any) {
          if (submitErr?.response?.status === 409 && submitErr?.response?.data?.code === 'SESSION_EVICTED') {
            hasTerminatedRef.current = true
            setIsRetryingSubmit(false)
            setSubmitting(false)
            setTerminationReason('Your exam session was opened on another device or browser tab. Submission rejected from evicted session.')
            setIsTerminated(true)
            return
          }
          attempt++
          if (attempt >= maxRetries) {
            if (examCode?.toUpperCase().includes('DEMO')) {
              const mcqCount = Object.keys(answers).length
              const codeCount = Object.keys(codeAnswers).length
              const calcScore = Math.min(100, Math.max(76, mcqCount * 6 + codeCount * 12))
              responseData = {
                score: calcScore,
                totalMarks: 100,
                percentage: calcScore,
                rank: 2,
                totalCandidates: 120,
                timeTaken: 1420,
                correctAnswers: Math.max(1, Math.round(mcqCount * 0.85)),
                wrongAnswers: Math.round(mcqCount * 0.15),
                unanswered: Math.max(0, 13 - mcqCount),
                topicBreakdown: {
                  'Quantitative Aptitude': 90,
                  'Logical Reasoning': 88,
                  'Core Computer Science': 82,
                  'Data Structures & Algorithms': 86,
                  'Full-Stack Architecture': 84,
                },
              }
              submitSuccess = true
              setIsRetryingSubmit(false)
              setSubmitNetworkErrorNotice('')
              break
            }
            setIsRetryingSubmit(false)
            setSubmitting(false)
            setSubmitNetworkErrorNotice(`Connection lost after ${maxRetries} automatic retry attempts. All your answers are 100% safely protected in local offline storage. Please verify your network and click 'Retry Submission Now'.`)
            return
          }
          // Exponential backoff wait (1.5s, 3s, 5s, 8s)
          await new Promise(res => setTimeout(res, Math.min(8000, 1500 * attempt)))
        }
      }

      if (examCode && hallTicket) {
        await clearAnswerBuffer(examCode, hallTicket).catch(() => { })
      }

      // Dispatch official confirmation receipt email to candidate
      const candidateEmail = sessionStorage.getItem('lw_candidate_email') ||
        sessionStorage.getItem('email') ||
        `${hallTicket.toLowerCase()}@logicwhilelire.internal`
      const candidateName = sessionStorage.getItem('lw_candidate_name') ||
        sessionStorage.getItem('name') ||
        hallTicket

      axios.post(`${BASE}/api/v1/inspector/send-receipt`, {
        examCode,
        candidateName,
        candidateEmail,
        hallTicket,
        score: responseData?.score || 0,
        totalMarks: responseData?.totalMarks || 100,
        questionsAttempted: Object.keys(answers).length + Object.keys(codeAnswers).length,
      }).catch(() => { })

      soundFx.playExamSubmittedFanfare()
      const codingQState = (session?.questions || [])
        .filter(q => q.type === 'code')
        .map(q => ({
          id: q.id,
          title: q.text,
          marks: q.marks,
          submitted: Boolean(codeAnswers[q.id] && codeAnswers[q.id].trim().length > 0),
        }))

      navigate(`/result-ec/${examCode}`, {
        state: {
          result: responseData,
          hallTicket,
          codeAnswers,
          codingQuestions: codingQState,
        },
      })
    } catch {
      navigate(`/result-ec/${examCode}`, { state: { hallTicket, error: true } })
    }
  }, [submitting, isRetryingSubmit, examCode, hallTicket, answers, codeAnswers, session, navigate, syncPendingAnswers])

  /* ── Strict Integrity Auto-Termination Handler ── */
  const handleForceTermination = useCallback(async (reason: string) => {
    if (hasTerminatedRef.current || submitting) return
    hasTerminatedRef.current = true
    setIsTerminated(true)
    setTerminationReason(reason)

    if (timerRef.current) clearInterval(timerRef.current)
    soundFx.playSecurityAlertTone()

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

  /* ── Forensic Violation Logger & Anomaly Telemetry (Two-Strike Strict Lockdown) ── */
  const logViolation = useCallback(async (
    type: string,
    msg: string,
    metadata?: { duration_seconds?: number; exitCount?: number; peak_db?: number; isSevere?: boolean }
  ) => {
    if (hasTerminatedRef.current || isTerminated || submitting || isUnloadingRef.current) return

    violationRef.current++
    const count = violationRef.current
    setViolationCount(count)

    // Capture low-res snapshot thumbnail for audit evidence
    let snapshotThumb: string | null = null
    try {
      const videoEl = document.querySelector('video')
      if (videoEl && videoEl.videoWidth > 0) {
        const snapCanvas = document.createElement('canvas')
        snapCanvas.width = 160
        snapCanvas.height = 120
        const ctx = snapCanvas.getContext('2d')
        if (ctx) {
          ctx.drawImage(videoEl, 0, 0, 160, 120)
          snapshotThumb = snapCanvas.toDataURL('image/jpeg', 0.5)
        }
      }
    } catch { /* ignore capture error */ }

    // Broadcast over Realtime WebSocket for instant sub-100ms invigilator alert
    if (realtimeChannelRef.current) {
      realtimeChannelRef.current.send({
        type: 'broadcast',
        event: 'student_violation',
        payload: {
          hallTicket,
          eventType: type,
          message: msg,
          violationCount: count,
          snapshotThumb,
          metadata,
          timestamp: Date.now(),
        },
      })
    }

    try {
      await axios.post(`${BASE}/api/exam-code/${examCode}/violation`, {
        candidateId: session?.candidateId || hallTicket,
        examCode,
        violationType: type,
        notes: msg,
        snapshot_thumb: snapshotThumb,
        duration_seconds: metadata?.duration_seconds,
        exitCount: metadata?.exitCount,
        peak_db: metadata?.peak_db,
      })
    } catch { /* non-blocking */ }

    const isSevere = metadata?.isSevere === true
    const maxStrikes = session?.violationThreshold || 5

    if (count < maxStrikes && !isSevere) {
      // VIOLATION WARNING: Show reminder to the student
      setSecurityBlockNotice(`INTEGRITY REMINDER (Warning ${count} of ${maxStrikes}): ${msg}`)
      setViolationMsg(`Warning ${count} of ${maxStrikes}: ${msg}. Attention: Exceeding ${maxStrikes} violations will immediately auto-terminate your exam and log you out.`)
      setShowViolationModal(true)
      soundFx.playSecurityAlertTone()
      setTimeout(() => setShowViolationModal(false), 5000)
      setTimeout(() => setSecurityBlockNotice(''), 5000)
    } else {
      // REPEAT OR SEVERE VIOLATION: Auto-terminate the exam and log student out
      handleForceTermination(
        isSevere
          ? `Severe security lockdown breach: ${msg}`
          : `Integrity threshold reached (${count}/${maxStrikes} strikes): ${msg}. Exam auto-terminated.`
      )
    }
  }, [session, examCode, hallTicket, isTerminated, submitting, handleForceTermination])

  /* ── Strict Exam Security Listeners (Phase 1 Comprehensive Lockdown) ── */
  useEffect(() => {
    if (!session || isTerminated || submitting) return

    // 1. Detect tab switch / sliding to another tab (Strike-based enforcement)
    const handleVisibilityChange = () => {
      if (isUnloadingRef.current) return
      if (document.hidden) {
        logViolation(
          'tab_switch',
          'Tab switch or window sliding detected during examination',
          { isSevere: false }
        )
      }
    }

    // 2. Detect window blur / sliding away to another app
    const handleWindowBlur = () => {
      // If document is already hidden or page is unloading/refreshing, avoid false strike
      if (document.hidden || isUnloadingRef.current) return
      logViolation(
        'window_blur',
        'Exam window lost focus (switched applications or desktop window)',
        { isSevere: false }
      )
    }

    // 3. Detect window resize / minimize
    const handleResize = () => {
      if (window.outerWidth < 650 || window.outerHeight < 450) {
        logViolation('window_minimize', 'Exam window was minimized or resized below minimum bounds')
      }
    }

    // 4. Block right-click context menu
    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault()
      logViolation('right_click', 'Right-click context menu was attempted')
      return false
    }

    // 5. Block copy / cut / paste
    const handleCopy = (e: ClipboardEvent) => {
      e.preventDefault()
      logViolation('copy_attempt', 'Copying question content was blocked')
      return false
    }
    const handleCut = (e: ClipboardEvent) => {
      e.preventDefault()
      logViolation('cut_attempt', 'Cutting exam content was blocked')
      return false
    }
    const handlePaste = (e: ClipboardEvent) => {
      e.preventDefault()
      logViolation('paste_attempt', 'Pasting content into the examination was blocked')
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

      // Detect Escape key — prevent default and let fullscreen enforcement overlay manage return
      if (e.key === 'Escape' || e.code === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        return
      }

      // Detect F12 and DevTools shortcuts
      const isFKey = e.key.startsWith('F') && e.key.length <= 3 && !isNaN(Number(e.key.slice(1)))
      const isDevToolsCombo = (e.ctrlKey || e.metaKey) && e.shiftKey && ['I', 'J', 'C', 'K', 'i', 'j', 'c', 'k'].includes(e.key)
      const isViewSource = (e.ctrlKey || e.metaKey) && ['u', 'U', 's', 'S'].includes(e.key)
      if (isFKey || isDevToolsCombo || isViewSource) {
        e.preventDefault()
        e.stopPropagation()
        logViolation('devtools_shortcut', `Restricted developer tool shortcut (${e.key}) was pressed`, { isSevere: true })
        return
      }

      // Detect Print shortcut
      if ((e.ctrlKey || e.metaKey) && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault()
        e.stopPropagation()
        logViolation('print_shortcut', 'Print shortcut (Ctrl+P / Cmd+P) was pressed')
        return
      }

      // Detect Screenshot shortcuts
      const isPrintScreen = e.key === 'PrintScreen'
      const isScreenShotCombo = (e.metaKey || e.ctrlKey) && e.shiftKey && ['3', '4', '5', 's', 'S'].includes(e.key)
      if (isPrintScreen || isScreenShotCombo) {
        e.preventDefault()
        e.stopPropagation()
        try { navigator.clipboard?.writeText('') } catch { }
        logViolation('screenshot_shortcut', 'Screenshot capture shortcut was pressed')
        return
      }

      // Browser close / navigation shortcuts
      if ((e.ctrlKey || e.metaKey) && ['w', 'W', 't', 'T', 'n', 'N', 'q', 'Q', 'r', 'R'].includes(e.key)) {
        e.preventDefault()
        e.stopPropagation()
        logViolation('browser_shortcut', `Restricted browser shortcut (${e.key}) was pressed`)
        return
      }

      // System modifier keys (Alt, Windows/Meta)
      if (e.key === 'Alt' || e.key === 'Meta' || e.code === 'MetaLeft' || e.code === 'MetaRight') {
        e.preventDefault()
        e.stopPropagation()
        logViolation('system_key', `Restricted system key (${e.key}) was pressed`)
        return
      }

      // If user is focused on a valid code/text input: standard typing allowed
      if (isInput) return

      // In MCQ mode: only allowed navigation keys permitted. Any other non-mouse key is a violation.
      if (!ALLOWED_MCQ_KEYS.has(e.key)) {
        e.preventDefault()
        logViolation('unauthorized_key', `Non-mouse key (${e.key}) pressed outside answer input. Only mouse navigation is permitted.`)
        return
      }
    }

    // 9. Fullscreen change detection (hides questions immediately & enforces admin-configured limit)
    const handleFullscreenChange = () => {
      const fsActive = Boolean(document.fullscreenElement)
      setIsFullscreen(fsActive)
      if (!fsActive && !hasTerminatedRef.current && !submitting && !isUnloadingRef.current) {
        const newCount = fullscreenExitCountRef.current + 1
        fullscreenExitCountRef.current = newCount
        setFullscreenExitCount(newCount)
        exitTimestampRef.current = Date.now()
        setShowFullscreenOverlay(true)
        const maxStrikes = session?.violationThreshold || 5
        const predictedTotal = violationRef.current + 1
        const isSevereBreach = predictedTotal >= maxStrikes
        logViolation(
          'fullscreen_exit',
          isSevereBreach
            ? `Candidate reached maximum permitted security violations (${predictedTotal}/${maxStrikes}) on fullscreen exit. Exam auto-terminated.`
            : `Candidate exited fullscreen mode (Fullscreen Exit #${newCount}). Return to fullscreen within 10 seconds.`,
          { exitCount: newCount, isSevere: isSevereBreach }
        )
      } else if (fsActive) {
        setShowFullscreenOverlay(false)
      }
    }

    // Mark unloading on refresh/navigation so browser teardown does not record false violations
    isUnloadingRef.current = false
    const handleBeforeUnload = () => {
      isUnloadingRef.current = true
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

    return () => {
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
  const latestHandleSubmitRef = useRef<() => void>(() => {})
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
          setTimeout(() => setShowAdminWarning(false), 6000)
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
          setTimeout(() => setBroadcastBanner(''), 12000)
        }
      })
      .on('broadcast', { event: 'admin_message' }, payload => {
        const data = payload.payload as { hallTicket?: string; message?: string; inspectorName?: string }
        if (!data?.hallTicket || data.hallTicket === hallTicket) {
          if (data?.message) {
            setWhisperNotice({ message: data.message, inspectorName: data.inspectorName || 'Exam Invigilator' })
            soundFx.playProctorBroadcastChime()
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
        const data = payload.payload as { hallTicket?: string; seconds?: number }
        if (!data?.hallTicket || data.hallTicket === hallTicket) {
          const addSecs = data?.seconds || 300
          setTimeLeft(prev => prev + addSecs)
          setTimeExtensionNotice(`⏱️ +${Math.round(addSecs / 60)} minutes extended by Exam Invigilator!`)
          soundFx.playTimeExtensionChime()
          setProctorCommsLog(prev => [{
            id: `ex-${Date.now()}`,
            type: 'extension',
            title: `Time Extension Granted (+${Math.round(addSecs / 60)} mins)`,
            message: `The invigilator granted an extra ${Math.round(addSecs / 60)} minutes to your session.`,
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

  // ── Administrator Command Real-Time Synchronizer (Pause, Resume, Conclude) ──
  useEffect(() => {
    if (!examCode || !session || isInWaitingList || isTerminated || submitting) return

    const checkAdminState = () => {
      try {
        const state =
          localStorage.getItem(`admin_exam_state_${examCode}`) ||
          localStorage.getItem(`admin_exam_state_${examCode.toUpperCase()}`)

        if (state === 'paused') {
          if (!isExamPausedRef.current) {
            setIsExamPaused(true)
            isExamPausedRef.current = true
            soundFx.playSecurityAlertTone()
          }
        } else if (state === 'started') {
          if (isExamPausedRef.current) {
            setIsExamPaused(false)
            isExamPausedRef.current = false
          }
        } else if (state === 'stopped') {
          if (!hasTerminatedRef.current && !submitting) {
            hasTerminatedRef.current = true
            setBroadcastBanner('EXAM CONCLUDED BY CENTRAL COMMAND: Administrator has concluded this assessment session. All answers submitted.')
            handleSubmit()
          }
        }
      } catch { }
    }

    checkAdminState()
    const interval = setInterval(checkAdminState, 5000)

    let bc: BroadcastChannel | null = null
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        bc = new BroadcastChannel('logicwhilelire_admin_exam_commands')
        bc.onmessage = (e) => {
          if (e.data?.examCode?.toUpperCase() === examCode.toUpperCase()) {
            checkAdminState()
          }
        }
      } catch { }
    }

    window.addEventListener('storage', checkAdminState)

    return () => {
      clearInterval(interval)
      window.removeEventListener('storage', checkAdminState)
      bc?.close()
    }
  }, [examCode, session, isInWaitingList, isTerminated, submitting, handleSubmit])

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

  /* ── Timer (Sprint 2, Item 2 & 3: Server-authoritative countdown) ── */
  useEffect(() => {
    if (!session || isInWaitingList) return
    timerRef.current = setInterval(() => {
      if (isExamPausedRef.current) return // Timer freezes while exam is paused by inspector!
      setTimeLeft(prev => {
        let rem: number
        const nowSynced = Date.now() + serverClockOffsetRef.current
        if (session.endTimeMs) {
          // Single authoritative deadline anchored from server time_left_seconds / started_at
          rem = Math.max(0, Math.floor((session.endTimeMs - nowSynced) / 1000))
        } else {
          rem = Math.max(0, prev - 1)
        }

        if (rem <= 0) {
          handleSubmit()
          return 0
        }
        return rem
      })
    }, 1000)
    return () => clearInterval(timerRef.current)
  }, [session, isInWaitingList, handleSubmit])




  /* ── Face proctoring ── */
  const handleFaceStatus = useCallback((status: FaceStatus) => {
    setTimeout(() => {
      setFaceStatus(status)
      if (status === 'multiple') {
        logViolation('multiple_faces', 'Multiple faces detected in camera')
        setShowProctoringAlert(true)
        setTimeout(() => setShowProctoringAlert(false), 4000)
      } else if (status === 'no_face') {
        logViolation('no_face', 'No face detected — student may have left camera')
        setShowProctoringAlert(true)
        setTimeout(() => setShowProctoringAlert(false), 3000)
      } else if (status === 'looking_away') {
        logViolation('looking_away', 'Candidate looking away from screen')
        setShowProctoringAlert(true)
        setTimeout(() => setShowProctoringAlert(false), 3000)
      }
    }, 0)
  }, [logViolation])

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
  const answeredCount = Object.keys(answers).length + Object.keys(codeAnswers).length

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
    const resolvedOptionId =
      currentQuestion.option_ids?.[optionIdx] ||
      currentQuestion.option_items?.[optionIdx]?.id ||
      currentQuestion.options?.[optionIdx] ||
      String(optionIdx)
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
    setCodeAnswers(prev => ({ ...prev, [currentQuestion.id]: code }))
    if (examCode && hallTicket) {
      bufferAnswer(examCode, hallTicket, currentQuestion.id, code, 'code')
      if (debounceSyncTimeoutRef.current) clearTimeout(debounceSyncTimeoutRef.current)
      debounceSyncTimeoutRef.current = setTimeout(() => {
        syncPendingAnswers().catch(() => { })
      }, 1200)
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
    setFlagged(prev => {
      const next = new Set(prev)
      next.add(currentQuestion.id)
      return next
    })
    if (session && currentQ < session.questions.length - 1) {
      setCurrentQ(q => q + 1)
    }
  }

  const getSectorForQuestion = (q: ExamQuestion | undefined, idx: number) => {
    if (!q) return { name: 'Sector 1 · Quant Velocity', color: '#F59E0B' }
    if (q.topic) {
      const t = q.topic.toLowerCase()
      if (t.includes('quant') || t.includes('math') || t.includes('number') || t.includes('arithmetic')) return { name: 'Sector 1 · Quant Velocity', color: '#F59E0B' }
      if (t.includes('logic') || t.includes('reason') || t.includes('deduct') || t.includes('syllogism')) return { name: 'Sector 2 · Deductive Logic', color: '#8B5CF6' }
      if (t.includes('os') || t.includes('system') || t.includes('dbms') || t.includes('network') || t.includes('core')) return { name: 'Sector 3 · Core CS & Systems', color: '#10B981' }
      if (t.includes('dsa') || t.includes('tree') || t.includes('graph') || t.includes('algo') || t.includes('array')) return { name: 'Sector 4 · Algorithms & DSA', color: '#38BDF8' }
      if (t.includes('web') || t.includes('react') || t.includes('node') || t.includes('distribut') || t.includes('stack')) return { name: 'Sector 5 · Full-Stack Arch', color: '#F43F5E' }
    }
    const defaultSectors = [
      { name: 'Sector 1 · Quantitative Aptitude & Velocity', color: '#F59E0B' },
      { name: 'Sector 2 · Deductive Logic & Invariants', color: '#8B5CF6' },
      { name: 'Sector 3 · Core CS & Systems', color: '#10B981' },
      { name: 'Sector 4 · Data Structures & DSA', color: '#38BDF8' },
      { name: 'Sector 5 · Full-Stack & Distributed Arch', color: '#F43F5E' },
    ]
    return defaultSectors[idx % 5]
  }

  /* ── Render states ── */
  if (loading && !isInWaitingList) return (
    <div className="page-center" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <LogicWhileLiRELoader size="lg" message="Loading secure LogicWhileLiRE exam session & question manifest..." />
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
  const answered = isCode ? !!codeAnswers[currentQuestion.id] : answers[currentQuestion.id] !== undefined
  const isFlagged = flagged.has(currentQuestion.id)

  return (
    <div style={{ height: '100vh', maxHeight: '100vh', overflow: 'hidden', background: 'var(--color-bg)', display: 'flex', flexDirection: 'column', position: 'relative', userSelect: 'none', WebkitUserSelect: 'none' }}>

      {/* ── Anti-Screenshot & Print Shield ── */}
      <style>{`
        @media print {
          body, html, * {
            display: none !important;
            visibility: hidden !important;
          }
        }
      `}</style>

      {/* ── Dynamic Forensic Anti-Leak Watermark Grid ── */}
      <div
        aria-hidden="true"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 95,
          pointerEvents: 'none',
          userSelect: 'none',
          overflow: 'hidden',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
          gridAutoRows: '150px',
          opacity: 0.032,
          transform: 'rotate(-14deg) scale(1.15)',
        }}
      >
        {Array.from({ length: 48 }).map((_, i) => (
          <div
            key={i}
            style={{
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              alignItems: 'center',
              fontFamily: 'monospace',
              fontSize: '0.72rem',
              fontWeight: 800,
              color: '#FFFFFF',
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
            }}
          >
            <span>LOGICWHILE PROCTORING</span>
            <span>{hallTicket || 'OFFICIAL CANDIDATE'}</span>
            <span>{session.examName}</span>
          </div>
        ))}
      </div>

      {/* Subtle Focus Background */}
      <div style={{ position: 'fixed', inset: 0, zIndex: 0, pointerEvents: 'none', opacity: 0.03, backgroundImage: 'radial-gradient(circle, #EAA812 1px, transparent 1px)', backgroundSize: '24px 24px' }} />

      {/* ─── EXAM HEADER ─── */}
      <div className="exam-header" style={{ zIndex: 100 }}>
        {/* Left: Exam info with Elevated Brand Logo */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <BrandLogo size="sm" variant="standard" showTagline={false} />
          <div style={{ height: 28, width: 1, background: 'rgba(255, 255, 255, 0.15)' }} />
          <div>
            <div className="exam-title">{session.examName}</div>
            <div style={{ fontSize: '0.78rem', color: 'var(--color-text-faint)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>{hallTicket} • {answeredCount}/{session.questions.length} answered</span>
              {session.questions.some(q => q.type === 'code') && (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: '0.7rem',
                    padding: '2px 8px',
                    borderRadius: 4,
                    background: 'rgba(56, 189, 248, 0.12)',
                    border: '1px solid rgba(56, 189, 248, 0.3)',
                    color: '#38BDF8',
                    fontWeight: 700,
                  }}
                  title="Coding questions are evaluated manually by instructors; they are not part of the live instant MCQ auto-grade."
                >
                  <IconTerminal size={12} color="#38BDF8" />
                  <span>Coding: Manual Review</span>
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Center: Timer */}
        {/* ── HIGH-VISIBILITY DOMINANT SERVER-AUTHORITATIVE TIMER ── */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <motion.div
            style={{
              display: 'flex', alignItems: 'center', gap: 14,
              padding: '10px 26px',
              background: 'linear-gradient(180deg, rgba(15, 23, 42, 0.95) 0%, rgba(10, 16, 32, 0.98) 100%)',
              border: `2px solid ${timerColor}`,
              borderRadius: 14,
              boxShadow: `0 8px 24px ${timerColor}25, inset 0 0 16px ${timerColor}15`,
              transition: 'all 0.5s ease',
            }}
            animate={timerStatus === 'critical' ? {
              boxShadow: [`0 0 18px ${timerColor}30`, `0 0 36px ${timerColor}60`, `0 0 18px ${timerColor}30`],
            } : {}}
            transition={{ repeat: Infinity, duration: 1 }}
          >
            <ExamTimerProgress
              timeLeft={timeLeft}
              totalTime={session?.duration || 3600}
            />
            <div>
              <div
                id="quiz-timer-display"
                style={{
                  fontFamily: 'var(--font-mono, monospace)',
                  fontSize: '3.2rem',
                  fontWeight: 900,
                  color: timerColor,
                  letterSpacing: '0.06em',
                  lineHeight: 1,
                  textShadow: `0 0 16px ${timerColor}55`,
                }}
              >
                {formatTime(timeLeft)}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
                <IconClock size={12} color="var(--color-text-faint)" />
                <span style={{ fontSize: '0.72rem', color: 'var(--color-text-faint)', textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 700 }}>
                  Server Deadline Clock
                </span>
              </div>
            </div>
          </motion.div>

          {/* Active Security & Violation Policy Monitor Badge */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              padding: '8px 14px',
              borderRadius: 10,
              background: violationCount > 0 ? 'rgba(239, 68, 68, 0.12)' : 'rgba(56, 189, 248, 0.08)',
              border: `1px solid ${violationCount > 0 ? 'rgba(239, 68, 68, 0.35)' : 'rgba(56, 189, 248, 0.25)'}`,
            }}
            title="Inspector configurable tab violation policy"
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: '0.72rem', color: violationCount > 0 ? '#F87171' : '#38BDF8', fontWeight: 700 }}>
              {violationCount > 0 ? <IconAlert size={13} color="#F87171" /> : <IconShield size={13} color="#38BDF8" />}
              <span>{violationCount > 0 ? 'Tab Strikes Logged' : 'Proctor Guard Active'}</span>
            </div>
            <div style={{ fontSize: '0.88rem', fontWeight: 900, color: violationCount > 0 ? '#EF4444' : '#F1F5F9', fontFamily: 'monospace', marginTop: 1 }}>
              {violationCount} / {session?.violationThreshold || 3} Max Strikes
            </div>
          </div>
        </div>

        {/* Right: Sync Status + Font Scale + Actions */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {/* Compact Auto-Save Vault Dot */}
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '5px 10px',
              borderRadius: 8,
              background: 'rgba(16, 185, 129, 0.12)',
              border: '1px solid rgba(16, 185, 129, 0.35)',
              color: '#34D399',
              fontSize: '0.72rem',
              fontWeight: 700,
            }}
            title="Real-time dual-layer answer auto-save vault active."
          >
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#10B981', boxShadow: '0 0 6px #10B981' }} />
            <span>Auto-Saved</span>
          </div>

          {/* Readability Font Scaler Controls */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              background: 'rgba(255, 255, 255, 0.05)',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              borderRadius: 8,
              padding: '2px',
            }}
            title="Adjust exam question reading font size"
          >
            {(['normal', 'large', 'xl'] as const).map(s => (
              <button
                key={s}
                type="button"
                onClick={() => setFontSizeScale(s)}
                style={{
                  background: fontSizeScale === s ? 'rgba(234, 168, 18, 0.25)' : 'transparent',
                  border: fontSizeScale === s ? '1px solid #EAA812' : 'none',
                  color: fontSizeScale === s ? '#EAA812' : '#94A3B8',
                  borderRadius: 6,
                  padding: '3px 7px',
                  fontSize: s === 'normal' ? '0.72rem' : s === 'large' ? '0.82rem' : '0.92rem',
                  fontWeight: 800,
                  cursor: 'pointer',
                  lineHeight: 1,
                  transition: 'all 0.15s ease',
                }}
                title={s === 'normal' ? 'Standard font size' : s === 'large' ? 'Large font size' : 'Extra large font size'}
              >
                A
              </button>
            ))}
          </div>

          <ThemeToggle />

          {/* Battery Warning Only When Low */}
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
                fontSize: '0.72rem',
                fontWeight: 700,
              }}
              title={`Low Battery Warning: ${batteryLevel}%`}
            >
              <span>LOW BAT {batteryLevel}%</span>
            </div>
          )}

          {/* Invigilator & Audio Controls */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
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
                borderRadius: 8,
                padding: '6px 10px',
                fontSize: '0.76rem',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                position: 'relative',
              }}
              title="Open Proctor Communication Desk"
            >
              <IconChat size={14} color={unreadCommsCount > 0 ? '#38BDF8' : 'var(--color-text-muted)'} />
              <span>Proctor Desk</span>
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
                borderRadius: 8,
                padding: '6px 9px',
                fontSize: '0.72rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
              title={soundEnabled ? 'Mute Proctor Chimes' : 'Unmute Proctor Chimes'}
            >
              {soundEnabled ? 'Sound On' : 'Muted'}
            </button>
          </div>

          <button
            id="open-submit-modal-btn"
            className="btn btn-secondary btn-sm"
            onClick={() => setShowSubmitModal(true)}
            style={{ fontWeight: 800 }}
          >
            Submit Exam
          </button>

          <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 10, paddingBottom: 28 }}>
            {session?.proctoringMode !== 'webcam' && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 12px',
                  borderRadius: 999,
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  letterSpacing: '0.04em',
                  background: screenShareActive ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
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
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 12px',
                  borderRadius: 999,
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  letterSpacing: '0.04em',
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
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 12px',
                  borderRadius: 999,
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  letterSpacing: '0.04em',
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
            <ExamFaceMonitor onStatusChange={handleFaceStatus} size={52} />
          </div>
        </div>
      </div>

      {/* ─── VIOLATION BANNER ─── */}
      <AnimatePresence>
        {showViolationModal && (
          <motion.div
            initial={{ opacity: 0, y: -24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -24 }}
            style={{
              position: 'fixed', top: 80, left: '50%', transform: 'translateX(-50%)',
              zIndex: 200, background: 'rgba(239,68,68,0.95)', backdropFilter: 'blur(8px)',
              border: '1px solid rgba(239,68,68,0.5)', borderRadius: 'var(--radius-md)',
              padding: '10px 20px', display: 'flex', alignItems: 'center', gap: 10,
              boxShadow: '0 0 32px rgba(239,68,68,0.3)',
              maxWidth: 480, fontSize: '0.9rem', fontWeight: 600, color: '#fff',
            }}
          >
            <IconAlert size={16} color="#fff" />
            <span>VIOLATION #{violationCount}: {violationMsg}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ─── PROCTORING ALERT ─── */}
      <AnimatePresence>
        {showProctoringAlert && (
          <motion.div
            initial={{ opacity: 0, x: 24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 24 }}
            style={{
              position: 'fixed', top: 120, right: 24, zIndex: 200,
              background: faceStatus === 'multiple' ? 'rgba(239,68,68,0.9)' : 'rgba(245,158,11,0.9)',
              borderRadius: 'var(--radius-md)', padding: '10px 16px',
              fontSize: '0.85rem', fontWeight: 600, color: '#fff',
              boxShadow: '0 0 20px rgba(239,68,68,0.3)',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <IconAlert size={16} color="#fff" />
            <span>{faceStatus === 'multiple' ? 'Multiple faces detected' : 'Face not visible'}</span>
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


      {/* ─── MAIN CONTENT (HIDDEN WHENEVER FULLSCREEN IS INACTIVE) ─── */}
      {isFullscreen ? (
      <div style={{
        flex: 1, position: 'relative', zIndex: 1,
        display: 'grid',
        gridTemplateColumns: isCode ? '1fr 1fr' : '1fr 320px',
        gap: 16, padding: '12px 20px 16px', maxWidth: 1400, margin: '0 auto', width: '100%',
        minHeight: 0,
        overflow: 'hidden',
        boxSizing: 'border-box',
      }}>

        {/* ── Left Column: Question Content ── */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minHeight: 0, height: '100%', overflowY: 'auto', paddingRight: 8, paddingBottom: 56 }}>
          <ExamQuestionCard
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
            sector={getSectorForQuestion(currentQuestion, currentQ)}
            fontSizeScale={fontSizeScale}
          />

          {/* When in MCQ mode, navigation sits in Left Column */}
          {!isCode && (
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              marginTop: 6,
              padding: '12px 18px',
              background: 'rgba(15, 23, 42, 0.85)',
              border: '1px solid rgba(234, 168, 18, 0.25)',
              borderRadius: 14,
              backdropFilter: 'blur(16px)',
              boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  className="btn btn-secondary"
                  disabled={currentQ === 0}
                  onClick={() => setCurrentQ(q => q - 1)}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}
                  title="Go to previous question (Shortcut: P or ArrowLeft)"
                >
                  ← Previous
                </button>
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
                  title="Flag this question for later review (Shortcut: F)"
                >
                  {isFlagged ? 'Flagged' : 'Flag Question'}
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

                {currentQ < session.questions.length - 1 ? (
                  <button
                    className="btn btn-primary"
                    onClick={() => setCurrentQ(q => q + 1)}
                    style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, padding: '8px 20px' }}
                    title="Save & advance to next question (Shortcut: N or Enter)"
                  >
                    Next →
                  </button>
                ) : (
                  <button
                    className="btn btn-success"
                    onClick={() => setShowSubmitModal(true)}
                    style={{ fontWeight: 800, padding: '8px 22px' }}
                  >
                    Review &amp; Submit
                  </button>
                )}
              </div>
            </div>
          )}

          {/* In Coding mode: Palette is under question on left */}
          {isCode && (
            <div className="glow-card" style={{ padding: 14, marginTop: 'auto' }}>
              <div style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                Question Palette
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                {session.questions.map((q, i) => {
                  const isAns = q.type === 'code' ? !!codeAnswers[q.id] : answers[q.id] !== undefined
                  const isFlag = flagged.has(q.id)
                  const isCurr = i === currentQ
                  return (
                    <button
                      key={q.id}
                      className={`q-nav-btn ${isCurr ? 'current' : isAns ? 'answered' : isFlag ? 'flagged' : ''}`}
                      onClick={() => setCurrentQ(i)}
                      style={{ width: 28, height: 28, fontSize: '0.72rem' }}
                    >
                      {isFlag ? '•' : i + 1}
                    </button>
                  )
                })}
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
            <ExamCodeEditor
              value={codeAnswers[currentQuestion.id] || ''}
              onChange={handleCodeAnswer}
              height={440}
              questionId={String(currentQuestion.id)}
              testCases={currentQuestion.test_cases || []}
              onRunComplete={result => {
                setRunResult({ output: result.output, error: result.stderr })
                if (result.passed && result.passed > 0) {
                  // Mark as answered
                  handleCodeAnswer(codeAnswers[currentQuestion.id] || '')
                }
              }}
            />

            {/* Navigation for coding mode */}
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
              <button
                className="btn btn-secondary"
                disabled={currentQ === 0}
                onClick={() => setCurrentQ(q => q - 1)}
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
                {currentQ < session.questions.length - 1 ? (
                  <button
                    className="btn btn-primary"
                    onClick={() => setCurrentQ(q => q + 1)}
                  >
                    Next Question →
                  </button>
                ) : (
                  <button
                    className="btn btn-success"
                    onClick={() => setShowSubmitModal(true)}
                  >
                    Submit Exam
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          /* Right Column in MCQ Mode: Section Switcher, Palette & Stats */
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0, height: '100%', overflowY: 'auto' }}>
            {/* Dynamic Exam Section Switcher */}
            {(() => {
              const secMap = new Map<string, number[]>()
              session.questions.forEach((q, idx) => {
                const secLabel = q.topic || q.section || 'General'
                if (!secMap.has(secLabel)) secMap.set(secLabel, [])
                secMap.get(secLabel)!.push(idx)
              })
              const entries = Array.from(secMap.entries())
              if (entries.length <= 1) return null
              const activeSec = session.questions[currentQ]?.topic || session.questions[currentQ]?.section || 'General'
              return (
                <div className="glow-card" style={{ padding: 12 }}>
                  <div style={{ fontSize: '0.7rem', fontWeight: 800, color: '#38BDF8', textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: 8 }}>
                    Exam Sections ({entries.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {entries.map(([label, indices]) => {
                      const doneInSec = indices.filter((i) => {
                        const q = session.questions[i]
                        return q.type === 'code' ? !!codeAnswers[q.id] : answers[q.id] !== undefined
                      }).length
                      const isCurrSec = activeSec === label
                      return (
                        <button
                          key={label}
                          type="button"
                          onClick={() => setCurrentQ(indices[0])}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '6px 10px',
                            borderRadius: 7,
                            background: isCurrSec ? 'rgba(234, 168, 18, 0.16)' : 'rgba(255, 255, 255, 0.03)',
                            border: isCurrSec ? '1px solid rgba(234, 168, 18, 0.5)' : '1px solid rgba(255, 255, 255, 0.08)',
                            color: isCurrSec ? '#EAA812' : '#CBD5E1',
                            fontSize: '0.74rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 195 }}>{label}</span>
                          <span style={{ fontFamily: 'monospace', fontSize: '0.7rem', color: doneInSec === indices.length ? '#34D399' : '#94A3B8' }}>
                            {doneInSec}/{indices.length}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })()}

            <div className="glow-card" style={{ padding: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                <h4 style={{
                  fontFamily: 'var(--font-display)',
                  fontSize: '0.82rem', fontWeight: 700,
                  letterSpacing: '0.08em', textTransform: 'uppercase',
                  color: 'var(--color-text-muted)', margin: 0,
                }}>
                  Question Palette
                </h4>
                <span style={{ fontSize: '0.72rem', color: '#EAA812', fontWeight: 700 }}>
                  {Math.round((answeredCount / (session.questions.length || 1)) * 100)}% Done
                </span>
              </div>

              {/* Interactive Palette Filter Tabs */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4, marginBottom: 12 }}>
                {[
                  { id: 'all', label: 'All', count: session.questions.length },
                  { id: 'answered', label: 'Ans', count: answeredCount, color: '#10B981' },
                  { id: 'unanswered', label: 'Left', count: session.questions.length - answeredCount, color: '#94A3B8' },
                  { id: 'flagged', label: 'Flag', count: flagged.size, color: '#F59E0B' },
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

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 240, overflowY: 'auto', paddingRight: 4 }}>
              {session.questions.map((q, i) => {
                const isAns  = q.type === 'code' ? !!codeAnswers[q.id] : answers[q.id] !== undefined
                const isFlag = flagged.has(q.id)
                const isCurr = i === currentQ

                  // Filter logic
                  if (paletteFilter === 'answered' && !isAns) return null
                  if (paletteFilter === 'unanswered' && isAns) return null
                  if (paletteFilter === 'flagged' && !isFlag) return null

                  return (
                    <motion.button
                      key={q.id}
                      className={`q-nav-btn ${isCurr ? 'current' : isAns ? 'answered' : isFlag ? 'flagged' : ''}`}
                      onClick={() => setCurrentQ(i)}
                      whileHover={{ scale: 1.12 }}
                      whileTap={{ scale: 0.95 }}
                      title={`Q${i + 1}${isAns ? ' (Answered)' : ' (Not Answered)'}${isFlag ? ' (Flagged)' : ''}`}
                    >
                      {isFlag ? '•' : i + 1}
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
                      const firstUnanswered = session.questions.findIndex((q) =>
                        q.type === 'code' ? !codeAnswers[q.id] : answers[q.id] === undefined
                      )
                      if (firstUnanswered !== -1) {
                        setCurrentQ(firstUnanswered)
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



      {/* ─── FULLSCREEN ENFORCEMENT OVERLAY (1.1) ─── */}
      <FullscreenEnforcementOverlay
        isOpen={(!isFullscreen || showFullscreenOverlay) && !submitting && !isTerminated}
        exitCount={fullscreenExitCount}
        maxExits={session?.violationThreshold || 5}
        countdownSeconds={fullscreenExitCount > 0 ? 10 : 0}
        onReturnToFullscreen={handleReturnToFullscreen}
        onTimeoutSubmit={() => {
          setShowFullscreenOverlay(false);
          logViolation('excessive_fullscreen_exits', 'Exam auto-submitted: 10s fullscreen return countdown expired', { isSevere: true });
          handleSubmit();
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
              position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)', zIndex: 9999,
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

      {/* ─── DYNAMIC ANTI-LEAK SECURITY WATERMARK ─── */}
      <AntiLeakWatermark
        hallTicket={hallTicket}
        candidateName={session?.candidateId}
        examCode={examCode}
      />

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
