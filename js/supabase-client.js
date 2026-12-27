// Centralized Supabase client module for Yida Computers (Phase 1 — Foundation Only).
// - Reads ONLY public publishable configuration (VITE_SUPABASE_URL & VITE_SUPABASE_PUBLISHABLE_KEY).
// - Strictly rejects missing config, insecure non-local URLs, service_role JWTs, and sb_secret_ keys.
// - Never logs or echoes publishable keys or credentials.
// - Does NOT replace Firebase auth, Firestore, or Storage in Phase 1.

const SECRET_KEY_PATTERNS = [
  /^sb_secret_/i,
  /^sbp_/i,
];

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

let cachedClient = null;
let cachedConfigKey = '';

function safeDecodeJwtPayload(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const json = typeof atob === 'function'
      ? atob(padded)
      : Buffer.from(padded, 'base64').toString('utf8');
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function isForbiddenServerKey(key) {
  if (typeof key !== 'string') return false;
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (SECRET_KEY_PATTERNS.some((re) => re.test(trimmed))) return true;
  if (/service_role/i.test(trimmed)) return true;
  const payload = safeDecodeJwtPayload(trimmed);
  if (payload && typeof payload.role === 'string' && payload.role.toLowerCase() === 'service_role') {
    return true;
  }
  return false;
}

function readRawEnvSource() {
  const winCfg = (typeof globalThis !== 'undefined' && globalThis.__YIDA_SUPABASE_CONFIG__ && typeof globalThis.__YIDA_SUPABASE_CONFIG__ === 'object')
    ? globalThis.__YIDA_SUPABASE_CONFIG__
    : {};
  let viteEnv = {};
  try {
    if (typeof import.meta !== 'undefined' && import.meta && import.meta.env) {
      viteEnv = import.meta.env;
    }
  } catch {
    viteEnv = {};
  }
  const nodeEnv = (typeof process !== 'undefined' && process && process.env) ? process.env : {};

  return {
    url: winCfg.url || viteEnv.VITE_SUPABASE_URL || nodeEnv.VITE_SUPABASE_URL || '',
    publishableKey: winCfg.publishableKey || viteEnv.VITE_SUPABASE_PUBLISHABLE_KEY || nodeEnv.VITE_SUPABASE_PUBLISHABLE_KEY || '',
  };
}

export function validateSupabaseConfig(overrides = {}) {
  const base = readRawEnvSource();
  const rawUrl = String(overrides.url !== undefined ? overrides.url : base.url).trim();
  const rawKey = String(overrides.publishableKey !== undefined ? overrides.publishableKey : base.publishableKey).trim();

  const missing = [];
  if (!rawUrl) missing.push('VITE_SUPABASE_URL');
  if (!rawKey) missing.push('VITE_SUPABASE_PUBLISHABLE_KEY');
  if (missing.length > 0) {
    return {
      ok: false,
      error: `Missing Supabase environment configuration: ${missing.join(', ')}. Set these variables in your environment (.env locally, Google AI Studio secrets/env, or Netlify Environment Variables).`,
      url: '',
      publishableKey: '',
    };
  }

  if (/your-project-ref|your-supabase-publishable-key/i.test(rawUrl) || /your-supabase-publishable-key/i.test(rawKey)) {
    return {
      ok: false,
      error: 'Supabase environment variables still contain placeholder values. Replace VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY with your real project URL and publishable key.',
      url: '',
      publishableKey: '',
    };
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      error: 'VITE_SUPABASE_URL must be a valid URL (for example: https://<project-ref>.supabase.co).',
      url: '',
      publishableKey: '',
    };
  }

  const isLocalHttp = parsedUrl.protocol === 'http:' && LOCAL_HOSTS.has(parsedUrl.hostname);
  if (parsedUrl.protocol !== 'https:' && !isLocalHttp) {
    return {
      ok: false,
      error: 'VITE_SUPABASE_URL must use https:// (http:// is only allowed for localhost development).',
      url: '',
      publishableKey: '',
    };
  }

  if (isForbiddenServerKey(rawKey)) {
    return {
      ok: false,
      error: 'Unsafe Supabase key detected in VITE_SUPABASE_PUBLISHABLE_KEY. Never use a service_role or sb_secret_ key in browser code — use only the public publishable (anon) key.',
      url: '',
      publishableKey: '',
    };
  }

  if (rawKey.length < 16) {
    return {
      ok: false,
      error: 'VITE_SUPABASE_PUBLISHABLE_KEY appears invalid or incomplete.',
      url: '',
      publishableKey: '',
    };
  }

  const normalizedUrl = parsedUrl.origin;
  return {
    ok: true,
    error: '',
    url: normalizedUrl,
    publishableKey: rawKey,
  };
}

