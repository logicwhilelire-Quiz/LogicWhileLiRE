import { useState, useRef, useEffect } from 'react';
import { useParams, useLocation, useNavigate } from 'react-router-dom';
import { verifyOtp } from '../lib/api';
import BrandLogo from '../components/BrandLogo';
import AnimatedPage from '../components/AnimatedPage';
import { IconCheck, IconAlert, IconLock, IconKey } from '../components/icons/HumanIcons';

export default function OTPVerifyPage() {
  const { examId } = useParams<{ examId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const routeState = location.state as { participant_id: string; email: string; demo_otp?: string } | null;
  const storageKey = `otp_verify_ctx_${examId || 'default'}`;

  const [otpContext] = useState<{ participant_id: string; email: string; demo_otp?: string } | null>(() => {
    if (routeState?.participant_id) {
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(routeState));
      } catch {}
      return routeState;
    }
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.participant_id) return parsed;
      }
    } catch {}
    return null;
  });
  const state = otpContext;

  const [otp, setOtp] = useState(['', '', '', '', '', '']);
  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState('');
  const [success, setSuccess] = useState(false);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    if (!state?.participant_id) {
      navigate(`/enroll/${examId}`, { replace: true });
      return;
    }
    try {
      sessionStorage.setItem(
        `lw_pending_otp_${examId}`,
        JSON.stringify({ participant_id: state.participant_id, email: state.email || '' })
      );
    } catch { /* ignore */ }
    inputRefs.current[0]?.focus();
  }, [examId, navigate, state?.participant_id]);

  function handleOtpChange(index: number, value: string) {
    if (!/^\d?$/.test(value)) return; // digits only
    const newOtp = [...otp];
    newOtp[index] = value;
    setOtp(newOtp);

    // Auto-advance
    if (value && index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
  }

  function handleKeyDown(index: number, e: React.KeyboardEvent) {
    if (e.key === 'Backspace' && !otp[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    }
  }

  function handlePaste(e: React.ClipboardEvent) {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    const newOtp = [...otp];
    for (let i = 0; i < pasted.length; i++) newOtp[i] = pasted[i];
    setOtp(newOtp);
    inputRefs.current[Math.min(pasted.length, 5)]?.focus();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const otpString = otp.join('');
    if (otpString.length < 6) { setApiError('Please enter the complete 6-digit OTP'); return; }

    setLoading(true);
    setApiError('');

    try {
      const res = await verifyOtp(examId!, {
        participant_id: state!.participant_id,
        otp: otpString,
      });
      if (res.data?.token) {
        localStorage.setItem('session_token', res.data.token);
      }
      try {
        sessionStorage.removeItem(storageKey);
      } catch {}
      setSuccess(true);
      setTimeout(() => {
        navigate('/exam', { state: { session_id: res.data.session_id, participant_name: res.data.participant_name } });
      }, 1500);
    } catch (err: any) {
      setApiError(err?.response?.data?.error || 'OTP verification failed. Please try again.');
      setOtp(['', '', '', '', '', '']);
      inputRefs.current[0]?.focus();
    } finally {
      setLoading(false);
    }
  }

  return (
    <AnimatedPage>
      <div className="page-center">
      <div className="hero-bg">
        <div className="hero-orb hero-orb-1" />
        <div className="hero-orb hero-orb-2" />
      </div>

      <div className="container animate-slide-up">
        <div className="text-center mb-3" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <div style={{ marginBottom: 16 }}>
            <BrandLogo size="lg" variant="hero" />
          </div>
          <h2 style={{ fontSize: '1.4rem', fontWeight: 700, marginBottom: '4px', color: 'var(--color-text)' }}>
            Verify Your OTP
          </h2>
          <p className="text-muted text-sm">
            We sent a 6-digit code to <strong style={{ color: 'var(--color-text)' }}>{state?.email}</strong>
          </p>
        </div>

        <div className="card">
          {success ? (
            <div className="text-center animate-fade-in">
              <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '16px' }}>
                <div style={{ width: 64, height: 64, borderRadius: '50%', background: 'rgba(16, 185, 129, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid rgba(16, 185, 129, 0.3)' }}>
                  <IconCheck size={36} color="#10B981" strokeWidth={2.5} />
                </div>
              </div>
              <div className="font-bold" style={{ fontSize: '1.2rem' }}>Verification Successful!</div>
              <p className="text-muted mt-1">Redirecting to your exam...</p>
            </div>
          ) : (
            <>


              {apiError && (
                <div className="alert alert-error mb-2" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <IconAlert size={16} color="#EF4444" />
                  <span>{apiError}</span>
                </div>
              )}

              <form onSubmit={handleSubmit} noValidate>
                <div className="form-group">
                  <label className="form-label" style={{ textAlign: 'center', display: 'block' }}>Enter OTP</label>
                  <div className="otp-container" onPaste={handlePaste}>
                    {otp.map((digit, i) => (
                      <input
                        key={i}
                        id={`otp-${i}`}
                        ref={(el) => { inputRefs.current[i] = el; }}
                        className={`otp-input ${digit ? 'filled' : ''}`}
                        type="text"
                        inputMode="numeric"
                        maxLength={1}
                        value={digit}
                        onChange={(e) => handleOtpChange(i, e.target.value)}
                        onKeyDown={(e) => handleKeyDown(i, e)}
                        autoComplete="off"
                      />
                    ))}
                  </div>
                </div>

                <button
                  id="otp-verify-btn"
                  type="submit"
                  className="btn btn-primary btn-full btn-lg mt-2"
                  disabled={loading || otp.join('').length < 6}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
                >
                  {loading ? (
                    <><div className="btn-spinner" />Verifying...</>
                  ) : (
                    <>
                      <IconKey size={18} color="currentColor" />
                      <span>Verify &amp; Enter Exam</span>
                    </>
                  )}
                </button>
              </form>

              <div className="divider" />
              <p className="text-center text-sm text-muted">
                Didn't receive the code?{' '}
                <button
                  id="otp-back-btn"
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => navigate(`/enroll/${examId}`)}
                >
                  Re-enroll to resend
                </button>
              </p>
            </>
          )}
        </div>

        <p className="text-center text-muted text-xs mt-2" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
          <IconLock size={13} color="currentColor" />
          <span>This code expires in 10 minutes for security.</span>
        </p>
      </div>
    </div>
    </AnimatedPage>
  );
}
