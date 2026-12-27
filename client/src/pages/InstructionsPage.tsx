import { useState, useEffect, useRef } from 'react';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import { io as connectSocket, Socket } from 'socket.io-client';
import BrandLogo from '../components/BrandLogo';
import ThemeToggle from '../components/ui/ThemeToggle';
import CodeRain from '../components/3d/CodeRain';
import { getAttemptStatus, startStudentAttempt, getExamLobbyStats } from '../lib/api';
import { SOCKET_URL } from '../lib/config';
import {
  IconLock,
  IconProhibit,
  IconClock,
  IconShield,
  IconTerminal,
  IconLaunch,
  IconAlert,
} from '../components/icons/HumanIcons';

export default function InstructionsPage() {
  const { examCode } = useParams<{ examCode: string }>();
  const navigate = useNavigate();
  const location = useLocation();

  const routerState = (location.state as any) || {};
  const stored = (() => {
    try {
      const raw = localStorage.getItem('logicwhilelire_attempt') || localStorage.getItem('growthran_attempt') || localStorage.getItem('lw_attempt') || '{}';
      return JSON.parse(raw);
    } catch {
      return {};
    }
  })();

  const examDetails = stored.examDetails || routerState.examDetails || {};
  void examDetails;
  const serverStartTime = routerState.serverStartTime;
  const [countdown, setCountdown] = useState(2);
  const [canProceed, setCanProceed] = useState(false);
  const [systemOk, setSystemOk] = useState(examDetails?.proctoring_enabled === false);
  const [proctoringRequired, setProctoringRequired] = useState(examDetails?.proctoring_enabled !== false);
  void systemOk;
  const [isStarting, setIsStarting] = useState(false);
  const [startError, setStartError] = useState('');
  const durationSeconds = routerState.durationSeconds || stored.durationSeconds || 3600;
  const canonicalHt = routerState.hallTicket || stored.hallTicket || stored.roll_number || 'CANDIDATE';
  const canonicalAttemptId = routerState.attemptId || stored.attemptId || stored.attempt_id;
  const adminSetViolations = (() => {
    try {
      const v = localStorage.getItem(`admin_max_violations_${examCode?.toUpperCase()}`);
      if (v) return Number(v);
    } catch {}
    return null;
  })();
  const maxViolations = Number(adminSetViolations || stored.max_violations || routerState.maxViolations || 3);
  const [currentMaxViolations, setCurrentMaxViolations] = useState<number>(maxViolations);
  const [liveServerStart, setLiveServerStart] = useState<number | null>(serverStartTime || null);
  const [liveDuration, setLiveDuration] = useState<number>(durationSeconds);
  const [examLiveDispatched, setExamLiveDispatched] = useState<boolean>(false);

  // Synchronous WebSocket connection for live start dispatch and inspector config
  useEffect(() => {
    if (!examCode) return;
    const socket = connectSocket(SOCKET_URL, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      auth: { token: localStorage.getItem('student_token') || undefined },
    });

    socket.on('connect', () => {
      socket.emit('instructions:join', {
        examCode,
        hallTicket: canonicalHt,
      });
    });

    socket.on('EXAM_STARTED', (data: any) => {
      if (data?.exam_id?.toUpperCase() === examCode.toUpperCase() || data?.examCode?.toUpperCase() === examCode.toUpperCase()) {
        setExamLiveDispatched(true);
        if (data.server_start_time) setLiveServerStart(data.server_start_time);
        if (data.duration_seconds) setLiveDuration(data.duration_seconds);
        setCanProceed(true);
        setCountdown(0);
      }
    });

    socket.on('STUDENT_RELEASED', (data: any) => {
      if (data?.examCode?.toUpperCase() === examCode.toUpperCase() && examLiveDispatched) {
        setCanProceed(true);
      }
    });

    socket.on('exam:config', (data: any) => {
      if (data?.examCode?.toUpperCase() === examCode.toUpperCase() && data.maxViolations) {
        setCurrentMaxViolations(Number(data.maxViolations));
      }
    });

    return () => {
      socket.disconnect();
    };
  }, [examCode, canonicalHt]);

  // REST polling fallback: guarantee instant proceed when inspector triggers live start
  useEffect(() => {
    if (!examCode || examLiveDispatched) return;
    const poll = async () => {
      try {
        const res = await getExamLobbyStats(examCode);
        if (res.data?.proctoring_enabled === false) {
          setProctoringRequired(false);
          setSystemOk(true);
          setCameraBlockedMsg('');
        }
        if (res.data?.exam_started?.server_start_time) {
          setExamLiveDispatched(true);
          setLiveServerStart(res.data.exam_started.server_start_time);
          if (res.data.exam_started.duration_seconds) {
            setLiveDuration(res.data.exam_started.duration_seconds);
          }
          setCanProceed(true);
          setCountdown(0);
        }
      } catch {}
    };
    poll();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      poll();
    }, 8000);
    return () => clearInterval(interval);
  }, [examCode, examLiveDispatched]);

  // Strict server-side start & release verification on mount (prevents early skip from instructions)
  useEffect(() => {
    async function verifyRelease() {
      if (!examCode) return;
      const attemptId = canonicalAttemptId;
      const hallTicket = canonicalHt;
      if (!attemptId && (!hallTicket || hallTicket === 'CANDIDATE')) {
        navigate(`/waiting-lobby/${encodeURIComponent(examCode)}`, { replace: true });
        return;
      }
      try {
        const [lobbyRes, attRes] = await Promise.all([
          getExamLobbyStats(examCode),
          getAttemptStatus(examCode, { attemptId, hallTicket }),
        ]);
        const serverStartedAt =
          lobbyRes.data?.exam_started?.server_start_time ||
          (attRes.data?.exam_started && attRes.data?.server_start_time ? attRes.data.server_start_time : null) ||
          (attRes.data?.is_released
            ? (attRes.data?.server_start_time ||
                (attRes.data?.start_time ? new Date(attRes.data.start_time).getTime() : Date.now()))
            : null);
        if (!serverStartedAt) {
          // Avoid ping-pong loop when /lobby-stats returns a brief cached null right after EXAM_STARTED.
          if (routerState.serverStartTime || liveServerStart) {
            await new Promise((r) => setTimeout(r, 900));
            const retryRes = await getExamLobbyStats(examCode).catch(() => null);
            const retryStart = retryRes?.data?.exam_started?.server_start_time;
            if (retryStart) {
              setExamLiveDispatched(true);
              setLiveServerStart(retryStart);
              if (retryRes?.data?.exam_started?.duration_seconds) {
                setLiveDuration(retryRes.data.exam_started.duration_seconds);
              }
              setCanProceed(true);
              setCountdown(0);
              return;
            }
          }
          setExamLiveDispatched(false);
          setCanProceed(false);
          navigate(`/waiting-lobby/${encodeURIComponent(examCode)}`, {
            replace: true,
            state: {
              hallTicket,
              attemptId,
              candidate: stored,
              examCode,
              isReleased: false,
            },
          });
          return;
        }
        setExamLiveDispatched(true);
        setLiveServerStart(serverStartedAt);
        if (lobbyRes.data?.exam_started?.duration_seconds || attRes.data?.duration_seconds) {
          setLiveDuration(lobbyRes.data?.exam_started?.duration_seconds || attRes.data.duration_seconds);
        }
        if (attRes.data?.status === 'blocked' || attRes.data?.status === 'rejected') {
          navigate(`/waiting-lobby/${encodeURIComponent(examCode)}`, {
            replace: true,
            state: { hallTicket, attemptId, candidate: stored, examCode, isReleased: false },
          });
          return;
        }
        // Authoritative exam start is already active on server (serverStartedAt exists):
        // never bounce a candidate back into the waiting lobby if their attempt row briefly still shows 'in_lobby'.
        if ((attRes.data?.status === 'waiting_verification' || attRes.data?.status === 'in_lobby') && !attRes.data?.is_released && !serverStartedAt) {
          navigate(`/waiting-lobby/${encodeURIComponent(examCode)}`, {
            replace: true,
            state: { hallTicket, attemptId, candidate: stored, examCode, isReleased: false },
          });
          return;
        }
        setCanProceed(true);
        setCountdown(0);
        if (lobbyRes.data?.proctoring_enabled === false) {
          setProctoringRequired(false);
          setSystemOk(true);
          setCameraBlockedMsg('');
        }
      } catch {
        setCanProceed(false);
      }
    }
    verifyRelease();
  }, [examCode, canonicalAttemptId, canonicalHt]);

  // Countdown timer (only unlocks entry when admin/inspector has started the exam)
  useEffect(() => {
    if (countdown <= 0) {
      if (examLiveDispatched) {
        setCanProceed(true);
      }
      return;
    }
    const t = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [countdown, examLiveDispatched]);

  // System check — stop preview tracks right after check; block exam start if camera is denied/disconnected
  const [cameraBlockedMsg, setCameraBlockedMsg] = useState('');
  const checkCameraAccess = async (): Promise<boolean> => {
    if (!navigator?.mediaDevices?.getUserMedia) {
      setSystemOk(false);
      setCameraBlockedMsg('Camera API is unavailable in this browser. Use a modern Chrome or Edge browser with webcam access.');
      return false;
    }
    const acquireOnce = () => navigator.mediaDevices.getUserMedia({ video: true });
    try {
      let stream: MediaStream;
      try {
        stream = await acquireOnce();
      } catch (firstErr: any) {
        if (firstErr?.name === 'NotAllowedError' || firstErr?.name === 'PermissionDeniedError') {
          throw firstErr;
        }
        // Retry once after 400ms in case the previous page's webcam track is still releasing
        await new Promise((r) => setTimeout(r, 400));
        stream = await acquireOnce();
      }
      stream.getTracks().forEach((t) => {
        try { t.stop(); } catch {}
      });
      setSystemOk(true);
      setCameraBlockedMsg('');
      return true;
    } catch {
      setSystemOk(false);
      setCameraBlockedMsg('Camera access is blocked, covered, or disconnected. Allow webcam permission and click Retry to start the exam.');
      return false;
    }
  };
  useEffect(() => {
    let active = true;
    if (!proctoringRequired) {
      setSystemOk(true);
      setCameraBlockedMsg('');
      return () => { active = false; };
    }
    checkCameraAccess().then((ok) => {
      if (!active) return;
      setSystemOk(ok);
    });
    return () => { active = false; };
  }, [proctoringRequired]);

  async function handleStart() {
    if (!canProceed || isStarting) return;
    if (proctoringRequired && !systemOk) {
      const camOk = await checkCameraAccess();
      if (!camOk) {
        setStartError('Cannot start exam: camera is blocked or disconnected. Enable your webcam and try again.');
        return;
      }
    }
    // Enter fullscreen directly inside user click gesture
    try {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
      }
    } catch {}
    setIsStarting(true);
    setStartError('');

    try {
      sessionStorage.setItem(`lw_camera_consented_${examCode}`, 'true');
      sessionStorage.setItem('lw_camera_consented', 'true');
    } catch {}

    try {
      const attemptId = canonicalAttemptId;
      const hallTicket = canonicalHt;
      const sessionToken = stored.session_token || stored.token;

      // Server-authoritative start authorization
      const res = await startStudentAttempt(examCode!, {
        attemptId,
        session_token: sessionToken,
        hallTicket,
      });

      const effectiveStart = res.data?.server_start_time || liveServerStart || serverStartTime || Date.now();
      const effectiveDuration = res.data?.duration_seconds || liveDuration || durationSeconds || 3600;
      const effectiveSessionToken = res.data?.session_token || sessionToken;
      const effectiveAttemptId = res.data?.attempt_id || attemptId;
      try {
        const prev = JSON.parse(localStorage.getItem('logicwhilelire_attempt') || '{}');
        localStorage.setItem('logicwhilelire_attempt', JSON.stringify({
          ...prev,
          attemptId: effectiveAttemptId,
          session_token: effectiveSessionToken,
        }));
        if (effectiveSessionToken && examCode) {
          sessionStorage.setItem(`lw_tab_token_${examCode.toUpperCase()}`, String(effectiveSessionToken));
        }
      } catch {}

      navigate(`/quiz/${examCode}`, {
        state: {
          hallTicket,
          serverStartTime: effectiveStart,
          durationSeconds: effectiveDuration,
          attemptId: effectiveAttemptId,
          sessionToken: effectiveSessionToken,
        },
      });
    } catch (err: any) {
      setStartError(err?.response?.data?.error || 'Exam has not been started by the Administrator/Inspector yet. Please wait in the lobby.');
    } finally {
      setIsStarting(false);
    }
  }

  const rules = [
    {
      icon: <IconLock size={20} color="#EF4444" />,
      title: 'Strict Fullscreen Lock',
      text: 'Exiting fullscreen or pressing escape key triggers immediate security violation recording.',
      severity: 'danger',
    },
    {
      icon: <IconProhibit size={20} color="#EF4444" />,
      title: 'Tab Navigation Guard',
      text: `Switching tabs, sliding to external windows, or losing window focus is strictly tracked. Maximum ${currentMaxViolations} tab violations permitted before automatic lockout (Settled by Inspector).`,
      severity: 'danger',
    },
    {
      icon: <IconClock size={20} color="#F59E0B" />,
      title: 'Server-Authoritative Clock',
      text: 'Timer is globally synchronized to the official exam closing time. Late arrivals share the same final deadline.',
      severity: 'info',
    },
    {
      icon: <IconShield size={20} color="#10B981" />,
      title: 'Automated Session Persistence',
      text: 'Every answer selection is cryptographically committed in real-time. If network fluctuates, your session resumes seamlessly.',
      severity: 'info',
    },
    {
      icon: <IconTerminal size={20} color="#38BDF8" />,
      title: 'Coding Sandbox & Review',
      text: 'Integrated code editor features isolated execution. Final code submissions undergo automated unit tests and institutional review.',
      severity: 'info',
    },
    {
      icon: <IconAlert size={20} color="#F59E0B" />,
      title: 'Clipboard & Screen Shield',
      text: 'Copy, paste, cut, context-menu, and screen capture shortcuts are actively prevented by forensic anti-leak watermarking.',
      severity: 'warning',
    },
  ];

  return (
    <div
      style={{
        minHeight: '100vh',
        background: 'var(--color-bg, #050814)',
        color: 'var(--color-text, #F0F4FC)',
        fontFamily: 'var(--font-sans, "Inter", sans-serif)',
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {/* Code Rain Matrix Background */}
      <CodeRain opacity={0.03} />

      {/* Nav */}
      <nav
        style={{
          padding: '16px 28px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          position: 'relative',
          zIndex: 10,
          borderBottom: '1px solid var(--color-border, rgba(255,255,255,0.08))',
          background: 'rgba(5, 8, 20, 0.85)',
          backdropFilter: 'blur(12px)',
        }}
      >
        <a
          href="https://logicwhile.com"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="LogicWhile — Visit logicwhile.com"
          title="Visit LogicWhile (logicwhile.com)"
          style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', filter: 'drop-shadow(0 0 6px rgba(255, 180, 0, 0.35))' }}
        >
          <BrandLogo size="sm" showTagline />
        </a>

        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <ThemeToggle />
          <div
            style={{
              fontFamily: 'var(--font-mono, monospace)',
              fontSize: '0.82rem',
              color: 'var(--color-primary, #2B7FFF)',
              background: 'rgba(43,127,255,0.1)',
              border: '1px solid rgba(43,127,255,0.3)',
              padding: '4px 12px',
              borderRadius: 6,
              fontWeight: 700,
            }}
          >
            {stored.examCode}
          </div>
          <div style={{ fontSize: '0.82rem', color: 'var(--color-text-muted, #94a3b8)' }}>
            {stored.hallTicket}
          </div>
        </div>
      </nav>

      {/* Main Content */}
      <div style={{ flex: 1, display: 'flex', justifyContent: 'center', padding: '32px 24px', overflowY: 'auto' }}>
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4 }}
          style={{ width: '100%', maxWidth: 740 }}
        >
          {/* Header */}
          <div style={{ textAlign: 'center', marginBottom: 28 }}>
            <div style={{ display: 'inline-flex', padding: 12, borderRadius: 12, background: 'rgba(43,127,255,0.1)', border: '1px solid rgba(43,127,255,0.25)', marginBottom: 12 }}>
              <IconShield size={32} color="#38BDF8" />
            </div>
            <h1
              style={{
                fontSize: '1.85rem',
                fontWeight: 800,
                color: 'var(--color-text, #F0F4FC)',
                fontFamily: 'var(--font-display, "Space Grotesk", sans-serif)',
                marginBottom: 8,
              }}
            >
              Exam Warnings &amp; Instructions
            </h1>
            <p style={{ color: 'var(--color-text-muted, #94a3b8)', fontSize: '0.92rem' }}>
              Read all warnings and instructions carefully before starting.
            </p>
          </div>

          {/* Warnings */}
          <div
            className="lw-glass"
            style={{
              background: 'rgba(239, 68, 68, 0.08)',
              border: '1px solid rgba(239, 68, 68, 0.35)',
              borderRadius: 14,
              padding: '18px 22px',
              marginBottom: 20,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.86rem', fontWeight: 800, color: 'var(--color-danger, #DC2626)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 10 }}>
              <IconAlert size={16} color="var(--color-danger, #DC2626)" />
              <span>Important Warnings</span>
            </div>
            <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--color-text)', fontSize: '0.84rem', lineHeight: 1.7 }}>
              <li>Switching tabs, opening other windows, or exiting fullscreen logs a strike.</li>
              <li>Reaching <strong>{currentMaxViolations} violations</strong> automatically submits &amp; locks the exam.</li>
              <li>Keep your face centered in the webcam; multiple faces or leaving camera view logs a strike.</li>
              <li>Copy, paste, right-click, and screen capture shortcuts are disabled and tracked.</li>
              <li>When the server timer reaches <strong>00:00</strong>, your exam submits automatically.</li>
            </ul>
          </div>

          {/* Instructions */}
          <div
            className="lw-glass-strong"
            style={{
              border: '1px solid var(--glass-border)',
              borderRadius: 14,
              padding: '22px 24px',
              marginBottom: 24,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
              <IconLock size={18} color="var(--lw-gold-text, #FFBE00)" />
              <h2
                style={{
                  color: 'var(--color-text, #F0F4FC)',
                  fontWeight: 700,
                  fontSize: '0.94rem',
                  letterSpacing: '0.04em',
                  margin: 0,
                }}
              >
                Instructions
              </h2>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {rules.map((rule, i) => (
                <div
                  key={i}
                  className="lw-glass"
                  style={{
                    display: 'flex',
                    gap: 14,
                    alignItems: 'flex-start',
                    padding: '12px 14px',
                    borderRadius: 8,
                    border: `1px solid ${rule.severity === 'danger' ? 'rgba(239, 68, 68, 0.25)' : 'var(--glass-border)'}`,
                  }}
                >
                  <div style={{ marginTop: 2, flexShrink: 0 }}>{rule.icon}</div>
                  <div>
                    <div style={{ fontSize: '0.86rem', fontWeight: 700, color: 'var(--color-text)', marginBottom: 2 }}>
                      {rule.title}
                    </div>
                    <div
                      style={{
                        fontSize: '0.82rem',
                        color: rule.severity === 'danger' ? 'var(--color-danger, #DC2626)' : 'var(--color-text-muted, #94a3b8)',
                        lineHeight: 1.5,
                      }}
                    >
                      {rule.text}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Start */}
          <div
            style={{
              textAlign: 'center',
              padding: '28px 24px',
              background: 'rgba(43,127,255,0.06)',
              border: '1px solid rgba(43,127,255,0.2)',
              borderRadius: 14,
              marginBottom: 32,
            }}
          >
            {!canProceed ? (
              <>
                <div
                  style={{
                    fontSize: '0.82rem',
                    color: 'var(--color-text-muted, #94a3b8)',
                    marginBottom: 10,
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                    fontWeight: 700,
                  }}
                >
                  {examLiveDispatched ? 'Review Instructions — Start Unlocks In' : 'Waiting for Supervisor to Start Exam'}
                </div>
                {examLiveDispatched && (
                  <div
                    style={{
                      fontSize: '3.2rem',
                      fontWeight: 900,
                      color: 'var(--color-primary, #2B7FFF)',
                      fontFamily: 'var(--font-mono, monospace)',
                      marginBottom: 12,
                      lineHeight: 1,
                    }}
                  >
                    {countdown}s
                  </div>
                )}
              </>
            ) : (
              <>
                {cameraBlockedMsg && !startError && (
                  <div
                    style={{
                      background: 'rgba(245,158,11,0.14)',
                      border: '1px solid rgba(245,158,11,0.45)',
                      color: '#FCD34D',
                      borderRadius: 8,
                      padding: '10px 16px',
                      marginBottom: 14,
                      fontSize: '0.86rem',
                      fontWeight: 600,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <span>{cameraBlockedMsg}</span>
                    <button
                      type="button"
                      onClick={() => { checkCameraAccess(); }}
                      style={{
                        background: 'rgba(245,158,11,0.2)',
                        border: '1px solid rgba(245,158,11,0.5)',
                        color: '#FEF3C7',
                        borderRadius: 6,
                        padding: '4px 12px',
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Retry Camera Check
                    </button>
                  </div>
                )}
                {startError && (
                  <div
                    style={{
                      background: 'rgba(239,68,68,0.15)',
                      border: '1px solid rgba(239,68,68,0.4)',
                      color: '#F87171',
                      borderRadius: 8,
                      padding: '10px 16px',
                      marginBottom: 16,
                      fontSize: '0.88rem',
                      fontWeight: 600,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 8,
                    }}
                  >
                    <IconAlert size={16} color="#F87171" />
                    <span>{startError}</span>
                  </div>
                )}
                <motion.button
                  id="start-exam-now-btn"
                  onClick={handleStart}
                  disabled={isStarting}
                  whileHover={{ scale: isStarting ? 1 : 1.02 }}
                  whileTap={{ scale: isStarting ? 1 : 0.98 }}
                  style={{
                    background: isStarting ? '#475569' : 'linear-gradient(135deg, #2B7FFF 0%, #1B5FB5 100%)',
                    color: '#fff',
                    border: 'none',
                    borderRadius: 12,
                    padding: '16px 48px',
                    fontWeight: 800,
                    fontSize: '1.05rem',
                    cursor: isStarting ? 'not-allowed' : 'pointer',
                    boxShadow: '0 8px 24px rgba(43,127,255,0.35)',
                    fontFamily: 'var(--font-display, "Space Grotesk", sans-serif)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 10,
                  }}
                >
                  <IconLaunch size={20} color="#FFFFFF" />
                  <span>{isStarting ? 'Starting Exam...' : 'Start Exam'}</span>
                </motion.button>
              </>
            )}
          </div>

          {/* Official Footer */}
          <div
            style={{
              textAlign: 'center',
              fontSize: '0.74rem',
              color: 'var(--color-text-faint, #64748b)',
              paddingBottom: 24,
            }}
          >
            LogicWhile • Institutional Assessment Platform • © 2026 LogicWhile. All rights reserved.
          </div>
        </motion.div>
      </div>
    </div>
  );
}
