import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Migration 005 locks chat_messages to admins and masks customer sender_type', () => {
  const sql = read('supabase/migrations/005_live_chat_handover.sql');

  // Both tables must exist with RLS enabled and Realtime publication
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.chat_conversations/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.chat_messages/i);
  assert.match(sql, /ALTER TABLE public\.chat_conversations ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql, /ALTER TABLE public\.chat_messages ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql, /ADD TABLE public\.chat_conversations/i);
  assert.match(sql, /ADD TABLE public\.chat_messages/i);

  // Customers must NOT have direct SELECT policy on chat_messages (prevents leaking ai vs admin)
  const msgSelectPolicy = sql.match(/create policy chat_msg_select_admin_only[\s\S]*?;/i);
  assert.ok(msgSelectPolicy, 'Expected admin-only SELECT policy on chat_messages');
  assert.match(msgSelectPolicy[0], /private\.is_admin\(\)/i);
  assert.doesNotMatch(sql, /create policy chat_msg_select_own/i);

  // Customer RPC masks ai and admin to neutral 'expert'
  const custRpc = sql.match(/create or replace function public\.get_customer_chat_messages[\s\S]*?\$\$;/i);
  assert.ok(custRpc, 'Expected get_customer_chat_messages RPC');
  assert.match(custRpc[0], /when m\.sender_type = 'customer' then 'customer' else 'expert'/i);
  assert.match(custRpc[0], /else 'expert'/i);
  assert.match(custRpc[0], /v_conv\.customer_id\s*<>\s*v_uid/i);

  // Deduplication unique index on (conversation_id, client_msg_id)
  assert.match(sql, /create unique index if not exists idx_chat_msg_client_dedup/i);

  // Atomic AI reply save: service_role only + FOR UPDATE + chat_mode = 'AI_ACTIVE' + mode_version check
  const saveAiRpc = sql.match(/create or replace function public\.save_ai_chat_reply[\s\S]*?\$\$;/i);
  assert.ok(saveAiRpc, 'Expected save_ai_chat_reply RPC');
  assert.match(saveAiRpc[0], /for update/i);
  assert.match(saveAiRpc[0], /v_conv\.chat_mode\s*<>\s*'AI_ACTIVE'/i);
  assert.match(saveAiRpc[0], /v_conv\.mode_version\s*<>\s*p_expected_mode_version/i);
  assert.match(sql, /revoke all on function public\.save_ai_chat_reply[\s\S]*?from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.save_ai_chat_reply[\s\S]*?to service_role/i);

  // Admin RPCs enforce private.is_admin()
  for (const fn of ['admin_set_chat_mode', 'admin_send_chat_message', 'admin_mark_chat_read']) {
    const m = sql.match(new RegExp(`create or replace function public\\.${fn}[\\s\\S]*?\\$\\$;`, 'i'));
    assert.ok(m, `Expected ${fn} RPC`);
    assert.match(m[0], /private\.is_admin\(\)/i, `${fn} must verify private.is_admin()`);
  }
});

test('ai-advisor Edge Function enforces backend AI/Human lock and neutral skip response', () => {
  const fn = read('supabase/functions/ai-advisor/index.ts');

  // Ownership check before any Gemini call
  assert.match(fn, /conv\.customer_id !== userId/);
  // Pre-check stops AI immediately when not AI_ACTIVE or closed
  assert.match(fn, /if \(conv\.chat_mode !== 'AI_ACTIVE' \|\| conv\.status !== 'open'\)/);
  assert.match(fn, /skipped:\s*true/);
  // Never leaks human_active or owner status to customer payload
  assert.doesNotMatch(fn, /human_active|owner_joined|humanActive/i);
  // Loads DB chat_messages history so Resume AI has prior owner context
  assert.match(fn, /\.from\('chat_messages'\)/);
  // Atomic post-check via save_ai_chat_reply discards mid-flight AI reply on takeover
  assert.match(fn, /rpc\('save_ai_chat_reply'/);
  assert.match(fn, /if \(!saved\)/);
  // Custom domain allowed in CORS
  assert.match(fn, /https:\/\/yidacomputers\.in/);
  assert.match(fn, /https:\/\/www\.yidacomputers\.in/);
});

test('Customer storefront keeps Yida Expert identity strictly neutral (never reveals AI vs Human)', () => {
  const html = read('index.html');
  const app = read('js/app.js');
  const appNoComments = app.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  assert.match(html, /Online · Yida Computers Support/);
  assert.doesNotMatch(html, /Human Owner Joined|Switched to AI|AI Active/i);

  assert.match(app, /ensureYeLiveChat/);
  assert.match(app, /teardownYeLiveChat/);
  assert.match(app, /getCustomerChatMessages/);
  assert.match(app, /sendCustomerChatMessage/);
  assert.match(app, /subscribeCustomerChat/);
  assert.match(app, /data\.skipped === true/);
  // Executable customer JS must never expose handover mode strings
  assert.doesNotMatch(appNoComments, /HUMAN_ACTIVE|AI_ACTIVE|Owner Joined|Human support joined/i);
});

test('Admin Panel exposes Live Chat inbox with Take Over Chat, Resume AI, and Close controls', () => {
  const admin = read('js/admin.js');
  const css = read('css/admin.css');

  assert.match(admin, /\['livechat',\s*'Live Chat'/);
  assert.match(admin, /function renderLiveChat/);
  assert.match(admin, /Take Over Chat/);
  assert.match(admin, /Resume AI/);
  assert.match(admin, /Close<\/button>/);
  assert.match(admin, /Store\.adminSetChatMode\(active\.id,\s*nextMode\)/);
  assert.match(admin, /changeMode\('HUMAN_ACTIVE'/);
  assert.match(admin, /changeMode\('AI_ACTIVE'/);
  assert.match(admin, /changeMode\('CLOSED'/);
  assert.match(admin, /Store\.adminSendChatMessage/);
  assert.match(admin, /Store\.subscribeAdminLiveChat/);
  assert.match(admin, /teardownLiveChat\(\)/);
  // All user strings rendered with esc()
  assert.match(admin, /\$\{esc\(msg\.message\)\}/);
  assert.match(admin, /\$\{esc\(active\.customerName/);
  // Responsive mobile rules present
  assert.match(css, /\.lc-shell\.mob-thread/);
  assert.match(css, /\.lc-tab-badge/);
});

test('Adapter and Store expose all Live Chat methods with matching exports', () => {
  const adapter = read('js/supabase-adapter.js');
  const store = read('js/store.js');
  const methods = [
    'startOrGetChatConversation',
    'getCustomerChatMessages',
    'sendCustomerChatMessage',
    'subscribeCustomerChat',
    'loadAllChatConversations',
    'loadAdminChatMessages',
    'adminSetChatMode',
    'adminSendChatMessage',
    'adminMarkChatRead',
    'subscribeAdminLiveChat',
  ];
  for (const m of methods) {
    assert.ok(adapter.includes(m), `supabase-adapter.js missing ${m}`);
    assert.ok(store.includes(m), `store.js missing ${m}`);
  }
});
