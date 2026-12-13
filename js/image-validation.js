// Shared image file and URL validation for YIDA Computers.
// Used as an ES module by js/firebase-client.js (and Node tests) and exposed on
// window.YidaImageValidation for js/admin.js and js/app.js.

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_IMAGES_PER_PRODUCT = 10;
export const MAX_IMAGE_URL_LENGTH = 500;

export const ALLOWED_IMAGE_MIME_TYPES = Object.freeze([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export const MIME_TO_EXT = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
});

const LOCAL_IMG_PATH_RE = /^(?:img\/[a-zA-Z0-9._/-]+\.(?:webp|png|jpe?g)|favicon\.svg)$/;
const BLOCKED_REMOTE_EXT_RE = /\.(?:svg|svgz|html?|xhtml|js|mjs|cjs|php|exe|sh|bat|pdf|xml)(?:$|[?#])/i;
const SAFE_FIREBASE_STORAGE_HOSTS = new Set([
  'firebasestorage.googleapis.com',
  'storage.googleapis.com',
]);

function isPrivateOrLocalHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h === '0.0.0.0' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

/**
 * Inspect magic bytes (file signature) to verify actual binary image format.
 * Blocks renamed non-image files (e.g. HTML/JS/SVG renamed to .jpg).
 */
export function detectImageMimeFromBytes(bytes) {
  if (!bytes || bytes.length < 12) return null;
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);

  // JPEG: FF D8 FF
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
    b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: "RIFF" .... "WEBP"
  if (
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * Validate file metadata (MIME type, size <= 2MB, extension check).
 */
export function validateImageFileMeta(file) {
  if (!file || typeof file !== 'object') {
    return { ok: false, error: 'Select an image file (JPEG, PNG, or WebP).' };
  }

  const mime = String(file.type || '').trim().toLowerCase();
  const name = String(file.name || '').trim().toLowerCase();
  const size = Number(file.size);

  if (name && /\.(?:svg|svgz|html?|js|mjs|pdf|exe|php|sh|zip)$/i.test(name)) {
    return { ok: false, error: 'Only JPEG, PNG, and WebP images are allowed.' };
  }
  if (!ALLOWED_IMAGE_MIME_TYPES.includes(mime)) {
    return { ok: false, error: 'Unsupported file type. Upload a JPEG, PNG, or WebP image.' };
  }
  if (!Number.isFinite(size) || size <= 0) {
    return { ok: false, error: 'Image file is empty.' };
  }
  if (size > MAX_IMAGE_BYTES) {
    const mb = (size / (1024 * 1024)).toFixed(2);
    return { ok: false, error: `Image is ${mb} MB. Maximum allowed file size is 2 MB.` };
  }

  return { ok: true, mime, ext: MIME_TO_EXT[mime], size };
}

/**
 * Full async validation of a File/Blob: metadata + binary magic-byte header check.
 */
export async function validateImageFile(file) {
  const meta = validateImageFileMeta(file);
  if (!meta.ok) return meta;

  if (typeof file.slice === 'function') {
    let headBytes;
    try {
      const slice = file.slice(0, 16);
      const buf = typeof slice.arrayBuffer === 'function'
        ? await slice.arrayBuffer()
        : await new Response(slice).arrayBuffer();
      headBytes = new Uint8Array(buf);
    } catch {
      return { ok: false, error: 'Could not read image file.' };
    }

    const detected = detectImageMimeFromBytes(headBytes);
    if (!detected) {
      return { ok: false, error: 'File contents are not a valid JPEG, PNG, or WebP image.' };
    }
    if (detected !== meta.mime) {
      return { ok: false, error: `File content (${detected}) does not match declared type (${meta.mime}).` };
    }
  }

  return meta;
}

/**
 * Validate a product image URL.
 * Rejects base64 data: URLs, javascript:, http://, local volatile /api/image/, SVG URLs,
 * private/loopback hosts, path traversal, and unsafe characters.
 */
export function validateImageUrl(rawUrl, { allowRelative = true } = {}) {
  if (typeof rawUrl !== 'string') {
    return { ok: false, error: 'Image URL must be a string.' };
  }
  const url = rawUrl.trim();
  if (!url) {
    return { ok: false, error: 'Image URL cannot be empty.' };
  }
  if (url.length > MAX_IMAGE_URL_LENGTH) {
    return { ok: false, error: `Image URL must be at most ${MAX_IMAGE_URL_LENGTH} characters.` };
  }
  if (/[\s<>"'`\u0000-\u001f\u007f]/.test(url)) {
    return { ok: false, error: 'Image URL contains invalid characters.' };
  }
  if (url.includes('..')) {
    return { ok: false, error: 'Image URL cannot contain path traversal segments.' };
  }

  const lower = url.toLowerCase();
  if (lower.startsWith('data:')) {
    return { ok: false, error: 'Base64 data URLs are not allowed. Upload the image to Firebase Storage instead.' };
  }
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('file:') ||
    lower.startsWith('//')
  ) {
    return { ok: false, error: 'Unsafe image URL scheme rejected.' };
  }
  if (lower.startsWith('/api/image/') || lower.startsWith('api/image/')) {
    return { ok: false, error: 'Temporary local /api/image/ URLs are not allowed. Upload via Firebase Storage.' };
  }

  // Allow existing static product paths inside img/ (e.g. img/p/p01-1.webp)
  if (allowRelative && LOCAL_IMG_PATH_RE.test(url)) {
    return { ok: true, url };
  }

  if (lower.startsWith('http://')) {
    return { ok: false, error: 'Only secure https:// image URLs are allowed.' };
  }

  if (!lower.startsWith('https://')) {
    return { ok: false, error: 'Enter a valid https:// image URL.' };
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, error: 'Malformed image URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only https:// image URLs are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Image URL cannot contain embedded credentials.' };
  }
  if (isPrivateOrLocalHost(parsed.hostname)) {
    return { ok: false, error: 'Private or local network image URLs are not allowed.' };
  }

  const host = parsed.hostname.toLowerCase();
  const decodedPath = (() => {
    try { return decodeURIComponent(parsed.pathname); } catch { return parsed.pathname; }
  })();

  if (decodedPath.includes('..')) {
    return { ok: false, error: 'Image URL path contains invalid traversal.' };
  }
  if (BLOCKED_REMOTE_EXT_RE.test(decodedPath)) {
    return { ok: false, error: 'Active or non-image file URLs (.svg, .html, .js, etc.) are rejected.' };
  }

  // Firebase Storage URLs are always valid once host/extension checks pass
  if (SAFE_FIREBASE_STORAGE_HOSTS.has(host)) {
    return { ok: true, url: parsed.toString() };
  }

  // For other external HTTPS URLs, require an image extension or explicit image CDN query
  const hasImageExt = /\.(?:jpe?g|png|webp|avif)$/i.test(decodedPath);
  if (!hasImageExt) {
    return { ok: false, error: 'External image link must end in .jpg, .jpeg, .png, .webp, or .avif (or be a Firebase Storage URL).' };
  }

  return { ok: true, url: parsed.toString() };
}

/**
 * Filter, validate, deduplicate, and cap a product's image list at 10 safe URLs.
 */
export function sanitizeImageList(list, { allowRelative = true } = {}) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const res = validateImageUrl(String(raw ?? ''), { allowRelative });
    if (res.ok && !seen.has(res.url)) {
      seen.add(res.url);
      out.push(res.url);
      if (out.length >= MAX_IMAGES_PER_PRODUCT) break;
    }
  }
  return out;
}

