import { createClient, SupabaseClient } from '@supabase/supabase-js';

const isProduction = process.env.NODE_ENV === 'production';
const isMockRequested =
  !isProduction && (
    process.env.TEST_MOCK_ONLY === 'true' ||
    process.env.DEMO_MODE === 'true' ||
    process.env.NODE_ENV === 'test' ||
    (process.env.SUPABASE_URL || '').includes('mock')
  );

const rawUrl = process.env.TEST_SUPABASE_URL || process.env.SUPABASE_URL;
const supabaseUrl = isMockRequested
  ? (rawUrl || 'https://mock.supabase.co')
  : rawUrl;

let rawKey = process.env.TEST_SUPABASE_SERVICE_KEY || process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabaseServiceKey = isMockRequested
  ? (rawKey || 'mock-service-key')
  : rawKey;

const isDemo =
  isMockRequested ||
  (!isProduction && (
    !supabaseUrl ||
    !supabaseServiceKey ||
    supabaseUrl.includes('your-project') ||
    supabaseUrl.includes('placeholder')
  ));

if (isProduction) {
  if (isDemo || !supabaseUrl || !supabaseServiceKey) {
    throw new Error(
      '🚨 [Database Fatal] Cannot load mock database or demo accounts in production mode. ' +
      'Valid SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are strictly required and DEMO_MODE must be false.'
    );
  }
} else if (isDemo) {
  console.log('⚡ [Database] Mock/Demo mode active: Using In-Memory Mock Database');
}

/**
 * Supabase client typed properly for TypeScript compile
 */
export const supabase: SupabaseClient = (
  isProduction
    ? createClient(supabaseUrl!, supabaseServiceKey!, {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
      })
    : isDemo
    ? (() => {
        // Dynamically load mockSupabase only in non-production environments
        const { mockSupabase } = require('./mockSupabase');
        return mockSupabase;
      })()
    : createClient(supabaseUrl!, supabaseServiceKey!, {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
      })
) as unknown as SupabaseClient;

let cachedConnectivityResult: { connected: boolean; latencyMs: number; error?: string; expiresAt: number } | null = null;

/**
 * Verifies live database connectivity at boot time.
 * Caches positive checks briefly (10s) to avoid repetitive probe load during concurrent traffic bursts.
 */
export async function verifyDatabaseConnectivity(
  timeoutMs: number = 12000,
  bypassCache: boolean = false
): Promise<{ connected: boolean; latencyMs: number; error?: string }> {
  const now = Date.now();
  if (!bypassCache && cachedConnectivityResult && now < cachedConnectivityResult.expiresAt) {
    return {
      connected: cachedConnectivityResult.connected,
      latencyMs: cachedConnectivityResult.latencyMs,
      error: cachedConnectivityResult.error,
    };
  }

  const start = Date.now();
  try {
    const queryPromise = supabase
      .from('colleges')
      .select('id')
      .limit(1);

    const timeoutPromise = new Promise<{ data: any; error: any }>((_, reject) =>
      setTimeout(() => reject(new Error(`Connection timed out after ${timeoutMs}ms`)), timeoutMs)
    );

    const { error } = (await Promise.race([queryPromise, timeoutPromise])) as any;

    if (error) {
      const res = {
        connected: false,
        latencyMs: Date.now() - start,
        error: `Supabase query failed: ${error.message} (code: ${error.code || 'UNKNOWN'})`,
      };
      cachedConnectivityResult = { ...res, expiresAt: Date.now() + 3000 };
      return res;
    }

    const res = {
      connected: true,
      latencyMs: Date.now() - start,
    };
    cachedConnectivityResult = { ...res, expiresAt: Date.now() + 10000 };
    return res;
  } catch (err: any) {
    return {
      connected: false,
      latencyMs: Date.now() - start,
      error: err?.message || String(err),
    };
  }
}


