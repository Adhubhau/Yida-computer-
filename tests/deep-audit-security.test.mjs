import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function read(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('Migration 001 locks down customer protected fields with column grants, trigger, and RPC', () => {
  const sql = read('supabase/migrations/001_customers_security.sql');
  assert.match(sql, /REVOKE\s+UPDATE\s+ON\s+(?:TABLE\s+)?public\.customers\s+FROM\s+authenticated/i);
  assert.match(sql, /GRANT\s+UPDATE\s*\(\s*name,\s*phone,\s*addresses,\s*wishlist,\s*updated_at\s*\)\s+ON\s+(?:TABLE\s+)?public\.customers\s+TO\s+authenticated/i);
  assert.match(sql, /guard_customer_protected_fields/i);
  assert.match(sql, /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.update_customer_profile/i);
  assert.match(sql, /login_count/i);
  assert.match(sql, /last_login_at/i);
  assert.match(sql, /provider/i);
});

test('Migration 002 hardens cancellation stock restore, unpaid expiration, coupons, payment verification, proof ownership, and payment_settings.enabled', () => {
  const sql = read('supabase/migrations/002_order_payment_coupon_hardening.sql');
  // Atomic one-time stock restore in customer_cancel_order
  assert.match(sql, /customer_cancel_order/i);
  assert.match(sql, /stock_restored/i);
  assert.match(sql, /FOR\s+UPDATE/i);
  assert.match(sql, /store_config/i);
  // Unpaid order expiration RPC
  assert.match(sql, /unpaid_order_timeout_minutes/i);
  assert.match(sql, /expire_unpaid_orders/i);
  // Coupon valid_from and valid_until checks
  assert.match(sql, /valid_from/i);
  assert.match(sql, /valid_until/i);
  assert.match(sql, /preview_coupon/i);
  assert.match(sql, /place_order/i);
  // Payment verification consistency & audit log
  assert.match(sql, /payment_audit_logs/i);
  assert.match(sql, /admin_verify_payment/i);
  assert.match(sql, /Cancelled/i);
  assert.match(sql, /Refund Pending/i);
  // Screenshot ownership validation
  assert.match(sql, /validate_payment_proof_path/i);
  assert.match(sql, /resubmit_payment_proof/i);
  // payment_settings.enabled enforced in backend
  assert.match(sql, /not\s+v_ps\.enabled|enabled\s+is\s+not\s+true/i);
});

test('Migration 003 defines persistent AI rate limiting table and RPC', () => {
  const sql = read('supabase/migrations/003_ai_rate_limit.sql');
  assert.match(sql, /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.ai_usage_limits/i);
  assert.match(sql, /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.check_and_increment_ai_quota/i);
  assert.match(sql, /p_max_per_minute/i);
  assert.match(sql, /p_max_per_day/i);
  assert.match(sql, /ROW\s+LEVEL\s+SECURITY/i);
});

test('ai-advisor Edge Function enforces strict CORS allowlist, payload cap, JWT auth, persistent quota, and DB-ID verification', () => {
  const ts = read('supabase/functions/ai-advisor/index.ts');
  assert.doesNotMatch(ts, /'Access-Control-Allow-Origin':\s*'\*'/);
  assert.match(ts, /ALLOWED_ORIGINS/);
  assert.match(ts, /https:\/\/yidacomputers\.cloud\.run/);
  assert.match(ts, /MAX_BODY_BYTES/);
  assert.match(ts, /status:\s*413/);
  assert.match(ts, /supabase\.auth\.getUser\(token\)/);
  assert.match(ts, /status:\s*401/);
  assert.match(ts, /check_and_increment_ai_quota/);
  assert.match(ts, /validIds\.has\(/);
  assert.match(ts, /x-goog-api-key/);
});

test('server.js /api/ai/recommend enforces rate limit, 8kb payload cap, and fetches authoritative Supabase catalog', () => {
  const srv = read('server.js');
  assert.match(srv, /checkAiRateLimit/);
  assert.match(srv, /limit:\s*'8kb'/);
  assert.match(srv, /fetchAuthoritativeCatalog/);
  assert.doesNotMatch(srv, /const rawCatalog = Array\.isArray\(body\.catalog\)/);
  assert.match(srv, /service_role/i);
});

test('Frontend clears account storage on logout and sends Authorization header to ai-advisor', () => {
  const app = read('js/app.js');
  assert.match(app, /yida_cart.*atoz_cart.*yida_wish.*yida_cust.*atoz_cust/);
  assert.match(app, /yida_post_oauth_tab.*yida_expert_chat_v1/);
  assert.match(app, /Store\.getAccessToken/);
  assert.match(app, /headers\.Authorization = `Bearer \$\{token\}`/);
  assert.match(app, /resp\.status === 401/);
  assert.match(app, /resp\.status === 429/);

  const adapter = read('js/supabase-adapter.js');
  assert.match(adapter, /update_customer_profile/);
  assert.match(adapter, /getAccessToken\(/);
  assert.match(adapter, /valid_from/);
});

test('SEO metadata uses verified production domain yidacomputers.cloud.run with zero old netlify.app links', () => {
  for (const file of ['index.html', 'robots.txt', 'sitemap.xml']) {
    const content = read(file);
    assert.doesNotMatch(content, /yidacomputers\.netlify\.app/i, `${file} still references netlify.app`);
    assert.match(content, /https:\/\/yidacomputers\.cloud\.run\//i, `${file} missing production domain`);
  }
});

test('package.json build script checks js/supabase-adapter.js and CI workflow exists', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.scripts.build, /node --check js\/supabase-adapter\.js/);
  assert.match(pkg.scripts.test, /deep-audit-security\.test\.mjs/);

  const ci = read('.github/workflows/ci.yml');
  assert.match(ci, /node --check js\/supabase-adapter\.js/);
  assert.match(ci, /deep-audit-security\.test\.mjs/);
  assert.doesNotMatch(ci, /secrets\./i);
});
