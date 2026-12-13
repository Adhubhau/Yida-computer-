// Pure ES module bulk catalog import engine for YIDA Computers.
// Supports CSV, Excel (.xlsx/.xls), and ZIP (spreadsheet + product images) with
// flexible column mapping, SKU/ID matching, in-file duplicate detection, non-destructive
// blank-field preservation, image matching, and safe chunked Firestore write planning.
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_PRODUCT,
  MIME_TO_EXT,
  detectImageMimeFromBytes,
  validateImageUrl,
  sanitizeImageList,
} from './image-validation.js';

export const BULK_CHUNK_SIZE = 200; // Strictly below Firestore's 500-op batch limit
export const MAX_IMPORT_ROWS = 5000;
export const MAX_CSV_BYTES = 10 * 1024 * 1024; // 10 MB CSV limit
export const MAX_EXCEL_BYTES = 15 * 1024 * 1024; // 15 MB Excel limit
export const MAX_ZIP_BYTES = 50 * 1024 * 1024; // 50 MB compressed ZIP limit
export const MAX_ZIP_FILES = 500;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB zip-bomb guard

export const CATALOG_FIELDS = Object.freeze([
  { key: '', label: '— Ignore column —' },
  { key: 'sku', label: 'SKU' },
  { key: 'id', label: 'Product ID' },
  { key: 'name', label: 'Product Name *' },
  { key: 'brand', label: 'Brand' },
  { key: 'category', label: 'Category *' },
  { key: 'price', label: 'Selling Price (₹) *' },
  { key: 'mrp', label: 'MRP (₹)' },
  { key: 'stock', label: 'Stock (units)' },
  { key: 'desc', label: 'Description' },
  { key: 'ram', label: 'RAM (GB)' },
  { key: 'ssd', label: 'SSD / Storage (GB)' },
  { key: 'tags', label: 'Tags (comma-separated)' },
  { key: 'highlights', label: 'Highlights (comma-separated)' },
  { key: 'images', label: 'Images (URLs or ZIP filenames)' },
]);

const ALLOWED_MAPPED_FIELDS = new Set(CATALOG_FIELDS.map((f) => f.key).filter(Boolean));

const HEADER_ALIASES = Object.freeze({
  sku: ['sku', 'item code', 'item_code', 'product code', 'product_code', 'model code', 'part no', 'part_no', 'barcode'],
  id: ['id', 'product id', 'product_id', 'pid', 'slug'],
  name: ['name', 'product name', 'product_name', 'title', 'item name', 'item_name', 'product'],
  brand: ['brand', 'brand name', 'manufacturer', 'make', 'company'],
  category: ['category', 'category id', 'category_id', 'cat', 'type', 'department'],
  price: ['price', 'selling price', 'selling_price', 'sale price', 'sale_price', 'offer price', 'rate', 'sp'],
  mrp: ['mrp', 'list price', 'list_price', 'retail price', 'original price', 'regular price'],
  stock: ['stock', 'qty', 'quantity', 'inventory', 'units', 'available', 'count'],
  desc: ['desc', 'description', 'details', 'summary', 'about', 'short description'],
  ram: ['ram', 'ram gb', 'ram_gb', 'memory', 'memory gb'],
  ssd: ['ssd', 'ssd gb', 'ssd_gb', 'storage', 'storage gb', 'hdd'],
  tags: ['tags', 'tag', 'badges', 'labels'],
  highlights: ['highlights', 'features', 'key features', 'key_features', 'bullets'],
  images: ['images', 'image', 'photo', 'photos', 'image url', 'image_url', 'image urls', 'image file', 'image_file', 'picture', 'pictures'],
});

export const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'tostring',
  'valueof',
  'hasownproperty',
  '__definegetter__',
  '__definesetter__',
  '__lookupgetter__',
  '__lookupsetter__',
]);

