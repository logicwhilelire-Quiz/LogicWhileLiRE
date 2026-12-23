import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { listExams, activateExam } from '../../lib/api';
import AnimatedPage from '../../components/AnimatedPage';
import AdminSidebar from '../../components/layout/AdminSidebar';
import AnimatedCounter from '../../components/AnimatedCounter';
import LogicWhileLiRELoader from '../../components/LogicWhileLiRELoader';
import PortalGuideBanner from '../../components/ui/PortalGuideBanner';
import {
  IconPlus,
  IconRadio,
  IconBuilding,
  IconUsers,
  IconChart,
  IconFileText,
  IconSettings,
  IconShield,
  IconRocket,
} from '../../components/icons/HumanIcons';


import axios from 'axios';
import { API_BASE_URL } from '../../lib/config';

interface Exam {
  id: string;
  title: string;
  duration_minutes: number;
  start_time: string | null;
  is_active: boolean;
  created_at: string;
  created_by_name?: string | null;
  exam_code?: string;
}

interface DashboardWidgetsData {
  live_exams_count: number;
  total_exams_count?: number;
  live_exams: Array<{ id: string; title: string; is_active: boolean; start_time?: string }>;
  students_online: number;
  violations_count: number;
  colleges_count?: number;
  students_count?: number;
  results_count?: number;
  recent_faculty_activity: Array<{
    id: string;
    user_id: string;
    role: string;
    action: string;
    target: string;
    ip: string;
    timestamp: string;
  }>;
  system_health: {
    status: string;
    database: string;
    latency_ms: number;
    socket_engine: string;
    uptime_seconds: number;
    heap_used_mb: number;
    node_version: string;
  };
}

