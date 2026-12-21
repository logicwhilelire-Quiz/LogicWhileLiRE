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
            'linear-gradient(rgba(255,180,0,0.032) 1px, transparent 1px), linear-gradient(90deg, rgba(255,180,0,0.032) 1px, transparent 1px)',
          backgroundSize: '48px 48px',
        }}
      />
      <div
        style={{
          position: 'absolute',
          top: '-10%',
          left: '18%',
          width: 'min(620px, 70vw)',
          height: 360,
          background: 'radial-gradient(ellipse, rgba(255,180,0,0.18) 0%, rgba(255,122,0,0.10) 45%, transparent 72%)',
          filter: 'blur(54px)',
        }}
      />
      <div
        style={{
          position: 'absolute',
          top: '36%',
          right: '8%',
          width: 'min(520px, 65vw)',
          height: 360,
          background: 'radial-gradient(ellipse, rgba(255,122,0,0.14) 0%, rgba(29,78,216,0.16) 50%, transparent 75%)',
          filter: 'blur(60px)',
        }}
      />
    </div>
  );
}

const STAFF_ROLES = [
  {
    id: 'admin' as const,
    label: 'Admin',
    title: 'Super Admin Portal',
    href: '/admin',
    btnId: 'landing-admin-login-btn',
    desc: 'Manage colleges, departments, passing years, sections, students, exams, exports, and backups.',
    icon: <IconHierarchy size={20} color="#FFB400" />,
    accent: '#FFB400',
  },
  {
    id: 'inspector' as const,
    label: 'Inspector',
    title: 'Exam Inspector Console',
    href: '/inspector',
    btnId: 'landing-inspector-login-btn',
    desc: 'Launch live exams, control waiting/writing/submitted lobbies, handle violations, issues, and results.',
    icon: <IconRadar size={20} color="#FFB400" />,
    accent: '#FF7A00',
  },
  {
    id: 'faculty' as const,
    label: 'Faculty',
    title: 'Faculty Workspace',
    href: '/faculty/login',
    btnId: 'landing-faculty-login-btn',
    desc: 'Prepare question papers, review assigned sections, evaluate essays, and inspect scoped reports.',
    icon: <IconBuilding size={20} color="#60A5FA" />,
    accent: '#3B82F6',
  },
];