const ALLOWED_UPLOAD_MIMES = Object.freeze({
  csv: new Set(['', 'text/csv', 'text/plain', 'application/csv', 'application/vnd.ms-excel']),
  xlsx: new Set(['', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/zip', 'application/octet-stream']),
  xls: new Set(['', 'application/vnd.ms-excel', 'application/msexcel', 'application/x-msexcel', 'application/octet-stream']),
  zip: new Set(['', 'application/zip', 'application/x-zip-compressed', 'multipart/x-zip', 'application/octet-stream']),
});

export function isUnsafeObjectKey(key) {
  const s = String(key == null ? '' : key).trim();
  if (!s) return true;
  return FORBIDDEN_KEYS.has(s) || FORBIDDEN_KEYS.has(s.toLowerCase());
}

export function sanitizePlainRecord(obj, maxKeys = 40) {
  const out = {};
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  let count = 0;
  for (const k of Object.keys(obj)) {
    if (count >= maxKeys) break;
    if (isUnsafeObjectKey(k)) continue;
    out[k] = obj[k];
    count++;
  }
  return out;
}

export function normalizeSku(raw) {
  return String(raw == null ? '' : raw).trim().replace(/[^a-zA-Z0-9._/-]/g, '').slice(0, 64);
}

export function skuKey(raw) {
  return normalizeSku(raw).toLowerCase();
}

export function normalizeProductId(raw) {
  return String(raw == null ? '' : raw).trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}

export function generateStableProductId({ id, sku, name, rowIndex }) {
  const cleanId = normalizeProductId(id);
  if (cleanId) return cleanId;
  const fromSku = normalizeSku(sku).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  if (fromSku) return `sku-${fromSku}`;
  const slug = String(name || 'item')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28) || 'item';
  return `p-${slug}-${Date.now().toString(36)}-${rowIndex}`;
}

function isPlainNegativeNumber(str) {
  return /^-[₹$\s]*\d[\d,]*(?:\.\d+)?$/.test(str);
}

export function cleanCellValue(val) {
  if (val === null || val === undefined) return '';
  let s = String(val).replace(/[\uFEFF\u200B-\u200D\x00]/g, '').trim();
  if (!s) return '';
  // Guard against Excel/CSV formula injection (=, +, @, tab, CR, pipe, and non-numeric leading -).
  // Preserve plain negative numbers like "-100" or "-₹500" so numeric validators reject them cleanly.
  let guard = 0;
  while (s && guard < 12) {
    guard++;
    if (/^[=+@\t\r\n|]/.test(s)) {
      s = s.replace(/^[=+@\t\r\n|]+/, '').trim();
      continue;
    }
    if (s.startsWith('-') && !isPlainNegativeNumber(s)) {
      s = s.replace(/^-+/, '').trim();
      continue;
    }
    break;
  }
  return s;
}

function isZipMagic(bytes) {
  return bytes.byteLength >= 4 &&
    bytes[0] === 0x50 && bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06));
}

function isOle2Magic(bytes) {
  return bytes.byteLength >= 8 &&
    bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 && bytes[5] === 0xb1 && bytes[6] === 0x1a && bytes[7] === 0xe1;
}

function isBiffLegacyMagic(bytes) {
  return bytes.byteLength >= 4 && bytes[0] === 0x09 && (bytes[1] === 0x00 || bytes[1] === 0x02 || bytes[1] === 0x04 || bytes[1] === 0x08);
}

function isXmlSpreadsheetMagic(bytes) {
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 64)).trimStart();
  return head.startsWith('<?xml') || head.startsWith('<Workbook');
}

function hasBinaryExecutableSignature(bytes) {
  if (bytes.byteLength < 4) return false;
  // ELF, PE/MZ, Mach-O, PDF, ZIP
  if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) return true;
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) return true;
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return true;
  if (isZipMagic(bytes)) return true;
  // NUL bytes in first 2 KB indicate binary payload masquerading as CSV
  const checkLen = Math.min(bytes.byteLength, 2048);
  for (let i = 0; i < checkLen; i++) {
    if (bytes[i] === 0x00) return true;
  }
  return false;
}

/**
 * Validate bulk catalog upload file metadata and (optionally) file header magic bytes.
 */
export function validateBulkUploadFile(fileMeta, bytes = null) {
  const name = String(fileMeta?.name || '').trim();
  const lower = name.toLowerCase();
  let format = '';
  if (lower.endsWith('.csv')) format = 'csv';
  else if (lower.endsWith('.xlsx')) format = 'xlsx';
  else if (lower.endsWith('.xls')) format = 'xls';
  else if (lower.endsWith('.zip')) format = 'zip';
  else {
    return { ok: false, error: 'Unsupported file type. Upload a .csv, .xlsx, .xls, or .zip file.' };
  }

  const size = bytes ? bytes.byteLength : Number(fileMeta?.size ?? 0);
  if (!Number.isFinite(size) || size <= 0) {
    return { ok: false, error: 'Uploaded file is empty.' };
  }

  const maxBytes = format === 'csv' ? MAX_CSV_BYTES : (format === 'zip' ? MAX_ZIP_BYTES : MAX_EXCEL_BYTES);
  if (size > maxBytes) {
    return { ok: false, error: `File exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB maximum size for .${format} imports.` };
  }

  const mime = String(fileMeta?.type || '').toLowerCase().split(';')[0].trim();
  if (mime && !ALLOWED_UPLOAD_MIMES[format].has(mime)) {
    return { ok: false, error: `Unexpected MIME type "${mime}" for .${format} upload.` };
  }

  if (bytes) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (format === 'zip' && !isZipMagic(view)) {
      return { ok: false, error: 'Invalid ZIP archive signature (file may be corrupt or spoofed).' };
    }
    if (format === 'xlsx' && !isZipMagic(view)) {
      return { ok: false, error: 'Invalid .xlsx file signature (OpenXML workbook expected).' };
    }
    if (format === 'xls' && !(isOle2Magic(view) || isBiffLegacyMagic(view) || isXmlSpreadsheetMagic(view))) {
      return { ok: false, error: 'Invalid .xls file signature (Excel workbook expected).' };
    }
    if (format === 'csv' && hasBinaryExecutableSignature(view)) {
      return { ok: false, error: 'Binary or non-text file rejected for CSV import.' };
    }
  }

  return { ok: true, format };
}

