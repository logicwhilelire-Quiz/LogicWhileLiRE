import { useState, useEffect } from 'react'
import { useNavigate, useSearchParams, Link } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import axios from 'axios'
import { API_BASE_URL } from '../lib/config'
import { getClientDeviceId, getClientTabId, setStoredTabToken } from '../lib/deviceIdentity'
import { studentLogin } from '../lib/api'
import { collectClientLoginTelemetry, detectMobileOrTabletDevice } from '../lib/deviceTelemetry'
import SiteHeader from '../components/SiteHeader'
import SiteFooter from '../components/SiteFooter'
import BrandLogo from '../components/BrandLogo'
import ServerWakeupModal from '../components/ServerWakeupModal'
import { IconLock, IconAlert, IconShield, IconFileText, IconFlash } from '../components/icons/HumanIcons'

function ExamEntryBg() {
  return (
    <div className="lw-auth-shell" style={{ position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: 0, overflow: 'hidden' }}>
      <div style={{ position: 'absolute', inset: 0, background: 'radial-gradient(ellipse at 50% 15%, rgba(255,180,0,0.11) 0%, transparent 65%)' }} />
      <div style={{ position: 'absolute', inset: 0, opacity: 0.25, backgroundImage: 'linear-gradient(rgba(255,180,0,0.08) 1px,transparent 1px),linear-gradient(90deg,rgba(255,180,0,0.08) 1px,transparent 1px)', backgroundSize: '40px 40px' }} />
    </div>
  );
}

interface FormState {
  examCode: string
  hallTicket: string
  password: string
}

