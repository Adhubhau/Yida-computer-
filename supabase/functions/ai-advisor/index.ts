// Yida Computers AI Advisor Edge Function (Supabase)
// Reads LIVE in-stock products directly from public.products (never trusts client prices/stock).
// Uses server-side GEMINI_API_KEY secret when set; seamlessly falls back to deterministic catalog engine.
import { createClient } from 'npm:@supabase/supabase-js@2';

const DEFAULT_ALLOWED_ORIGINS = [
  'https://yidacomputers.in',
  'https://www.yidacomputers.in',
  'https://yidacomputers.cloud.run',
  'https://yida-computers-1038590952192.asia-southeast1.run.app',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

const EXTRA_ORIGINS = (Deno.env.get('ALLOWED_ORIGINS') || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const ALLOWED_ORIGINS = new Set([...DEFAULT_ALLOWED_ORIGINS, ...EXTRA_ORIGINS]);
const MAX_BODY_BYTES = 8 * 1024;
const REQUIRE_AUTH = (Deno.env.get('AI_REQUIRE_AUTH') ?? 'true').toLowerCase() !== 'false';

function buildCorsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Content-Type': 'application/json; charset=utf-8',
    'Vary': 'Origin',
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQ = Math.max(1, Number(Deno.env.get('AI_MAX_PER_MINUTE')) || 10);
const RATE_MAX_DAY = Math.max(1, Number(Deno.env.get('AI_MAX_PER_DAY')) || 60);
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function checkFallbackRateLimit(key: string): boolean {
  const now = Date.now();
  const entry = rateBuckets.get(key);
  if (!entry || now > entry.resetAt) {
    if (rateBuckets.size > 5000) rateBuckets.clear();
    rateBuckets.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (entry.count >= RATE_MAX_REQ) return false;
  entry.count++;
  return true;
}

function getSafeGuestKey(req: Request): string {
  // Never blindly trust the first spoofable value of x-forwarded-for.
  const cfIp = (req.headers.get('cf-connecting-ip') || '').trim();
  const realIp = (req.headers.get('x-real-ip') || '').trim();
  const xffParts = (req.headers.get('x-forwarded-for') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const ip = cfIp || realIp || (xffParts.length ? xffParts[xffParts.length - 1] : 'unknown');
  return `guest:${ip.slice(0, 64)}`;
}

interface CatalogRow {
  id: string;
  sku: string;
  name: string;
  brand: string;
  category: string;
  mrp: number;
  price: number;
  stock: number;
  active: boolean;
  tags: string[];
  highlights: string[];
  specs: Record<string, string>;
  description: string;
  ram: number | null;
  ssd: number | null;
  images: string[];
}

const USE_CASES = [
  { id: 'student', label: 'Student / College', kws: ['student', 'college', 'school', 'study', 'class', 'shikshan', 'notes'], idealRam: 8, idealSsd: 512, needsGpu: false },
  { id: 'office', label: 'Office Work', kws: ['office', 'excel', 'word', 'tally', 'accounting', 'work', 'email', 'zoom', 'home', 'dukhan', 'billing'], idealRam: 8, idealSsd: 512, needsGpu: false },
  { id: 'business', label: 'Business / Multitasking', kws: ['business', 'corporate', 'executive', 'professional', 'multitask', 'travel', 'portable'], idealRam: 16, idealSsd: 512, needsGpu: false },
  { id: 'programming', label: 'Programming / Coding', kws: ['programming', 'coding', 'code', 'developer', 'dev', 'software', 'python', 'java', 'web', 'docker', 'vscode', 'android', 'ai', 'ml', 'data'], idealRam: 16, idealSsd: 512, needsGpu: false },
  { id: 'gaming', label: 'Gaming', kws: ['gaming', 'game', 'games', 'fps', 'valorant', 'gta', 'bgmi', 'rtx', 'gtx', 'esports', 'stream', '144hz'], idealRam: 16, idealSsd: 512, needsGpu: true },
  { id: 'video-editing', label: 'Video Editing', kws: ['video', 'editing', 'edit', 'premiere', 'resolve', 'davinci', 'after effects', '4k', 'render', 'youtube', 'reel', 'film'], idealRam: 16, idealSsd: 512, needsGpu: true },
  { id: 'graphic-design', label: 'Graphic Design / CAD', kws: ['graphic', 'design', 'photoshop', 'illustrator', 'figma', 'canva', 'autocad', 'blender', '3d', 'cad', 'creator'], idealRam: 16, idealSsd: 512, needsGpu: true },
];

function fullText(p: CatalogRow): string {
  const specs = p.specs && typeof p.specs === 'object'
    ? Object.entries(p.specs).map(([k, v]) => `${k} ${v}`).join(' ')
    : '';
  return [p.name, p.brand, p.category, (p.highlights || []).join(' '), specs, (p.tags || []).join(' '), p.description]
    .filter(Boolean)
    .join(' ');
}

function getCpu(p: CatalogRow): string {
  const txt = fullText(p);
  const spec = p.specs?.Processor || p.specs?.CPU || p.specs?.Chip || '';
  const src = `${spec} ${txt}`;
  if (/\bi9\b|core\s*i9/i.test(src)) return 'Intel Core i9';
  if (/\bi7\b|core\s*i7/i.test(src)) return 'Intel Core i7';
  if (/\bi5\b|core\s*i5/i.test(src)) return 'Intel Core i5';
  if (/\bi3\b|core\s*i3/i.test(src)) return 'Intel Core i3';
  if (/ryzen\s*9/i.test(src)) return 'AMD Ryzen 9';
  if (/ryzen\s*7/i.test(src)) return 'AMD Ryzen 7';
  if (/ryzen\s*5/i.test(src)) return 'AMD Ryzen 5';
  if (/ryzen\s*3/i.test(src)) return 'AMD Ryzen 3';
  if (/apple\s*m[1-4]|\bm[1-4]\s*(chip|pro|max)/i.test(src)) return 'Apple Silicon';
  return spec ? String(spec).slice(0, 32) : '';
}

function getGpu(p: CatalogRow): string {
  const spec = p.specs?.Graphics || p.specs?.GPU || '';
  if (spec) return String(spec).slice(0, 48);
  const m = fullText(p).match(/\b(RTX\s*\d{4}(?:\s*Ti|\s*Super)?|GTX\s*\d{4}(?:\s*Ti)?|RX\s*\d{3,4}(?:\s*XT)?|Iris\s*Xe|Radeon|Intel\s*UHD)\b/i);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

function hasDedicatedGpu(p: CatalogRow): boolean {
  return /\b(RTX|GTX|RX\s*\d{3,4}|GeForce|Quadro|Dedicated|Discrete)\b/i.test(`${getGpu(p)} ${fullText(p)}`);
}

function parseAmt(raw: string): number {
  const clean = raw.toLowerCase().replace(/[,₹\s]/g, '');
  const lk = clean.match(/^(\d+(?:\.\d+)?)\s*(l|lakh|lac)$/);
  if (lk) return Math.round(Number(lk[1]) * 100000);
  const km = clean.match(/^(\d+(?:\.\d+)?)\s*k$/);
  if (km) return Math.round(Number(km[1]) * 1000);
  const n = Number(clean);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function explainSpecs(p: CatalogRow) {
  const cpu = getCpu(p);
  const gpu = getGpu(p);
  const ram = Number(p.ram) || 0;
  const ssd = Number(p.ssd) || 0;
  const out: Array<{ part: string; value: string; simple: string }> = [];
  if (cpu) {
    let simple = 'handles everyday apps smoothly';
    if (/i9|ryzen\s*9/i.test(cpu)) simple = 'flagship speed for heavy rendering, 4K editing & demanding games';
    else if (/i7|ryzen\s*7|apple/i.test(cpu)) simple = 'strong multi-core speed for coding, multitasking & editing';
    else if (/i5|ryzen\s*5/i.test(cpu)) simple = 'best all-round speed for coding, college, office & light editing';
    else if (/i3|ryzen\s*3/i.test(cpu)) simple = 'reliable speed for study, Tally, Excel & browsing';
    out.push({ part: 'Processor', value: cpu, simple });
  }
  if (ram > 0) {
    const simple = ram >= 32
      ? 'huge memory for 4K editing, 3D & heavy dev tools'
      : ram >= 16
        ? 'smooth multitasking with VS Code, browser tabs & games'
        : 'good for study, Office apps & everyday work';
    out.push({ part: 'RAM', value: `${ram} GB`, simple });
  }
  if (gpu) {
    out.push({
      part: 'Graphics',
      value: gpu,
      simple: hasDedicatedGpu(p)
        ? 'dedicated graphics card — great for gaming, video editing & 3D'
        : 'integrated graphics — great for study, coding, office & movies',
    });
  }
  if (ssd > 0) {
    const lbl = ssd >= 1000 ? `${Math.round((ssd / 1000) * 10) / 10} TB SSD` : `${ssd} GB SSD`;
    out.push({ part: 'Storage', value: lbl, simple: ssd >= 1000 ? 'fast boot + space for big projects & games' : 'fast boot + plenty of space for apps & files' });
  }
  return out;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('origin');
  const CORS_HEADERS = buildCorsHeaders(origin);

  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return new Response(JSON.stringify({ error: 'Origin not allowed' }), { status: 403, headers: CORS_HEADERS });
  }
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405, headers: CORS_HEADERS });

  const contentLength = Number(req.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return new Response(JSON.stringify({ error: 'Request payload too large.' }), { status: 413, headers: CORS_HEADERS });
  }

  try {
    const rawBody = await req.text();
    if (rawBody.length > MAX_BODY_BYTES) {
      return new Response(JSON.stringify({ error: 'Request payload too large.' }), { status: 413, headers: CORS_HEADERS });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const supabaseAnon = Deno.env.get('SUPABASE_ANON_KEY') || '';
    const supabaseService = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    const supabase = createClient(supabaseUrl, supabaseAnon);

    // Server-side user authentication check
    const authHeader = req.headers.get('authorization') || '';
    const token = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
    let userId = '';
    if (token) {
      const { data: userData, error: userErr } = await supabase.auth.getUser(token);
      if (!userErr && userData?.user?.id) {
        userId = userData.user.id;
      }
    }

    if (REQUIRE_AUTH && !userId) {
      return new Response(
        JSON.stringify({ error: 'Please sign in to chat with Yida Expert.', authRequired: true }),
        { status: 401, headers: CORS_HEADERS },
      );
    }

    // Persistent multi-instance rate limiting via PostgreSQL RPC (with safe fallback)
    const subjectKey = userId ? `user:${userId}` : getSafeGuestKey(req);
    const perMinLimit = userId ? RATE_MAX_REQ : Math.min(RATE_MAX_REQ, 5);
    const perDayLimit = userId ? RATE_MAX_DAY : Math.min(RATE_MAX_DAY, 20);
    let quotaAllowed = true;
    let quotaReason = '';
    if (supabaseService) {
      const adminClient = createClient(supabaseUrl, supabaseService);
      const { data: quota, error: quotaErr } = await adminClient.rpc('check_and_increment_ai_quota', {
        p_subject_key: subjectKey,
        p_max_per_minute: perMinLimit,
        p_max_per_day: perDayLimit,
      });
      if (!quotaErr && quota && typeof quota === 'object') {
        quotaAllowed = Boolean((quota as { allowed?: boolean }).allowed);
        quotaReason = String((quota as { reason?: string }).reason || '');
      } else {
        console.error('AI quota RPC error:', quotaErr?.message || 'unknown');
        const allowFallback = (Deno.env.get('AI_ALLOW_MEMORY_LIMITER_FALLBACK') || '').toLowerCase() === 'true';
        if (!allowFallback) {
          return new Response(
            JSON.stringify({ error: 'Yida Expert quota check is temporarily unavailable. Please try again shortly.' }),
            { status: 503, headers: CORS_HEADERS },
          );
        }
        quotaAllowed = checkFallbackRateLimit(subjectKey);
      }
    } else {
      quotaAllowed = checkFallbackRateLimit(subjectKey);
    }
    if (!quotaAllowed) {
      const msg = quotaReason === 'daily_limit'
        ? 'Daily Yida Expert chat limit reached. Please try again tomorrow or contact Sales on WhatsApp.'
        : 'Too many requests. Please wait a minute and try again.';
      return new Response(JSON.stringify({ error: msg }), { status: 429, headers: CORS_HEADERS });
    }

    let body: Record<string, unknown> = {};
    try {
      const parsedBody = rawBody ? JSON.parse(rawBody) : {};
      body = parsedBody && typeof parsedBody === 'object' ? (parsedBody as Record<string, unknown>) : {};
    } catch {
      return new Response(JSON.stringify({ error: 'Invalid JSON payload.' }), { status: 400, headers: CORS_HEADERS });
    }

    const query = typeof body.query === 'string' ? body.query.trim().slice(0, 400) : '';
    const conversationId = typeof body.conversationId === 'string' && /^[0-9a-f-]{36}$/i.test(body.conversationId.trim())
      ? body.conversationId.trim()
      : '';
    const replyDedupId = typeof body.replyClientId === 'string' ? body.replyClientId.trim().slice(0, 80) : '';
    const prefsIn = body.prefs && typeof body.prefs === 'object' ? (body.prefs as Record<string, unknown>) : {};
    const rawHistory = Array.isArray(body.history) ? body.history.slice(-6) : [];
    let history = rawHistory
      .filter((m: unknown) => m && typeof m === 'object' && typeof (m as { text?: unknown }).text === 'string')
      .map((m: unknown) => ({
        role: (m as { role?: string }).role === 'bot' ? 'assistant' : 'user',
        text: String((m as { text: string }).text).trim().slice(0, 320),
      }))
      .filter((m: { text: string }) => m.text.length > 0);
    const q = query.toLowerCase();

    // Backend-enforced AI <-> Human handover lock:
    // Verify conversation belongs to caller & is strictly AI_ACTIVE before ANY Gemini call.
    // Returns neutral { skipped: true } so customer never sees whether AI or Human is active.
    let expectedModeVersion: number | null = null;
    const adminClientForChat = (conversationId && supabaseService)
      ? createClient(supabaseUrl, supabaseService)
      : null;

    if (conversationId && adminClientForChat) {
      const { data: conv, error: convErr } = await adminClientForChat
        .from('chat_conversations')
        .select('id,customer_id,chat_mode,status,mode_version')
        .eq('id', conversationId)
        .maybeSingle();

      if (convErr || !conv || conv.customer_id !== userId) {
        return new Response(JSON.stringify({ error: 'Conversation not found.' }), { status: 404, headers: CORS_HEADERS });
      }
      if (conv.chat_mode !== 'AI_ACTIVE' || conv.status !== 'open') {
        return new Response(JSON.stringify({
          skipped: true,
          showProducts: false,
          recommendations: [],
        }), { headers: CORS_HEADERS });
      }
      expectedModeVersion = Number(conv.mode_version);

      // Load full recent history from DB (including previous human owner replies for seamless Resume AI)
      const { data: dbMsgs } = await adminClientForChat
        .from('chat_messages')
        .select('sender_type,message')
        .eq('conversation_id', conversationId)
        .order('created_at', { ascending: false })
        .limit(10);
      if (Array.isArray(dbMsgs) && dbMsgs.length > 0) {
        history = dbMsgs.reverse().map((m: { sender_type: string; message: string }) => ({
          role: m.sender_type === 'customer' ? 'user' : 'assistant',
          text: String(m.message || '').trim().slice(0, 320),
        })).filter((m) => m.text.length > 0);
      }
    }

    const persistAiReply = async (msgText: string): Promise<boolean> => {
      if (!conversationId || !adminClientForChat) return true;
      const { data: saveRes, error: saveErr } = await adminClientForChat.rpc('save_ai_chat_reply', {
        p_conversation_id: conversationId,
        p_expected_mode_version: expectedModeVersion,
        p_message: msgText.slice(0, 2000),
        p_client_msg_id: replyDedupId || `ai-${Date.now().toString(36)}`,
      });
      if (saveErr || !saveRes || !(saveRes as { saved?: boolean }).saved) {
        return false;
      }
      return true;
    };

    // Friendly instant reply for pure greetings / thank-you messages
    const isGreeting = /^(hi+|hello+|hey+|namaskar|namaste|good\s*(morning|afternoon|evening)|hii+|yo+|sup)\b[!.\s]*$/i.test(query);
    const isThanks = /^(thanks?|thank\s*you|dhanyawad|thx|ok+|okay|nice|great|cool)\b[!.\s]*$/i.test(query);
    if ((isGreeting || isThanks) && !prefsIn.useCase && !prefsIn.budgetMax && !prefsIn.category && !prefsIn.brand) {
      const greetingText = isThanks
        ? 'You’re welcome! Need help comparing any other laptop, PC, or custom build? Just ask Yida Expert anytime — or tap WhatsApp to talk with Sales!'
        : 'Namaskar! I’m Yida Expert. Tell me what you need (coding, video editing, gaming, college, or office) and your budget — in Marathi, Hinglish, or English!';
      const saved = await persistAiReply(greetingText);
      if (!saved) {
        return new Response(JSON.stringify({ skipped: true, showProducts: false, recommendations: [] }), { headers: CORS_HEADERS });
      }
      return new Response(JSON.stringify({
        engine: 'chat',
        aiConfigured: Boolean((Deno.env.get('GEMINI_API_KEY') || '').trim()),
        exactMatches: true,
        usedAlternatives: false,
        showProducts: false,
        summary: greetingText,
        recommendations: [],
        followUpPrompts: ['Coding laptop under ₹60,000', 'Video editing PC', 'Gaming laptop under ₹80,000'],
      }), { headers: CORS_HEADERS });
    }

    // Build context query for follow-ups ("what about HP?", "budget 75k?")
    const prevUserText = history.filter((m: { role: string }) => m.role === 'user').map((m: { text: string }) => m.text).join(' ');
    const contextQ = (query.split(/\s+/).length <= 5 && prevUserText) ? `${prevUserText} ${query}`.toLowerCase() : q;

    const { data: rows, error } = await supabase
      .from('products')
      .select('id,sku,name,brand,category,mrp,price,stock,active,tags,highlights,specs,description,ram,ssd,images')
      .eq('active', true)
      .gt('stock', 0)
      .limit(200);

    if (error) throw error;
    const available: CatalogRow[] = Array.isArray(rows) ? rows : [];
    if (!available.length) {
      return new Response(JSON.stringify({
        engine: 'catalog',
        exactMatches: false,
        usedAlternatives: false,
        showProducts: false,
        summary: 'Right now no in-stock products are listed. Please contact Sales on 9921949444 or WhatsApp.',
        recommendations: [],
        followUpPrompts: [],
      }), { headers: CORS_HEADERS });
    }

    // Parse prefs (English / Hinglish / Marathi friendly)
    let useCase = String(prefsIn.useCase || '');
    if (!useCase) {
      for (const uc of USE_CASES) {
        if (uc.kws.some((k) => q.includes(k))) { useCase = uc.id; break; }
      }
      if (!useCase && contextQ !== q) {
        for (const uc of USE_CASES) {
          if (uc.kws.some((k) => contextQ.includes(k))) { useCase = uc.id; break; }
        }
      }
    }
    const extractBudget = (txt: string) => {
      let mn = 0, mx = 0;
      const range = txt.match(/(?:between\s*)?₹?\s*([\d,.]+\s*(?:k|lakh|lac|l)?)\s*(?:to|-|–)\s*₹?\s*([\d,.]+\s*(?:k|lakh|lac|l)?)/i);
      if (range) {
        const a = parseAmt(range[1]); const b = parseAmt(range[2]);
        if (a > 0 && b > 0) { mn = Math.min(a, b); mx = Math.max(a, b); }
      } else {
        const under = txt.match(/(?:under|below|max|within|upto|up to|madhe|madhye|budget(?:\s+of|\s+is)?|aata|paryant)\s*₹?\s*([\d,.]+\s*(?:k|lakh|lac|l)?)/i)
          || txt.match(/₹?\s*([\d,.]+\s*(?:k|lakh|lac|l))\b/i);
        if (under) {
          const amt = parseAmt(under[1]);
          if (amt >= 500) mx = amt;
        }
      }
      return { mn, mx };
    };
    let budgetMin = Math.max(0, Number(prefsIn.budgetMin) || 0);
    let budgetMax = Math.max(0, Number(prefsIn.budgetMax) || 0);
    if (!budgetMin && !budgetMax) {
      const bNow = extractBudget(q);
      if (bNow.mx || bNow.mn) { budgetMin = bNow.mn; budgetMax = bNow.mx; }
      else if (contextQ !== q) {
        const bPrev = extractBudget(contextQ);
        budgetMin = bPrev.mn; budgetMax = bPrev.mx;
      }
    }
    let category = String(prefsIn.category || '');
    if (!category) {
      const catSrc = (/\blaptops?\b|\bnotebook\b|\bgaming\s*pc\b|\bcustom\s*pc\b|\brig\b|\bdesktops?\b|\baio\b|\brefurbished\b|\bsecond\s*hand\b/.test(q)) ? q : contextQ;
      if (/\blaptops?\b|\bnotebook\b/.test(catSrc)) category = 'laptops';
      else if (/\bgaming\s*pc\b|\bcustom\s*pc\b|\brig\b/.test(catSrc)) category = 'gaming';
      else if (/\bdesktops?\b|\baio\b|\ball[- ]in[- ]one\b/.test(catSrc)) category = 'desktops';
      else if (/\brefurbished\b|\bsecond\s*hand\b/.test(catSrc)) category = 'refurbished';
    }
    const brandPref = String(prefsIn.brand || '').trim().toLowerCase();
    const ucObj = USE_CASES.find((u) => u.id === useCase) || null;

    const scored = available.map((p) => {
      const txt = fullText(p).toLowerCase();
      const dedGpu = hasDedicatedGpu(p);
      const ram = Number(p.ram) || 0;
      const ssd = Number(p.ssd) || 0;
      let score = 10;
      const reasons: string[] = [];

      if (category && p.category === category) { score += 24; reasons.push(`Matches your ${category} choice`); }
      if (brandPref && p.brand.toLowerCase() === brandPref) { score += 20; reasons.push(`${p.brand} brand match`); }
      if (!brandPref && p.brand && q.includes(p.brand.toLowerCase())) { score += 26; reasons.push(`${p.brand} brand match`); }
      if (budgetMax > 0) {
        if (p.price <= budgetMax && p.price >= budgetMin) { score += 30; reasons.push(`Fits within ₹${budgetMax.toLocaleString('en-IN')}`); }
        else if (p.price <= budgetMax * 1.15) score += 5;
        else score -= 35;
      } else if (budgetMin > 0 && p.price >= budgetMin) { score += 15; }

      if (ucObj) {
        if (ucObj.needsGpu) {
          if (dedGpu || p.category === 'gaming') { score += 30; reasons.push(`Dedicated/gaming GPU for ${ucObj.label}`); }
          else score -= 12;
        } else if (ucObj.id === 'programming' || ucObj.id === 'business') {
          if (ram >= 16) score += 18;
          if (ssd >= 512) score += 10;
          if (/i5|i7|ryzen\s*5|ryzen\s*7|apple/i.test(getCpu(p))) score += 10;
        } else {
          if (['laptops', 'desktops', 'refurbished'].includes(p.category)) score += 12;
        }
        if (ram >= ucObj.idealRam) { score += 14; reasons.push(`${ram} GB RAM handles ${ucObj.label} smoothly`); }
        if (ssd >= ucObj.idealSsd) { score += 10; reasons.push(`Fast ${ssd >= 1000 ? `${ssd / 1000} TB` : `${ssd} GB`} SSD`); }
        if (ucObj.kws.some((k) => txt.includes(k))) score += 8;
      }
      if (query) {
        for (const t of q.split(/[^a-z0-9]+/).filter((x) => x.length >= 3)) {
          if (txt.includes(t)) score += 3;
        }
      }
      if (!reasons.length) {
        const cpu = getCpu(p);
        if (cpu) reasons.push(`Powered by ${cpu}`);
        reasons.push(`In stock (${p.stock} left)`);
      }
      return { p, score, reasons: reasons.slice(0, 3) };
    }).sort((a, b) => b.score - a.score || a.p.price - b.p.price);

    let pool = scored;
    let exactMatches = true;
    let usedAlternatives = false;
    if (category) {
      const f = pool.filter((x) => x.p.category === category);
      if (f.length) pool = f; else { exactMatches = false; usedAlternatives = true; }
    }
    if (brandPref) {
      const f = pool.filter((x) => x.p.brand.toLowerCase() === brandPref);
      if (f.length) pool = f; else { exactMatches = false; usedAlternatives = true; }
    }
    if (budgetMax > 0) {
      const f = pool.filter((x) => x.p.price <= budgetMax && x.p.price >= budgetMin);
      if (f.length) pool = f;
      else {
        exactMatches = false;
        usedAlternatives = true;
        pool = scored.slice().sort((a, b) => Math.abs(a.p.price - budgetMax) - Math.abs(b.p.price - budgetMax));
      }
    }

    const picks = pool.slice(0, 3).map(({ p, score, reasons }) => ({
      id: p.id,
      sku: p.sku || '',
      name: p.name,
      brand: p.brand || '',
      category: p.category || '',
      price: Number(p.price) || 0,
      mrp: Number(p.mrp) || Number(p.price) || 0,
      stock: Number(p.stock) || 0,
      image: Array.isArray(p.images) && p.images[0] ? p.images[0] : 'favicon.svg',
      link: `#p=${encodeURIComponent(p.id)}`,
      score,
      reasons,
      specGuide: explainSpecs(p),
      processor: getCpu(p),
      ram: Number(p.ram) || 0,
      ssd: Number(p.ssd) || 0,
      gpu: getGpu(p),
    }));

    let summary = usedAlternatives
      ? `No exact in-stock match met every filter${budgetMax ? ` under ₹${budgetMax.toLocaleString('en-IN')}` : ''}. Here are the closest in-stock alternatives from Yida Computers:`
      : `Here are the top ${picks.length} in-stock matches${ucObj ? ` for ${ucObj.label}` : ''}${budgetMax ? ` within ₹${budgetMax.toLocaleString('en-IN')}` : ''}. Compare specs below or tap Add to cart!`;
    let engine = 'catalog';
    let aiConfigured = false;
    let geminiStatus = 0;

    const geminiKey = (Deno.env.get('GEMINI_API_KEY') || '').trim();
    if (geminiKey && picks.length > 0) {
      aiConfigured = true;
      const prompt = `You are "Yida Expert", the friendly shopping assistant at Yida Computers.
Use a warm, conversational chat style (2 short sentences max in summary). If the user writes in Marathi or Hinglish, reply naturally in friendly Hinglish/Marathi-English mix so any Indian customer easily understands.
STRICT RULE: Mention ONLY products from IN_STOCK_PRODUCTS below. NEVER invent any product, price, spec, discount, or stock count.
Return strictly JSON matching:
{"summary":"2 friendly concise sentences answering their question and recommending the best pick","bestPickId":"exact id from list","productNotes":[{"id":"exact id","aiSummary":"1 short sentence explaining why it fits or compares vs the others"}]}`;

      const chatCtx = history.length
        ? `\nRECENT_CHAT:\n${history.map((m: { role: string; text: string }) => `${m.role}: ${m.text}`).join('\n')}`
        : '';

      const payload = JSON.stringify({
        contents: [{
          role: 'user',
          parts: [{
            text: `${prompt}${chatCtx}\nUSER_MESSAGE: ${query || ucObj?.label || 'Recommend a computer'}\n\nIN_STOCK_PRODUCTS:\n${JSON.stringify(picks.map((r) => ({
              id: r.id, name: r.name, brand: r.brand, category: r.category,
              priceInr: r.price, mrpInr: r.mrp, stock: r.stock,
              cpu: r.processor, ramGb: r.ram, ssdGb: r.ssd, gpu: r.gpu || 'Integrated',
            })))}`,
          }],
        }],
        generationConfig: {
          temperature: 0.35,
          responseMimeType: 'application/json',
        },
      });

      const models = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-flash-latest', 'gemini-2.5-flash-lite'];
      for (const model of models) {
        try {
          const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': geminiKey,
            },
            body: payload,
            signal: AbortSignal.timeout(12000),
          });
          geminiStatus = gRes.status;
          if (!gRes.ok) {
            console.warn(`Gemini ${model} HTTP ${gRes.status}`);
            if (gRes.status === 404 || gRes.status === 400) continue;
            break;
          }
          const gJson = await gRes.json();
          const rawText = String(gJson?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
          const jsonText = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
          const parsed = JSON.parse(jsonText);
          if (parsed && typeof parsed.summary === 'string' && parsed.summary.trim()) {
            summary = parsed.summary.trim().slice(0, 500);
            engine = 'gemini';
            const validIds = new Set(picks.map((r) => r.id));
            const notesMap = new Map<string, string>();
            if (Array.isArray(parsed.productNotes)) {
              for (const n of parsed.productNotes) {
                if (n && typeof n.id === 'string' && validIds.has(n.id) && typeof n.aiSummary === 'string') {
                  notesMap.set(n.id, n.aiSummary.trim().slice(0, 260));
                }
              }
            }
            const verifiedBestId = typeof parsed.bestPickId === 'string' && validIds.has(parsed.bestPickId)
              ? parsed.bestPickId
              : '';
            for (const rec of picks as Array<typeof picks[0] & { aiSummary?: string; bestPick?: boolean }>) {
              rec.aiSummary = notesMap.get(rec.id) || '';
              rec.bestPick = Boolean(verifiedBestId) && verifiedBestId === rec.id;
            }
            break;
          }
        } catch (e) {
          console.warn(`Gemini ${model} fallback:`, String(e).slice(0, 120));
        }
      }
    }

    // Mark top pick if Gemini didn't
    if (!picks.some((r: { bestPick?: boolean }) => r.bestPick) && picks[0]) {
      (picks[0] as { bestPick?: boolean }).bestPick = true;
    }

    const followUpPrompts: string[] = [];
    if (picks.length >= 2) followUpPrompts.push('Compare top 2 options');
    if (!budgetMax) followUpPrompts.push('Best laptop under ₹50,000');
    if (useCase !== 'video-editing') followUpPrompts.push('PC for video editing');
    if (useCase !== 'gaming') followUpPrompts.push('Gaming laptop under ₹80,000');

    const saved = await persistAiReply(summary);
    if (!saved) {
      return new Response(JSON.stringify({
        skipped: true,
        showProducts: false,
        recommendations: [],
      }), { headers: CORS_HEADERS });
    }

    return new Response(JSON.stringify({
      engine,
      aiConfigured,
      ...(geminiStatus && engine !== 'gemini' ? { geminiStatus } : {}),
      exactMatches,
      usedAlternatives,
      showProducts: true,
      summary,
      recommendations: picks,
      followUpPrompts: followUpPrompts.slice(0, 3),
    }), { headers: CORS_HEADERS });
  } catch (err) {
    console.error('ai-advisor error:', err);
    return new Response(JSON.stringify({ error: 'Yida Expert is temporarily unavailable.' }), { status: 500, headers: CORS_HEADERS });
  }
});