export function getSupabaseConfig(overrides = {}) {
  const res = validateSupabaseConfig(overrides);
  if (!res.ok) {
    const err = new Error(res.error);
    err.code = 'SUPABASE_CONFIG_ERROR';
    throw err;
  }
  return { url: res.url, publishableKey: res.publishableKey };
}

export function isSupabaseConfigured(overrides = {}) {
  return validateSupabaseConfig(overrides).ok;
}

async function resolveCreateClient(createClientFn) {
  if (typeof createClientFn === 'function') return createClientFn;
  if (typeof globalThis !== 'undefined' && globalThis.supabase && typeof globalThis.supabase.createClient === 'function') {
    return globalThis.supabase.createClient;
  }
  const mod = await import('@supabase/supabase-js');
  if (mod && typeof mod.createClient === 'function') return mod.createClient;
  throw new Error('Supabase SDK (@supabase/supabase-js) could not be loaded.');
}

export async function createYidaSupabaseClient(overrides = {}, { createClientFn, clientOptions = {} } = {}) {
  const cfg = getSupabaseConfig(overrides);
  const createClient = await resolveCreateClient(createClientFn);
  const mergedOptions = {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      ...(clientOptions.auth || {}),
    },
    ...clientOptions,
  };
  return createClient(cfg.url, cfg.publishableKey, mergedOptions);
}

export async function getSupabaseClient(overrides = {}, opts = {}) {
  const cfg = getSupabaseConfig(overrides);
  const cacheKey = cfg.url;
  if (cachedClient && cachedConfigKey === cacheKey) return cachedClient;
  cachedClient = await createYidaSupabaseClient(cfg, opts);
  cachedConfigKey = cacheKey;
  return cachedClient;
}

export function resetSupabaseClient() {
  cachedClient = null;
  cachedConfigKey = '';
}

/**
 * Future-ready service accessors for later migration phases (Auth, Database, Storage).
 * None of these alter existing Firebase Auth/Firestore/Storage behavior in Phase 1.
 */
export async function getSupabaseAuth(overrides = {}, opts = {}) {
  const client = await getSupabaseClient(overrides, opts);
  return client.auth;
}

export async function getSupabaseDb(overrides = {}, opts = {}) {
  return getSupabaseClient(overrides, opts);
}

export async function getSupabaseStorage(overrides = {}, opts = {}) {
  const client = await getSupabaseClient(overrides, opts);
  return client.storage;
}

/**
 * Safe Supabase endpoint connectivity test that requires NO database tables.
 * Calls GET /auth/v1/health with the publishable key in the apikey header.
 * Never logs or returns the publishable key.
 */
export async function testSupabaseConnection(overrides = {}, { fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const cfg = validateSupabaseConfig(overrides);
  if (!cfg.ok) {
    return {
      ok: false,
      configured: false,
      status: 0,
      endpoint: '',
      error: cfg.error,
    };
  }
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      configured: true,
      status: 0,
      endpoint: `${cfg.url}/auth/v1/health`,
      error: 'Fetch API is not available in this runtime.',
    };
  }

  const endpoint = `${cfg.url}/auth/v1/health`;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || 8000)) : null;

  try {
    const resp = await fetchImpl(endpoint, {
      method: 'GET',
      headers: {
        apikey: cfg.publishableKey,
        Accept: 'application/json',
      },
      signal: controller ? controller.signal : undefined,
    });

    if (resp.ok) {
      let health = null;
      try { health = await resp.json(); } catch { health = null; }
      return {
        ok: true,
        configured: true,
        status: resp.status,
        endpoint,
        authHealth: health && typeof health === 'object' ? { version: health.version || '', name: health.name || '' } : null,
        error: '',
      };
    }

    const hint = resp.status === 401
      ? 'Supabase endpoint is reachable, but the publishable key was rejected (HTTP 401).'
      : `Supabase endpoint responded with HTTP ${resp.status}.`;
    return {
      ok: false,
      configured: true,
      status: resp.status,
      endpoint,
      error: hint,
    };
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    return {
      ok: false,
      configured: true,
      status: 0,
      endpoint,
      error: aborted
        ? `Supabase connection check timed out after ${Math.max(1000, Number(timeoutMs) || 8000)}ms.`
        : 'Could not reach the Supabase endpoint. Check network access and VITE_SUPABASE_URL.',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

if (typeof window !== 'undefined') {
  window.YidaSupabase = Object.freeze({
    isSupabaseConfigured,
    validateSupabaseConfig,
    getSupabaseConfig,
    isForbiddenServerKey,
    createYidaSupabaseClient,
    getSupabaseClient,
    resetSupabaseClient,
    getSupabaseAuth,
    getSupabaseDb,
    getSupabaseStorage,
    testSupabaseConnection,
  });
}