export default function EnterExamPage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [hasStudentToken, setHasStudentToken] = useState<boolean>(() => Boolean(localStorage.getItem('student_token')))
  const [cachedStudentHt, setCachedStudentHt] = useState<string>('')
  const [form, setForm] = useState<FormState>({
    examCode: (searchParams.get('code') || searchParams.get('examCode') || '').toUpperCase(),
    hallTicket: searchParams.get('hallTicket') || searchParams.get('rollNumber') || '',
    password: '',
  })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null)
  const [shaking, setShaking] = useState(false)
  const [isWarmingUp, setIsWarmingUp] = useState(false)

  // Proactive warm-up ping on mount + load college default exam code if ?college=CODE provided
  useEffect(() => {
    fetch(`${API_BASE_URL}/api/health`, { method: 'GET', keepalive: true }).catch(() => {})
    const collegeParam = (searchParams.get('college') || '').trim()
    const codeFromUrl = (searchParams.get('code') || searchParams.get('examCode') || '').trim()
    if (collegeParam && !codeFromUrl) {
      fetch(`${API_BASE_URL}/api/colleges/${encodeURIComponent(collegeParam)}/access-options`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          const defCode = String(d?.options?.default_exam_code || '').trim().toUpperCase()
          if (defCode) {
            setForm((prev) => ({ ...prev, examCode: prev.examCode || defCode }))
          }
        })
        .catch(() => {})
    }
  }, [searchParams])

  useEffect(() => {
    try {
      const codeFromUrl = (searchParams.get('code') || searchParams.get('examCode') || '').toUpperCase()
      const hallFromUrl = searchParams.get('hallTicket') || searchParams.get('rollNumber') || ''
      const userStr = localStorage.getItem('student_user')
      let userHall = ''
      if (userStr) {
        const u = JSON.parse(userStr)
        userHall = u.roll_number || u.hall_ticket || ''
      }

      setForm(prev => ({
        ...prev,
        examCode: codeFromUrl || prev.examCode,
        hallTicket: hallFromUrl || prev.hallTicket || userHall,
      }))
      setCachedStudentHt(String(userHall || '').trim().toUpperCase())
      setHasStudentToken(Boolean(localStorage.getItem('student_token')))
    } catch {}
  }, [searchParams])

  const handleChange = (field: keyof FormState, value: string) => {
    setForm(prev => ({ ...prev, [field]: field === 'examCode' ? value.toUpperCase() : value }))
    setError('')
  }

  const triggerShake = () => {
    setShaking(true)
    setTimeout(() => setShaking(false), 500)
  }

  const normalizedInputHt = form.hallTicket.trim().toUpperCase()
  const isDifferentStudentFromSession = Boolean(hasStudentToken && cachedStudentHt && normalizedInputHt && cachedStudentHt !== normalizedInputHt)
  const requiresPassword = !hasStudentToken || isDifferentStudentFromSession

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const mobileCheck = detectMobileOrTabletDevice(true)
    if (mobileCheck.isRestricted) {
      setError(mobileCheck.reason)
      triggerShake()
      return
    }
    if (!form.examCode.trim() || !form.hallTicket.trim()) {
      setError('Please enter your Exam Code and Hall Ticket / Roll Number.')
      triggerShake()
      return
    }
    const activeToken = localStorage.getItem('student_token')
    const needsAuthExchange = !activeToken || isDifferentStudentFromSession || Boolean(form.password)
    if ((!activeToken || isDifferentStudentFromSession) && !form.password) {
      setError('Password is required to verify identity. Hall-ticket-only entry is disabled.')
      triggerShake()
      return
    }

    // Enter fullscreen immediately within the student's "Enter Exam" click gesture
    try {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {})
      }
    } catch {}

    setLoading(true)
    setError('')

    try {
      if (needsAuthExchange) {
        const loginRes = await studentLogin({
          login: form.hallTicket.trim(),
          password: form.password,
          client_telemetry: collectClientLoginTelemetry(),
        } as any)
        if (loginRes.data?.token) {
          localStorage.setItem('student_token', loginRes.data.token)
          setHasStudentToken(true)
        }
        if (loginRes.data?.student) {
          localStorage.setItem('student_user', JSON.stringify(loginRes.data.student))
          const loggedHt = String(loginRes.data.student.hall_ticket || loginRes.data.student.roll_number || normalizedInputHt).trim().toUpperCase()
          setCachedStudentHt(loggedHt)
        }
      }

      const BASE = API_BASE_URL
      const entryToken = localStorage.getItem('student_token') || ''
      const { data } = await axios.get(
        `${BASE}/api/exam-code/${encodeURIComponent(form.examCode.trim())}/verify`,
        {
          params: {
            hallTicket: form.hallTicket.trim(),
            device_id: getClientDeviceId(),
            tab_id: getClientTabId(),
          },
          timeout: 15000,
          withCredentials: true,
          headers: {
            ...(entryToken ? { Authorization: `Bearer ${entryToken}` } : {}),
            'x-device-id': getClientDeviceId(),
            'x-tab-id': getClientTabId(),
            'x-device-mobile': '0',
          },
        }
      )
      if (data.success || data.valid) {
        const canonicalHt = data.hallTicket || form.hallTicket.trim()
        const candidateName = data.studentName || canonicalHt
        const cleanCode = form.examCode.trim().toUpperCase()
        if (data.session_token) setStoredTabToken(cleanCode, data.session_token)
        const attemptData = JSON.stringify({
          attemptId: data.attempt_id || data.attemptId || `att_${Date.now()}`,
          examCode: cleanCode,
          hallTicket: canonicalHt,
          studentName: candidateName,
          session_token: data.session_token,
          student_gate_pass: data.student_gate_pass,
          candidate_gate_pass: data.candidate_gate_pass,
          examDetails: data.examDetails || data.exam || {
            exam_name: cleanCode,
            duration_minutes: 45,
            total_questions: 15,
          },
        })
        localStorage.setItem('logicwhilelire_attempt', attemptData)
        localStorage.setItem('lw_attempt', attemptData)
        if (data.candidate_gate_pass) {
          localStorage.setItem('candidate_gate_pass', data.candidate_gate_pass)
        }
        if (data.student_gate_pass) {
          localStorage.setItem('student_gate_pass', data.student_gate_pass)
        }
        // Merge candidate info without clobbering logged-in student profile fields
        let existingProfile: Record<string, any> = {}
        try {
          const prevStr = localStorage.getItem('student_user')
          if (prevStr) existingProfile = JSON.parse(prevStr) || {}
        } catch {}
        const candidateProfile = {
          ...existingProfile,
          name: candidateName,
          roll_number: canonicalHt,
          hall_ticket: canonicalHt,
          gate_pass: data.student_gate_pass || data.candidate_gate_pass,
        }
        localStorage.setItem('student_user', JSON.stringify(candidateProfile))

        navigate(`/waiting-lobby/${form.examCode.trim().toUpperCase()}`, {
          state: {
            hallTicket: canonicalHt,
            studentName: candidateName,
            gatePass: data.student_gate_pass || data.candidate_gate_pass,
            attemptId: data.attempt_id,
            isReleased: data.is_released,
          }
        })
      } else {
        throw new Error(data.message || 'Exam code or hall ticket not found.')
      }
    } catch (err) {
      const isColdStart =
        (err as any)?.code === 'ECONNABORTED' ||
        (err as any)?.message?.includes('timeout') ||
        (err as any)?.message?.includes('Network Error') ||
        ((err as any)?.response && [502, 503, 504].includes((err as any).response.status))

      if (isColdStart) {
        setIsWarmingUp(true)
        setError('')
        setUnverifiedEmail(null)
      } else {
        setIsWarmingUp(false)
        const resData = (err as any)?.response?.data
        const errCode = resData?.code

        // Registered in Waiting Hall but inspector has not started examination yet:
        if (errCode === 'EXAM_NOT_STARTED_BY_INSPECTOR' || errCode === 'EXAM_NOT_STARTED' || resData?.waiting_list) {
          const canonicalHt = resData.hallTicket || form.hallTicket.trim()
          const candidateName = resData.studentName || canonicalHt
          const attemptData = JSON.stringify({
            attemptId: resData.attempt_id || `att_${Date.now()}`,
            examCode: form.examCode.trim().toUpperCase(),
            hallTicket: canonicalHt,
            studentName: candidateName,
            student_gate_pass: resData.student_gate_pass,
            candidate_gate_pass: resData.candidate_gate_pass,
            session_token: resData.session_token,
            examDetails: resData.examDetails || {
              exam_name: form.examCode.trim().toUpperCase(),
              duration_minutes: 45,
              total_questions: 15,
            },
          })
          localStorage.setItem('logicwhilelire_attempt', attemptData)
          localStorage.setItem('lw_attempt', attemptData)
          if (resData.candidate_gate_pass) {
            localStorage.setItem('candidate_gate_pass', resData.candidate_gate_pass)
          }
          if (resData.student_gate_pass) {
            localStorage.setItem('student_gate_pass', resData.student_gate_pass)
          }
          let existingUser: Record<string, any> = {}
          try {
            const prevStr = localStorage.getItem('student_user')
            if (prevStr) existingUser = JSON.parse(prevStr) || {}
          } catch {}
          const candidateProfile = {
            ...existingUser,
            name: candidateName,
            roll_number: canonicalHt,
            hall_ticket: canonicalHt,
            section: resData.section || existingUser.section || 'General',
            gate_pass: resData.student_gate_pass || resData.candidate_gate_pass,
          }
          localStorage.setItem('student_user', JSON.stringify(candidateProfile))

          navigate(`/waiting-lobby/${encodeURIComponent(form.examCode.trim().toUpperCase())}`, {
            state: {
              candidate: candidateProfile,
              hallTicket: canonicalHt,
              studentName: candidateName,
              gatePass: resData.student_gate_pass || resData.candidate_gate_pass,
              attemptId: resData.attempt_id,
              isReleased: false,
            }
          })
          return
        }

        const msg = resData?.error || resData?.message || 'Unable to verify exam code or hall ticket. Please check your details.'
        setError(msg)
        if (resData?.code === 'EMAIL_NOT_VERIFIED' && resData?.email) {
          setUnverifiedEmail(resData.email)
        } else {
          setUnverifiedEmail(null)
        }
        triggerShake()
      }
    } finally {
      setLoading(false)
    }
  }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', position: 'relative', color: '#F8FAFC', fontFamily: "'Plus Jakarta Sans',-apple-system,sans-serif" }}>
      <ExamEntryBg />
      <SiteHeader />

      <main style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px 20px 60px', position: 'relative', zIndex: 1 }}>
        <motion.div
          initial={{ opacity: 0, y: 20, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.5, ease: [0.16,1,0.3,1] }}
          style={{ width: '100%', maxWidth: 480 }}
          className={shaking ? 'shake-animation' : ''}
        >
          {/* Premium Exam Card */}
          <div className="lw-enter-card" style={{ borderRadius: 20, border: '1.5px solid rgba(255,180,0,0.45)', overflow: 'hidden' }}>
            {/* Institutional Header Strip */}
            <div style={{ backgroundColor: '#07134B', backgroundImage: 'linear-gradient(135deg,#07134B 0%,#0A1C68 100%)', color: '#FFFFFF', padding: '22px 28px', textAlign: 'center', borderBottom: '2.5px solid #FFB400', position: 'relative', overflow: 'hidden' }}>
              <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: '100%', background: 'radial-gradient(ellipse at 50% 0%,rgba(255,180,0,0.14) 0%,transparent 70%)', pointerEvents: 'none' }} />
              <div style={{ fontSize: '0.66rem', fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 10, position: 'relative' }}>
                <span style={{ color: '#FF7A00' }}>Logic</span><span style={{ color: '#FFFFFF' }}>While</span>{' '}<span style={{ color: '#FFD000' }}>LiRE</span> <span style={{ color: '#CBD5E1' }}>Examination Gate</span>
              </div>
              <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', marginBottom: 10, position: 'relative' }}>
                <BrandLogo size="sm" variant="standard" showTagline={true} themeOverride="dark" />
              </div>
              <h1 style={{ fontSize: '1.25rem', fontWeight: 900, margin: '0 0 4px', letterSpacing: '0.04em', fontFamily: "'Rajdhani',sans-serif", color: '#FFFFFF', position: 'relative' }}>EXAMINATION ENTRANCE GATE</h1>
              <p style={{ fontSize: '0.78rem', color: '#FFD000', margin: 0, fontWeight: 700, position: 'relative' }}>
                <span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: '50%', background: '#FF7A00', marginRight: 6, verticalAlign: 'middle', animation: 'eePulse 2s ease-in-out infinite' }} />
                Enter with Hall Ticket &amp; Assigned Exam Code
              </p>
            </div>

            {/* Body */}
            <div style={{ padding: '30px 28px' }}>
              <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
                {/* Exam Code */}
                <div>
                  <label htmlFor="examCode" style={{ display: 'block', fontSize: '0.72rem', fontWeight: 800, color: 'var(--lw-gold-text, #EAA812)', textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: 7 }}>1. EXAM CODE *</label>
                  <input
                    id="examCode" type="text" required
                    placeholder="Enter Exam Code (e.g. FSD2026)"
                    value={form.examCode}
                    onChange={e => handleChange('examCode', e.target.value)}
                    autoComplete="off" spellCheck={false} maxLength={20}
                    style={{ width: '100%', padding: '13px 16px', fontSize: '1.05rem', fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, letterSpacing: '0.08em', borderRadius: 10, border: '1.5px solid rgba(234,168,18,0.35)', background: 'var(--glass-bg)', color: 'var(--color-text)', outline: 'none', boxSizing: 'border-box', transition: 'all 0.25s ease' }}
                    onFocus={e => { e.target.style.borderColor = '#EAA812'; e.target.style.boxShadow = '0 0 0 3px rgba(234,168,18,0.2)'; }}
                    onBlur={e => { e.target.style.borderColor = 'rgba(234,168,18,0.35)'; e.target.style.boxShadow = 'none'; }}
                  />
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 6 }}>
                    <span style={{ fontSize: '0.73rem', color: 'var(--color-text-muted)' }}>Provided by your administrator or examination department</span>
                  </div>
                </div>

                {/* Hall Ticket */}
                <div>
                  <label htmlFor="hallTicket" style={{ display: 'block', fontSize: '0.72rem', fontWeight: 800, color: 'var(--lw-gold-text, #EAA812)', textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: 7 }}>2. HALL TICKET / ROLL NUMBER *</label>
                  <input
                    id="hallTicket" type="text" required
                    placeholder="Enter 10-character Hall Ticket (e.g. 24HU1A05F9)"
                    value={form.hallTicket}
                    onChange={e => handleChange('hallTicket', e.target.value.toUpperCase().replace(/\s+/g, ''))}
                    autoComplete="off" spellCheck={false} maxLength={32}
                    style={{ width: '100%', padding: '13px 16px', fontSize: '1.05rem', fontFamily: "'JetBrains Mono',monospace", fontWeight: 700, letterSpacing: '0.05em', borderRadius: 10, border: '1.5px solid rgba(234,168,18,0.35)', background: 'var(--glass-bg)', color: 'var(--color-text)', outline: 'none', boxSizing: 'border-box', transition: 'all 0.25s ease' }}
                    onFocus={e => { e.target.style.borderColor = '#EAA812'; e.target.style.boxShadow = '0 0 0 3px rgba(234,168,18,0.2)'; }}
                    onBlur={e => { e.target.style.borderColor = 'rgba(234,168,18,0.35)'; e.target.style.boxShadow = 'none'; }}
                  />
                  <div style={{ fontSize: '0.73rem', color: 'var(--color-text-muted)', marginTop: 5 }}>Your official 10-character hall ticket / university roll number (e.g. 24HU1A05F9)</div>
                </div>

                {/* Password Verification Required when not already authenticated or switching accounts */}
                {requiresPassword && (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 7 }}>
                      <label htmlFor="examEntryPassword" style={{ display: 'block', fontSize: '0.72rem', fontWeight: 800, color: 'var(--lw-gold-text, #EAA812)', textTransform: 'uppercase', letterSpacing: '0.07em', margin: 0 }}>
                        3. ACCOUNT PASSWORD *
                      </label>
                      <Link to="/forgot-password?portal=student" style={{ fontSize: '0.73rem', color: 'var(--lw-gold-text, #FFD000)', textDecoration: 'none', fontWeight: 700 }}>
                        Forgot / Activate via OTP?
                      </Link>
                    </div>
                    <input
                      id="examEntryPassword"
                      type="password"
                      required
                      placeholder="Enter your student password"
                      value={form.password}
                      onChange={e => handleChange('password', e.target.value)}
                      autoComplete="current-password"
                      style={{ width: '100%', padding: '13px 16px', fontSize: '1rem', borderRadius: 10, border: '1.5px solid rgba(234,168,18,0.35)', background: 'var(--glass-bg)', color: 'var(--color-text)', outline: 'none', boxSizing: 'border-box', transition: 'all 0.25s ease' }}
                    />
                    <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginTop: 5 }}>
                      Password or prior Email OTP sign-in is required (hall-ticket-only entry disabled).
                    </div>
                  </div>
                )}

                {/* Error Banner */}
                <AnimatePresence>
                  {error && !isWarmingUp && (
                    <motion.div
                      initial={{ opacity: 0, y: -8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -8 }}
                      style={{ background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.4)', borderRadius: 10, padding: '11px 14px', color: '#FCA5A5', fontSize: '0.82rem', fontWeight: 600, display: 'flex', flexDirection: 'column', gap: 6 }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ flexShrink: 0 }}><IconAlert size={16} color="#FCA5A5" /></span><span>{error}</span>
                      </div>
                      {unverifiedEmail && (
                        <button
                          type="button"
                          onClick={() => navigate(`/verify-email?email=${encodeURIComponent(unverifiedEmail)}`)}
                          style={{ alignSelf: 'flex-start', background: 'transparent', border: 'none', color: '#EAA812', textDecoration: 'underline', cursor: 'pointer', fontSize: '0.82rem', fontWeight: 700, padding: 0 }}
                        >
                          Verify Account &amp; Activate Now →
                        </button>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>

                <ServerWakeupModal
                  isOpen={isWarmingUp}
                  onRetry={() => handleSubmit(new Event('submit') as any)}
                  onClose={() => setIsWarmingUp(false)}
                />                {/* Submit Button */}
                <button
                  type="submit" disabled={loading}
                  style={{ width: '100%', background: loading ? 'rgba(255,180,0,0.45)' : 'linear-gradient(135deg,#FF7A00 0%,#FFB400 55%,#FFD000 100%)', color: loading ? 'rgba(7,19,75,0.6)' : '#07134B', border: 'none', borderRadius: 10, padding: '14px 20px', fontSize: '0.98rem', fontWeight: 900, letterSpacing: '0.04em', cursor: loading ? 'not-allowed' : 'pointer', boxShadow: loading ? 'none' : '0 6px 24px rgba(255,180,0,0.45)', marginTop: 4, transition: 'all 0.25s ease', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
                  onMouseEnter={e => { if (!loading) { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = '0 10px 32px rgba(255,180,0,0.6)'; } }}
                  onMouseLeave={e => { e.currentTarget.style.transform = ''; e.currentTarget.style.boxShadow = loading ? 'none' : '0 6px 24px rgba(255,180,0,0.45)'; }}
                >
                  {loading ? (
                    <><span style={{ display:'inline-block',width:16,height:16,borderRadius:'50%',border:'2px solid rgba(7,19,75,0.3)',borderTopColor:'#07134B',animation:'spin 0.7s linear infinite' }} /><span>Verifying Credentials...</span></>
                  ) : (
                    <><span><IconLock size={16} color="#07134B" /></span><span>Authorize &amp; Enter Assessment Lobby →</span></>
                  )}
                </button>

                {/* Official Candidate Assistance & Instructions */}
                <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--color-border)', textAlign: 'left' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                    <IconFileText size={15} color="var(--lw-blue-text, #38BDF8)" />
                    <span style={{ fontSize: '0.76rem', fontWeight: 800, color: 'var(--lw-blue-text, #38BDF8)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                      Candidate Examination Assistance
                    </span>
                  </div>
                  <p style={{ margin: 0, fontSize: '0.74rem', color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
                    Enter your official <strong>Exam Code</strong> provided by your institution alongside your registered <strong>Hall Ticket / Roll Number</strong>. For credential assistance or section verification, contact your institutional invigilator.
                  </p>
                </div>
              </form>

              {/* Security Note */}
              <div style={{ marginTop: 20, fontSize: '0.74rem', color: 'var(--color-text-muted)', textAlign: 'center', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                <IconShield size={14} color="var(--color-text-muted)" />
                <span>Synchronous assessment engine • Zero OTP required • Exam code system</span>
              </div>
            </div>
          </div>
        </motion.div>
      </main>

      <SiteFooter />
    </div>
  );
}