function parseOptionalNumberCell(raw) {
  const s = cleanCellValue(raw);
  if (!s) return { present: false, value: null, valid: true };
  // Strip Indian currency symbols and commas (e.g. "₹45,990")
  const normalized = s.replace(/[₹$,\s]/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) {
    return { present: true, value: NaN, valid: false };
  }
  return { present: true, value: Number(normalized), valid: true };
}

/**
 * RFC 4180 compliant CSV parser (handles quoted commas, escaped quotes, embedded newlines, BOM).
 */
export function parseCsvText(rawText) {
  const text = String(rawText == null ? '' : rawText).replace(/^\uFEFF/, '');
  if (text.length > MAX_CSV_BYTES) {
    throw new Error(`CSV content exceeds maximum allowed size of ${Math.round(MAX_CSV_BYTES / (1024 * 1024))} MB.`);
  }
  const matrix = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      matrix.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      matrix.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    matrix.push(row);
  }

  const nonEmpty = matrix.filter((r) => r.some((c) => String(c || '').trim() !== ''));
  if (!nonEmpty.length) {
    return { headers: [], rows: [], truncated: false };
  }

  const headers = nonEmpty[0].map((h, idx) => {
    const cleaned = cleanCellValue(h);
    return cleaned && !isUnsafeObjectKey(cleaned) ? cleaned : `Column ${idx + 1}`;
  });

  const rows = nonEmpty.slice(1, MAX_IMPORT_ROWS + 1).map((r, idx) => {
    const obj = Object.create(null);
    headers.forEach((h, colIdx) => {
      obj[h] = cleanCellValue(r[colIdx]);
    });
    return { rowNumber: idx + 2, cells: obj };
  });

  return { headers, rows, truncated: nonEmpty.length - 1 > MAX_IMPORT_ROWS };
}

/**
 * Safe Excel (.xlsx / .xls) workbook parser using official SheetJS (`XLSX`).
 */
export function parseExcelBuffer(data, XLSX, { sheetName } = {}) {
  if (!XLSX || typeof XLSX.read !== 'function') {
    throw new Error('Excel parser (XLSX) is not loaded.');
  }
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength === 0) {
    throw new Error('Excel file is empty.');
  }
  if (bytes.byteLength > MAX_EXCEL_BYTES) {
    throw new Error(`Excel file exceeds maximum allowed size of ${Math.round(MAX_EXCEL_BYTES / (1024 * 1024))} MB.`);
  }
  if (!(isZipMagic(bytes) || isOle2Magic(bytes) || isBiffLegacyMagic(bytes) || isXmlSpreadsheetMagic(bytes))) {
    throw new Error('Invalid Excel workbook signature. Upload a genuine .xlsx or .xls file.');
  }

  const workbook = XLSX.read(bytes, {
    type: 'array',
    cellFormula: false,
    cellHTML: false,
    cellStyles: false,
    cellDates: false,
    dense: false,
    sheetRows: MAX_IMPORT_ROWS + 2,
  });

  const rawSheetNames = Array.isArray(workbook.SheetNames) ? workbook.SheetNames : [];
  const sheetNames = rawSheetNames.filter((s) => typeof s === 'string' && !isUnsafeObjectKey(s));
  if (!sheetNames.length) {
    throw new Error('Excel workbook contains no valid sheets.');
  }
  const activeSheet = sheetName && sheetNames.includes(sheetName) ? sheetName : sheetNames[0];
  const sheetsMap = workbook.Sheets || {};
  const sheet = Object.prototype.hasOwnProperty.call(sheetsMap, activeSheet) ? sheetsMap[activeSheet] : null;
  if (!sheet) {
    throw new Error(`Sheet "${activeSheet}" could not be read from workbook.`);
  }
  const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: false });

  const nonEmpty = matrix.filter((r) => Array.isArray(r) && r.some((c) => String(c ?? '').trim() !== ''));
  if (!nonEmpty.length) {
    return { sheetNames, activeSheet, headers: [], rows: [], truncated: false };
  }

  const headers = nonEmpty[0].map((h, idx) => {
    const cleaned = cleanCellValue(h);
    return cleaned && !isUnsafeObjectKey(cleaned) ? cleaned : `Column ${idx + 1}`;
  });

  const rows = nonEmpty.slice(1, MAX_IMPORT_ROWS + 1).map((r, idx) => {
    const obj = Object.create(null);
    headers.forEach((h, colIdx) => {
      obj[h] = cleanCellValue(r[colIdx]);
    });
    return { rowNumber: idx + 2, cells: obj };
  });

  return {
    sheetNames,
    activeSheet,
    headers,
    rows,
    truncated: nonEmpty.length - 1 > MAX_IMPORT_ROWS,
  };
}

