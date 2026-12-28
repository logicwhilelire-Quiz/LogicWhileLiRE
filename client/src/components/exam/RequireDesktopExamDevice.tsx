import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import BrandLogo from '../BrandLogo';
import { detectMobileOrTabletDevice } from '../../lib/deviceTelemetry';
import { IconAlert, IconShield } from '../icons/HumanIcons';

interface Props {
  children: ReactNode;
}

/**
 * Blocks exam waiting-lobby, instructions, and live quiz routes from opening
 * on mobile phones, tablets (even in "Request Desktop Site" mode), or phone-sized viewports.
 */
export default function RequireDesktopExamDevice({ children }: Props) {
  const navigate = useNavigate();
  const [deviceCheck, setDeviceCheck] = useState(() => detectMobileOrTabletDevice(true));

  useEffect(() => {
    const refreshCheck = () => {
      setDeviceCheck(detectMobileOrTabletDevice(true));
    };
    window.addEventListener('resize', refreshCheck);
    window.addEventListener('orientationchange', refreshCheck);
    return () => {
      window.removeEventListener('resize', refreshCheck);
      window.removeEventListener('orientationchange', refreshCheck);
    };
  }, []);

  if (deviceCheck.isRestricted) {
    return (
      <div
        data-testid="mobile-exam-blocked-screen"
        style={{
          minHeight: '100vh',
          background: '#050814',
          color: '#F8FAFC',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
        }}
      >
        <div
          style={{
            maxWidth: 460,
            width: '100%',
            background: '#0F172A',
            border: '2px solid rgba(239, 68, 68, 0.7)',
            borderRadius: 16,
            padding: '28px 24px',
            textAlign: 'center',
            boxShadow: '0 24px 64px rgba(0, 0, 0, 0.65)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 16 }}>
            <BrandLogo size="sm" />
          </div>
          <div style={{ display: 'inline-flex', padding: 12, borderRadius: '50%', background: 'rgba(239, 68, 68, 0.16)', marginBottom: 12 }}>
            <IconAlert size={32} color="#EF4444" />
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.72rem', fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#FCA5A5', marginBottom: 6 }}>
            <IconShield size={14} color="#FCA5A5" /> Desktop / Laptop Required
          </div>
          <h1 style={{ margin: '0 0 10px', fontSize: '1.25rem', fontWeight: 800, color: '#FFFFFF' }}>
            Exam Not Supported on Mobile Devices
          </h1>
          <p style={{ margin: '0 0 18px', fontSize: '0.88rem', lineHeight: 1.55, color: '#CBD5E1' }}>
            {deviceCheck.reason}
          </p>
          <div style={{ fontSize: '0.76rem', color: '#FDE68A', padding: '10px 12px', borderRadius: 10, background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.35)', marginBottom: 18 }}>
            Detected: <strong>{deviceCheck.deviceLabel}</strong>. Please log in on a Windows, macOS, or Linux desktop/laptop computer with a working webcam to open this test.
          </div>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => navigate('/student/dashboard')}
              className="btn btn-primary"
              style={{ fontWeight: 800, padding: '10px 18px' }}
            >
              Back to Student Dashboard
            </button>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