export default function LandingPage() {
  const navigate = useNavigate();
  const [quickExamCode, setQuickExamCode] = useState('');
  const [quickHallTicket, setQuickHallTicket] = useState('');
  const [selectedStaffRole, setSelectedStaffRole] = useState<'admin' | 'inspector' | 'faculty'>('admin');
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
    (staffRole === 'inspector');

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
        background: 'transparent',
        color: 'var(--color-text)',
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
              className="lw-glass"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                borderRadius: 16,
                padding: '12px 22px',
              }}
            >
              <BrandLogo size="md" variant="standard" showTagline={true} />
            </div>
          </div>

          <h1
            style={{
              fontSize: 'clamp(2rem, 5vw, 3.2rem)',
              fontWeight: 700,
              lineHeight: 1.1,
              margin: '0 0 14px',
              letterSpacing: '-0.02em',
              fontFamily: "'Rajdhani',sans-serif",
              color: 'var(--color-text)',
            }}
          >
            <span style={{ whiteSpace: 'nowrap' }}>
              <span style={{ color: '#FF7A00' }}>Logic</span>
              <span>While</span>
              <span style={{ color: '#FFB400' }}>LiRE</span>
            </span>{' '}
            <span>Examination Portal</span>
          </h1>

          {/* Cohesive Logo-Colored Li / R / E Glass Pill Strip */}
          <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
            <span className="lw-glass" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 13px', borderRadius: 999, borderColor: 'rgba(255, 180, 0, 0.36)', fontSize: '0.78rem', fontWeight: 700, color: '#FFB400' }}>
              <strong>Li</strong> <span style={{ color: 'var(--color-text-muted)', fontWeight: 500 }}>Live Proctoring</span>
            </span>
            <span className="lw-glass" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 13px', borderRadius: 999, borderColor: 'rgba(255, 122, 0, 0.36)', fontSize: '0.78rem', fontWeight: 700, color: '#FF7A00' }}>
              <strong>R</strong> <span style={{ color: 'var(--color-text-muted)', fontWeight: 500 }}>Rank Standing</span>
            </span>
            <span className="lw-glass" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 13px', borderRadius: 999, borderColor: 'rgba(59, 130, 246, 0.36)', fontSize: '0.78rem', fontWeight: 700, color: '#3B82F6' }}>
              <strong>E</strong> <span style={{ color: 'var(--color-text-muted)', fontWeight: 500 }}>Evaluation Engine</span>
            </span>
          </div>

          <p style={{ fontSize: '1.02rem', color: 'var(--color-text-muted)', maxWidth: 620, margin: '0 auto 24px', lineHeight: 1.65 }}>
            Secure, section-timed institutional examinations with live server clocks, deterministic shuffling, and verified scorecards.
          </p>

          <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap', marginBottom: 26 }}>
            <Link
              to="/enter-exam"
              id="hero-enter-exam-btn"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                height: 46,
                background: 'linear-gradient(135deg, #FF7A00 0%, #FFB400 100%)',
                color: '#050B22',
                fontWeight: 800,
                fontSize: '0.95rem',
                padding: '0 24px',
                borderRadius: 12,
                textDecoration: 'none',
                boxShadow: '0 8px 24px rgba(255, 122, 0, 0.30)',
              }}
            >
              <IconLaunch size={18} color="#050B22" /> Enter Exam Code
            </Link>
            <Link
              to="/login"
              id="hero-student-gate-btn"
              className="lw-glass"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                height: 46,
                color: 'var(--color-text)',
                fontWeight: 700,
                fontSize: '0.95rem',
                padding: '0 22px',
                borderRadius: 12,
                textDecoration: 'none',
              }}
            >
              <IconGraduation size={18} color="#FFB400" /> Student Sign In
            </Link>
            <Link
              to="/staff"
              id="hero-staff-portal-btn"
              className="lw-glass"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                height: 46,
                color: 'var(--color-text-muted)',
                fontWeight: 600,
                fontSize: '0.92rem',
                padding: '0 20px',
                borderRadius: 12,
                textDecoration: 'none',
              }}
            >
              <IconShield size={16} color="#FF7A00" /> Staff Portal
            </Link>
          </div>

          {/* Frosted Glass Quick Exam Entry Dock */}
          <div
            className="lw-glass"
            style={{
              maxWidth: 740,
              margin: '0 auto',
              borderRadius: 16,
              padding: '18px 20px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconFlash size={16} color="#FFB400" />
                <span style={{ fontSize: '0.84rem', fontWeight: 700, color: '#FFB400' }}>Quick Exam Entry</span>
              </div>
              <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', fontWeight: 500 }}>Exam Code &amp; Hall Ticket</span>
            </div>

            <form onSubmit={handleQuickEntry} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <input
                type="text"
                placeholder="Exam code"
                value={quickExamCode}
                onChange={(e) => setQuickExamCode(e.target.value.toUpperCase())}
                style={{
                  flex: '1 1 170px',
                  height: 42,
                  padding: '0 13px',
                  borderRadius: 10,
                  background: 'var(--glass-bg-strong)',
                  border: '1px solid var(--glass-border)',
                  color: 'var(--color-text)',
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
                  height: 42,
                  padding: '0 13px',
                  borderRadius: 10,
                  background: 'var(--glass-bg-strong)',
                  border: '1px solid var(--glass-border)',
                  color: 'var(--color-text)',
                  fontSize: '0.86rem',
                  fontFamily: 'var(--font-mono, monospace)',
                }}
              />
              <button
                type="submit"
                style={{
                  height: 42,
                  padding: '0 22px',
                  borderRadius: 10,
                  background: 'linear-gradient(135deg, #FF7A00 0%, #FFB400 100%)',
                  color: '#050B22',
                  fontWeight: 800,
                  fontSize: '0.86rem',
                  border: 'none',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  whiteSpace: 'nowrap',
                  boxShadow: '0 6px 18px rgba(255, 122, 0, 0.28)',
                }}
              >
                <IconLaunch size={16} color="#050B22" /> Start Exam
              </button>
            </form>
          </div>
        </div>
      </section>

      {/* ── ENGINE CAPABILITIES BAND (Frosted Glass Trio) ── */}
      <motion.section
        initial={{ opacity: 0, y: 18 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.15 }}
        transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
        style={{
          position: 'relative',
          zIndex: 1,
          padding: '22px 20px 28px',
        }}
      >
        <div style={{ maxWidth: 980, margin: '0 auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
          {[
            {
              tag: 'Proctoring Shield',
              icon: <IconShield size={22} color="#FFB400" />,
              title: 'Zero-Trust Proctoring',
              color: '#FFB400',
              desc: 'Fullscreen lock, camera-cover blocking, single-session eviction, and Inspector Restart Exam.',
            },
            {
              tag: 'Compiler & Essay',
              icon: <IconCode size={22} color="#FF7A00" />,
              title: '5-Language Sandbox',
              color: '#FF7A00',
              desc: 'Python, Java, C, C++, and JavaScript runner alongside diagram and timed essay sections.',
            },
            {
              tag: 'Rank & Exports',
              icon: <IconAnalytics size={22} color="#3B82F6" />,
              title: 'Live Rank & Analytics',
              color: '#3B82F6',
              desc: 'Within-section shuffling, live scorecards, and Excel, PDF & Word paper downloads.',
            },
          ].map((feat) => (
            <div
              key={feat.tag}
              className="lw-glass"
              style={{
                borderRadius: 16,
                padding: '18px 20px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                borderTop: `2px solid ${feat.color}66`,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ display: 'inline-flex', padding: 8, borderRadius: 10, background: `${feat.color}1C`, border: `1px solid ${feat.color}40` }}>
                  {feat.icon}
                </span>
                <strong style={{ fontSize: '1.02rem', color: 'var(--color-text)', fontFamily: "'Rajdhani',sans-serif", letterSpacing: '0.01em' }}>{feat.title}</strong>
              </div>
              <p style={{ margin: 0, fontSize: '0.82rem', lineHeight: 1.55, color: 'var(--color-text-muted)' }}>{feat.desc}</p>
            </div>
          ))}
        </div>
      </motion.section>

      {/* ── BALANCED 2-PANEL FROSTED GLASS PORTAL DOCK (Student + Unified Staff) ── */}
      <section
        style={{ position: 'relative', zIndex: 1, padding: '16px 20px 64px', flex: 1 }}
      >
        <div style={{ maxWidth: 980, margin: '0 auto' }}>
          <div style={{ textAlign: 'center', marginBottom: 24 }}>
            <h2 style={{ fontSize: 'clamp(1.5rem,3vw,2rem)', fontWeight: 700, margin: '0 0 6px', color: 'var(--color-text)', fontFamily: "'Rajdhani',sans-serif" }}>
              Choose Your <span style={{ color: '#FFB400' }}>Portal</span>
            </h2>
            <p style={{ color: 'var(--color-text-muted)', fontSize: '0.88rem', margin: 0 }}>
              Dedicated frosted access for candidates and institutional staff on LogicWhileLiRE
            </p>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
              gap: 20,
              alignItems: 'stretch',
            }}
          >
            {/* LEFT GLASS PANEL: STUDENT PORTAL */}
            <div
              className="lw-glass-strong"
              style={{
                borderRadius: 20,
                padding: '28px 26px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 20,
                borderTop: '2px solid rgba(255, 180, 0, 0.65)',
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
                  <div style={{ display: 'inline-flex', padding: 12, borderRadius: 14, background: 'rgba(255, 180, 0, 0.16)', border: '1px solid rgba(255, 180, 0, 0.38)' }}>
                    <IconGraduation size={26} color="#FFB400" />
                  </div>
                  <span style={{ padding: '4px 12px', borderRadius: 999, fontSize: '0.72rem', fontWeight: 700, background: 'rgba(255, 180, 0, 0.14)', border: '1px solid rgba(255, 180, 0, 0.36)', color: '#FFB400' }}>
                    Candidate Access
                  </span>
                </div>

                <h3 style={{ margin: '0 0 8px', fontSize: '1.45rem', fontWeight: 700, color: 'var(--color-text)', fontFamily: "'Rajdhani',sans-serif" }}>
                  Student Portal
                </h3>
                <p style={{ margin: 0, fontSize: '0.88rem', lineHeight: 1.6, color: 'var(--color-text-muted)' }}>
                  Sign in with your Roll Number &amp; password to view allocated exams, enter the waiting lobby, complete section-timed papers, and download verified scorecards.
                </p>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <Link
                  to="/login"
                  id="landing-student-login-btn"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    height: 46,
                    borderRadius: 12,
                    background: 'linear-gradient(135deg, #FF7A00 0%, #FFB400 100%)',
                    color: '#050B22',
                    fontWeight: 800,
                    fontSize: '0.92rem',
                    textDecoration: 'none',
                    boxShadow: '0 8px 22px rgba(255, 122, 0, 0.28)',
                  }}
                >
                  Student Sign In →
                </Link>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <Link
                    to="/enter-exam"
                    className="lw-glass"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      height: 38,
                      borderRadius: 10,
                      color: 'var(--color-text)',
                      fontSize: '0.8rem',
                      fontWeight: 600,
                      textDecoration: 'none',
                    }}
                  >
                    Enter Exam Code
                  </Link>
                  <Link
                    to="/register"
                    className="lw-glass"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      height: 38,
                      borderRadius: 10,
                      color: 'var(--color-text-muted)',
                      fontSize: '0.8rem',
                      fontWeight: 600,
                      textDecoration: 'none',
                    }}
                  >
                    Register Student
                  </Link>
                </div>
              </div>
            </div>

            {/* RIGHT GLASS PANEL: UNIFIED STAFF PORTAL (Admin | Inspector | Faculty) */}
            {(() => {
              const activeRole = STAFF_ROLES.find((r) => r.id === selectedStaffRole) || STAFF_ROLES[0];
              return (
                <div
                  className="lw-glass-strong"
                  style={{
                    borderRadius: 20,
                    padding: '28px 26px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 20,
                    borderTop: '2px solid rgba(255, 122, 0, 0.65)',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
                      <div style={{ display: 'inline-flex', padding: 12, borderRadius: 14, background: 'rgba(255, 122, 0, 0.16)', border: '1px solid rgba(255, 122, 0, 0.38)' }}>
                        <IconShield size={26} color="#FF7A00" />
                      </div>
                      <span style={{ padding: '4px 12px', borderRadius: 999, fontSize: '0.72rem', fontWeight: 700, background: 'rgba(255, 122, 0, 0.14)', border: '1px solid rgba(255, 122, 0, 0.36)', color: '#FF7A00' }}>
                        Staff &amp; Operations
                      </span>
                    </div>

                    <h3 style={{ margin: '0 0 12px', fontSize: '1.45rem', fontWeight: 700, color: 'var(--color-text)', fontFamily: "'Rajdhani',sans-serif" }}>
                      Staff Portal
                    </h3>

                    {/* Segmented Glass Role Switcher */}
                    <div
                      role="tablist"
                      aria-label="Select staff role"
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(3, 1fr)',
                        gap: 6,
                        padding: 4,
                        borderRadius: 12,
                        background: 'var(--glass-bg)',
                        border: '1px solid var(--glass-border)',
                        marginBottom: 14,
                      }}
                    >
                      {STAFF_ROLES.map((role) => {
                        const active = role.id === selectedStaffRole;
                        return (
                          <button
                            key={role.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => setSelectedStaffRole(role.id)}
                            style={{
                              height: 36,
                              borderRadius: 8,
                              fontSize: '0.8rem',
                              fontWeight: active ? 700 : 600,
                              color: active ? '#050B22' : 'var(--color-text-muted)',
                              background: active ? `linear-gradient(135deg, ${role.accent} 0%, #FFB400 100%)` : 'transparent',
                              border: 'none',
                              cursor: 'pointer',
                              transition: 'background-color 140ms ease, color 140ms ease',
                            }}
                          >
                            {role.label}
                          </button>
                        );
                      })}
                    </div>

                    <p style={{ margin: 0, fontSize: '0.86rem', lineHeight: 1.6, color: 'var(--color-text-muted)', minHeight: 54 }}>
                      {activeRole.desc}
                    </p>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <Link
                      to={activeRole.href}
                      id={activeRole.btnId}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        height: 48,
                        borderRadius: 12,
                        background: 'linear-gradient(135deg, #0A1C68 0%, #1D4ED8 100%)',
                        color: '#FFFFFF',
                        fontWeight: 700,
                        fontSize: '0.94rem',
                        textDecoration: 'none',
                        border: '1px solid rgba(59, 130, 246, 0.5)',
                        boxShadow: '0 8px 22px rgba(29, 78, 216, 0.30)',
                      }}
                    >
                      {activeRole.icon}
                      <span>Open {activeRole.label} Login →</span>
                    </Link>
                    <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', textAlign: 'center', lineHeight: 1.45 }}>
                      Role-scoped login with server-verified permissions &amp; session security.
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Sleek iOS Frosted Glass 3-Step Exam Flow Strip */}
          <div
            className="lw-glass"
            style={{
              marginTop: 22,
              borderRadius: 18,
              padding: '16px 20px',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 16,
              alignItems: 'center',
            }}
          >
            {[
              { step: '01', color: '#FFB400', title: 'Single Waiting Lobby', desc: 'Join once, pass camera check, and wait for unified inspector start.' },
              { step: '02', color: '#FF7A00', title: 'Section-Timed Paper', desc: 'Shuffled questions & options inside each server-locked section.' },
              { step: '03', color: '#3B82F6', title: 'Verified Scorecard', desc: 'Instant auto-grading, AI essay rubric & downloadable reports.' },
            ].map((item) => (
              <div key={item.step} style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                <span
                  style={{
                    flexShrink: 0,
                    width: 34,
                    height: 34,
                    borderRadius: 10,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontFamily: 'var(--font-mono, monospace)',
                    fontSize: '0.8rem',
                    fontWeight: 800,
                    color: item.color,
                    background: `${item.color}1F`,
                    border: `1px solid ${item.color}4A`,
                  }}
                >
                  {item.step}
                </span>
                <div>
                  <div style={{ fontSize: '0.86rem', fontWeight: 700, color: 'var(--color-text)', marginBottom: 2 }}>{item.title}</div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', lineHeight: 1.45 }}>{item.desc}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <div style={{ borderTop: '1px solid rgba(255, 180, 0, 0.16)' }}>
        <SiteFooter />
      </div>
    </div>
  );
}