function isSafeZipEntryPath(rawName) {
  if (typeof rawName !== 'string' || !rawName || rawName.length > 512) return false;
  if (/[\x00-\x1f\x7f]/.test(rawName)) return false;
  if (rawName.startsWith('/') || rawName.startsWith('\\') || /^[a-zA-Z]:/.test(rawName)) return false;
  if (rawName.includes('\\')) return false;
  const segments = rawName.split('/').filter((seg, idx, arr) => !(seg === '' && idx === arr.length - 1));
  if (!segments.length) return false;
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.includes('..') || isUnsafeObjectKey(seg)) {
      return false;
    }
  }
  return true;
}

/**
 * Safely extract a ZIP archive containing a catalog sheet (.csv/.xlsx/.xls) and product images.
 * Enforces zip-slip prevention, pre-decompression filtering, file-count & uncompressed-size caps,
 * and magic-byte image checks.
 */
export function extractZipCatalog(zipBytes, { unzipSync, XLSX }) {
  if (typeof unzipSync !== 'function') {
    throw new Error('ZIP extractor is not loaded.');
  }
  const input = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes);
  if (input.byteLength === 0) {
    throw new Error('ZIP archive is empty.');
  }
  if (input.byteLength > MAX_ZIP_BYTES) {
    throw new Error(`ZIP archive exceeds maximum compressed size of ${Math.round(MAX_ZIP_BYTES / (1024 * 1024))} MB.`);
  }
  if (!isZipMagic(input)) {
    throw new Error('Invalid ZIP archive signature (file may be corrupt or spoofed).');
  }

  const rejectedFiles = [];
  const preRejected = new Set();
  let seenEntryCount = 0;
  let declaredBytes = 0;
  let fatalZipError = null;

  const entries = unzipSync(input, {
    filter(file) {
      const rawName = String(file?.name || '');
      seenEntryCount++;
      if (seenEntryCount > MAX_ZIP_FILES) {
        fatalZipError = new Error(`ZIP archive contains too many files. Maximum allowed is ${MAX_ZIP_FILES}.`);
        return false;
      }
      if (rawName.endsWith('/')) return false;
      if (!isSafeZipEntryPath(rawName)) {
        preRejected.add(rawName);
        rejectedFiles.push({ name: rawName, reason: 'Unsafe ZIP path blocked' });
        return false;
      }
      const baseName = rawName.split('/').pop() || '';
      if (!baseName || baseName.startsWith('.') || rawName.includes('__MACOSX/')) return false;

      const lower = baseName.toLowerCase();
      const isSheet = /\.(csv|xlsx|xls)$/.test(lower);
      const isImg = /\.(jpg|jpeg|png|webp)$/.test(lower);
      if (!isSheet && !isImg) {
        preRejected.add(rawName);
        rejectedFiles.push({ name: baseName, reason: 'Unsupported file type ignored' });
        return false;
      }

      const origSize = Number(file?.originalSize || 0);
      if (origSize > 0) {
        if (isImg && origSize > MAX_IMAGE_BYTES) {
          preRejected.add(rawName);
          rejectedFiles.push({ name: baseName, reason: 'Image exceeds 2 MB limit or is empty' });
          return false;
        }
        if (isSheet && origSize > MAX_EXCEL_BYTES) {
          fatalZipError = new Error(`Catalog sheet "${baseName}" exceeds maximum size of ${Math.round(MAX_EXCEL_BYTES / (1024 * 1024))} MB.`);
          return false;
        }
        declaredBytes += origSize;
        if (declaredBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
          fatalZipError = new Error('ZIP archive exceeds maximum uncompressed size of 50 MB.');
          return false;
        }
      }
      return true;
    },
  });

  if (fatalZipError) {
    throw fatalZipError;
  }

  const names = Object.keys(entries);
  if (names.length > MAX_ZIP_FILES) {
    throw new Error(`ZIP archive contains too many files (${names.length}). Maximum allowed is ${MAX_ZIP_FILES}.`);
  }

  let totalBytes = 0;
  let sheetEntry = null;
  const zipImages = new Map(); // normalized key -> { name, baseName, stem, mime, ext, bytes }

  for (const rawName of names) {
    if (preRejected.has(rawName) || rawName.endsWith('/')) continue;
    if (!isSafeZipEntryPath(rawName)) {
      rejectedFiles.push({ name: rawName, reason: 'Unsafe ZIP path blocked' });
      continue;
    }
    const baseName = rawName.split('/').pop() || '';
    if (!baseName || baseName.startsWith('.') || rawName.includes('__MACOSX/')) continue;

    const bytes = entries[rawName];
    totalBytes += bytes.byteLength;
    if (totalBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error('ZIP archive exceeds maximum uncompressed size of 50 MB.');
    }

    const lower = baseName.toLowerCase();
    if (/\.(csv|xlsx|xls)$/.test(lower)) {
      if (!sheetEntry) {
        const format = lower.endsWith('.csv') ? 'csv' : (lower.endsWith('.xlsx') ? 'xlsx' : 'xls');
        const sheetCheck = validateBulkUploadFile({ name: baseName, size: bytes.byteLength }, bytes);
        if (!sheetCheck.ok) {
          rejectedFiles.push({ name: baseName, reason: sheetCheck.error });
          continue;
        }
        sheetEntry = {
          name: baseName,
          format,
          bytes,
        };
      }
      continue;
    }

    if (/\.(jpg|jpeg|png|webp)$/.test(lower)) {
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
        rejectedFiles.push({ name: baseName, reason: 'Image exceeds 2 MB limit or is empty' });
        continue;
      }
      const detectedMime = detectImageMimeFromBytes(bytes);
      if (!detectedMime) {
        rejectedFiles.push({ name: baseName, reason: 'Invalid image file signature (corrupt or non-image)' });
        continue;
      }
      const stem = lower.replace(/\.[^.]+$/, '');
      const record = {
        name: baseName,
        lowerName: lower,
        stem,
        mime: detectedMime,
        ext: MIME_TO_EXT[detectedMime],
        bytes,
      };
      zipImages.set(lower, record);
      continue;
    }

    rejectedFiles.push({ name: baseName, reason: 'Unsupported file type ignored' });
  }

  if (!sheetEntry) {
    throw new Error('No valid CSV or Excel (.xlsx/.xls) product sheet found inside the ZIP archive.');
  }

  let parsed;
  if (sheetEntry.format === 'csv') {
    const text = new TextDecoder('utf-8').decode(sheetEntry.bytes);
    parsed = { ...parseCsvText(text), sheetNames: [], activeSheet: null };
  } else {
    parsed = parseExcelBuffer(sheetEntry.bytes, XLSX);
  }

  return {
    sheetName: sheetEntry.name,
    sheetFormat: sheetEntry.format,
    sheetBytes: sheetEntry.bytes,
    ...parsed,
    zipImages,
    rejectedFiles,
  };
}