/**
 * Safe rendering helper for storefront/admin <img> src attributes.
 */
export function safeRenderImageUrl(rawUrl, fallback = 'favicon.svg') {
  const res = validateImageUrl(String(rawUrl ?? ''), { allowRelative: true });
  return res.ok ? res.url : fallback;
}

/**
 * General external/navigation URL validator (Instagram, WhatsApp, Maps, tel:, mailto:, relative links).
 * Rejects javascript:, vbscript:, data:, blob:, file:, protocol-relative //, control chars, and XSS quotes.
 */
export function safeUrl(
  rawUrl,
  { allowedProtocols = ['https:', 'http:', 'tel:', 'mailto:'], allowRelative = true, fallback = '' } = {},
) {
  if (typeof rawUrl !== 'string') return fallback;
  const url = rawUrl.trim();
  if (!url || url.length > 2048) return fallback;
  if (/[\u0000-\u001f\u007f<>"'`]/.test(url)) return fallback;

  const lower = url.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('file:') ||
    lower.startsWith('//')
  ) {
    return fallback;
  }

  // Allow safe relative anchors/paths if enabled
  if (allowRelative && (url.startsWith('#') || (url.startsWith('/') && !url.startsWith('//')) || /^\.\/[a-zA-Z0-9._/?#&=%-]+$/.test(url))) {
    if (url.includes('..')) return fallback;
    return url;
  }

  if (lower.startsWith('tel:')) {
    if (!allowedProtocols.includes('tel:')) return fallback;
    const digits = url.slice(4).replace(/[^0-9+\-() ]/g, '');
    return digits ? `tel:${digits.replace(/[^0-9+]/g, '')}` : fallback;
  }

  if (lower.startsWith('mailto:')) {
    if (!allowedProtocols.includes('mailto:')) return fallback;
    const addr = url.slice(7).trim();
    return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(addr) ? `mailto:${addr}` : fallback;
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return fallback;
  }

  if (!allowedProtocols.includes(parsed.protocol)) return fallback;
  if (parsed.username || parsed.password) return fallback;
  return parsed.toString();
}

if (typeof window !== 'undefined') {
  window.YidaImageValidation = Object.freeze({
    MAX_IMAGE_BYTES,
    MAX_IMAGES_PER_PRODUCT,
    MAX_IMAGE_URL_LENGTH,
    ALLOWED_IMAGE_MIME_TYPES,
    MIME_TO_EXT,
    detectImageMimeFromBytes,
    validateImageFileMeta,
    validateImageFile,
    validateImageUrl,
    sanitizeImageList,
    safeRenderImageUrl,
    safeUrl,
  });
}
