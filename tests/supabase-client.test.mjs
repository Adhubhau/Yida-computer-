import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  validateSupabaseConfig,
  getSupabaseConfig,
  isForbiddenServerKey,
  createYidaSupabaseClient,
  resetSupabaseClient,
  testSupabaseConnection,
} from '../js/supabase-client.js';
import { buildPublicDist, buildSupabaseEnvScript } from '../scripts/build-public.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeJwt(payload) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.signature`;
}

test('validateSupabaseConfig rejects missing values, placeholders, insecure URLs, and server secret keys without echoing key values', () => {
  const miss = validateSupabaseConfig({ url: '', publishableKey: '' });
  assert.equal(miss.ok, false);
  assert.match(miss.error, /VITE_SUPABASE_URL/);
  assert.match(miss.error, /VITE_SUPABASE_PUBLISHABLE_KEY/);
  assert.throws(() => getSupabaseConfig({ url: '', publishableKey: '' }), /VITE_SUPABASE_URL/);

  const placeholder = validateSupabaseConfig({
    url: 'https://your-project-ref.supabase.co',
    publishableKey: 'your-supabase-publishable-key',
  });
  assert.equal(placeholder.ok, false);

  const insecure = validateSupabaseConfig({
    url: 'http://example.supabase.co',
    publishableKey: 'sb_publishable_safe_example_123456',
  });
  assert.equal(insecure.ok, false);
  assert.match(insecure.error, /https:\/\//i);

  const secretKey = 'sb_secret_NEVER_EXPOSE_THIS_VALUE_999999';
  const badSecret = validateSupabaseConfig({
    url: 'https://smcgeoqjpiexscpwyxmc.supabase.co',
    publishableKey: secretKey,
  });
  assert.equal(badSecret.ok, false);
  assert.ok(!badSecret.error.includes(secretKey), 'Error message must never echo the key');
  assert.equal(isForbiddenServerKey(secretKey), true);

  const serviceRoleJwt = makeJwt({ role: 'service_role', ref: 'test' });
  const badJwt = validateSupabaseConfig({
    url: 'https://smcgeoqjpiexscpwyxmc.supabase.co',
    publishableKey: serviceRoleJwt,
  });
  assert.equal(badJwt.ok, false);
  assert.ok(!badJwt.error.includes(serviceRoleJwt), 'Error message must never echo the JWT');
  assert.equal(isForbiddenServerKey(serviceRoleJwt), true);

  const anonJwt = makeJwt({ role: 'anon', ref: 'test' });
  const okJwt = validateSupabaseConfig({
    url: 'https://smcgeoqjpiexscpwyxmc.supabase.co/',
    publishableKey: anonJwt,
  });
  assert.equal(okJwt.ok, true);
  assert.equal(okJwt.url, 'https://smcgeoqjpiexscpwyxmc.supabase.co');

  const okPub = validateSupabaseConfig({
    url: 'https://smcgeoqjpiexscpwyxmc.supabase.co',
    publishableKey: 'sb_publishable_example_token_123456',
  });
  assert.equal(okPub.ok, true);
  assert.equal(isForbiddenServerKey('sb_publishable_example_token_123456'), false);
});

test('createYidaSupabaseClient initializes @supabase/supabase-js client ready for Auth, DB, and Storage without touching Firebase', async () => {
  resetSupabaseClient();
  const client = await createYidaSupabaseClient(
    {
      url: 'https://smcgeoqjpiexscpwyxmc.supabase.co',
      publishableKey: 'sb_publishable_example_token_123456',
    },
    {
      clientOptions: {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      },
    },
  );
  assert.equal(typeof client.from, 'function');
  assert.ok(client.auth && typeof client.auth.getSession === 'function');
  assert.ok(client.storage && typeof client.storage.from === 'function');
  resetSupabaseClient();
});

test('testSupabaseConnection handles missing config, healthy 200, rejected 401, and network failure safely without logging keys', async () => {
  const unconf = await testSupabaseConnection({ url: '', publishableKey: '' });
  assert.equal(unconf.ok, false);
  assert.equal(unconf.configured, false);

  const pubKey = 'sb_publishable_example_token_123456';
  const okRes = await testSupabaseConnection(
    { url: 'https://smcgeoqjpiexscpwyxmc.supabase.co', publishableKey: pubKey },
    {
      fetchImpl: async (url, init) => {
        assert.equal(url, 'https://smcgeoqjpiexscpwyxmc.supabase.co/auth/v1/health');
        assert.equal(init.headers.apikey, pubKey);
        return new Response(JSON.stringify({ version: 'v2.0.0', name: 'GoTrue' }), { status: 200 });
      },
    },
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 200);
  assert.ok(!JSON.stringify(okRes).includes(pubKey));

  const badKeyRes = await testSupabaseConnection(
    { url: 'https://smcgeoqjpiexscpwyxmc.supabase.co', publishableKey: pubKey },
    { fetchImpl: async () => new Response('Unauthorized', { status: 401 }) },
  );
  assert.equal(badKeyRes.ok, false);
  assert.equal(badKeyRes.status, 401);
  assert.ok(!JSON.stringify(badKeyRes).includes(pubKey));

  const netErr = await testSupabaseConnection(
    { url: 'https://smcgeoqjpiexscpwyxmc.supabase.co', publishableKey: pubKey },
    { fetchImpl: async () => { throw new Error('network down'); } },
  );
  assert.equal(netErr.ok, false);
  assert.equal(netErr.status, 0);
});

test('buildPublicDist, server.js, netlify.toml, and .env.example preserve security boundaries for Supabase Phase 1', async () => {
  const [envEx, serverJs, netlifyToml] = await Promise.all([
    fs.readFile(path.join(ROOT, '.env.example'), 'utf8'),
    fs.readFile(path.join(ROOT, 'server.js'), 'utf8'),
    fs.readFile(path.join(ROOT, 'netlify.toml'), 'utf8'),
  ]);
  assert.ok(envEx.includes('VITE_SUPABASE_URL='));
  assert.ok(envEx.includes('VITE_SUPABASE_PUBLISHABLE_KEY='));
  assert.ok(!/sb_secret_/i.test(envEx.replace(/^#.*$/gm, '')));
  assert.ok(serverJs.includes('https://*.supabase.co'));
  assert.ok(netlifyToml.includes('https://*.supabase.co'));
  assert.ok(serverJs.includes("app.get('/js/supabase-env.js'"));

  // buildSupabaseEnvScript must strip secret keys and never expose unrelated env vars
  const scriptWithSecret = buildSupabaseEnvScript({
    VITE_SUPABASE_URL: 'https://smcgeoqjpiexscpwyxmc.supabase.co',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_should_be_stripped',
    GEMINI_API_KEY: 'never-leak-this',
  });
  assert.ok(!scriptWithSecret.includes('sb_secret_should_be_stripped'));
  assert.ok(!scriptWithSecret.includes('never-leak-this'));

  const distDir = await buildPublicDist();
  for (const pub of ['js/supabase-client.js', 'js/supabase-env.js', 'js/vendor/supabase.js']) {
    const st = await fs.stat(path.join(distDir, pub));
    assert.ok(st.size > 0, `Expected ${pub} in dist/`);
  }
});