/**
 * Automatically map spreadsheet headers to YIDA Computers catalog fields.
 */
export function autoMapColumns(headers) {
  const mapping = Object.create(null);
  const usedTargets = new Set();

  for (const header of headers) {
    if (isUnsafeObjectKey(header)) continue;
    const norm = String(header || '').trim().toLowerCase().replace(/\s+/g, ' ');
    let matched = '';
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (usedTargets.has(field)) continue;
      if (aliases.includes(norm)) {
        matched = field;
        usedTargets.add(field);
        break;
      }
    }
    mapping[header] = matched;
  }
  return mapping;
}

function findMatchingZipImages(zipImages, { explicitNames = [], sku = '', id = '' }) {
  if (!zipImages || zipImages.size === 0) return { matched: [], missingRefs: [] };

  const matched = [];
  const seen = new Set();
  const missingRefs = [];

  const pushUnique = (imgRec) => {
    if (imgRec && !seen.has(imgRec.lowerName)) {
      seen.add(imgRec.lowerName);
      matched.push(imgRec);
    }
  };

  // 1. Explicit filename references from the Images column
  for (const ref of explicitNames) {
    const cleanRef = String(ref || '').trim().split('/').pop().toLowerCase();
    if (!cleanRef) continue;
    if (zipImages.has(cleanRef)) {
      pushUnique(zipImages.get(cleanRef));
    } else {
      // Try stem match (e.g. "hp-15" matching "hp-15.webp")
      let found = null;
      for (const rec of zipImages.values()) {
        if (rec.stem === cleanRef) { found = rec; break; }
      }
      if (found) pushUnique(found);
      else missingRefs.push(ref);
    }
  }

  // 2. Automatic SKU or Product ID prefix matching (e.g. SKU123.jpg, SKU123-1.webp, SKU123_2.png)
  if (matched.length === 0) {
    const keys = [skuKey(sku), normalizeProductId(id).toLowerCase()].filter(Boolean);
    if (keys.length) {
      const candidates = [];
      for (const rec of zipImages.values()) {
        for (const k of keys) {
          if (
            rec.stem === k ||
            rec.stem.startsWith(`${k}-`) ||
            rec.stem.startsWith(`${k}_`)
          ) {
            candidates.push(rec);
            break;
          }
        }
      }
      candidates.sort((a, b) => a.lowerName.localeCompare(b.lowerName));
      candidates.forEach(pushUnique);
    }
  }

  return { matched: matched.slice(0, MAX_IMAGES_PER_PRODUCT), missingRefs };
}

