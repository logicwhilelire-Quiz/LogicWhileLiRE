export interface ClientLoginTelemetry {
  device_name: string;
  os: string;
  browser: string;
  network_type: string;
  effective_type: string;
  downlink_mbps?: number;
  timezone: string;
  screen_resolution: string;
  language: string;
  location_consent?: boolean;
  client_location?: {
    latitude: number;
    longitude: number;
    accuracy_m?: number;
  };
}

/**
 * Only invoked when a student explicitly opts in to sharing approximate browser geolocation.
 * Never prompts silently.
 */
export function requestOptInLocationConsent(): Promise<{ latitude: number; longitude: number; accuracy_m?: number } | null> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve(null);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          latitude: Number(pos.coords.latitude.toFixed(4)),
          longitude: Number(pos.coords.longitude.toFixed(4)),
          accuracy_m: Math.round(pos.coords.accuracy || 0),
        });
      },
      () => resolve(null),
      { timeout: 4000, maximumAge: 60000, enableHighAccuracy: false }
    );
  });
}

/**
 * Collects client device, OS/browser, timezone, and Network Information API (Wi-Fi / 4G)
 * telemetry on login without blocking or prompting for OS permissions.
 */
export function collectClientLoginTelemetry(): ClientLoginTelemetry {
  const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
  const ua = String(nav?.userAgent || '');

  // OS detection
  let os = 'Unknown OS';
  if (/Windows NT 10/i.test(ua)) os = 'Windows 10/11';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  // Browser detection
  let browser = 'Unknown Browser';
  if (/Edg\//i.test(ua)) browser = 'Microsoft Edge';
  else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Google Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Mozilla Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Apple Safari';

  // Device form-factor / name
  const uaDataPlatform = nav?.userAgentData?.platform || '';
  const isMobile = /Mobi|Android|iPhone/i.test(ua);
  const isTablet = /iPad|Tablet/i.test(ua);
  const deviceClass = isTablet ? 'Tablet' : isMobile ? 'Mobile Phone' : 'Desktop / Laptop';
  const deviceName = `${uaDataPlatform || os} (${deviceClass})`;

  // Network / Wi-Fi detection via Network Information API
  const conn = nav?.connection || nav?.mozConnection || nav?.webkitConnection;
  const rawType = String(conn?.type || '').toLowerCase();
  const effectiveType = String(conn?.effectiveType || '').toLowerCase();
  let networkType = 'Unknown';
  if (rawType === 'wifi') networkType = 'Wi-Fi';
  else if (rawType === 'ethernet') networkType = 'Ethernet';
  else if (rawType === 'cellular') networkType = `Cellular (${effectiveType || 'mobile'})`;
  else if (typeof navigator !== 'undefined' && navigator.onLine === false) networkType = 'Offline';
  else if (effectiveType === '4g') networkType = 'Wi-Fi / Broadband (4G)';
  else if (effectiveType) networkType = `Network (${effectiveType.toUpperCase()})`;
  else networkType = 'Wi-Fi / Broadband';

  const timezone = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  })();

  const screenRes =
    typeof window !== 'undefined' && window.screen
      ? `${window.screen.width}x${window.screen.height}`
      : 'Unknown';

  return {
    device_name: deviceName,
    os,
    browser,
    network_type: networkType,
    effective_type: effectiveType || rawType || 'unknown',
    downlink_mbps: typeof conn?.downlink === 'number' ? conn.downlink : undefined,
    timezone,
    screen_resolution: screenRes,
    language: String(nav?.language || 'en'),
  };
}

export function detectMobileOrTabletDevice(checkNarrowViewport = true): {
  isRestricted: boolean;
  reason: string;
  deviceLabel: string;
} {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') {
    return { isRestricted: false, reason: '', deviceLabel: 'Desktop' };
  }
  const nav = navigator as any;
  const ua = String(nav?.userAgent || '');
  const platform = String(nav?.platform || '');
  const maxTouch = Number(nav?.maxTouchPoints || 0);

  if (nav?.userAgentData?.mobile === true) {
    return {
      isRestricted: true,
      reason: 'Mobile device detected. Examinations can only be opened on a desktop or laptop browser.',
      deviceLabel: 'Mobile Device',
    };
  }
  if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Tablet|Silk|Kindle/i.test(ua)) {
    return {
      isRestricted: true,
      reason: 'Mobile/tablet browser detected. Examinations can only be opened on a desktop or laptop browser.',
      deviceLabel: /iPad|Tablet/i.test(ua) ? 'Tablet' : 'Mobile Phone',
    };
  }
  if (/iPhone|iPad|iPod|Android|Linux armv|Linux aarch64/i.test(platform) || (/MacIntel/i.test(platform) && maxTouch > 1)) {
    return {
      isRestricted: true,
      reason: 'Mobile/tablet hardware detected. Examinations can only be opened on a desktop or laptop browser.',
      deviceLabel: 'Mobile / Touch Tablet',
    };
  }
  const coarsePointer = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  const noHover = Boolean(window.matchMedia && window.matchMedia('(hover: none)').matches);
  if (coarsePointer && noHover) {
    return {
      isRestricted: true,
      reason: 'Touch-only mobile/tablet screen detected (even in Desktop Site mode). Open this exam on a desktop or laptop.',
      deviceLabel: 'Touch Device',
    };
  }
  const minScreen = Math.min(window.screen?.width || 1280, window.screen?.height || 800);
  if (minScreen > 0 && minScreen < 600) {
    return {
      isRestricted: true,
      reason: 'Small mobile display detected. Examinations require a laptop or desktop screen.',
      deviceLabel: 'Mobile Screen',
    };
  }
  if (checkNarrowViewport && window.innerWidth > 0 && window.innerWidth < 720) {
    return {
      isRestricted: true,
      reason: 'Viewport is too narrow for an exam. Use a desktop/laptop computer with window width >= 720px.',
      deviceLabel: 'Mobile / Narrow Viewport',
    };
  }
  return { isRestricted: false, reason: '', deviceLabel: 'Desktop / Laptop' };
}
