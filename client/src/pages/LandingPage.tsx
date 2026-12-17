import { useEffect, useState, useCallback, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { io as connectSocket, type Socket } from 'socket.io-client';
import SiteHeader from '../components/SiteHeader';
import SiteFooter from '../components/SiteFooter';
import BrandLogo from '../components/BrandLogo';
import { API_BASE_URL, SOCKET_URL } from '../lib/config';
import { getStaffSessionUser, hasStaffToken } from '../lib/staffSession';
import {
  IconLaunch,
  IconGraduation,
  IconBuilding,
  IconRadar,
  IconHierarchy,
  IconFlash,
  IconShield,
  IconCode,
  IconAnalytics,
  IconTrophy,
  IconChat,
  IconRefresh,
} from '../components/icons/HumanIcons';

function InstitutionalGridBackdrop() {
  return (
    <div style={{ position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: 0, overflow: 'hidden' }}>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          backgroundImage:
            'linear-gradient(rgba(255,180,0,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(255,180,0,0.03) 1px, transparent 1px)',
          backgroundSize: '48px 48px',
        }}
      />
      <div
        style={{
          position: 'absolute',
          top: '-12%',
          left: '50%',
          transform: 'translateX(-50%)',
          width: 'min(920px, 95vw)',
          height: 320,
          background:
            'radial-gradient(ellipse, rgba(255,180,0,0.12) 0%, rgba(43,127,255,0.08) 45%, transparent 72%)',
          filter: 'blur(42px)',
        }}
      />
    </div>
  );
}

interface PortalCardProps {
  icon: React.ReactNode;
  badge: string;
  badgeColor: string;
  badgeBg: string;
  title: string;
  desc: string;
  href: string;
  btnId: string;
  btnLabel: string;
  glowColor: string;
  delay?: number;
}

function PortalCard({
  icon,
  badge,
  badgeColor,
  badgeBg,
  title,
  desc,
  href,
  btnId,
  btnLabel,
  glowColor,
  delay = 0,
}: PortalCardProps) {
  const [hovered, setHovered] = useState(false);
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay, duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        background: hovered ? '#0D1942' : '#081232',
        border: `1px solid ${hovered ? `${glowColor}66` : 'rgba(255,255,255,0.09)'}`,
        borderRadius: 14,
        padding: '20px 18px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        transition: 'background-color 160ms ease, border-color 160ms ease, transform 160ms ease',
        transform: hovered ? 'translateY(-2px)' : 'translateY(0)',
        minHeight: 220,
      }}
    >
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>{icon}</span>
          <span
            style={{
              background: badgeBg,
              color: badgeColor,
              fontSize: '0.72rem',
              fontWeight: 600,
              padding: '4px 10px',
              borderRadius: 6,
              border: `1px solid ${badgeColor}33`,
            }}
          >
            {badge}
          </span>
        </div>
        <h3 style={{ fontSize: '1.2rem', fontWeight: 600, color: '#FFFFFF', margin: '0 0 8px', fontFamily: "'Rajdhani',sans-serif" }}>
          {title}
        </h3>
        <p style={{ color: '#A1A9BC', fontSize: '0.84rem', lineHeight: 1.55, margin: '0 0 16px' }}>{desc}</p>
      </div>
      <Link
        to={href}
        id={btnId}
        style={{
          textAlign: 'center',
          background: hovered ? '#FFB400' : 'rgba(255,255,255,0.06)',
          color: hovered ? '#050B22' : '#E2E8F0',
          fontWeight: 600,
          fontSize: '0.86rem',
          padding: '10px 16px',
          borderRadius: 8,
          textDecoration: 'none',
          border: `1px solid ${hovered ? '#FFB400' : 'rgba(255,255,255,0.1)'}`,
          display: 'block',
        }}
      >
        {btnLabel} →
      </Link>
    </motion.div>
  );
}