/**
 * Non-destructive merge of an incoming bulk update into an existing Firestore product.
 * NEVER overwrites existing values when incoming cells are blank/empty.
 * NEVER mutates `id` or `createdAt`.
 */
export function mergeProductNonDestructive(existing, incoming) {
  const mergedImages = sanitizeImageList(
    incoming.images && incoming.images.length
      ? [...(incoming.images || []), ...(existing.images || [])]
      : (existing.images || []),
    { allowRelative: true },
  );

  return {
    id: existing.id,
    sku: incoming.sku ? incoming.sku : (existing.sku || ''),
    name: incoming.name ? incoming.name : existing.name,
    brand: incoming.brand ? incoming.brand : (existing.brand || ''),
    category: incoming.category ? incoming.category : existing.category,
    mrp: incoming.mrp !== null && incoming.mrp !== undefined ? incoming.mrp : existing.mrp,
    price: incoming.price !== null && incoming.price !== undefined ? incoming.price : existing.price,
    stock: incoming.stock !== null && incoming.stock !== undefined ? incoming.stock : existing.stock,
    desc: incoming.desc ? incoming.desc : (existing.desc || ''),
    ram: incoming.ram !== null && incoming.ram !== undefined ? incoming.ram : (existing.ram ?? null),
    ssd: incoming.ssd !== null && incoming.ssd !== undefined ? incoming.ssd : (existing.ssd ?? null),
    tags: incoming.tags && incoming.tags.length ? incoming.tags : (existing.tags || []),
    highlights: incoming.highlights && incoming.highlights.length ? incoming.highlights : (existing.highlights || []),
    specs: sanitizePlainRecord(existing.specs),
    images: mergedImages,
    rev: (Number(existing.rev) || 0) + 1,
    createdAt: existing.createdAt,
  };
}

/**
 * Build interactive preview rows classifying every row as:
 *   new | update | duplicate | invalid
 * plus missingImage flags, validation errors, warnings, and matched ZIP images.
 */
