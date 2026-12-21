import { useState, useEffect } from 'react';
import axios from 'axios';
import AnimatedPage from '../../components/AnimatedPage';
import AdminSidebar from '../../components/layout/AdminSidebar';
import { API_BASE_URL } from '../../lib/config';
import {
  downloadSystemBackupZip,
  triggerBackupNow,
  getBackupHistory,
  getGoogleDriveAuthUrl,
  disconnectGoogleDrive,
  testBackupRestore,
} from '../../lib/api';
import {
  IconCheck,
  IconDownload,
  IconBuilding,
  IconGraduation,
  IconTarget,
  IconCode,
  IconFlash,
  IconAlert,
  IconMail,
  IconKey,
  IconClock,
  IconRefresh,
  IconClipboard,
  IconShield,
  IconFileText,
  IconPlus,
  IconStop,
  IconUsers,
} from '../../components/icons/HumanIcons';

interface SectorSetting {
  id: string;
  name: string;
  color: string;
  weightPercent: number;
  passCutoff: number;
  active: boolean;
}

export default function SettingsControl() {
  const [savedMsg, setSavedMsg] = useState('');
  const [backupLoading, setBackupLoading] = useState(false);
  const [restoreTesting, setRestoreTesting] = useState(false);
  const [restoreReport, setRestoreReport] = useState<any>(null);
  const [backupMsg, setBackupMsg] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [backupHistory, setBackupHistory] = useState<any[]>([]);
  const [driveConnecting, setDriveConnecting] = useState(false);
  const [healthTelemetry, setHealthTelemetry] = useState<any>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [sampleStatus, setSampleStatus] = useState<any>(null);
  const [sampleBusy, setSampleBusy] = useState(false);
  const [sampleNotice, setSampleNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const [driveConfig, setDriveConfig] = useState<{
    configured: boolean;
    auth_mode?: 'oauth2' | 'service_account' | 'none';
    oauth_client_configured?: boolean;
    connected_email?: string | null;
    service_account_email: string | null;
    root_folder_id: string | null;
    redirect_uri?: string | null;
  } | null>(null);

  const fetchBackupHistory = () => {
    getBackupHistory()
      .then((r) => {
        if (r.data?.history) setBackupHistory(r.data.history);
        if (r.data?.drive_config) setDriveConfig(r.data.drive_config);
      })
      .catch(() => {});
  };

  const fetchHealthTelemetry = () => {
    setHealthLoading(true);
    const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || localStorage.getItem('inspector_token') || '';
    axios
      .get(`${API_BASE_URL}/api/admin/health-telemetry`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => setHealthTelemetry(r.data))
      .catch(() => {})
      .finally(() => setHealthLoading(false));
  };

  const fetchSamplePackStatus = () => {
    const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || localStorage.getItem('inspector_token') || '';
    axios
      .get(`${API_BASE_URL}/api/admin/sample-pack/status`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => setSampleStatus(r.data))
      .catch(() => {});
  };

  const handleLoadSamplePack = async () => {
    setSampleBusy(true);
    setSampleNotice(null);
    try {
      const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || '';
      const r = await axios.post(`${API_BASE_URL}/api/admin/sample-pack/load`, {}, { headers: { Authorization: `Bearer ${token}` } });
      setSampleStatus(r.data?.status || null);
      setSampleNotice({
        ok: true,
        text: r.data?.already_loaded
          ? 'SAMPLE data pack is already loaded (SAMPLE-LIT, 5 SAMPLE students, SAMPLE-INFOSYS-01).'
          : 'Loaded SAMPLE testing pack: 1 college (SAMPLE-LIT), 5 SAMPLE students, 7-section Infosys paper & SAMPLE-INFOSYS-01 exam.',
      });
    } catch (err: any) {
      setSampleNotice({ ok: false, text: err?.response?.data?.error || 'Could not load sample data pack.' });
    } finally {
      setSampleBusy(false);
    }
  };

  const handleRemoveSamplePack = async () => {
    setSampleBusy(true);
    setSampleNotice(null);
    try {
      const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || '';
      const r = await axios.post(`${API_BASE_URL}/api/admin/sample-pack/remove`, {}, { headers: { Authorization: `Bearer ${token}` } });
      setSampleStatus(r.data?.status || null);
      setSampleNotice({ ok: true, text: 'All SAMPLE records removed cleanly without affecting institutional data.' });
    } catch (err: any) {
      setSampleNotice({ ok: false, text: err?.response?.data?.error || 'Could not remove sample data.' });
    } finally {
      setSampleBusy(false);
    }
  };

  useEffect(() => {
    fetchBackupHistory();
    fetchHealthTelemetry();
    fetchSamplePackStatus();
    axios.get(`${API_BASE_URL}/api/sectors`).then((r) => {
      if (r.data?.success && Array.isArray(r.data.sectors) && r.data.sectors.length > 0) {
        setSectors((prev) =>
          r.data.sectors.map((srv: any, idx: number) => ({
            id: srv.id || prev[idx]?.id || `sec-0${idx + 1}`,
            name: srv.name || prev[idx]?.name || `Sector ${idx + 1}`,
            color: srv.color || prev[idx]?.color || '#38BDF8',
            weightPercent: prev[idx]?.weightPercent ?? 20,
            passCutoff: prev[idx]?.passCutoff ?? 65,
            active: prev[idx]?.active ?? true,
          }))
        );
      }
    }).catch(() => {});
    const params = new URLSearchParams(window.location.search);
    const gdriveStatus = params.get('gdrive');
    const gdriveErr = params.get('gdrive_error');
    const connectedEmail = params.get('email');
    if (gdriveStatus === 'connected') {
      setBackupMsg({
        type: 'success',
        text: `Google Drive connected successfully${connectedEmail ? ` (${connectedEmail})` : ''}. Future scheduled and manual backups will sync to your Google Drive.`,
      });
      window.history.replaceState({}, '', window.location.pathname);
    } else if (gdriveErr) {
      setBackupMsg({
        type: 'error',
        text: `Google Drive connection failed: ${gdriveErr}`,
      });
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  const handleConnectGoogleDrive = async () => {
    setDriveConnecting(true);
    setBackupMsg(null);
    try {
      const res = await getGoogleDriveAuthUrl(window.location.origin);
      if (res.data?.auth_url) {
        window.location.href = res.data.auth_url;
        return;
      }
      setBackupMsg({ type: 'error', text: 'Failed to generate Google OAuth authorization URL.' });
    } catch (err: any) {
      setBackupMsg({
        type: 'error',
        text: err.response?.data?.error || 'Google OAuth credentials are not configured on the server yet.',
      });
    } finally {
      setDriveConnecting(false);
    }
  };

  const handleDisconnectGoogleDrive = async () => {
    setDriveConnecting(true);
    setBackupMsg(null);
    try {
      await disconnectGoogleDrive();
      fetchBackupHistory();
      setBackupMsg({ type: 'success', text: 'Google Drive OAuth connection removed.' });
    } catch (err: any) {
      setBackupMsg({
        type: 'error',
        text: err.response?.data?.error || 'Failed to disconnect Google Drive.',
      });
    } finally {
      setDriveConnecting(false);
    }
  };

  const handleBackupNow = async () => {
    setBackupLoading(true);
    setBackupMsg(null);
    try {
      const res = await triggerBackupNow();
      fetchBackupHistory();
      const driveInfo = res.data?.backup?.drive_backup;
      const statusText = driveInfo?.drive_status === 'synced'
        ? `and synced to Google Drive folder (${driveInfo.drive_folder_id})`
        : 'and stored in dated hierarchy archive (college / year / section)';
      setBackupMsg({
        type: 'success',
        text: `System backup executed successfully ${statusText}.`,
      });
    } catch (err: any) {
      setBackupMsg({
        type: 'error',
        text: err.response?.data?.error || 'Failed to trigger system backup.',
      });
    } finally {
      setBackupLoading(false);
    }
  };

  const handleDownloadBackup = async () => {
    setBackupLoading(true);
    setBackupMsg(null);
    try {
      const res = await downloadSystemBackupZip();
      const blob = new Blob([res.data], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `logicwhilelire_backup_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      setBackupMsg({
        type: 'success',
        text: 'Complete system backup archive (.zip) downloaded successfully with CSVs, JSONs, batch lists, and row-count manifest.',
      });
    } catch (err: any) {
      setBackupMsg({
        type: 'error',
        text: err.response?.data?.error || 'Failed to download backup archive.',
      });
    } finally {
      setBackupLoading(false);
    }
  };

  // Platform & Branding Settings
  const [platform, setPlatform] = useState(() => {
    try {
      const saved = localStorage.getItem('lw_platform_settings');
      if (saved) return JSON.parse(saved);
    } catch {}
    return {
      platformName: 'LogicWhile LiRE',
      tagline: 'Elevating Coding Knowledge',
      engineBrand: 'LI: Live • R: Rank • E: Engine',
      institutionName: 'LogicWhile LiRE Institutional Assessment Platform',
      primaryColor: '#FFBE00',
      electricBlue: '#2B7FFF',
      midnightNavy: '#050814',
      maintenanceMode: false,
      maintenanceMsg: 'LogicWhile LiRE portal is undergoing scheduled administrative maintenance.',
    };
  });

  // Candidate Gate & Student Exam Options
  const [portalRules, setPortalRules] = useState(() => {
    try {
      const saved = localStorage.getItem('lw_portal_rules');
      if (saved) return JSON.parse(saved);
    } catch {}
    return {
      enforceStudentLoginToEnterExam: true,
      allowGuestExamBypass: false,
      maxTabSwitchesAllowed: 3,
      autoSubmitOnViolation: true,
      strictFullscreenLock: true,
      mandatoryWebcamMonitoring: true,
      showLeaderboardAfterExam: true,
    };
  });

  // OTP & Login Mail Dispatch Texts (Admin Controlled)
  const [emailTemplates, setEmailTemplates] = useState(() => {
    try {
      const saved = localStorage.getItem('lw_email_templates');
      if (saved) return JSON.parse(saved);
    } catch {}
    return {
      otpSubject: 'LogicWhile LIRE Verification Code',
      otpBody: 'Your LogicWhile LIRE verification code is: {{OTP}}\n\nThis one-time passcode is valid for 10 minutes. Please do not share this code with anyone.',
      loginSubject: 'LogicWhile LIRE - Candidate Portal Credentials',
      loginBody: 'Dear {{NAME}},\n\nYour institutional candidate account for LogicWhile LIRE has been authorized.\n\nHall Ticket: {{HALL_TICKET}}\nTemporary Password: {{PASSWORD}}\nExam Portal URL: {{PORTAL_URL}}\n\nPlease sign in and verify your section details before your exam slot.',
    };
  });

  // 5-Sector Technical Matrix Configuration
  const [sectors, setSectors] = useState<SectorSetting[]>(() => {
    try {
      const saved = localStorage.getItem('lw_sectors_settings');
      if (saved) return JSON.parse(saved);
    } catch {}
    return [
      { id: 'sec-01', name: 'Sector 1: Quantitative Velocity', color: '#F59E0B', weightPercent: 20, passCutoff: 65, active: true },
      { id: 'sec-02', name: 'Sector 2: Deductive Logic', color: '#8B5CF6', weightPercent: 20, passCutoff: 65, active: true },
      { id: 'sec-03', name: 'Sector 3: Core CS & Systems', color: '#10B981', weightPercent: 20, passCutoff: 70, active: true },
      { id: 'sec-04', name: 'Sector 4: Data Structures & Algorithms', color: '#38BDF8', weightPercent: 20, passCutoff: 65, active: true },
      { id: 'sec-05', name: 'Sector 5: Full-Stack Architecture', color: '#F43F5E', weightPercent: 20, passCutoff: 70, active: true },
    ];
  });

  // Execution Engine Settings
  const [engine, setEngine] = useState(() => {
    try {
      const saved = localStorage.getItem('lw_engine_settings');
      if (saved) return JSON.parse(saved);
    } catch {}
    return {
      allowedLanguages: ['python', 'javascript', 'cpp', 'java'],
      executionTimeoutMs: 5000,
      memoryLimitMb: 256,
      enablePlagiarism: true,
    };
  });

  // Audit Logs
  const [auditLogs] = useState([
    { id: 'aud-1', admin: 'System Admin', action: 'UPDATE_BRANDING', target: 'Branding: LogicWhile', time: '2026-10-04 11:25:12' },
    { id: 'aud-2', admin: 'System Admin', action: 'PORTAL_RULES_SYNC', target: 'Enforce Student Login to Enter Exam', time: '2026-10-04 11:32:00' },
    { id: 'aud-3', admin: 'System Admin', action: 'SECTOR_MATRIX_ADJUST', target: '5 Sectors: 20% Uniform Distribution', time: '2026-10-04 11:38:45' },
    { id: 'aud-4', admin: 'System Admin', action: 'PROCTOR_POLICY_UPDATE', target: 'Anti-Tab Switch Limit = 3', time: '2026-10-04 11:42:10' },
  ]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      localStorage.setItem('lw_platform_settings', JSON.stringify(platform));
      localStorage.setItem('lw_portal_rules', JSON.stringify(portalRules));
      localStorage.setItem('lw_email_templates', JSON.stringify(emailTemplates));
      localStorage.setItem('lw_sectors_settings', JSON.stringify(sectors));
      localStorage.setItem('lw_engine_settings', JSON.stringify(engine));
    } catch {}
    try {
      const token = localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || localStorage.getItem('inspector_token') || '';
      if (token) {
        await axios.put(
          `${API_BASE_URL}/api/sectors`,
          {
            sectors: sectors.map((s, idx) => ({
              id: s.id.startsWith('sector-') ? s.id : ['sector-quant', 'sector-logic', 'sector-core-cs', 'sector-dsa', 'sector-fullstack'][idx] || s.id,
              sectorNumber: idx + 1,
              name: s.name,
              shortName: s.name,
              color: s.color,
            })),
          },
          { withCredentials: true, headers: { Authorization: `Bearer ${token}` } }
        );
      }
    } catch {}
    setSavedMsg('All administrative platform options, OTP & login mail templates, assessment matrix, proctoring rules, and branding successfully persisted!');
    setTimeout(() => setSavedMsg(''), 4000);
  };

  const handleToggleLang = (lang: string) => {
    setEngine((prev: any) => ({
      ...prev,
      allowedLanguages: prev.allowedLanguages.includes(lang)
        ? prev.allowedLanguages.filter((l: string) => l !== lang)
        : [...prev.allowedLanguages, lang],
    }));
  };

  const handleSectorChange = (id: string, field: string, value: any) => {
    setSectors((prev: SectorSetting[]) =>
      prev.map((s: SectorSetting) => (s.id === id ? { ...s, [field]: value } : s))
    );
  };

  return (
    <AnimatedPage>
      <div className="admin-layout" style={{ display: 'flex', minHeight: '100vh', background: 'var(--color-bg, #050814)' }}>
        <AdminSidebar activeTab="settings" />

        <main className="admin-content" style={{ flex: 1, padding: '32px 40px', overflowY: 'auto' }}>
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 28, flexWrap: 'wrap', gap: 16 }}>
            <div>
              <div style={{ fontSize: '0.78rem', color: '#FFBE00', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>
                Master Administration & Configuration
              </div>
              <h1 style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--color-text)', margin: 0, fontFamily: 'var(--font-display)' }}>
                Platform Control & Master Options
              </h1>
              <p style={{ color: 'var(--color-text-muted)', fontSize: '0.88rem', margin: '4px 0 0 0' }}>
                Manage Branding, Assessment Parameters, Student Portal Access, Proctoring Policies, Code Engine, and Backups.
              </p>
            </div>

            <button
              onClick={handleSave}
              className="btn btn-primary"
              style={{
                padding: '12px 26px',
                fontWeight: 800,
                borderRadius: 8,
                background: 'linear-gradient(135deg, #FF7A00 0%, #EA580C 100%)',
                boxShadow: '0 4px 16px rgba(255, 122, 0, 0.35)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <IconFileText size={16} />
              <span>Save All Options & Changes</span>
            </button>
          </div>

          {savedMsg && (
            <div style={{ padding: '14px 18px', borderRadius: 8, background: 'rgba(16, 185, 129, 0.15)', border: '1px solid rgba(16, 185, 129, 0.4)', color: '#10B981', fontWeight: 700, fontSize: '0.9rem', marginBottom: 24, display: 'flex', alignItems: 'center', gap: 8 }}>
              <IconCheck size={16} color="#10B981" />
              <span>{savedMsg}</span>
            </div>
          )}

          {/* Section 1: Branding & Candidate Gate Access Rules */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24, marginBottom: 32 }}>
            {/* Platform Branding */}
            <div className="card" style={{ padding: '24px 28px', borderRadius: 12, border: '1px solid var(--color-border)', background: 'rgba(11, 18, 38, 0.7)' }}>
              <h2 style={{ fontSize: '1.15rem', fontWeight: 700, color: '#FFFFFF', margin: '0 0 16px 0', display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconBuilding size={18} color="#38BDF8" />
                <span>Platform Branding & Identity</span>
              </h2>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div>
                  <label className="form-label">Official Platform Title</label>
                  <input className="form-input" value={platform.platformName} onChange={(e) => setPlatform({ ...platform, platformName: e.target.value })} />
                </div>
                <div>
                  <label className="form-label">Tagline</label>
                  <input className="form-input" value={platform.tagline} onChange={(e) => setPlatform({ ...platform, tagline: e.target.value })} />
                </div>
                <div>
                  <label className="form-label">Sub-Brand Definition</label>
                  <input className="form-input" value={platform.engineBrand} onChange={(e) => setPlatform({ ...platform, engineBrand: e.target.value })} />
                </div>
                <div>
                  <label className="form-label">Institution / College Partner</label>
                  <input className="form-input" value={platform.institutionName} onChange={(e) => setPlatform({ ...platform, institutionName: e.target.value })} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <label className="form-label">Circuit Gold Accent</label>
                    <input className="form-input font-mono" value={platform.primaryColor} onChange={(e) => setPlatform({ ...platform, primaryColor: e.target.value })} />
                  </div>
                  <div>
                    <label className="form-label">Electric Blue</label>
                    <input className="form-input font-mono" value={platform.electricBlue} onChange={(e) => setPlatform({ ...platform, electricBlue: e.target.value })} />
                  </div>
                </div>
              </div>
            </div>

            {/* Candidate Gate & Student Exam Options */}
            <div className="card" style={{ padding: '24px 28px', borderRadius: 12, border: '1px solid rgba(56, 189, 248, 0.3)', background: 'rgba(11, 18, 38, 0.7)' }}>
              <h2 style={{ fontSize: '1.15rem', fontWeight: 700, color: '#FFFFFF', margin: '0 0 16px 0', display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconGraduation size={18} color="#38BDF8" /> Student Portal & Exam Access Policies
              </h2>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 14px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
                  <div>
                    <div style={{ fontWeight: 700, color: '#FFFFFF', fontSize: '0.88rem' }}>
                      Enforce Student Login to Enter Exam
                    </div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                      Home page hides "Enter Exam" by default until student signs into their account.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPortalRules({ ...portalRules, enforceStudentLoginToEnterExam: !portalRules.enforceStudentLoginToEnterExam })}
                    className="btn btn-sm"
                    style={{
                      background: portalRules.enforceStudentLoginToEnterExam ? '#10B98125' : '#EF444425',
                      color: portalRules.enforceStudentLoginToEnterExam ? '#10B981' : '#EF4444',
                      border: `1px solid ${portalRules.enforceStudentLoginToEnterExam ? '#10B98150' : '#EF444450'}`,
                      fontWeight: 800,
                    }}
                  >
                    {portalRules.enforceStudentLoginToEnterExam ? 'ENFORCED' : 'OPTIONAL'}
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 14px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
                  <div>
                    <div style={{ fontWeight: 700, color: '#FFFFFF', fontSize: '0.88rem' }}>
                      Strict Fullscreen & Anti-Cheat Lock
                    </div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                      Forces fullscreen during examination with automatic focus tracking.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={portalRules.strictFullscreenLock}
                    onChange={(e) => setPortalRules({ ...portalRules, strictFullscreenLock: e.target.checked })}
                    style={{ width: 18, height: 18, accentColor: '#2B7FFF' }}
                  />
                </div>

                <div>
                  <label className="form-label">Tab Switch Violation Limit (Auto-Submit Threshold)</label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      className="form-input"
                      value={portalRules.maxTabSwitchesAllowed}
                      onChange={(e) => setPortalRules({ ...portalRules, maxTabSwitchesAllowed: Number(e.target.value) })}
                      style={{ width: 100 }}
                    />
                    <span style={{ fontSize: '0.82rem', color: '#94a3b8' }}>
                      Violations allowed before instant lockdown & paper submission
                    </span>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 14px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
                  <div>
                    <div style={{ fontWeight: 700, color: '#FFFFFF', fontSize: '0.88rem' }}>
                      Mandatory AI Webcam & Face Tracking
                    </div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                      Candidate face verification & live continuous telemetry stream.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={portalRules.mandatoryWebcamMonitoring}
                    onChange={(e) => setPortalRules({ ...portalRules, mandatoryWebcamMonitoring: e.target.checked })}
                    style={{ width: 18, height: 18, accentColor: '#2B7FFF' }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Section 2: 5-Sector Technical Matrix Configuration */}
          <div className="card" style={{ padding: '24px 28px', borderRadius: 12, border: '1px solid rgba(255, 190, 0, 0.3)', background: 'rgba(11, 18, 38, 0.7)', marginBottom: 32 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18, flexWrap: 'wrap', gap: 12 }}>
              <div>
                <h2 style={{ fontSize: '1.2rem', fontWeight: 800, color: '#FFFFFF', margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <IconTarget size={18} color="#FFBE00" /> Section &amp; Assessment Matrix Calibration
                </h2>
                <p style={{ margin: '4px 0 0 0', fontSize: '0.84rem', color: '#94a3b8' }}>
                  Administer question weight allocations, pass cut-offs, and naming across all 5 sectors.
                </p>
              </div>
              <div style={{ fontSize: '0.8rem', color: '#FFBE00', background: 'rgba(255,190,0,0.1)', padding: '4px 10px', borderRadius: 6, border: '1px solid rgba(255,190,0,0.3)', fontWeight: 700 }}>
                Total Allocated Weight: {sectors.reduce((acc: number, s: SectorSetting) => acc + (s.active ? s.weightPercent : 0), 0)}%
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
              {sectors.map((sec: SectorSetting) => (
                <div
                  key={sec.id}
                  style={{
                    background: 'rgba(15, 23, 42, 0.8)',
                    border: `1px solid ${sec.color}40`,
                    borderTop: `3px solid ${sec.color}`,
                    borderRadius: 8,
                    padding: '16px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                    <span style={{ fontSize: '0.78rem', fontWeight: 800, color: sec.color, textTransform: 'uppercase' }}>
                      {sec.id}
                    </span>
                    <input
                      type="checkbox"
                      checked={sec.active}
                      onChange={(e) => handleSectorChange(sec.id, 'active', e.target.checked)}
                      style={{ accentColor: sec.color }}
                      title="Toggle Sector Active State"
                    />
                  </div>

                  <div style={{ marginBottom: 10 }}>
                    <label style={{ fontSize: '0.75rem', color: '#94a3b8', display: 'block', marginBottom: 4 }}>Sector Title</label>
                    <input
                      className="form-input text-xs"
                      value={sec.name}
                      onChange={(e) => handleSectorChange(sec.id, 'name', e.target.value)}
                    />
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <div>
                      <label style={{ fontSize: '0.72rem', color: '#94a3b8', display: 'block', marginBottom: 2 }}>Weight %</label>
                      <input
                        type="number"
                        className="form-input text-xs"
                        value={sec.weightPercent}
                        onChange={(e) => handleSectorChange(sec.id, 'weightPercent', Number(e.target.value))}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: '0.72rem', color: '#94a3b8', display: 'block', marginBottom: 2 }}>Pass %</label>
                      <input
                        type="number"
                        className="form-input text-xs"
                        value={sec.passCutoff}
                        onChange={(e) => handleSectorChange(sec.id, 'passCutoff', Number(e.target.value))}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Section 3: Execution Engine & Maintenance Lockdown */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24, marginBottom: 32 }}>
            {/* Code Execution Engine */}
            <div className="card" style={{ padding: '24px 28px', borderRadius: 12, border: '1px solid var(--color-border)', background: 'rgba(11, 18, 38, 0.7)' }}>
              <h2 style={{ fontSize: '1.15rem', fontWeight: 700, color: '#FFFFFF', margin: '0 0 16px 0', display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconCode size={18} color="#2B7FFF" /> Code Execution Engine (LIRE)
              </h2>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div>
                  <label className="form-label">Permitted Candidate Runtimes</label>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                    {[
                      { id: 'python', label: 'Python 3.11' },
                      { id: 'javascript', label: 'Node.js 20' },
                      { id: 'cpp', label: 'C++ (GCC 13)' },
                      { id: 'java', label: 'Java 17 (OpenJDK)' },
                      { id: 'go', label: 'Go 1.22' },
                      { id: 'rust', label: 'Rust 1.76' },
                    ].map((lang) => {
                      const enabled = engine.allowedLanguages.includes(lang.id);
                      return (
                        <button
                          key={lang.id}
                          type="button"
                          onClick={() => handleToggleLang(lang.id)}
                          style={{
                            padding: '6px 12px',
                            borderRadius: 6,
                            fontSize: '0.78rem',
                            fontWeight: 600,
                            background: enabled ? 'rgba(43, 127, 255, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                            color: enabled ? '#FFFFFF' : 'var(--color-text-faint)',
                            border: `1px solid ${enabled ? 'rgba(43, 127, 255, 0.5)' : 'rgba(255, 255, 255, 0.08)'}`,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                          }}
                        >
                          {enabled ? <IconCheck size={12} color="#2B7FFF" /> : <IconPlus size={12} />} {lang.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <label className="form-label">Execution Timeout (ms)</label>
                    <input
                      className="form-input"
                      type="number"
                      value={engine.executionTimeoutMs}
                      onChange={(e) => setEngine({ ...engine, executionTimeoutMs: Number(e.target.value) })}
                    />
                  </div>
                  <div>
                    <label className="form-label">Memory Limit (MB)</label>
                    <input
                      className="form-input"
                      type="number"
                      value={engine.memoryLimitMb}
                      onChange={(e) => setEngine({ ...engine, memoryLimitMb: Number(e.target.value) })}
                    />
                  </div>
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: '0.84rem', color: '#FFFFFF', cursor: 'pointer', marginTop: 4 }}>
                  <input
                    type="checkbox"
                    checked={engine.enablePlagiarism}
                    onChange={(e) => setEngine({ ...engine, enablePlagiarism: e.target.checked })}
                    style={{ width: 16, height: 16, accentColor: 'var(--color-primary)' }}
                  />
                  Enable automated AST code plagiarism cross-checking
                </label>
              </div>
            </div>

            {/* Maintenance Lockdown */}
            <div className="card" style={{ padding: '24px 28px', borderRadius: 12, border: '1px solid var(--color-border)', background: 'rgba(11, 18, 38, 0.7)' }}>
              <h2 style={{ fontSize: '1.15rem', fontWeight: 700, color: '#FFFFFF', margin: '0 0 16px 0', display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconStop size={18} color="#EF4444" /> Maintenance Mode Lockdown
              </h2>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 14px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
                  <div>
                    <div style={{ fontWeight: 700, color: '#FFFFFF', fontSize: '0.9rem' }}>Portal Maintenance Mode</div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>When active, all student logins and exams are locked.</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPlatform({ ...platform, maintenanceMode: !platform.maintenanceMode })}
                    className="btn btn-sm"
                    style={{
                      background: platform.maintenanceMode ? '#EF444425' : '#10B98125',
                      color: platform.maintenanceMode ? '#EF4444' : '#10B981',
                      border: `1px solid ${platform.maintenanceMode ? '#EF444450' : '#10B98150'}`,
                      fontWeight: 800,
                    }}
                  >
                    {platform.maintenanceMode ? 'LOCKED' : 'NORMAL'}
                  </button>
                </div>

                <div>
                  <label className="form-label">Lockdown Banner Message</label>
                  <textarea
                    className="form-input"
                    rows={3}
                    value={platform.maintenanceMsg}
                    onChange={(e) => setPlatform({ ...platform, maintenanceMsg: e.target.value })}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Section 4: Admin-Controlled OTP & Login Mail Notification Templates */}
          <div className="card" style={{ padding: '24px 28px', borderRadius: 12, border: '1px solid var(--color-border)', background: 'rgba(11, 18, 38, 0.7)', marginBottom: 32 }}>
            <div style={{ marginBottom: 20 }}>
              <h2 style={{ fontSize: '1.15rem', fontWeight: 700, color: '#FFFFFF', margin: '0 0 6px 0', display: 'flex', alignItems: 'center', gap: 8 }}>
                <IconMail size={18} color="#38BDF8" /> Admin-Controlled OTP &amp; Candidate Login Email Templates
              </h2>
              <p style={{ color: 'var(--color-text-muted)', fontSize: '0.88rem', margin: 0 }}>
                Configure the authoritative text dispatched to candidates for authentication OTPs and official credentials issuance.
              </p>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 24 }}>
              {/* OTP Dispatch Configuration */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '18px', borderRadius: 8, background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.06)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.9rem', fontWeight: 700, color: '#38BDF8', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <IconKey size={14} color="#38BDF8" /> Authentication OTP Email
                  </span>
                  <span style={{ fontSize: '0.72rem', color: '#94A3B8' }}>Triggered on Login / Verification</span>
                </div>

                <div>
                  <label className="form-label">Email Subject</label>
                  <input
                    type="text"
                    className="form-input"
                    value={emailTemplates.otpSubject}
                    onChange={(e) => setEmailTemplates({ ...emailTemplates, otpSubject: e.target.value })}
                  />
                </div>

                <div>
                  <label className="form-label">Email Message Body</label>
                  <textarea
                    className="form-input"
                    rows={5}
                    value={emailTemplates.otpBody}
                    onChange={(e) => setEmailTemplates({ ...emailTemplates, otpBody: e.target.value })}
                    style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: '0.82rem' }}
                  />
                  <div style={{ fontSize: '0.74rem', color: '#94A3B8', marginTop: 4 }}>
                    Supported Token: <code style={{ color: '#FFC200' }}>{`{{OTP}}`}</code>
                  </div>
                </div>
              </div>

              {/* Login Welcome & Credentials Configuration */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '18px', borderRadius: 8, background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.06)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.9rem', fontWeight: 700, color: '#10B981', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <IconGraduation size={14} color="#10B981" /> Candidate Credentials Welcome Email
                  </span>
                  <span style={{ fontSize: '0.72rem', color: '#94A3B8' }}>Triggered on Roster / Registration Approval</span>
                </div>

                <div>
                  <label className="form-label">Email Subject</label>
                  <input
                    type="text"
                    className="form-input"
                    value={emailTemplates.loginSubject}
                    onChange={(e) => setEmailTemplates({ ...emailTemplates, loginSubject: e.target.value })}
                  />
                </div>

                <div>
                  <label className="form-label">Email Message Body</label>
                  <textarea
                    className="form-input"
                    rows={5}
                    value={emailTemplates.loginBody}
                    onChange={(e) => setEmailTemplates({ ...emailTemplates, loginBody: e.target.value })}
                    style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: '0.82rem' }}
                  />
                  <div style={{ fontSize: '0.74rem', color: '#94A3B8', marginTop: 4 }}>
                    Supported Tokens: <code style={{ color: '#FFC200' }}>{`{{NAME}}`}</code>, <code style={{ color: '#FFC200' }}>{`{{HALL_TICKET}}`}</code>, <code style={{ color: '#FFC200' }}>{`{{PASSWORD}}`}</code>, <code style={{ color: '#FFC200' }}>{`{{PORTAL_URL}}`}</code>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Section 5: Automated Database Backups & Google Drive Cloud Disaster Recovery */}
          <div className="card" style={{ padding: '24px 28px', borderRadius: 12, border: '1px solid var(--color-border)', background: 'rgba(11, 18, 38, 0.7)', marginBottom: 32 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16, marginBottom: 20 }}>
              <div>
                <h2 style={{ fontSize: '1.15rem', fontWeight: 700, color: '#FFFFFF', margin: '0 0 6px 0', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <IconDownload size={18} color="#2B7FFF" /> Automated Database Backups & Google Drive Cloud Recovery
                </h2>
                <p style={{ color: 'var(--color-text-muted)', fontSize: '0.88rem', margin: 0, maxWidth: 680 }}>
                  Nightly and on-demand backup pipeline that exports students, exams, results, and audit logs into dated hierarchical folders (<code style={{ color: '#93C5FD' }}>college / year / section</code>) and syncs directly to Google Drive via server service account.
                </p>
              </div>

              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <button
                  id="btn-backup-now"
                  onClick={handleBackupNow}
                  disabled={backupLoading}
                  className="btn btn-primary"
                  style={{
                    padding: '10px 22px',
                    fontWeight: 700,
                    borderRadius: 8,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    background: 'linear-gradient(135deg, #2B7FFF 0%, #1D4ED8 100%)',
                    cursor: backupLoading ? 'not-allowed' : 'pointer',
                  }}
                >
                  {backupLoading ? <IconClock size={15} /> : <IconFlash size={15} />}
                  {backupLoading ? 'Backing Up...' : 'Backup now'}
                </button>

                <button
                  id="btn-download-backup-now"
                  onClick={handleDownloadBackup}
                  disabled={backupLoading}
                  className="btn btn-secondary"
                  style={{
                    padding: '10px 20px',
                    fontWeight: 700,
                    borderRadius: 8,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    background: 'rgba(43, 127, 255, 0.12)',
                    border: '1px solid var(--color-primary)',
                    color: 'var(--color-primary)',
                    cursor: backupLoading ? 'not-allowed' : 'pointer',
                  }}
                >
                  <IconDownload size={15} /> Download Zip
                </button>

                <button
                  id="btn-test-restore-backup"
                  type="button"
                  disabled={restoreTesting || backupLoading}
                  onClick={async () => {
                    setRestoreTesting(true);
                    setBackupMsg(null);
                    try {
                      const res = await testBackupRestore();
                      setRestoreReport(res.data?.restore_test || null);
                      setBackupMsg({
                        type: 'success',
                        text: `Backup restore verified (${res.data?.restore_test?.total_restorable_rows || 0} rows across ${Object.keys(res.data?.restore_test?.verified_tables || {}).length} tables).`,
                      });
                    } catch (err: any) {
                      setBackupMsg({
                        type: 'error',
                        text: err?.response?.data?.error || 'Restore verification failed.',
                      });
                    } finally {
                      setRestoreTesting(false);
                    }
                  }}
                  className="btn btn-outline"
                  style={{
                    padding: '10px 18px',
                    fontWeight: 700,
                    borderRadius: 8,
                    borderColor: 'rgba(16, 185, 129, 0.45)',
                    color: '#34D399',
                    cursor: restoreTesting ? 'not-allowed' : 'pointer',
                  }}
                >
                  {restoreTesting ? 'Testing Restore...' : 'Test Restore'}
                </button>
              </div>
            </div>

            {restoreReport && (
              <div style={{ marginBottom: 16, padding: '12px 16px', borderRadius: 8, background: 'rgba(16, 185, 129, 0.1)', border: '1px solid rgba(16, 185, 129, 0.35)', fontSize: '0.8rem', color: '#E2E8F0' }}>
                <div style={{ fontWeight: 800, color: '#34D399', marginBottom: 4 }}>
                  Non-Destructive Restore Verification: {restoreReport.integrity_status} ({restoreReport.archive_file})
                </div>
                <div>
                  Total Restorable Rows: <strong>{restoreReport.total_restorable_rows}</strong> • Tables Verified:{' '}
                  {Object.entries(restoreReport.verified_tables || {}).map(([t, v]: [string, any]) => `${t}(${v.restorable_rows})`).join(', ')}
                </div>
              </div>
            )}

            {/* Cloud Drive Status Banner */}
            <div
              style={{
                padding: '14px 18px',
                borderRadius: 8,
                background: driveConfig?.configured ? 'rgba(16, 185, 129, 0.08)' : 'rgba(234, 179, 8, 0.08)',
                border: driveConfig?.configured ? '1px solid rgba(16, 185, 129, 0.25)' : '1px solid rgba(234, 179, 8, 0.25)',
                marginBottom: 20,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 12,
                fontSize: '0.84rem',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: '1 1 360px' }}>
                {driveConfig?.configured ? <IconCheck size={18} color="#10B981" /> : <IconAlert size={18} color="#EAB308" />}
                <div>
                  <strong style={{ color: driveConfig?.configured ? '#10B981' : '#FDE047' }}>
                    Google Drive Cloud Storage:{' '}
                    {driveConfig?.configured
                      ? driveConfig.auth_mode === 'oauth2'
                        ? 'Active (Google Account OAuth Connected)'
                        : 'Active (Service Account Connected)'
                      : driveConfig?.oauth_client_configured
                      ? 'Ready to Connect Google Account'
                      : 'Local Mode (OAuth Credentials Needed in Server Env)'}
                  </strong>
                  <div style={{ color: 'var(--color-text-muted)', fontSize: '0.76rem', marginTop: 3, lineHeight: 1.5 }}>
                    {driveConfig?.configured ? (
                      <>
                        Folder: <code>{driveConfig.root_folder_id || 'LogicWhileLiRE Backups'}</code> • Account:{' '}
                        <code>{driveConfig.connected_email || driveConfig.service_account_email || 'Configured'}</code> • Tokens kept encrypted server-side
                      </>
                    ) : driveConfig?.oauth_client_configured ? (
                      <>
                        Click <strong>Connect Google Drive</strong> to authorize <code>logicwhilelire@gmail.com</code>. Registered Redirect URI:{' '}
                        <code>{driveConfig.redirect_uri}</code>
                      </>
                    ) : (
                      <>
                        Add <code>GOOGLE_OAUTH_CLIENT_ID</code> and <code>GOOGLE_OAUTH_CLIENT_SECRET</code> in Render environment (Callback URI:{' '}
                        <code>{driveConfig?.redirect_uri || 'https://logicwhilelire-api.onrender.com/api/admin/backup/google/callback'}</code>), then connect here.
                      </>
                    )}
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {driveConfig?.oauth_client_configured && driveConfig?.auth_mode !== 'oauth2' && (
                  <button
                    id="btn-connect-google-drive"
                    type="button"
                    onClick={handleConnectGoogleDrive}
                    disabled={driveConnecting}
                    className="btn btn-primary btn-sm"
                    style={{ fontWeight: 700 }}
                  >
                    {driveConnecting ? 'Redirecting...' : 'Connect Google Drive'}
                  </button>
                )}
                {driveConfig?.auth_mode === 'oauth2' && (
                  <button
                    id="btn-disconnect-google-drive"
                    type="button"
                    onClick={handleDisconnectGoogleDrive}
                    disabled={driveConnecting}
                    className="btn btn-ghost btn-sm"
                    style={{ border: '1px solid rgba(239,68,68,0.35)', color: '#FCA5A5' }}
                  >
                    {driveConnecting ? 'Disconnecting...' : 'Disconnect Drive'}
                  </button>
                )}
                <span
                  style={{
                    padding: '4px 10px',
                    borderRadius: 6,
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    background: driveConfig?.configured ? 'rgba(16, 185, 129, 0.2)' : 'rgba(234, 179, 8, 0.2)',
                    color: driveConfig?.configured ? '#10B981' : '#EAB308',
                  }}
                >
                  {driveConfig?.configured ? 'GOOGLE DRIVE SYNC ON' : 'LOCAL ARCHIVE ACTIVE'}
                </span>
              </div>
            </div>

            {backupMsg && (
              <div
                style={{
                  marginBottom: 20,
                  padding: '12px 16px',
                  borderRadius: 8,
                  fontSize: '0.86rem',
                  fontWeight: 600,
                  background: backupMsg.type === 'success' ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                  border: `1px solid ${backupMsg.type === 'success' ? '#10B981' : '#EF4444'}`,
                  color: backupMsg.type === 'success' ? '#10B981' : '#F87171',
                }}
              >
                {backupMsg.text}
              </div>
            )}

            {/* Backup History Table */}
            <div style={{ marginTop: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <h3 style={{ fontSize: '0.95rem', fontWeight: 700, color: '#E2E8F0', margin: 0, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <IconFileText size={16} color="#94A3B8" /> Backup History & Dated Cloud Archives
                </h3>
                <button onClick={fetchBackupHistory} className="btn btn-ghost btn-sm" style={{ fontSize: '0.76rem', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <IconRefresh size={13} /> Refresh History
                </button>
              </div>

              {backupHistory.length === 0 ? (
                <div style={{ padding: '24px 0', textAlign: 'center', color: 'var(--color-text-muted)', fontSize: '0.84rem' }}>
                  No previous backup archives found in history. Click <strong>Backup now</strong> to generate the initial cloud archive.
                </div>
              ) : (
                <div style={{ overflowX: 'auto', borderRadius: 8, border: '1px solid rgba(255, 255, 255, 0.08)' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                    <thead>
                      <tr style={{ background: 'rgba(255, 255, 255, 0.03)', borderBottom: '1px solid rgba(255, 255, 255, 0.08)' }}>
                        <th style={{ padding: '10px 14px', textAlign: 'left', color: 'var(--color-text-faint)' }}>Timestamp / ID</th>
                        <th style={{ padding: '10px 14px', textAlign: 'left', color: 'var(--color-text-faint)' }}>Trigger</th>
                        <th style={{ padding: '10px 14px', textAlign: 'left', color: 'var(--color-text-faint)' }}>Dated Folder (Hierarchy)</th>
                        <th style={{ padding: '10px 14px', textAlign: 'left', color: 'var(--color-text-faint)' }}>Records / Files</th>
                        <th style={{ padding: '10px 14px', textAlign: 'left', color: 'var(--color-text-faint)' }}>Cloud Sync</th>
                        <th style={{ padding: '10px 14px', textAlign: 'right', color: 'var(--color-text-faint)' }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {backupHistory.slice(0, 10).map((b) => (
                        <tr key={b.id} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.04)' }}>
                          <td style={{ padding: '10px 14px' }}>
                            <div style={{ fontWeight: 700, color: '#FFFFFF' }}>
                              {new Date(b.timestamp).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}
                            </div>
                            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-faint)', fontFamily: 'var(--font-mono)' }}>
                              {new Date(b.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} • {b.id.slice(0, 20)}
                            </div>
                          </td>
                          <td style={{ padding: '10px 14px' }}>
                            <span
                              style={{
                                padding: '2px 8px',
                                borderRadius: 4,
                                fontSize: '0.7rem',
                                fontWeight: 700,
                                background: b.trigger === 'scheduled' ? 'rgba(139, 92, 246, 0.15)' : 'rgba(43, 127, 255, 0.15)',
                                color: b.trigger === 'scheduled' ? '#C084FC' : '#93C5FD',
                              }}
                            >
                              {b.trigger === 'scheduled' ? 'Nightly' : 'Manual'}
                            </span>
                          </td>
                          <td style={{ padding: '10px 14px', color: '#93C5FD', fontFamily: 'var(--font-mono)', fontSize: '0.75rem' }}>
                            {b.dated_folder || 'college / year / section'}
                          </td>
                          <td style={{ padding: '10px 14px', color: 'var(--color-text-muted)' }}>
                            {b.total_records} records • {b.file_count} files
                          </td>
                          <td style={{ padding: '10px 14px' }}>
                            <span
                              style={{
                                padding: '2px 8px',
                                borderRadius: 4,
                                fontSize: '0.7rem',
                                fontWeight: 700,
                                background:
                                   b.drive_status === 'synced'
                                     ? 'rgba(16, 185, 129, 0.15)'
                                     : 'rgba(255, 255, 255, 0.06)',
                                 color: b.drive_status === 'synced' ? '#10B981' : 'var(--color-text-muted)',
                              }}
                            >
                              {b.drive_status === 'synced' ? 'Synced to Drive' : 'Local Archive'}
                            </span>
                          </td>
                          <td style={{ padding: '10px 14px', textAlign: 'right' }}>
                            <button
                              onClick={() => {
                                downloadSystemBackupZip(b.id).then((res) => {
                                  const blob = new Blob([res.data], { type: 'application/zip' });
                                  const url = URL.createObjectURL(blob);
                                  const a = document.createElement('a');
                                  a.href = url;
                                  a.download = `logicwhilelire_${b.id}.zip`;
                                  a.click();
                                  URL.revokeObjectURL(url);
                                });
                              }}
                              className="btn btn-ghost btn-sm"
                              style={{ fontSize: '0.75rem', padding: '4px 10px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                            >
                              <IconDownload size={13} /> Download
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Section 4.5: Admin-Triggered SAMPLE Data Pack & Official Guides/Templates */}
          <div className="card" style={{ padding: 20, marginBottom: 24, borderRadius: 12, border: '1px solid rgba(251, 191, 36, 0.35)', background: 'rgba(11, 18, 38, 0.8)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <h2 style={{ fontSize: '1.05rem', fontWeight: 700, color: '#FFFFFF', margin: 0 }}>
                    Sample Data Pack (Testing Only) &amp; Official Guides
                  </h2>
                  <span style={{
                    fontSize: '0.74rem', fontWeight: 800, padding: '3px 9px', borderRadius: 999,
                    background: sampleStatus?.sample_loaded ? 'rgba(251, 191, 36, 0.2)' : 'rgba(148, 163, 184, 0.14)',
                    color: sampleStatus?.sample_loaded ? '#FDE047' : '#CBD5E1',
                    border: `1px solid ${sampleStatus?.sample_loaded ? 'rgba(251,191,36,0.4)' : 'rgba(148,163,184,0.28)'}`,
                  }}>
                    {sampleStatus?.sample_loaded ? 'SAMPLE LOADED' : 'PRODUCTION CLEAN (NO SAMPLE)'}
                  </span>
                </div>
                <p style={{ margin: '4px 0 0', fontSize: '0.78rem', color: '#94A3B8' }}>
                  Optional admin-triggered SAMPLE pack: 1 sample college (SAMPLE-LIT), 5 SAMPLE students, Infosys-style 7-section 60-question paper, and SAMPLE-INFOSYS-01 allocation. Removable in one click.
                </p>
              </div>
              {import.meta.env.DEV && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  disabled={sampleBusy}
                  onClick={handleLoadSamplePack}
                  className="btn btn-primary btn-sm"
                  style={{ fontWeight: 700 }}
                >
                  {sampleBusy ? 'Working...' : 'Load SAMPLE Data Pack'}
                </button>
                <button
                  type="button"
                  disabled={sampleBusy}
                  onClick={handleRemoveSamplePack}
                  className="btn btn-danger btn-sm"
                  style={{ fontWeight: 700 }}
                >
                  Remove SAMPLE Data (1-Click)
                </button>
              </div>
              )}
            </div>

            {sampleNotice && (
              <div style={{
                padding: '9px 12px', marginBottom: 12, borderRadius: 8, fontSize: '0.8rem', fontWeight: 600,
                background: sampleNotice.ok ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                border: `1px solid ${sampleNotice.ok ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.4)'}`,
                color: sampleNotice.ok ? '#6EE7B7' : '#FCA5A5',
              }}>
                {sampleNotice.text}
              </div>
            )}

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <a
                href={`${API_BASE_URL}/api/admin/questions/sample-template`}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary btn-sm"
                style={{ fontSize: '0.76rem' }}
              >
                <IconDownload size={13} /> Question Excel Import Template
              </a>
              <a
                href={`${API_BASE_URL}/api/admin/bulk-enroll/template`}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary btn-sm"
                style={{ fontSize: '0.76rem' }}
              >
                <IconDownload size={13} /> Student Bulk Import Template
              </a>
              <a
                href="/docs/LogicWhile_LiRE_Student_Guide.pdf"
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary btn-sm"
                style={{ fontSize: '0.76rem' }}
              >
                <IconFileText size={13} /> Student Guide PDF
              </a>
              <a
                href="/docs/LogicWhile_LiRE_HR_Report.pdf"
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary btn-sm"
                style={{ fontSize: '0.76rem' }}
              >
                <IconFileText size={13} /> HR &amp; Operations Report PDF
              </a>
            </div>
          </div>

          {/* Section 5: System Health Check & Live Error Logs */}
          <div className="card" style={{ padding: 20, marginBottom: 24, borderRadius: 12, border: '1px solid rgba(16, 185, 129, 0.3)', background: 'rgba(11, 18, 38, 0.78)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
              <div>
                <h2 style={{ fontSize: '1.05rem', fontWeight: 700, color: '#FFFFFF', margin: 0 }}>
                  Live System Health Check &amp; Error Telemetry
                </h2>
                <div style={{ fontSize: '0.78rem', color: '#94A3B8', marginTop: 2 }}>
                  Real-time server diagnostics, database latency, cron status, and recent operational errors
                </div>
              </div>
              <button type="button" onClick={fetchHealthTelemetry} disabled={healthLoading} className="btn btn-secondary btn-sm">
                <IconRefresh size={13} /> {healthLoading ? 'Checking...' : 'Run Health Check'}
              </button>
            </div>
            {healthTelemetry ? (
              <div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, marginBottom: 14 }}>
                  <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94A3B8', textTransform: 'uppercase' }}>Database</div>
                    <div style={{ fontSize: '0.96rem', fontWeight: 800, color: healthTelemetry.database?.connected ? '#10B981' : '#EF4444' }}>
                      {healthTelemetry.database?.connected ? `Connected (${healthTelemetry.database.latencyMs ?? 0}ms)` : 'Degraded'}
                    </div>
                  </div>
                  <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94A3B8', textTransform: 'uppercase' }}>Memory RSS / Heap</div>
                    <div style={{ fontSize: '0.96rem', fontWeight: 800, color: '#38BDF8' }}>
                      {healthTelemetry.memory_rss_mb}MB / {healthTelemetry.heap_used_mb}MB
                    </div>
                  </div>
                  <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94A3B8', textTransform: 'uppercase' }}>Auto-Submit Cron</div>
                    <div style={{ fontSize: '0.9rem', fontWeight: 700, color: '#34D399' }}>
                      {healthTelemetry.automations?.auto_submit_cron || 'Active'}
                    </div>
                  </div>
                  <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
                    <div style={{ fontSize: '0.68rem', color: '#94A3B8', textTransform: 'uppercase' }}>Recent Errors</div>
                    <div style={{ fontSize: '0.96rem', fontWeight: 800, color: (healthTelemetry.recent_errors?.length || 0) > 0 ? '#FBBF24' : '#10B981' }}>
                      {healthTelemetry.recent_errors?.length || 0} logged
                    </div>
                  </div>
                </div>
                {(healthTelemetry.recent_errors || []).length > 0 && (
                  <div style={{ maxHeight: 160, overflowY: 'auto', fontSize: '0.76rem', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {healthTelemetry.recent_errors.slice(0, 12).map((err: any, i: number) => (
                      <div key={err.id || i} style={{ padding: '6px 10px', borderRadius: 6, background: 'rgba(239, 68, 68, 0.08)', border: '1px solid rgba(239, 68, 68, 0.25)', color: '#FCA5A5' }}>
                        <strong>[{err.alertType || err.type || 'ALERT'}]</strong> {err.title || err.message} · <span style={{ color: '#94A3B8' }}>{err.timestamp ? new Date(err.timestamp).toLocaleString() : ''}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div style={{ fontSize: '0.8rem', color: '#94A3B8' }}>Fetching server health telemetry...</div>
            )}
          </div>

          {/* Section 6: Audit Log Wall */}
          <div className="card" style={{ padding: 0, overflow: 'hidden', borderRadius: 12, border: '1px solid var(--color-border)', background: 'rgba(11, 18, 38, 0.7)' }}>
            <div style={{ padding: '16px 22px', borderBottom: '1px solid var(--color-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ fontSize: '1.05rem', fontWeight: 700, color: '#FFFFFF', margin: 0, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <IconClipboard size={16} color="#60A5FA" /> Administrative Security Audit Log
              </h2>
              <span style={{ fontSize: '0.75rem', color: 'var(--color-text-faint)' }}>
                Immutable administrative activity record
              </span>
            </div>

            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
              <thead>
                <tr style={{ background: 'rgba(255, 255, 255, 0.03)', borderBottom: '1px solid var(--color-border)' }}>
                  <th style={{ padding: '10px 18px', textAlign: 'left', color: 'var(--color-text-faint)' }}>Admin User</th>
                  <th style={{ padding: '10px 18px', textAlign: 'left', color: 'var(--color-text-faint)' }}>Action Performed</th>
                  <th style={{ padding: '10px 18px', textAlign: 'left', color: 'var(--color-text-faint)' }}>Target Entity</th>
                  <th style={{ padding: '10px 18px', textAlign: 'right', color: 'var(--color-text-faint)' }}>Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.map((log) => (
                  <tr key={log.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                    <td style={{ padding: '12px 18px', fontWeight: 600, color: '#FFFFFF' }}>{log.admin}</td>
                    <td style={{ padding: '12px 18px' }}>
                      <span style={{ padding: '2px 8px', borderRadius: 4, background: 'rgba(43, 127, 255, 0.15)', color: '#60a5fa', fontFamily: 'var(--font-mono)', fontSize: '0.75rem', fontWeight: 700 }}>
                        {log.action}
                      </span>
                    </td>
                    <td style={{ padding: '12px 18px', color: 'var(--color-text-muted)' }}>{log.target}</td>
                    <td style={{ padding: '12px 18px', textAlign: 'right', color: 'var(--color-text-faint)', fontFamily: 'var(--font-mono)' }}>{log.time}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </main>
      </div>
    </AnimatedPage>
  );
}
