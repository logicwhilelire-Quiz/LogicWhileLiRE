import { useEffect, useState } from 'react';
import { useSearchParams, useNavigate, Link } from 'react-router-dom';
import { verifyRegistrationOtp, resendRegistrationOtp } from '../lib/api';
import BrandLogo from '../components/BrandLogo';
import AnimatedPage from '../components/AnimatedPage';
import { IconCheck, IconAlert, IconMail } from '../components/icons/HumanIcons';

export default function VerifyEmailPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const initialEmail = searchParams.get('email') || '';
  const urlToken = searchParams.get('token');

  const [email, setEmail] = useState(initialEmail);
  const [otp, setOtp] = useState('');
  const [status, setStatus] = useState<'verifying' | 'otp_input' | 'success' | 'error'>(
    urlToken && initialEmail ? 'verifying' : 'otp_input'
  );
  const [message, setMessage] = useState(
    urlToken && initialEmail
      ? 'Verifying your email token and activating your candidate account...'
      : 'Enter the 6-digit verification OTP sent to your registered email address.'
  );
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [resendInfo, setResendInfo] = useState('');

  useEffect(() => {
    if (!initialEmail || !urlToken) return;

    async function verifyByToken() {
      try {
        const res = await verifyRegistrationOtp({ email: initialEmail, token: urlToken || undefined });
        if (res.data?.success) {
          if (res.data?.token) localStorage.setItem('student_token', res.data.token);
          if (res.data?.student) localStorage.setItem('student_user', JSON.stringify(res.data.student));
          setStatus('success');
          setMessage('Your email has been verified and your student account is now active! Redirecting...');
          setTimeout(() => navigate('/student/dashboard'), 1400);
        } else {
          setStatus('error');
          setMessage(res.data?.error || 'Verification failed. Please enter your 6-digit OTP below.');
        }
      } catch (err: any) {
        setStatus('otp_input');
        setMessage(err?.response?.data?.error || 'Verification link expired. Enter your 6-digit OTP or request a new code.');
      }
    }

    verifyByToken();
  }, [initialEmail, urlToken, navigate]);

  async function handleOtpSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    const cleanOtp = otp.replace(/\D/g, '').slice(0, 6);
    if (!cleanEmail || cleanOtp.length !== 6) {
      setMessage('Please enter your registered email and the complete 6-digit OTP.');
      return;
    }
    setSubmitting(true);
    setResendInfo('');
    try {
      const res = await verifyRegistrationOtp({ email: cleanEmail, otp: cleanOtp });
      if (res.data?.success) {
        if (res.data?.token) localStorage.setItem('student_token', res.data.token);
        if (res.data?.student) localStorage.setItem('student_user', JSON.stringify(res.data.student));
        setStatus('success');
        setMessage('Your account is verified and active! Redirecting to sign in / dashboard...');
        setTimeout(() => navigate(res.data?.token ? '/student/dashboard' : '/login'), 1300);
      } else {
        setMessage(res.data?.error || 'Invalid OTP code. Please verify and try again.');
      }
    } catch (err: any) {
      setMessage(err?.response?.data?.error || 'Invalid or expired OTP. Please click Resend Code below.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResend() {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setMessage('Enter your registered email address first.');
      return;
    }
    setResending(true);
    setResendInfo('');
    try {
      const res = await resendRegistrationOtp({ email: cleanEmail });
      setResendInfo(res.data?.message || `A fresh 6-digit OTP has been sent to ${cleanEmail}.`);
    } catch (err: any) {
      setMessage(err?.response?.data?.error || 'Could not resend OTP right now.');
    } finally {
      setResending(false);
    }
  }

  return (
    <AnimatedPage>
      <div className="page-center" style={{ minHeight: '100vh', padding: 24 }}>
        <div className="hero-bg">
          <div className="hero-orb hero-orb-1" />
          <div className="hero-orb hero-orb-2" />
        </div>

        <div className="card text-center animate-slide-up" style={{ maxWidth: 480, width: '100%', padding: '34px 28px', background: 'rgba(15, 23, 42, 0.9)', backdropFilter: 'blur(16px)' }}>
          <div style={{ marginBottom: 18 }}>
            <BrandLogo size="md" variant="hero" />
          </div>

          {status === 'verifying' && (
            <div>
              <div className="btn-spinner" style={{ width: 44, height: 44, borderWidth: 3, margin: '0 auto 18px' }} />
              <h2 style={{ fontSize: '1.25rem', fontWeight: 700, marginBottom: 8 }}>Verifying Account Activation</h2>
              <p className="text-muted text-sm">{message}</p>
            </div>
          )}

          {status === 'otp_input' && (
            <form onSubmit={handleOtpSubmit} style={{ textAlign: 'left' }}>
              <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 12 }}>
                <IconMail size={36} color="#38BDF8" />
              </div>
              <h2 style={{ fontSize: '1.25rem', fontWeight: 800, textAlign: 'center', marginBottom: 6 }}>
                Verify Registration OTP
              </h2>
              <p className="text-muted text-sm" style={{ textAlign: 'center', marginBottom: 16 }}>
                {message}
              </p>

              {resendInfo && (
                <div style={{ background: 'rgba(16,185,129,0.14)', border: '1px solid rgba(16,185,129,0.4)', color: '#6EE7B7', padding: '10px 12px', borderRadius: 8, fontSize: '0.8rem', marginBottom: 12 }}>
                  {resendInfo}
                </div>
              )}

              <div style={{ marginBottom: 12 }}>
                <label className="form-label" htmlFor="verify-email-field">Registered Email</label>
                <input
                  id="verify-email-field"
                  type="email"
                  className="form-input"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="student@college.edu"
                />
              </div>

              <div style={{ marginBottom: 16 }}>
                <label className="form-label" htmlFor="verify-otp-field">6-Digit OTP Code</label>
                <input
                  id="verify-otp-field"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  className="form-input"
                  required
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                  style={{ fontFamily: 'monospace', fontSize: '1.25rem', letterSpacing: '0.28em', textAlign: 'center', fontWeight: 800 }}
                />
              </div>

              <button type="submit" className="btn btn-primary w-full" disabled={submitting} style={{ marginBottom: 10 }}>
                {submitting ? 'Verifying OTP...' : 'Verify & Activate Account'}
              </button>

              <button
                type="button"
                className="btn btn-outline w-full"
                onClick={handleResend}
                disabled={resending}
                style={{ marginBottom: 12 }}
              >
                {resending ? 'Sending OTP...' : 'Resend 6-Digit OTP'}
              </button>

              <div style={{ textAlign: 'center', fontSize: '0.82rem' }}>
                <Link to="/login" style={{ color: '#93C5FD' }}>← Back to Student Login</Link>
              </div>
            </form>
          )}

          {status === 'success' && (
            <div>
              <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 16 }}>
                <div style={{ width: 64, height: 64, borderRadius: '50%', background: 'rgba(74, 222, 128, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid rgba(74, 222, 128, 0.3)' }}>
                  <IconCheck size={36} color="#4ade80" strokeWidth={2.5} />
                </div>
              </div>
              <h2 style={{ fontSize: '1.35rem', fontWeight: 800, color: '#4ade80', marginBottom: 8 }}>Account Verified!</h2>
              <p className="text-sm" style={{ color: '#cbd5e1', marginBottom: 20 }}>{message}</p>
              <Link to="/student/dashboard" className="btn btn-primary w-full">Go to Student Dashboard &rarr;</Link>
            </div>
          )}

          {status === 'error' && (
            <div>
              <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 16 }}>
                <div style={{ width: 64, height: 64, borderRadius: '50%', background: 'rgba(239, 68, 68, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid rgba(239, 68, 68, 0.3)' }}>
                  <IconAlert size={36} color="#ef4444" strokeWidth={2} />
                </div>
              </div>
              <h2 style={{ fontSize: '1.25rem', fontWeight: 700, color: '#f87171', marginBottom: 8 }}>Activation Failed</h2>
              <p className="text-muted text-sm mb-4">{message}</p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <button type="button" className="btn btn-primary w-full" onClick={() => setStatus('otp_input')}>
                  Enter 6-Digit OTP Manually
                </button>
                <Link to="/login" className="btn btn-outline w-full">Sign In to Existing Account</Link>
              </div>
            </div>
          )}
        </div>
      </div>
    </AnimatedPage>
  );
}