export function buildImportPreview({
  rawRows = [],
  mapping = {},
  existingProducts = [],
  existingCategories = [],
  zipImages = new Map(),
  overrides = {},
}) {
  const bySku = new Map();
  const byId = new Map();
  for (const p of existingProducts) {
    if (p.id) byId.set(String(p.id), p);
    const sk = skuKey(p.sku);
    if (sk) bySku.set(sk, p);
  }

  const catById = new Map();
  const catByName = new Map();
  for (const c of existingCategories) {
    catById.set(String(c.id).toLowerCase(), c.id);
    catByName.set(String(c.name || '').trim().toLowerCase(), c.id);
  }

  const seenSkus = new Set();
  const seenIds = new Set();
  const rows = [];

  for (let i = 0; i < rawRows.length; i++) {
    const raw = rawRows[i];
    const rowNumber = raw.rowNumber ?? (i + 2);
    const cells = raw.cells || raw;
    const ov = overrides && Object.prototype.hasOwnProperty.call(overrides, rowNumber)
      ? overrides[rowNumber]
      : null;

    // Extract mapped fields into a null-prototype record to eliminate prototype-key collisions
    const mapped = Object.assign(Object.create(null), {
      id: '',
      sku: '',
      name: '',
      brand: '',
      category: '',
      price: '',
      mrp: '',
      stock: '',
      desc: '',
      ram: '',
      ssd: '',
      tags: '',
      highlights: '',
      images: '',
    });

    if (mapping && typeof mapping === 'object') {
      for (const [header, target] of Object.entries(mapping)) {
        if (isUnsafeObjectKey(header) || !ALLOWED_MAPPED_FIELDS.has(target)) continue;
        const val = cleanCellValue(cells[header]);
        if (val && !mapped[target]) mapped[target] = val;
      }
    }

    // Apply inline row edits if the admin edited this row in preview
    if (ov && typeof ov === 'object') {
      for (const k of ALLOWED_MAPPED_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(ov, k) && ov[k] !== undefined) {
          mapped[k] = cleanCellValue(ov[k]);
        }
      }
    }

    const errors = [];
    const warnings = [];

    const normSku = normalizeSku(mapped.sku);
    const normId = normalizeProductId(mapped.id);

    // Detect existing product by SKU first, then stable product ID
    const matchedProduct = (normSku && bySku.get(skuKey(normSku))) || (normId && byId.get(normId)) || null;
    const isUpdate = Boolean(matchedProduct);

    // Detect duplicate rows within the uploaded file
    let isDuplicate = false;
    const fileSkuKey = skuKey(normSku);
    const fileIdKey = normId || (matchedProduct ? matchedProduct.id : '');
    if (fileSkuKey && seenSkus.has(fileSkuKey)) isDuplicate = true;
    if (fileIdKey && seenIds.has(fileIdKey)) isDuplicate = true;
    if (fileSkuKey) seenSkus.add(fileSkuKey);
    if (fileIdKey) seenIds.add(fileIdKey);

    // Resolve category
    let resolvedCategory = '';
    if (mapped.category) {
      const lc = mapped.category.toLowerCase();
      resolvedCategory = catById.get(lc) || catByName.get(lc) || '';
      if (!resolvedCategory) {
        errors.push(`Unknown category "${mapped.category}". Map or create it first.`);
      }
    } else if (!isUpdate) {
      errors.push('Category is required for new products.');
    }

    // Validate name
    if (!mapped.name && !isUpdate) {
      errors.push('Product name is required for new products.');
    } else if (mapped.name.length > 160) {
      errors.push('Product name exceeds 160 characters.');
    }

    // Numeric fields
    const priceNum = parseOptionalNumberCell(mapped.price);
    const mrpNum = parseOptionalNumberCell(mapped.mrp);
    const stockNum = parseOptionalNumberCell(mapped.stock);
    const ramNum = parseOptionalNumberCell(mapped.ram);
    const ssdNum = parseOptionalNumberCell(mapped.ssd);

    if (!priceNum.valid || (priceNum.present && (priceNum.value < 0 || priceNum.value > 10_000_000))) {
      errors.push('Selling price must be a valid number between 0 and 10,000,000.');
    } else if (!priceNum.present && !isUpdate) {
      errors.push('Selling price is required for new products.');
    }

    if (!mrpNum.valid || (mrpNum.present && (mrpNum.value < 0 || mrpNum.value > 10_000_000))) {
      errors.push('MRP must be a valid number between 0 and 10,000,000.');
    }
    if (!stockNum.valid || (stockNum.present && (stockNum.value < 0 || stockNum.value > 100_000))) {
      errors.push('Stock must be a valid number between 0 and 100,000.');
    }
    if (!ramNum.valid || (ramNum.present && (ramNum.value < 0 || ramNum.value > 4096))) {
      errors.push('RAM must be between 0 and 4096 GB.');
    }
    if (!ssdNum.valid || (ssdNum.present && (ssdNum.value < 0 || ssdNum.value > 65536))) {
      errors.push('SSD must be between 0 and 65536 GB.');
    }

    const finalPrice = priceNum.present && priceNum.valid ? Math.round(priceNum.value) : null;
    const finalMrp = mrpNum.present && mrpNum.valid
      ? Math.round(mrpNum.value)
      : (!isUpdate && finalPrice !== null ? finalPrice : null);
    const finalStock = stockNum.present && stockNum.valid
      ? Math.floor(stockNum.value)
      : (!isUpdate ? 0 : null);

    if (finalPrice !== null && finalMrp !== null && finalPrice > finalMrp) {
      warnings.push('Selling price is higher than MRP.');
    }

    // Parse image URLs and ZIP image references
    const rawImgTokens = mapped.images
      ? mapped.images.split(/[,|;\n]+/).map((s) => s.trim()).filter(Boolean)
      : [];
    const validUrls = [];
    const zipNameRefs = [];
    for (const tok of rawImgTokens) {
      if (/^(?:https?:|data:|javascript:|vbscript:|blob:|file:|\/\/|\/api\/image\/|img\/)/i.test(tok) || tok.includes('://')) {
        const res = validateImageUrl(tok, { allowRelative: true });
        if (res.ok) validUrls.push(res.url);
        else errors.push(`Unsafe image URL "${tok.slice(0, 40)}": ${res.error}`);
      } else {
        zipNameRefs.push(tok);
      }
    }

    const targetId = isUpdate
      ? matchedProduct.id
      : generateStableProductId({ id: normId, sku: normSku, name: mapped.name, rowIndex: rowNumber });

    const { matched: matchedZipImages, missingRefs } = findMatchingZipImages(zipImages, {
      explicitNames: zipNameRefs,
      sku: normSku || (matchedProduct ? matchedProduct.sku : ''),
      id: targetId,
    });
    if (missingRefs.length) {
      warnings.push(`Image file(s) not found in ZIP: ${missingRefs.join(', ')}`);
    }

    const incomingFields = {
      id: targetId,
      sku: normSku,
      name: mapped.name,
      brand: mapped.brand.slice(0, 80),
      category: resolvedCategory,
      price: finalPrice,
      mrp: finalMrp,
      stock: finalStock,
      desc: mapped.desc.slice(0, 2000),
      ram: ramNum.present && ramNum.valid ? Math.floor(ramNum.value) : null,
      ssd: ssdNum.present && ssdNum.valid ? Math.floor(ssdNum.value) : null,
      tags: mapped.tags ? mapped.tags.split(/[,|]+/).map((x) => x.trim().toLowerCase()).filter(Boolean).slice(0, 10) : [],
      highlights: mapped.highlights ? mapped.highlights.split(/[,|;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 15) : [],
      images: validUrls,
    };

    const previewProduct = isUpdate
      ? mergeProductNonDestructive(matchedProduct, incomingFields)
      : {
          id: targetId,
          sku: incomingFields.sku,
          name: incomingFields.name,
          brand: incomingFields.brand,
          category: incomingFields.category,
          mrp: incomingFields.mrp ?? 0,
          price: incomingFields.price ?? 0,
          stock: incomingFields.stock ?? 0,
          desc: incomingFields.desc,
          ram: incomingFields.ram,
          ssd: incomingFields.ssd,
          tags: incomingFields.tags,
          highlights: incomingFields.highlights,
          specs: {},
          images: sanitizeImageList(incomingFields.images, { allowRelative: true }),
          rev: 1,
        };

    const totalExpectedImages = previewProduct.images.length + matchedZipImages.length;
    const missingImage = totalExpectedImages === 0;
    if (missingImage) {
      warnings.push('No product image matched.');
    }

    let status;
    if (errors.length > 0) status = 'invalid';
    else if (isDuplicate) status = 'duplicate';
    else if (isUpdate) status = 'update';
    else status = 'new';

    rows.push({
      rowNumber,
      status,
      selected: status === 'new' || status === 'update',
      missingImage,
      errors,
      warnings,
      mapped,
      incoming: incomingFields,
      matchedProduct,
      matchedZipImages,
      previewProduct,
    });
  }

  const summary = {
    total: rows.length,
    newCount: rows.filter((r) => r.status === 'new').length,
    updateCount: rows.filter((r) => r.status === 'update').length,
    duplicateCount: rows.filter((r) => r.status === 'duplicate').length,
    invalidCount: rows.filter((r) => r.status === 'invalid').length,
    missingImageCount: rows.filter((r) => r.missingImage).length,
    selectedCount: rows.filter((r) => r.selected).length,
  };

  return { rows, summary };
}

