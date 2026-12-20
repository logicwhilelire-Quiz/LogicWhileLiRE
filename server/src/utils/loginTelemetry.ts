import { Request } from 'express';

export interface ParsedLoginTelemetry {
  device_name: string;
  device_type: 'desktop' | 'tablet' | 'mobile';
  os: string;
  browser: string;
  ip_address: string;
  isp: string;
  location: string;
  network_type: string;
  timezone: string;
  user_agent: string;
  location_consent: boolean;
}

function parseOsFromUa(ua: string): string {
  if (/Windows NT 10/i.test(ua)) return 'Windows 10/11';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Unknown OS';
}

function parseBrowserFromUa(ua: string): string {
  if (/Edg\//i.test(ua)) return 'Microsoft Edge';
  if (/OPR\//i.test(ua) || /Opera/i.test(ua)) return 'Opera';
  if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) return 'Google Chrome';
  if (/Firefox\//i.test(ua)) return 'Mozilla Firefox';
  if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) return 'Apple Safari';
  if (/curl|postman|node|axios|playwright/i.test(ua)) return 'Automated Client';
  return 'Browser';
}

export function extractLoginTelemetry(req: Request): ParsedLoginTelemetry {
  const client = (req.body?.client_telemetry && typeof req.body.client_telemetry === 'object')
    ? req.body.client_telemetry
    : {};

  const ua = String(
    req.headers['user-agent'] ||
    (typeof (req as any).get === 'function' ? (req as any).get('user-agent') : '') ||
    'Unknown'
  );

  const fwdHeader = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const rawIp = fwdHeader || req.ip || req.socket?.remoteAddress || '127.0.0.1';
  const ip = String(rawIp).replace(/^::ffff:/i, '');

  const os = String(client.os || parseOsFromUa(ua));
  const browser = String(client.browser || parseBrowserFromUa(ua));
  const isMobile = /Mobi|Android|iPhone/i.test(ua);
  const isTablet = /iPad|Tablet/i.test(ua);
  const fallbackDevice = `${os} (${isTablet ? 'Tablet' : isMobile ? 'Mobile' : 'Desktop / Laptop'})`;
  const deviceName = String(client.device_name || fallbackDevice);

  const networkType = String(
    client.network_type ||
    client.effective_type ||
    (ip === '127.0.0.1' || ip === '::1' ? 'Localhost' : 'Wi-Fi / Broadband')
  );

  const city = String(req.headers['x-vercel-ip-city'] || req.headers['cf-ipcity'] || '').trim();
  const region = String(req.headers['x-vercel-ip-country-region'] || req.headers['cf-region'] || '').trim();
  const country = String(req.headers['cf-ipcountry'] || req.headers['x-vercel-ip-country'] || req.headers['x-country-code'] || '').trim();
  const tz = String(client.timezone || '').trim();

  const consentGeo =
    client.location_consent === true &&
    client.client_location &&
    typeof client.client_location.latitude === 'number' &&
    typeof client.client_location.longitude === 'number'
      ? `Consented (${client.client_location.latitude.toFixed(3)}, ${client.client_location.longitude.toFixed(3)})`
      : '';

  const geoParts = [consentGeo, city, region, country].filter(Boolean);
  let location = geoParts.join(' · ');
  if (!location) {
    if (ip === '127.0.0.1' || ip === '::1' || ip.startsWith('192.168.') || ip.startsWith('10.')) {
      location = tz ? `Campus LAN (${tz}) — GPS Not Shared` : 'Campus LAN — GPS Not Shared';
    } else {
      location = tz ? `${tz} (IP ${ip})` : `IP ${ip}`;
    }
  }

  const isp = String(
    client.isp ||
    req.headers['cf-iporg'] ||
    req.headers['x-isp'] ||
    req.headers['x-asn-org'] ||
    (ip === '127.0.0.1' || ip === '::1' ? 'Localhost Loopback' : 'ISP Lookup Pending')
  ).trim();
  const deviceType: 'desktop' | 'tablet' | 'mobile' = isTablet ? 'tablet' : isMobile ? 'mobile' : 'desktop';

  return {
    device_name: deviceName,
    device_type: deviceType,
    os,
    browser,
    ip_address: ip,
    isp,
    location,
    network_type: networkType,
    timezone: tz || 'UTC',
    user_agent: ua,
    location_consent: client.location_consent === true,
  };
}