export default function Dashboard() {
  const navigate = useNavigate();
  const [exams, setExams] = useState<Exam[]>([]);
  const [loading, setLoading] = useState(true);
  const [widgets, setWidgets] = useState<DashboardWidgetsData | null>(null);
  const [collegesCount, setCollegesCount] = useState<number>(0);
  const [studentsCount, setStudentsCount] = useState<number>(0);
  const [resultsCount, setResultsCount] = useState<number>(0);
  const [templateCount, setTemplateCount] = useState<number | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<{ text: string; ok: boolean } | null>(null);

  const loadDashboardData = () => {
    setLoading(true);
    setLoadError(null);
    const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token');
    const headers = token ? { Authorization: `Bearer ${token}` } : {};

    Promise.all([
      listExams()
        .then((r) => setExams(r.data.exams || []))
        .catch((err) => {
          setExams([]);
          setLoadError(err?.response?.data?.error || err?.message || 'Unable to reach assessment server.');
        }),
      axios
        .get(`${API_BASE_URL}/api/admin/dashboard-widgets`, { headers })
        .then((r) => {
          const w = r.data?.widgets;
          if (w) {
            setWidgets(w);
            if (typeof w.colleges_count === 'number') setCollegesCount(w.colleges_count);
            if (typeof w.students_count === 'number') setStudentsCount(w.students_count);
            if (typeof w.results_count === 'number') setResultsCount(w.results_count);
          }
        })
        .catch(() => {}),
      axios
        .get(`${API_BASE_URL}/api/admin/mail-templates`, { headers })
        .then((r) => {
          const list = r.data?.templates || [];
          if (Array.isArray(list)) setTemplateCount(list.length);
        })
        .catch(() => {}),
    ]).finally(() => setLoading(false));
  };

  useEffect(() => {
    try {
      const userStr = localStorage.getItem('admin_user');
      if (userStr) {
        const u = JSON.parse(userStr);
        if (u.role === 'inspector' || u.role === 'college_admin') {
          navigate('/admin/inspector', { replace: true });
          return;
        }
        if (u.role === 'faculty') {
          navigate('/admin/exams', { replace: true });
          return;
        }
      }
    } catch {}

    loadDashboardData();
  }, [navigate]);

  const activeCount = widgets?.live_exams_count ?? exams.filter((e) => e.is_active).length;

  async function handleToggle(exam: Exam) {
    setTogglingId(exam.id);
    setActionBanner(null);
    const nextState = !exam.is_active;
    try {
      await activateExam(exam.id, nextState);
      setExams((prev) =>
        prev.map((e) => (e.id === exam.id ? { ...e, is_active: nextState } : e))
      );
      setActionBanner({
        ok: true,
        text: `Assessment "${exam.title}" is now ${nextState ? 'LIVE' : 'INACTIVE'}.`,
      });
    } catch (err: any) {
      setActionBanner({
        ok: false,
        text: err?.response?.data?.error || `Failed to ${nextState ? 'launch' : 'deactivate'} "${exam.title}".`,
      });
    } finally {
      setTogglingId(null);
    }
  }

  return (
    <AnimatedPage>
      <div className="admin-layout" style={{ display: 'flex', minHeight: '100vh', background: 'var(--color-bg, #050814)' }}>
        <AdminSidebar activeTab="dashboard" />

        <main className="admin-content" style={{ flex: 1, padding: '32px 40px', overflowY: 'auto' }}>
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 28, flexWrap: 'wrap', gap: 16 }}>
            <div>
              <div style={{ fontSize: '0.78rem', color: 'var(--lw-gold-text, #FFB400)', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>
                <span style={{ color: 'var(--lw-orange-text, #FF7A00)' }}>Logic</span><span style={{ color: 'var(--color-text)' }}>While</span>{' '}<span style={{ color: 'var(--lw-gold-text, #FFB400)' }}>LiRE</span> <span style={{ color: 'var(--color-text-muted)' }}>Control Center</span>
              </div>
              <h1 style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--color-text)', margin: 0, fontFamily: 'var(--font-display)' }}>
                Administrative Dashboard
              </h1>
              <p style={{ color: 'var(--color-text-muted)', fontSize: '0.88rem', margin: '4px 0 0 0' }}>
                Single Source of Truth · Full Control over Exams, Students, Proctoring &amp; Engine
              </p>
            </div>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                id="dashboard-create-exam-btn"
                onClick={() => navigate('/admin/create-exam')}
                className="btn btn-primary"
                style={{ padding: '10px 20px', fontWeight: 700, borderRadius: 8, display: 'flex', alignItems: 'center', gap: 8 }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconPlus size={15} /><span>Create Multi-Section Exam</span></span>
              </button>
              <button
                id="dashboard-exam-control-btn"
                onClick={() => navigate('/admin/exams')}
                className="btn btn-secondary"
                style={{ padding: '10px 16px', fontWeight: 700, borderRadius: 8, display: 'flex', alignItems: 'center', gap: 8 }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconRocket size={15} /><span>Exam Control &amp; Launch</span></span>
              </button>
              <button
                id="dashboard-live-monitor-btn"
                onClick={() => navigate('/admin/monitor')}
                className="btn btn-secondary"
                style={{ padding: '10px 18px', fontWeight: 700, borderRadius: 8, display: 'flex', alignItems: 'center', gap: 8 }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconRadio size={15} /><span>Live Monitor (100-Tile Wall)</span></span>
              </button>
            </div>
          </div>

          {/* ── PHASE 2 WIDGETS: Live Exams, Students Online, Violations, System Health ── */}
          <PortalGuideBanner
            portal="admin"
            steps={[
              'Manage Colleges, Branches, Batches & Students (Archive safely instead of deleting).',
              'Create or Reuse Saved Question Papers with the 7-section 60Q/75M Infosys default template.',
              'Control Exam Schedules, Violation Limits, Watermark Opacity & Official Mail Dispatch.',
              'Review Essay 5-Level AI Ratings, Export Filtered Excel/PDF Results & Run Drive Restore Tests.',
            ]}
          />

          {loadError && (
            <div className="alert alert-error mb-3" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
              <span>{loadError}</span>
              <button type="button" className="btn btn-sm btn-secondary" onClick={loadDashboardData}>
                Retry Sync
              </button>
            </div>
          )}

          {actionBanner && (
            <div
              className={`alert ${actionBanner.ok ? 'alert-success' : 'alert-error'}`}
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 16 }}
            >
              <span>{actionBanner.text}</span>
              <button
                type="button"
                onClick={() => setActionBanner(null)}
                style={{ background: 'none', border: 'none', color: 'inherit', fontWeight: 700, cursor: 'pointer' }}
                aria-label="Dismiss message"
              >
                ✕
              </button>
            </div>
          )}
          {/* ── 6 CORE METRIC CARDS: Colleges, Students, Active Exams, Live Attendance, Results, Alerts ── */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16, marginBottom: 24 }}>
            {/* Card 1: Colleges */}
            <div
              className="card lw-glass"
              onClick={() => navigate('/admin/colleges')}
              style={{ padding: '18px 20px', border: '1px solid rgba(56, 189, 248, 0.36)', borderRadius: 14, cursor: 'pointer', transition: 'transform 0.15s ease' }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--lw-blue-text, #38BDF8)', fontWeight: 800, letterSpacing: '0.05em' }}>
                  Colleges &amp; Campuses
                </span>
                <IconBuilding size={20} color="var(--lw-blue-text, #38BDF8)" />
              </div>
              <div style={{ fontSize: '2.1rem', fontWeight: 800, color: 'var(--color-text)', marginTop: 6, fontFamily: 'var(--font-display)' }}>
                <AnimatedCounter value={collegesCount} />
              </div>
              <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', marginTop: 4 }}>
                Autonomous collegiate nodes
              </div>
            </div>

            {/* Card 2: Students */}
            <div
              className="card lw-glass"
              onClick={() => navigate('/admin/students')}
              style={{ padding: '18px 20px', border: '1px solid rgba(99, 102, 241, 0.36)', borderRadius: 14, cursor: 'pointer', transition: 'transform 0.15s ease' }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--lw-blue-text, #818CF8)', fontWeight: 800, letterSpacing: '0.05em' }}>
                  Authoritative Students
                </span>
                <IconUsers size={20} color="var(--lw-blue-text, #818CF8)" />
              </div>
              <div style={{ fontSize: '2.1rem', fontWeight: 800, color: 'var(--color-text)', marginTop: 6, fontFamily: 'var(--font-display)' }}>
                <AnimatedCounter value={studentsCount} />
              </div>
              <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', marginTop: 4 }}>
                Enrolled candidate records
              </div>
            </div>

            {/* Card 3: Active Exams */}
            <div
              className="card lw-glass"
              onClick={() => navigate('/admin/exams')}
              style={{ padding: '18px 20px', border: '1px solid rgba(43, 127, 255, 0.36)', borderRadius: 14, cursor: 'pointer', transition: 'transform 0.15s ease' }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--lw-blue-text, var(--color-primary))', fontWeight: 800, letterSpacing: '0.05em' }}>
                  Active Exams
                </span>
                <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: '#3B82F6', boxShadow: '0 0 8px #3B82F6' }} />
              </div>
              <div style={{ fontSize: '2.1rem', fontWeight: 800, color: 'var(--lw-blue-text, var(--color-primary))', marginTop: 6, fontFamily: 'var(--font-display)' }}>
                <AnimatedCounter value={widgets?.live_exams_count ?? activeCount} />
              </div>
              <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', marginTop: 4 }}>
                {(widgets?.total_exams_count ?? exams.length)} total managed assessments
              </div>
            </div>

            {/* Card 4: Live Attendance */}
            <div
              className="card lw-glass"
              onClick={() => navigate('/admin/monitor')}
              style={{ padding: '18px 20px', border: '1px solid rgba(16, 185, 129, 0.36)', borderRadius: 14, cursor: 'pointer', transition: 'transform 0.15s ease' }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--lw-emerald-text, #10B981)', fontWeight: 800, letterSpacing: '0.05em' }}>
                  Live Attendance
                </span>
                <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: '#10B981', boxShadow: '0 0 8px #10B981' }} />
              </div>
              <div style={{ fontSize: '2.1rem', fontWeight: 800, color: 'var(--lw-emerald-text, #10B981)', marginTop: 6, fontFamily: 'var(--font-display)' }}>
                <AnimatedCounter value={widgets?.students_online ?? 0} />
              </div>
              <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', marginTop: 4 }}>
                Active online terminal sessions
              </div>
            </div>

            {/* Card 5: Results */}
            <div
              className="card lw-glass"
              onClick={() => navigate('/admin/results')}
              style={{ padding: '18px 20px', border: '1px solid rgba(245, 158, 11, 0.36)', borderRadius: 14, cursor: 'pointer', transition: 'transform 0.15s ease' }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--lw-gold-text, #F59E0B)', fontWeight: 800, letterSpacing: '0.05em' }}>
                  Evaluated Results
                </span>
                <IconChart size={20} color="var(--lw-gold-text, #F59E0B)" />
              </div>
              <div style={{ fontSize: '2.1rem', fontWeight: 800, color: 'var(--lw-gold-text, #F59E0B)', marginTop: 6, fontFamily: 'var(--font-display)' }}>
                <AnimatedCounter value={resultsCount} />
              </div>
              <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', marginTop: 4 }}>
                Published student scorecards
              </div>
            </div>

            {/* Card 6: Alerts */}
            <div
              className="card lw-glass"
              onClick={() => navigate('/admin/activity')}
              style={{ padding: '18px 20px', border: '1px solid rgba(239, 68, 68, 0.36)', borderRadius: 14, cursor: 'pointer', transition: 'transform 0.15s ease' }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: '#DC2626', fontWeight: 800, letterSpacing: '0.05em' }}>
                  Security Alerts
                </span>
                <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: '#EF4444', boxShadow: '0 0 8px #EF4444' }} />
              </div>
              <div style={{ fontSize: '2.1rem', fontWeight: 800, color: '#EF4444', marginTop: 6, fontFamily: 'var(--font-display)' }}>
                <AnimatedCounter value={widgets?.violations_count ?? 0} />
              </div>
              <div style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)', marginTop: 4 }}>
                Violations, devtools, &amp; quits
              </div>
            </div>
          </div>

          {/* ── Widget 5: Recent Faculty Activity Panel ── */}
          <div className="card lw-glass" style={{ padding: '20px 24px', borderRadius: 14, marginBottom: 32 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
              <div>
                <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--color-text)', margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><IconFileText size={18} color="var(--lw-blue-text, #38BDF8)" /><span>Recent Faculty Activity Feed</span></span>
                </h3>
                <p style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', margin: '4px 0 0 0' }}>
                  Live surveillance of faculty operations, exam modifications, and content authoring
                </p>
              </div>
              <button
                onClick={() => navigate('/admin/activity?role=faculty')}
                className="btn btn-ghost btn-sm"
                style={{ color: 'var(--lw-blue-text, var(--color-primary))', fontWeight: 700 }}
              >
                Open Audit Console →
              </button>
            </div>

            {(!widgets?.recent_faculty_activity || widgets.recent_faculty_activity.length === 0) ? (
              <div style={{ padding: '20px 0', textAlign: 'center', color: 'var(--color-text-muted)', fontSize: '0.86rem' }}>
                No recent faculty actions recorded yet.
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
                  <thead>
                    <tr style={{ background: 'var(--glass-bg)', borderBottom: '1px solid var(--color-border)' }}>
                      <th style={{ padding: '8px 12px', textAlign: 'left', color: 'var(--color-text-muted)' }}>Action</th>
                      <th style={{ padding: '8px 12px', textAlign: 'left', color: 'var(--color-text-muted)' }}>Target</th>
                      <th style={{ padding: '8px 12px', textAlign: 'left', color: 'var(--color-text-muted)' }}>Faculty ID</th>
                      <th style={{ padding: '8px 12px', textAlign: 'left', color: 'var(--color-text-muted)' }}>IP Address</th>
                      <th style={{ padding: '8px 12px', textAlign: 'right', color: 'var(--color-text-muted)' }}>Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {widgets.recent_faculty_activity.map((l) => (
                      <tr key={l.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                        <td style={{ padding: '10px 12px' }}>
                          <span style={{ padding: '2px 8px', borderRadius: 4, fontSize: '0.72rem', fontWeight: 700, background: 'rgba(43, 127, 255, 0.14)', color: 'var(--lw-blue-text, var(--color-primary))' }}>
                            {l.action}
                          </span>
                        </td>
                        <td style={{ padding: '10px 12px', color: 'var(--color-text)', fontFamily: 'var(--font-mono)', fontSize: '0.78rem' }}>
                          {l.target}
                        </td>
                        <td style={{ padding: '10px 12px', color: 'var(--color-text-muted)' }}>
                          {l.user_id}
                        </td>
                        <td style={{ padding: '10px 12px', color: 'var(--color-text-muted)', fontFamily: 'var(--font-mono)', fontSize: '0.75rem' }}>
                          {l.ip}
                        </td>
                        <td style={{ padding: '10px 12px', textAlign: 'right', color: 'var(--color-text-muted)' }}>
                          {new Date(l.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Exam Creation Quick Workflows */}
          <div style={{ marginBottom: 28 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
              <h2 style={{ fontSize: '1.15rem', fontWeight: 700, color: 'var(--color-text)', margin: 0 }}>
                Exam Creation &amp; Allocation Hub
              </h2>
              <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
                Direct workflows displayed for rapid test setup, paper reuse, and multi-section delivery
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
              {[
                {
                  title: 'Create Multi-Section Exam',
                  desc: 'Infosys 7-section preset or custom sections with timers, marks, shuffle & AI Essay.',
                  action: 'Create Exam',
                  route: '/admin/create-exam',
                  accent: '#FFB400',
                  accentText: 'var(--lw-gold-text, #FFB400)',
                },
                {
                  title: 'Exam Control & Settings',
                  desc: 'Edit active exams, toggle answer reveal, violation limits & launch controls.',
                  action: 'Open Exam Control',
                  route: '/admin/exams',
                  accent: '#38BDF8',
                  accentText: 'var(--lw-blue-text, #38BDF8)',
                },
                {
                  title: 'Exam Codes & Allocations',
                  desc: 'Allocate across 2+ classes/sections with per-allocation Edit & Download.',
                  action: 'Manage Exam Codes',
                  route: '/admin/exam-codes',
                  accent: '#10B981',
                  accentText: 'var(--lw-emerald-text, #10B981)',
                },
                {
                  title: 'Exam Papers Library',
                  desc: 'Auto-saved uploaded papers: clone, edit, preview in Student View & reuse cleanly.',
                  action: 'Open Paper Library',
                  route: '/admin/exam-papers',
                  accent: '#A855F7',
                  accentText: '#7C3AED',
                },
              ].map((wf) => (
                <div
                  key={wf.route}
                  className="card lw-glass"
                  onClick={() => navigate(wf.route)}
                  style={{
                    padding: '16px 18px',
                    border: `1px solid ${wf.accent}45`,
                    borderLeft: `4px solid ${wf.accent}`,
                    borderRadius: 12,
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '0.94rem', color: 'var(--color-text)', marginBottom: 4 }}>{wf.title}</div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', lineHeight: 1.45 }}>{wf.desc}</div>
                  </div>
                  <span style={{ fontSize: '0.76rem', fontWeight: 800, color: wf.accentText }}>{wf.action} →</span>
                </div>
              ))}
            </div>
          </div>

          {/* Quick Launch Cards */}
          <h2 style={{ fontSize: '1.2rem', fontWeight: 700, color: 'var(--color-text)', marginBottom: 14 }}>
            Control Center Operations
          </h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16, marginBottom: 36 }}>
            {[
              {
                title: 'Colleges & Hierarchy',
                desc: 'Register campuses and configure Course, Branch, Passout Year, and Section structures cleanly.',
                action: 'Configure Structure',
                route: '/admin/colleges',
                color: '#38BDF8',
              },
              {
                title: 'Exam Control',
                desc: 'Create, duplicate, edit, set duration, passing %, and toggles (Proctoring, Leaderboard, Fullscreen Lock).',
                action: 'Manage Exams',
                route: '/admin/exams',
                color: '#2B7FFF',
              },
              {
                title: 'Question Bank Control',
                desc: '1-Click Excel import, edit, reorder, marks, difficulty, and public/hidden coding test cases.',
                action: 'Open Bank',
                route: '/admin/questions',
                color: '#8B5CF6',
              },
              {
                title: 'Student Roster Control',
                desc: 'Upload student roster via Excel. Block/unblock candidates during exams. Set attempt limits.',
                action: 'Manage Students',
                route: '/admin/students',
                color: '#10B981',
              },
              {
                title: 'Live Monitor & Waiting Lobby',
                desc: 'Monitor active candidate screens, inspect Waiting Lobby queues, release candidates, or extend exam time.',
                action: 'Open Monitor & Lobby',
                route: '/admin/monitor',
                color: '#EC4899',
              },
              {
                title: 'Result & Analytics Control',
                desc: 'View pass %, cheating flags, topic breakdown, recalculate scores, give grace marks, and publish results.',
                action: 'Review Results',
                route: '/admin/results',
                color: '#F59E0B',
              },
              {
                title: 'Mail Drafts & Forwarders Hub',
                desc: `Dispatch ${templateCount !== null ? `all ${templateCount} registered` : 'registered'} templates, Quick Drafts (Welcome, Reset, Exam, Report, Schedule), and manage auto-forwarders.`,
                action: 'Open Mail Studio',
                route: '/admin/mail-logs',
                color: '#34D399',
              },
              {
                title: 'Platform & Engine Control',
                desc: 'Brand styling, allowed code runtimes (Python/JS/C++), timeout limits, and cloud backups.',
                action: 'Portal Settings',
                route: '/admin/settings',
                color: '#6366F1',
              },
            ].map((card, i) => (
              <div
                key={i}
                className="card lw-glass"
                onClick={() => navigate(card.route)}
                style={{
                  padding: '22px 24px',
                  border: `1px solid ${card.color}40`,
                  borderTop: `3px solid ${card.color}`,
                  borderRadius: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  cursor: 'pointer',
                  transition: 'transform 0.18s ease, box-shadow 0.18s ease',
                }}
              >
                <div>
                  <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--color-text)', margin: '0 0 8px 0' }}>
                    {card.title}
                  </h3>
                  <p style={{ fontSize: '0.83rem', color: 'var(--color-text-muted)', lineHeight: 1.5, margin: 0 }}>
                    {card.desc}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    navigate(card.route);
                  }}
                  className="btn btn-ghost btn-sm"
                  style={{
                    marginTop: 18,
                    alignSelf: 'flex-start',
                    color: 'var(--lw-blue-text, var(--color-primary))',
                    border: `1px solid ${card.color}55`,
                    fontWeight: 700,
                  }}
                >
                  {card.action} →
                </button>
              </div>
            ))}
          </div>

          {/* Active Assessments Table */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
            <div>
              <h2 style={{ fontSize: '1.2rem', fontWeight: 700, color: 'var(--color-text)', margin: 0 }}>
                Live Assessments
              </h2>
              <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', marginTop: 2 }}>
                Showing {Math.min(5, exams.length)} of {exams.length} assessment{exams.length === 1 ? '' : 's'}
              </div>
            </div>
            <button onClick={() => navigate('/admin/exams')} className="btn btn-ghost btn-sm" style={{ color: 'var(--color-primary)' }}>
              View All Exams →
            </button>
          </div>

          <div className="card" style={{ padding: 0, overflow: 'hidden', borderRadius: 12, border: '1px solid var(--color-border)' }}>
            {loading ? (
              <div style={{ padding: '40px 0', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <LogicWhileLiRELoader size="sm" message="Loading active LogicWhile LiRE assessments..." />
              </div>
            ) : exams.length === 0 ? (
              <div style={{ padding: 40, textAlign: 'center', color: 'var(--color-text-muted)' }}>
                No exams found. Click <strong>Create / Launch Exam</strong> to set up your first assessment.
              </div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
                <thead>
                  <tr style={{ background: 'rgba(255, 255, 255, 0.03)', borderBottom: '1px solid var(--color-border)' }}>
                    <th style={{ padding: '12px 18px', textAlign: 'left', color: 'var(--color-text-faint)', fontWeight: 600 }}>Title / Access Code</th>
                    <th style={{ padding: '12px 18px', textAlign: 'left', color: 'var(--color-text-faint)', fontWeight: 600 }}>Duration</th>
                    <th style={{ padding: '12px 18px', textAlign: 'left', color: 'var(--color-text-faint)', fontWeight: 600 }}>Status</th>
                    <th style={{ padding: '12px 18px', textAlign: 'right', color: 'var(--color-text-faint)', fontWeight: 600 }}>Admin Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {exams.slice(0, 5).map((exam) => (
                    <tr key={exam.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                      <td style={{ padding: '14px 18px' }}>
                        <div style={{ fontWeight: 700, color: 'var(--color-text)' }}>{exam.title}</div>
                        <div style={{ fontSize: '0.74rem', color: 'var(--color-primary)', fontFamily: 'var(--font-mono)' }}>
                          ID: {exam.id.slice(0, 16)}...
                        </div>
                      </td>
                      <td style={{ padding: '14px 18px', color: 'var(--color-text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                        {exam.duration_minutes} mins
                      </td>
                      <td style={{ padding: '14px 18px' }}>
                        <span
                          style={{
                            padding: '4px 10px',
                            borderRadius: 6,
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            background: exam.is_active ? 'rgba(16, 185, 129, 0.15)' : 'rgba(255, 255, 255, 0.06)',
                            color: exam.is_active ? '#10B981' : 'var(--color-text-muted)',
                            border: `1px solid ${exam.is_active ? 'rgba(16, 185, 129, 0.3)' : 'transparent'}`,
                          }}
                        >
                          {exam.is_active ? 'LIVE' : 'INACTIVE'}
                        </span>
                      </td>
                      <td style={{ padding: '14px 18px', textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: 8 }}>
                          <button
                            onClick={() => handleToggle(exam)}
                            disabled={togglingId === exam.id}
                            className="btn btn-sm"
                            style={{
                              background: exam.is_active ? 'rgba(239, 68, 68, 0.15)' : 'rgba(16, 185, 129, 0.15)',
                              color: exam.is_active ? '#EF4444' : '#10B981',
                              border: `1px solid ${exam.is_active ? 'rgba(239,68,68,0.3)' : 'rgba(16,185,129,0.3)'}`,
                              fontSize: '0.78rem',
                              fontWeight: 700,
                              opacity: togglingId === exam.id ? 0.65 : 1,
                            }}
                          >
                            {togglingId === exam.id ? 'Updating...' : exam.is_active ? 'Deactivate' : 'Launch'}
                          </button>
                          <button
                            onClick={() => navigate(`/admin/monitor/${exam.exam_code || exam.id}`)}
                            className="btn btn-ghost btn-sm"
                            style={{ fontSize: '0.78rem' }}
                          >
                            Monitor &amp; Lobby
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </main>
      </div>
    </AnimatedPage>
  );
}