export default function LandingPage() {
  const navigate = useNavigate();
  const [quickExamCode, setQuickExamCode] = useState('');
  const [quickHallTicket, setQuickHallTicket] = useState('');
  const [engineHealth, setEngineHealth] = useState<'checking' | 'online' | 'standby'>('checking');

  // Real-data Homepage Live Leaderboard + Inspector Staff View
  const [lbExams, setLbExams] = useState<Array<{ exam_code: string; exam_name: string; branch?: string; passout_year?: number | null; total_marks?: number; is_launched?: boolean }>>([]);
  const [selectedLbCode, setSelectedLbCode] = useState<string>('');
  const [lbEntries, setLbEntries] = useState<Array<{ rank: number; hall_ticket: string; name: string; score: number; max_score: number; percentage: number; time_taken_seconds: number; status: string }>>([]);
  const [openIssues, setOpenIssues] = useState<Array<{ id: string; exam_code?: string; hall_ticket?: string; details?: string; status?: string; created_at?: string }>>([]);
  const [lbLoading, setLbLoading] = useState(true);
  const socketRef = useRef<Socket | null>(null);
  const staffUser = getStaffSessionUser();
  const staffRole = String(staffUser.role || 'unauthenticated').toLowerCase();
  const isStaffLoggedIn = hasStaffToken() && staffRole !== 'unauthenticated';
  const isLeaderboardStaff =
    isStaffLoggedIn &&
    (staffRole === 'super_admin' || staffRole === 'admin' || staffRole === 'inspector' || staffRole === 'college_admin');

  const fetchLiveLeaderboard = useCallback(async (examCodeOverride?: string) => {
    if (!isLeaderboardStaff) {
      setLbLoading(false);
      return;
    }
    try {
      const codeParam = examCodeOverride !== undefined ? examCodeOverride : selectedLbCode;
      const url = `${API_BASE_URL}/api/live-leaderboard${codeParam ? `?examCode=${encodeURIComponent(codeParam)}` : ''}`;
      const staffTok =
        localStorage.getItem('inspector_token') ||
        localStorage.getItem('admin_token') ||
        '';
      const res = await fetch(url, {
        credentials: 'include',
        headers: staffTok ? { Authorization: `Bearer ${staffTok}` } : undefined,
      });
      if (!res.ok) return;
      const json = await res.json();
      if (json?.success) {
        if (Array.isArray(json.exams)) setLbExams(json.exams);
        if (json.selected_exam?.exam_code && !codeParam) {
          setSelectedLbCode(json.selected_exam.exam_code);
        }
        setLbEntries(Array.isArray(json.leaderboard) ? json.leaderboard : []);
        if (Array.isArray(json.open_issues)) {
          setOpenIssues(json.open_issues);
        }
      }
    } catch {
      // Non-fatal homepage fetch failure
    } finally {
      setLbLoading(false);
    }
  }, [isLeaderboardStaff, selectedLbCode]);

  useEffect(() => {
    if (!isLeaderboardStaff) {
      setLbLoading(false);
      return;
    }
    fetchLiveLeaderboard('');
    const interval = setInterval(() => fetchLiveLeaderboard(), 15000);
    return () => clearInterval(interval);
  }, [isLeaderboardStaff]);

  useEffect(() => {
    if (!isLeaderboardStaff || !selectedLbCode) return;
    fetchLiveLeaderboard(selectedLbCode);
    if (socketRef.current) {
      socketRef.current.disconnect();
      socketRef.current = null;
    }
    const sock = connectSocket(SOCKET_URL, {
      transports: ['websocket', 'polling'],
      reconnection: true,
    });
    socketRef.current = sock;
    sock.on('connect', () => {
      sock.emit('leaderboard:join', { examCode: selectedLbCode });
    });
    sock.on('LEADERBOARD_SNAPSHOT', (snap: any) => {
      if (String(snap?.exam_code || '').toUpperCase() === selectedLbCode && Array.isArray(snap?.top_ranks)) {
        setLbEntries(
          snap.top_ranks.map((r: any, idx: number) => ({
            rank: Number(r.rank || idx + 1),
            hall_ticket: String(r.hall_ticket || r.student_id || ''),
            name: String(r.student_name || r.name || r.hall_ticket || 'Candidate'),
            score: Number(r.score || 0),
            max_score: Number(r.max_score || 0),
            percentage: Number(r.percentage || 0),
            time_taken_seconds: Number(r.time_taken_seconds || 0),
            status: String(r.status || 'completed'),
          }))
        );
      }
    });
    return () => {
      sock.disconnect();
    };
  }, [selectedLbCode]);

  useEffect(() => {
    const controller = new AbortController();
    const standbyTimer = setTimeout(() => {
      setEngineHealth((prev) => (prev === 'checking' ? 'standby' : prev));
    }, 5000);
    const abortTimer = setTimeout(() => controller.abort(), 30000);

    fetch(`${API_BASE_URL}/api/health`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Health check failed'))))
      .then(() => setEngineHealth('online'))
      .catch(() => setEngineHealth('standby'))
      .finally(() => {
        clearTimeout(standbyTimer);
        clearTimeout(abortTimer);
      });

    return () => {
      clearTimeout(standbyTimer);
      clearTimeout(abortTimer);
      controller.abort();
    };
  }, []);

  const handleQuickEntry = (e: React.FormEvent) => {
    e.preventDefault();
    const code = quickExamCode.trim().toUpperCase();
    const ht = quickHallTicket.trim().toUpperCase();
    if (code && ht) {
      navigate(`/enter-exam?code=${encodeURIComponent(code)}&hallTicket=${encodeURIComponent(ht)}`);
    } else if (code) {
      navigate(`/enter-exam?code=${encodeURIComponent(code)}`);
    } else {
      navigate('/enter-exam');
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        background: '#050B22',
        color: '#F8FAFC',
        fontFamily: "'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,sans-serif",
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
      }}
    >
      <style>{`
        .landing-grid-bg {
          background-image: linear-gradient(rgba(255,180,0,0.035) 1px,transparent 1px),linear-gradient(90deg,rgba(255,180,0,0.035) 1px,transparent 1px);
          background-size: 48px 48px;
        }
      `}</style>

      <InstitutionalGridBackdrop />
      <SiteHeader />

      {/* ── HERO & QUICK EXAM ENTRY ── */}
      <section className="landing-grid-bg" style={{ position: 'relative', padding: '44px 20px 36px', textAlign: 'center', zIndex: 1 }}>
        <div style={{ maxWidth: 820, margin: '0 auto' }}>
          <div style={{ marginBottom: 18, display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                background: '#0A1332',
                border: `1px solid ${engineHealth === 'standby' ? 'rgba(245, 158, 11, 0.32)' : 'rgba(16, 185, 129, 0.32)'}`,
                borderRadius: 8,
                padding: '5px 12px',
                fontSize: '0.76rem',
                fontWeight: 600,
                color: engineHealth === 'standby' ? '#FBBF24' : '#34D399',
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: engineHealth === 'standby' ? '#F59E0B' : '#10B981' }} />
              <span>
                {engineHealth === 'online'
                  ? 'Examination Portal Online'
                  : engineHealth === 'standby'
                  ? 'Exam Gateway Ready'
                  : 'Connecting to Portal...'}
              </span>
            </div>
          </div>

          <div style={{ marginBottom: 18 }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                background: '#081232',
                border: '1px solid rgba(255, 180, 0, 0.3)',
                borderRadius: 12,
                padding: '12px 20px',
              }}
            >
              <BrandLogo size="md" variant="standard" showTagline={true} themeOverride="dark" />
            </div>
          </div>

          <h1
            style={{
              fontSize: 'clamp(2rem, 5vw, 3.2rem)',
              fontWeight: 600,
              lineHeight: 1.1,
              margin: '0 0 12px',
              letterSpacing: '-0.02em',
              fontFamily: "'Rajdhani',sans-serif",
              color: '#FFFFFF',
            }}
          >
            <span style={{ color: '#FF7A00' }}>Logic</span>
            <span style={{ color: '#FFFFFF' }}>While</span>{' '}
            <span style={{ color: '#FFB400' }}>LiRE Examination Portal</span>
          </h1>

          {/* LIRE Acronym Triad Pill Strip */}
          <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 11px', borderRadius: 999, background: 'rgba(16, 185, 129, 0.12)', border: '1px solid rgba(16, 185, 129, 0.35)', fontSize: '0.78rem', fontWeight: 700, color: '#6EE7B7' }}>
              <strong>LI</strong> <span style={{ color: '#CBD5E1', fontWeight: 500 }}>Live Proctoring</span>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 11px', borderRadius: 999, background: 'rgba(255, 180, 0, 0.12)', border: '1px solid rgba(255, 180, 0, 0.35)', fontSize: '0.78rem', fontWeight: 700, color: '#FDE047' }}>
              <strong>R</strong> <span style={{ color: '#CBD5E1', fontWeight: 500 }}>Rank Standing</span>
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 11px', borderRadius: 999, background: 'rgba(56, 189, 248, 0.12)', border: '1px solid rgba(56, 189, 248, 0.35)', fontSize: '0.78rem', fontWeight: 700, color: '#7DD3FC' }}>
              <strong>E</strong> <span style={{ color: '#CBD5E1', fontWeight: 500 }}>Evaluation Engine</span>
            </span>
          </div>

          <p style={{ fontSize: '0.98rem', color: '#A3A9B8', maxWidth: 580, margin: '0 auto 22px', lineHeight: 1.6 }}>
            Live, proctored institutional examinations for students, faculty, inspectors, and administrators.
          </p>

          <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap', marginBottom: 26 }}>
            <Link
              to="/enter-exam"
              id="hero-enter-exam-btn"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                height: 44,
                background: '#FFB400',
                color: '#050B22',
                fontWeight: 700,
                fontSize: '0.94rem',
                padding: '0 22px',
                borderRadius: 8,
                textDecoration: 'none',
              }}
            >
              <IconLaunch size={18} color="#050B22" /> Enter Exam Code
            </Link>
            <Link
              to="/login"
              id="hero-student-gate-btn"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                height: 44,
                background: '#0D1942',
                color: '#FFFFFF',
                fontWeight: 600,
                fontSize: '0.94rem',
                padding: '0 22px',
                borderRadius: 8,
                textDecoration: 'none',
                border: '1px solid rgba(255,255,255,0.16)',
              }}
            >
              <IconGraduation size={18} color="#FFB400" /> Student Login
            </Link>
          </div>

          {/* Quick Exam Entry Form */}
          <div
            style={{
              maxWidth: 720,
              margin: '0 auto',
              background: '#081232',
              border: '1px solid rgba(255, 180, 0, 0.28)',
              borderRadius: 14,
              padding: '16px 18px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconFlash size={16} color="#FFB400" />
                <span style={{ fontSize: '0.84rem', fontWeight: 600, color: '#FFB400' }}>Quick Exam Entry</span>
              </div>
              <span style={{ fontSize: '0.76rem', color: '#94A3B8', fontWeight: 500 }}>Exam Code &amp; Hall Ticket</span>
            </div>

            <form onSubmit={handleQuickEntry} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <input
                type="text"
                placeholder="Exam code"
                value={quickExamCode}
                onChange={(e) => setQuickExamCode(e.target.value.toUpperCase())}
                style={{
                  flex: '1 1 170px',
                  height: 40,
                  padding: '0 12px',
                  borderRadius: 8,
                  background: '#050B22',
                  border: '1px solid rgba(255, 255, 255, 0.14)',
                  color: '#F8FAFC',
                  fontSize: '0.86rem',
                  fontFamily: 'var(--font-mono, monospace)',
                }}
              />
              <input
                type="text"
                placeholder="Hall ticket / Roll number"
                value={quickHallTicket}
                onChange={(e) => setQuickHallTicket(e.target.value)}
                style={{
                  flex: '1 1 170px',
                  height: 40,
                  padding: '0 12px',
                  borderRadius: 8,
                  background: '#050B22',
                  border: '1px solid rgba(255, 255, 255, 0.14)',
                  color: '#F8FAFC',
                  fontSize: '0.86rem',
                  fontFamily: 'var(--font-mono, monospace)',
                }}
              />
              <button
                type="submit"
                style={{
                  height: 40,
                  padding: '0 20px',
                  borderRadius: 8,
                  background: '#FF7A00',
                  color: '#050B22',
                  fontWeight: 700,
                  fontSize: '0.86rem',
                  border: 'none',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  whiteSpace: 'nowrap',
                }}
              >
                <IconLaunch size={16} color="#050B22" /> Start Exam
              </button>
            </form>
          </div>
        </div>
      </section>

      {/* ── ENGINE CAPABILITIES BAND (Scroll-Reveal) ── */}
      <motion.section
        initial={{ opacity: 0, y: 18 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.15 }}
        transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
        style={{
          position: 'relative',
          zIndex: 1,
          padding: '18px 20px 26px',
          borderTop: '1px solid rgba(255, 180, 0, 0.14)',
          borderBottom: '1px solid rgba(255, 180, 0, 0.12)',
          background: 'linear-gradient(180deg, rgba(8,18,50,0.45) 0%, rgba(5,11,34,0.65) 100%)',
        }}
      >
        <div style={{ maxWidth: 980, margin: '0 auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: 14 }}>
          {[
            {
              tag: 'Proctoring Shield',
              icon: <IconShield size={22} color="#10B981" />,
              title: 'Zero-Trust Proctoring',
              color: '#10B981',
              desc: 'Fullscreen lock, camera-cover blocking, single-session eviction, and Inspector Restart Exam.',
            },
            {
              tag: 'Compiler & Essay',
              icon: <IconCode size={22} color="#38BDF8" />,
              title: '5-Language Sandbox',
              color: '#38BDF8',
              desc: 'Python, Java, C, C++, and JavaScript runner alongside diagram and timed essay sections.',
            },
            {
              tag: 'Rank & Exports',
              icon: <IconAnalytics size={22} color="#FFB400" />,
              title: 'Live Rank & Analytics',
              color: '#FFB400',
              desc: 'Deterministic shuffling, live cohort rank standings, answer sheets, and Excel/Drive backups.',
            },
          ].map((feat) => (
            <div
              key={feat.tag}
              style={{
                background: 'rgba(8, 18, 50, 0.85)',
                border: `1px solid ${feat.color}33`,
                borderRadius: 12,
                padding: '14px 16px',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {feat.icon}
                <strong style={{ fontSize: '0.96rem', color: '#FFFFFF', fontFamily: "'Rajdhani',sans-serif" }}>{feat.title}</strong>
              </div>
              <p style={{ margin: 0, fontSize: '0.8rem', lineHeight: 1.5, color: '#A1A9BC' }}>{feat.desc}</p>
            </div>
          ))}
        </div>
      </motion.section>

      {/* ── LIVE ASSESSMENT LEADERBOARD & INSPECTOR OVERVIEW (Real Supabase Data) ── */}
      <motion.section
        id="live-leaderboard"
        initial={{ opacity: 0, y: 18 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.1 }}
        transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
        style={{ position: 'relative', zIndex: 1, padding: '24px 20px 18px' }}
      >
        <div style={{ maxWidth: 980, margin: '0 auto' }}>
          {/* Authenticated Inspector / Admin Homepage Bar + Student Messages Summary */}
          {isStaffLoggedIn && (
            <div
              style={{
                marginBottom: 16,
                padding: '14px 18px',
                borderRadius: 12,
                background: 'linear-gradient(135deg, rgba(139, 92, 246, 0.16) 0%, rgba(15, 23, 42, 0.92) 100%)',
                border: '1px solid rgba(167, 139, 250, 0.38)',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.7rem', fontWeight: 800, padding: '2px 8px', borderRadius: 999, background: 'rgba(139,92,246,0.28)', color: '#DDD6FE', textTransform: 'uppercase' }}>
                    {staffUser.role === 'inspector' ? 'Chief Inspector Signed In' : `${staffUser.role} Signed In`}
                  </span>
                  <strong style={{ fontSize: '0.94rem', color: '#FFFFFF' }}>{staffUser.name || staffUser.email || 'Staff Console'}</strong>
                  <span style={{ fontSize: '0.76rem', padding: '2px 8px', borderRadius: 999, background: openIssues.filter(i => i.status !== 'resolved').length > 0 ? 'rgba(245,158,11,0.22)' : 'rgba(16,185,129,0.16)', color: openIssues.filter(i => i.status !== 'resolved').length > 0 ? '#FBBF24' : '#34D399', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <IconChat size={12} />
                    {openIssues.filter(i => i.status !== 'resolved').length} Open Student Messages
                  </span>
                </div>
                {openIssues.length > 0 && (
                  <div style={{ fontSize: '0.76rem', color: '#CBD5E1', marginTop: 6 }}>
                    Latest ticket: <strong style={{ color: '#38BDF8', fontFamily: 'monospace' }}>{openIssues[0].hall_ticket}</strong> — {openIssues[0].details}
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Link
                  to="/admin/inspector"
                  style={{ padding: '7px 14px', borderRadius: 8, background: '#7C3AED', color: '#FFFFFF', fontWeight: 700, fontSize: '0.8rem', textDecoration: 'none' }}
                >
                  Open Inspector Console →
                </Link>
                <Link
                  to="/inspector/monitor"
                  style={{ padding: '7px 14px', borderRadius: 8, background: 'rgba(56, 189, 248, 0.16)', border: '1px solid rgba(56, 189, 248, 0.35)', color: '#38BDF8', fontWeight: 700, fontSize: '0.8rem', textDecoration: 'none' }}
                >
                  Live Monitor &amp; Messages
                </Link>
              </div>
            </div>
          )}

          {/* Live Leaderboard Card */}
          <div
            style={{
              background: 'rgba(8, 18, 50, 0.92)',
              border: '1px solid rgba(255, 180, 0, 0.28)',
              borderRadius: 14,
              padding: '18px 20px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ padding: 8, borderRadius: 10, background: 'rgba(255, 180, 0, 0.14)', border: '1px solid rgba(255, 180, 0, 0.32)' }}>
                  <IconTrophy size={20} color="#FFB400" />
                </div>
                <div>
                  <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 700, color: '#FFFFFF', fontFamily: "'Rajdhani',sans-serif" }}>
                    Live Assessment Leaderboard
                  </h2>
                  <div style={{ fontSize: '0.76rem', color: '#94A3B8' }}>
                    Real-time verified candidate standings · Auto-updates live
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {lbExams.length > 0 && (
                  <select
                    aria-label="Select exam for live leaderboard"
                    value={selectedLbCode}
                    onChange={(e) => setSelectedLbCode(e.target.value)}
                    style={{
                      padding: '7px 12px',
                      borderRadius: 8,
                      background: '#050B22',
                      border: '1px solid rgba(255, 180, 0, 0.35)',
                      color: '#F8FAFC',
                      fontSize: '0.8rem',
                      fontWeight: 600,
                      maxWidth: 280,
                    }}
                  >
                    {lbExams.map((ex) => (
                      <option key={ex.exam_code} value={ex.exam_code} style={{ background: '#050B22', color: '#F8FAFC' }}>
                        {ex.exam_code} — {ex.exam_name}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => fetchLiveLeaderboard()}
                  style={{
                    padding: '7px 12px',
                    borderRadius: 8,
                    background: 'rgba(255,255,255,0.06)',
                    border: '1px solid rgba(255,255,255,0.14)',
                    color: '#E2E8F0',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                  }}
                >
                  <IconRefresh size={13} /> Refresh
                </button>
                {isLeaderboardStaff && (
                  <Link
                    to="/leaderboard"
                    style={{
                      padding: '7px 13px',
                      borderRadius: 8,
                      background: 'linear-gradient(135deg, #FFB400 0%, #D97706 100%)',
                      color: '#050B22',
                      fontSize: '0.78rem',
                      fontWeight: 800,
                      textDecoration: 'none',
                    }}
                  >
                    Full Application Leaderboard →
                  </Link>
                )}
              </div>
            </div>

            {!isLeaderboardStaff ? (
              <div
                style={{
                  padding: '22px 18px',
                  textAlign: 'center',
                  borderRadius: 12,
                  background: 'rgba(5, 11, 34, 0.78)',
                  border: '1px solid rgba(255, 180, 0, 0.3)',
                }}
              >
                <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#FFB400', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 6 }}>
                  Restricted · Admin &amp; Inspector Access Only
                </div>
                <div style={{ fontSize: '0.95rem', fontWeight: 700, color: '#F8FAFC', marginBottom: 6 }}>
                  Application Leaderboard is Protected
                </div>
                <p style={{ margin: '0 auto 16px', maxWidth: 560, fontSize: '0.82rem', color: '#94A3B8', lineHeight: 1.55 }}>
                  Only authorized Administrators and Exam Inspectors can view the full application leaderboard or download complete exam-wise, college-wise, and section-wise standings.
                </p>
                <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <Link
                    to="/inspector?redirect=/leaderboard"
                    style={{
                      padding: '8px 16px',
                      borderRadius: 8,
                      background: 'rgba(139, 92, 246, 0.22)',
                      border: '1px solid rgba(167, 139, 250, 0.5)',
                      color: '#DDD6FE',
                      fontSize: '0.8rem',
                      fontWeight: 700,
                      textDecoration: 'none',
                    }}
                  >
                    Inspector Leaderboard Access →
                  </Link>
                  <Link
                    to="/admin?redirect=/leaderboard"
                    style={{
                      padding: '8px 16px',
                      borderRadius: 8,
                      background: 'linear-gradient(135deg, #FFB400 0%, #D97706 100%)',
                      color: '#050B22',
                      fontSize: '0.8rem',
                      fontWeight: 800,
                      textDecoration: 'none',
                    }}
                  >
                    Admin Leaderboard Access →
                  </Link>
                </div>
              </div>
            ) : lbLoading ? (
              <div style={{ padding: '20px 0', textAlign: 'center', color: '#94A3B8', fontSize: '0.84rem' }}>
                Loading live leaderboard standings...
              </div>
            ) : lbEntries.length === 0 ? (
              <div style={{ padding: '18px 14px', textAlign: 'center', borderRadius: 10, background: 'rgba(5,11,34,0.65)', border: '1px dashed rgba(255,255,255,0.12)', color: '#94A3B8', fontSize: '0.82rem' }}>
                {lbExams.length === 0
                  ? 'No active public exam leaderboards right now. Sign in as Inspector or Admin to view private assessments and student messages.'
                  : `No candidate scores recorded yet for ${selectedLbCode}. Standings appear automatically as soon as candidates submit.`}
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.1)', color: '#94A3B8', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                      <th style={{ padding: '8px 10px', textAlign: 'left' }}>Rank</th>
                      <th style={{ padding: '8px 10px', textAlign: 'left' }}>Candidate</th>
                      <th style={{ padding: '8px 10px', textAlign: 'left' }}>Hall Ticket</th>
                      <th style={{ padding: '8px 10px', textAlign: 'right' }}>Score</th>
                      <th style={{ padding: '8px 10px', textAlign: 'right' }}>Accuracy</th>
                      <th style={{ padding: '8px 10px', textAlign: 'right' }}>Time</th>
                      <th style={{ padding: '8px 10px', textAlign: 'right' }}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lbEntries.slice(0, 10).map((row) => (
                      <tr key={`${row.hall_ticket}-${row.rank}`} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                        <td style={{ padding: '9px 10px', fontWeight: 800, color: row.rank <= 3 ? '#FFB400' : '#E2E8F0' }}>
                          #{row.rank}
                        </td>
                        <td style={{ padding: '9px 10px', fontWeight: 600, color: '#F8FAFC' }}>{row.name}</td>
                        <td style={{ padding: '9px 10px', fontFamily: 'monospace', color: '#38BDF8' }}>{row.hall_ticket}</td>
                        <td style={{ padding: '9px 10px', textAlign: 'right', fontWeight: 700, color: '#FFFFFF' }}>
                          {row.score}{row.max_score > 0 ? ` / ${row.max_score}` : ''}
                        </td>
                        <td style={{ padding: '9px 10px', textAlign: 'right', color: '#34D399', fontWeight: 700 }}>
                          {row.percentage}%
                        </td>
                        <td style={{ padding: '9px 10px', textAlign: 'right', fontFamily: 'monospace', color: '#CBD5E1' }}>
                          {Math.floor(row.time_taken_seconds / 60)}m {row.time_taken_seconds % 60}s
                        </td>
                        <td style={{ padding: '9px 10px', textAlign: 'right' }}>
                          <span style={{ fontSize: '0.7rem', padding: '2px 7px', borderRadius: 999, background: row.status === 'in_progress' ? 'rgba(56,189,248,0.16)' : 'rgba(16,185,129,0.16)', color: row.status === 'in_progress' ? '#38BDF8' : '#34D399', fontWeight: 700, textTransform: 'uppercase' }}>
                            {row.status === 'in_progress' ? 'Writing' : 'Submitted'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </motion.section>

      {/* ── PORTAL LOGINS (Scroll-Reveal — Student, Inspector & Admin Entries) ── */}
      <motion.section
        initial={{ opacity: 0, y: 18 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.15 }}
        transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
        style={{ position: 'relative', zIndex: 1, padding: '12px 20px 56px', flex: 1 }}
      >
        <div style={{ maxWidth: 980, margin: '0 auto' }}>
          <div style={{ textAlign: 'center', marginBottom: 24 }}>
            <h2 style={{ fontSize: 'clamp(1.4rem,3vw,1.9rem)', fontWeight: 600, margin: '0 0 6px', color: '#FFFFFF', fontFamily: "'Rajdhani',sans-serif" }}>
              Select Portal
            </h2>
            <p style={{ color: '#94A3B8', fontSize: '0.88rem', margin: 0 }}>
              Student Assessment Portal, Inspector Console, or Admin Control Center
            </p>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(250px,1fr))', gap: 16 }}>
            <PortalCard
              icon={<IconGraduation size={26} color="#60A5FA" />}
              badge="Student"
              badgeColor="#60A5FA"
              badgeBg="rgba(37,99,235,0.14)"
              title="Student Portal"
              desc="Sign in or enter your Exam Code to join the lobby, write your exam, and view results."
              href="/login"
              btnId="landing-student-login-btn"
              btnLabel="Student Login"
              glowColor="#3B82F6"
              delay={0.04}
            />
            <PortalCard
              icon={<IconRadar size={26} color="#A78BFA" />}
              badge="Inspector"
              badgeColor="#C4B5FD"
              badgeBg="rgba(139,92,246,0.14)"
              title="Inspector Portal"
              desc="Control live exams, waiting/writing/submitted lobby, violations, issues, and rankings."
              href="/inspector"
              btnId="landing-inspector-login-btn"
              btnLabel="Inspector Login"
              glowColor="#8B5CF6"
              delay={0.08}
            />
            <PortalCard
              icon={<IconHierarchy size={26} color="#FFB400" />}
              badge="Admin"
              badgeColor="#FFB400"
              badgeBg="rgba(255,180,0,0.14)"
              title="Admin Portal"
              desc="Manage colleges, departments, passing years, sections, students, exams, exports, and backups."
              href="/admin"
              btnId="landing-admin-login-btn"
              btnLabel="Admin Login"
              glowColor="#FFB400"
              delay={0.12}
            />
            <PortalCard
              icon={<IconTrophy size={26} color="#34D399" />}
              badge="Admin & Inspector"
              badgeColor="#34D399"
              badgeBg="rgba(16,185,129,0.14)"
              title="Application Leaderboard"
              desc="Restricted rank board with complete exam-wise, college-wise, and section-wise analytics & downloads."
              href="/leaderboard"
              btnId="landing-leaderboard-btn"
              btnLabel="Open Leaderboard"
              glowColor="#10B981"
              delay={0.16}
            />
          </div>
        </div>
      </motion.section>

      <div style={{ borderTop: '1px solid rgba(255, 180, 0, 0.16)' }}>
        <SiteFooter />
      </div>
    </div>
  );
}