/**
 * Verify whether a category can be safely deleted without leaving orphaned products.
 * Never mutates or deletes any product records.
 */
export function checkCategoryDeletionSafety(categoryId, products = []) {
  const id = String(categoryId == null ? '' : categoryId).trim();
  if (!id) {
    return { canDelete: false, referencingCount: 0, referencingIds: [], message: 'Invalid category ID.' };
  }
  const refs = (Array.isArray(products) ? products : []).filter((p) => p && String(p.category || '').trim() === id);
  if (refs.length > 0) {
    return {
      canDelete: false,
      referencingCount: refs.length,
      referencingIds: refs.map((p) => p.id).filter(Boolean),
      message: `Cannot delete this category because ${refs.length} product(s) still reference it. Reassign those products to another category first.`,
    };
  }
  return { canDelete: true, referencingCount: 0, referencingIds: [], message: '' };
}

/**
 * Split any list of operations into safe Firestore batch chunks (default <= 200 writes).
 */
export function chunkOperations(items, chunkSize = BULK_CHUNK_SIZE) {
  const size = Math.max(1, Math.min(450, Math.floor(chunkSize) || BULK_CHUNK_SIZE));
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

if (typeof window !== 'undefined') {
  window.YidaBulkImport = Object.freeze({
    BULK_CHUNK_SIZE,
    MAX_IMPORT_ROWS,
    MAX_CSV_BYTES,
    MAX_EXCEL_BYTES,
    MAX_ZIP_BYTES,
    MAX_ZIP_FILES,
    MAX_ZIP_UNCOMPRESSED_BYTES,
    CATALOG_FIELDS,
    FORBIDDEN_KEYS,
    isUnsafeObjectKey,
    sanitizePlainRecord,
    cleanCellValue,
    validateBulkUploadFile,
    normalizeSku,
    skuKey,
    normalizeProductId,
    generateStableProductId,
    parseCsvText,
    parseExcelBuffer,
    extractZipCatalog,
    autoMapColumns,
    mergeProductNonDestructive,
    buildImportPreview,
    checkCategoryDeletionSafety,
    chunkOperations,
  });
}
