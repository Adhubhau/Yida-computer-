import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as XLSX from 'xlsx';
import { zipSync, unzipSync, strToU8 } from 'fflate';

import {
  BULK_CHUNK_SIZE,
  MAX_CSV_BYTES,
  MAX_EXCEL_BYTES,
  MAX_ZIP_BYTES,
  cleanCellValue,
  isUnsafeObjectKey,
  validateBulkUploadFile,
  parseCsvText,
  parseExcelBuffer,
  extractZipCatalog,
  autoMapColumns,
  mergeProductNonDestructive,
  buildImportPreview,
  chunkOperations,
  checkCategoryDeletionSafety,
} from '../js/bulk-import-engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01]);
const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const VALID_WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);

const SAMPLE_CATEGORIES = [
  { id: 'laptops', name: 'Laptops' },
  { id: 'monitors', name: 'Monitors' },
  { id: 'accessories', name: 'Accessories' },
];

const EXISTING_PRODUCTS = [
  {
    id: 'p01',
    sku: 'YIDA-LAP-001',
    name: 'HP Pavilion 15 Existing',
    brand: 'HP',
    category: 'laptops',
    mrp: 62000,
    price: 54990,
    stock: 4,
    desc: 'Original carefully written description',
    ram: 16,
    ssd: 512,
    tags: ['bestseller'],
    highlights: ['16GB RAM', '512GB NVMe'],
    specs: { CPU: 'Core i5' },
    images: ['img/p/p01-1.webp'],
    rev: 3,
    createdAt: { seconds: 1700000000, nanoseconds: 0 },
  },
];

// ============================================================================
// 1. CSV parsing + formula-injection neutralization + column auto-mapping
// ============================================================================
test('CSV parser handles RFC 4180 quotes, BOM, commas inside fields, and strips CSV formula prefixes', () => {
  const csv = '\uFEFFSKU,Product Name,Brand,Category,Selling Price,MRP,Stock,Description\n' +
    'YIDA-LAP-001,"=HYPERLINK(""evil"") HP Pavilion 15",HP,Laptops,"₹52,990","₹62,000",7,"Fast, light laptop"\n' +
    'YIDA-MON-002,"+cmd|Dell 24"" IPS Monitor",Dell,Monitors,11990,14990,10,"FHD 100Hz"\n';

  const parsed = parseCsvText(csv);
  assert.equal(parsed.headers.length, 8);
  assert.equal(parsed.rows.length, 2);
  assert.ok(!parsed.rows[0].cells['Product Name'].startsWith('='));
  assert.ok(!parsed.rows[1].cells['Product Name'].startsWith('+'));
  assert.equal(parsed.rows[0].cells['Description'], 'Fast, light laptop');
  assert.equal(parsed.rows[1].cells['Product Name'], 'cmd|Dell 24" IPS Monitor');

  const mapping = autoMapColumns(parsed.headers);
  assert.equal(mapping['SKU'], 'sku');
  assert.equal(mapping['Product Name'], 'name');
  assert.equal(mapping['Brand'], 'brand');
  assert.equal(mapping['Category'], 'category');
  assert.equal(mapping['Selling Price'], 'price');
  assert.equal(mapping['MRP'], 'mrp');
  assert.equal(mapping['Stock'], 'stock');
  assert.equal(mapping['Description'], 'desc');
});

// ============================================================================
// 2. Real Excel (.xlsx) workbook parsing via SheetJS
// ============================================================================
test('Excel parser reads real .xlsx workbooks with multiple sheets and Indian currency values', () => {
  const wb = XLSX.utils.book_new();
  const ws1 = XLSX.utils.aoa_to_sheet([
    ['Item Code', 'Title', 'Manufacturer', 'Department', 'Sale Price', 'List Price', 'Qty'],
    ['YIDA-ACC-01', 'Logitech MX Master 3S', 'Logitech', 'Accessories', '₹8,995', '₹10,995', 12],
  ]);
  const ws2 = XLSX.utils.aoa_to_sheet([
    ['SKU', 'Name', 'Category', 'Price'],
    ['YIDA-LAP-99', 'Lenovo ThinkPad E14', 'laptops', 68500],
  ]);
  XLSX.utils.book_append_sheet(wb, ws1, 'Accessories');
  XLSX.utils.book_append_sheet(wb, ws2, 'Laptops');

  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });

  const sheet1 = parseExcelBuffer(buf, XLSX);
  assert.deepEqual(sheet1.sheetNames, ['Accessories', 'Laptops']);
  assert.equal(sheet1.activeSheet, 'Accessories');
  assert.equal(sheet1.rows.length, 1);
  assert.equal(sheet1.rows[0].cells['Title'], 'Logitech MX Master 3S');

  const sheet2 = parseExcelBuffer(buf, XLSX, { sheetName: 'Laptops' });
  assert.equal(sheet2.activeSheet, 'Laptops');
  assert.equal(sheet2.rows[0].cells['SKU'], 'YIDA-LAP-99');
});

// ============================================================================
// 3. Real ZIP extraction via fflate: sheet + valid images + zip-slip & spoof guard
// ============================================================================
test('ZIP extractor extracts catalog sheet and valid images while blocking zip-slip and spoofed files', () => {
  const csvBytes = strToU8(
    'SKU,Name,Brand,Category,Price,MRP,Stock,Images\n' +
    'YIDA-NEW-1,ASUS Vivobook 15,ASUS,Laptops,44990,54990,5,"asus-front.jpg, asus-side.png"\n' +
    'YIDA-NEW-2,Acer Nitro 27,Acer,Monitors,18990,22990,3,\n',
  );

  const archive = zipSync({
    'catalog/products.csv': csvBytes,
    'images/asus-front.jpg': VALID_JPEG,
    'images/asus-side.png': VALID_PNG,
    'images/YIDA-NEW-2.webp': VALID_WEBP,
    'images/spoofed.jpg': strToU8('<script>alert(1)</script>'),
    '../escape.txt': strToU8('malicious traversal'),
    'notes/readme.exe': strToU8('ignored'),
  });

  const extracted = extractZipCatalog(archive, { unzipSync, XLSX });
  assert.equal(extracted.sheetName, 'products.csv');
  assert.equal(extracted.sheetFormat, 'csv');
  assert.equal(extracted.rows.length, 2);
  assert.equal(extracted.zipImages.size, 3);
  assert.ok(extracted.zipImages.has('asus-front.jpg'));
  assert.ok(extracted.zipImages.has('asus-side.png'));
  assert.ok(extracted.zipImages.has('yida-new-2.webp'));
  assert.ok(!extracted.zipImages.has('spoofed.jpg'));

  // Rejected files recorded safely
  assert.ok(extracted.rejectedFiles.some((f) => f.name.includes('..') && /Unsafe ZIP path/i.test(f.reason)));
  assert.ok(extracted.rejectedFiles.some((f) => f.name === 'spoofed.jpg' && /Invalid image/i.test(f.reason)));

  const mapping = autoMapColumns(extracted.headers);
  const preview = buildImportPreview({
    rawRows: extracted.rows,
    mapping,
    existingProducts: EXISTING_PRODUCTS,
    existingCategories: SAMPLE_CATEGORIES,
    zipImages: extracted.zipImages,
  });

  assert.equal(preview.summary.newCount, 2);
  assert.equal(preview.summary.missingImageCount, 0);
  // Row 1 matched explicitly named images
  assert.equal(preview.rows[0].matchedZipImages.length, 2);
  // Row 2 matched automatically by SKU stem (YIDA-NEW-2.webp)
  assert.equal(preview.rows[1].matchedZipImages.length, 1);
  assert.equal(preview.rows[1].matchedZipImages[0].ext, 'webp');
});

// ============================================================================
// 4. SKU/ID matching, duplicates, invalid rows, missing images & non-destructive merge
// ============================================================================
test('Preview classifies new, update, duplicate, invalid, and missing-image rows and preserves blank fields + createdAt', () => {
  const csv = [
    'SKU,Product Name,Brand,Category,Price,MRP,Stock,Description,Images',
    // Row 2: Update existing product by SKU — intentionally leave Name, Brand, Desc, Images blank
    'YIDA-LAP-001,,,,51990,,9,,',
    // Row 3: Duplicate of Row 2 within same file
    'YIDA-LAP-001,Duplicate Row,HP,laptops,51000,60000,2,,',
    // Row 4: Valid new product with no image (missingImage = true)
    'YIDA-NEW-9,Dell Latitude 3440,Dell,Laptops,58990,68000,6,Business laptop,',
    // Row 5: Invalid row (unknown category + negative price + base64 image)
    'YIDA-BAD-1,Broken Item,Test,NonExistentCat,-100,500,1,,data:image/png;base64,AAAA',
  ].join('\n');

  const parsed = parseCsvText(csv);
  const mapping = autoMapColumns(parsed.headers);
  const preview = buildImportPreview({
    rawRows: parsed.rows,
    mapping,
    existingProducts: EXISTING_PRODUCTS,
    existingCategories: SAMPLE_CATEGORIES,
  });

  assert.equal(preview.summary.total, 4);
  assert.equal(preview.summary.updateCount, 1);
  assert.equal(preview.summary.duplicateCount, 1);
  assert.equal(preview.summary.newCount, 1);
  assert.equal(preview.summary.invalidCount, 1);
  assert.equal(preview.summary.missingImageCount, 2); // Row 4 + Row 5 have 0 images

  // Verify non-destructive merge on Row 2 (update)
  const updateRow = preview.rows[0];
  assert.equal(updateRow.status, 'update');
  assert.equal(updateRow.selected, true);
  assert.equal(updateRow.previewProduct.id, 'p01');
  assert.equal(updateRow.previewProduct.name, 'HP Pavilion 15 Existing');
  assert.equal(updateRow.previewProduct.brand, 'HP');
  assert.equal(updateRow.previewProduct.desc, 'Original carefully written description');
  assert.deepEqual(updateRow.previewProduct.images, ['img/p/p01-1.webp']);
  assert.equal(updateRow.previewProduct.price, 51990);
  assert.equal(updateRow.previewProduct.mrp, 62000);
  assert.equal(updateRow.previewProduct.stock, 9);
  assert.equal(updateRow.previewProduct.rev, 4);
  assert.deepEqual(updateRow.previewProduct.createdAt, EXISTING_PRODUCTS[0].createdAt);

  // Duplicate and invalid rows are NOT selected by default
  assert.equal(preview.rows[1].status, 'duplicate');
  assert.equal(preview.rows[1].selected, false);
  assert.equal(preview.rows[3].status, 'invalid');
  assert.equal(preview.rows[3].selected, false);
  assert.ok(preview.rows[3].errors.length >= 3);

  // Direct mergeProductNonDestructive invariant check
  const directMerged = mergeProductNonDestructive(EXISTING_PRODUCTS[0], {
    sku: '',
    name: '',
    brand: '',
    category: '',
    price: null,
    mrp: null,
    stock: 15,
    desc: '',
    ram: null,
    ssd: null,
    tags: [],
    highlights: [],
    images: [],
  });
  assert.equal(directMerged.name, EXISTING_PRODUCTS[0].name);
  assert.equal(directMerged.desc, EXISTING_PRODUCTS[0].desc);
  assert.equal(directMerged.price, EXISTING_PRODUCTS[0].price);
  assert.equal(directMerged.stock, 15);
  assert.deepEqual(directMerged.createdAt, EXISTING_PRODUCTS[0].createdAt);
});

// ============================================================================
// 5. Safe chunking strictly below Firestore's 500-write batch limit
// ============================================================================
test('chunkOperations splits >500 items into safe chunks <= 200 writes per batch', () => {
  const ops = Array.from({ length: 525 }, (_, i) => ({ id: `p-${i}` }));
  const chunks = chunkOperations(ops);
  assert.equal(BULK_CHUNK_SIZE, 200);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].length, 200);
  assert.equal(chunks[1].length, 200);
  assert.equal(chunks[2].length, 125);
  assert.ok(chunks.every((c) => c.length <= 200));

  // Hard cap below 500 even if caller requests 999
  const capped = chunkOperations(ops, 999);
  assert.ok(capped.every((c) => c.length <= 450));
});

// ============================================================================
// 6. Google-only Admin auth, pagination, optimistic concurrency, atomic stock & no unsafe reset
// ============================================================================
test('Firebase client, store, and admin panel use Google-only auth, pagination, transactions, and zero OTP/PIN/reset', async () => {
  const [fbClient, storeJs, adminJs, adminHtml, rules] = await Promise.all([
    fs.readFile(path.join(ROOT, 'js', 'firebase-client.js'), 'utf8'),
    fs.readFile(path.join(ROOT, 'js', 'store.js'), 'utf8'),
    fs.readFile(path.join(ROOT, 'js', 'admin.js'), 'utf8'),
    fs.readFile(path.join(ROOT, 'admin.html'), 'utf8'),
    fs.readFile(path.join(ROOT, 'firestore.rules'), 'utf8'),
  ]);

  // Zero OTP / PIN / obsolete auth endpoints
  for (const [label, src] of [
    ['firebase-client.js', fbClient],
    ['store.js', storeJs],
    ['admin.js', adminJs],
    ['admin.html', adminHtml],
    ['firestore.rules', rules],
  ]) {
    assert.ok(!/\/api\/admin\/otp/i.test(src), `${label} must not reference /api/admin/otp`);
    assert.ok(!/adminOtpChallenges|adminSessions/i.test(src), `${label} must not reference OTP collections`);
    assert.ok(!/pinHash|DEFAULT_PIN|hasValidAdminMfa/i.test(src), `${label} must not reference PIN or MFA OTP helpers`);
  }

  // Cursor pagination (fixes 100-product limit)
  assert.ok(fbClient.includes('startAfter('), 'firebase-client.js must paginate with startAfter()');
  assert.ok(fbClient.includes('loadAllProductsPaginated'), 'firebase-client.js must load full catalog via cursor pagination');

  // Optimistic concurrency + atomic stock transactions
  assert.ok(fbClient.includes('runTransaction('), 'firebase-client.js must use Firestore transactions');
  assert.ok(fbClient.includes("conflictErr.code = 'CONFLICT'"), 'firebase-client.js must detect concurrent editing conflicts via rev');
  assert.ok(fbClient.includes('updateStock('), 'firebase-client.js must expose atomic updateStock()');

  // Chunked bulk import + audit log + safe retry
  assert.ok(fbClient.includes('chunkOperations('), 'firebase-client.js must chunk bulk writes');
  assert.ok(fbClient.includes("'importLogs'"), 'firebase-client.js must write immutable importLogs audit entries');
  assert.ok(fbClient.includes('failedRowNumbers'), 'firebase-client.js must return failedRowNumbers for safe retry');
  assert.ok(adminJs.includes('retryFailedBtn'), 'admin.js must support safe retry of failed bulk import rows');
  assert.ok(adminJs.includes('bulk.sheetBytes'), 'admin.js must use extracted sheetBytes for ZIP-embedded Excel sheet switching');

  // Unsafe catalog wipe ("Reset Demo Data") removed
  assert.ok(!adminJs.includes('resetDemo') && !adminHtml.includes('Reset Demo'), 'Unsafe Reset Demo Data must be removed');
  assert.ok(!storeJs.includes('async reset('), 'Unsafe Store.reset() must be removed');
});

// ============================================================================
// 7. Official SheetJS >= 0.20.3 version & vendored browser bundle parity
// ============================================================================
test('Installed xlsx package is official SheetJS >= 0.20.3 and matches vendored browser bundle', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
  const xlsxSpec = String(pkg.dependencies?.xlsx || '');
  assert.ok(
    xlsxSpec.startsWith('https://cdn.sheetjs.com/xlsx-0.20.'),
    `package.json xlsx dependency must use official SheetJS CDN tarball >= 0.20.3, got: ${xlsxSpec}`,
  );

  const ver = String(XLSX.version || '');
  const parts = ver.split('.').map((n) => Number(n));
  assert.equal(parts.length, 3, `Unexpected SheetJS version string: ${ver}`);
  assert.ok(
    parts[0] > 0 || parts[1] > 20 || (parts[1] === 20 && parts[2] >= 3),
    `Installed SheetJS version must be >= 0.20.3, got: ${ver}`,
  );

  const vendorPath = path.join(ROOT, 'node_modules', 'xlsx', 'dist', 'xlsx.full.min.js');
  const vendorSrc = await fs.readFile(vendorPath, 'utf8');
  assert.ok(vendorSrc.includes(ver), `Vendored xlsx.full.min.js must include version ${ver}`);
});

// ============================================================================
// 8. Excel .xls (BIFF8) + .xlsx formula injection protection + ZIP with .xlsx
// ============================================================================
test('Excel parser supports .xls & .xlsx, blocks formula injection, and extracts .xlsx + images from ZIP', () => {
  const wb = XLSX.utils.book_new();
  const ws1 = XLSX.utils.aoa_to_sheet([
    ['SKU', 'Product Name', 'Brand', 'Category', 'Selling Price', 'MRP', 'Stock', 'Description', 'Images'],
    ['YIDA-XLS-1', '=HYPERLINK("http://evil.example","HP 15s")', 'HP', 'Laptops', '₹45,990', '₹54,990', 5, '-HYPERLINK("http://evil") Great laptop', 'hp15-main.jpg'],
    ['YIDA-XLS-2', '@SUM(1+1)*cmd|calc Dell 24', 'Dell', 'Monitors', '₹12,990', '₹15,990', 8, '-2+3+cmd|calc Full HD', ''],
  ]);
  const ws2 = XLSX.utils.aoa_to_sheet([
    ['Product ID', 'Name', 'Category', 'Price', 'Stock'],
    ['ext-acc-99', '+cmd|Logitech Mouse', 'Accessories', 1499, 25],
  ]);
  XLSX.utils.book_append_sheet(wb, ws1, 'Primary');
  XLSX.utils.book_append_sheet(wb, ws2, 'Secondary');

  // Verify both .xlsx and legacy .xls (BIFF8) parse cleanly
  const xlsxBytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
  const xlsBytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'biff8' }));

  assert.equal(validateBulkUploadFile({ name: 'catalog.xlsx', size: xlsxBytes.byteLength }, xlsxBytes).ok, true);
  assert.equal(validateBulkUploadFile({ name: 'catalog.xls', size: xlsBytes.byteLength }, xlsBytes).ok, true);

  for (const [label, buf] of [['xlsx', xlsxBytes], ['xls', xlsBytes]]) {
    const parsed = parseExcelBuffer(buf, XLSX);
    assert.deepEqual(parsed.sheetNames, ['Primary', 'Secondary'], `${label} multi-sheet names`);
    assert.equal(parsed.rows.length, 2);
    assert.ok(!/^[=+@-]/.test(parsed.rows[0].cells['Product Name']), `${label} row 0 name sanitized`);
    assert.ok(!/^[=+@-]/.test(parsed.rows[0].cells['Description']), `${label} row 0 desc sanitized`);
    assert.ok(!/^[=+@-]/.test(parsed.rows[1].cells['Product Name']), `${label} row 1 name sanitized`);
    assert.ok(!/^[=+@-]/.test(parsed.rows[1].cells['Description']), `${label} row 1 desc sanitized`);

    const sheet2 = parseExcelBuffer(buf, XLSX, { sheetName: 'Secondary' });
    assert.equal(sheet2.activeSheet, 'Secondary');
    assert.ok(!/^[=+@-]/.test(sheet2.rows[0].cells['Name']), `${label} sheet 2 formula stripped`);
  }

  // Plain negative numbers are preserved so numeric validators still reject negative prices
  assert.equal(cleanCellValue('-100'), '-100');
  assert.equal(cleanCellValue('-₹500'), '-₹500');
  assert.ok(!cleanCellValue('-HYPERLINK("evil")').startsWith('-'));
  assert.ok(!cleanCellValue('= - + @cmd|calc').match(/^[=+@-]/));

  // ZIP containing .xlsx workbook + filename-matched & SKU-matched images + malicious paths
  const zipArchive = zipSync({
    'catalog.xlsx': xlsxBytes,
    'photos/hp15-main.jpg': VALID_JPEG,
    'photos/YIDA-XLS-2_front.webp': VALID_WEBP,
    '../../etc/passwd': strToU8('traversal'),
    'images\\..\\..\\evil.jpg': VALID_JPEG,
    'C:/Windows/win.ini': strToU8('drive'),
    '__proto__/pollute.jpg': VALID_JPEG,
  });

  const extracted = extractZipCatalog(zipArchive, { unzipSync, XLSX });
  assert.equal(extracted.sheetFormat, 'xlsx');
  assert.deepEqual(extracted.sheetNames, ['Primary', 'Secondary']);
  assert.equal(extracted.zipImages.size, 2);
  assert.ok(extracted.rejectedFiles.length >= 4, 'All malicious ZIP paths must be blocked and logged');
  assert.ok(extracted.rejectedFiles.every((f) => /Unsafe ZIP path/i.test(f.reason)));

  const preview = buildImportPreview({
    rawRows: extracted.rows,
    mapping: autoMapColumns(extracted.headers),
    existingProducts: EXISTING_PRODUCTS,
    existingCategories: SAMPLE_CATEGORIES,
    zipImages: extracted.zipImages,
  });
  assert.equal(preview.summary.newCount, 2);
  assert.equal(preview.summary.missingImageCount, 0);
  assert.equal(preview.rows[0].matchedZipImages[0].name, 'hp15-main.jpg');
  assert.equal(preview.rows[1].matchedZipImages[0].name, 'YIDA-XLS-2_front.webp');
});

// ============================================================================
// 9. File validation + prototype pollution prevention + manual CRUD invariants
// ============================================================================
test('Upload validator blocks spoofed/oversized files and import engine prevents prototype pollution', async () => {
  // File type, size, and magic-byte validation
  assert.equal(validateBulkUploadFile({ name: 'catalog.exe', size: 100 }).ok, false);
  assert.equal(validateBulkUploadFile({ name: 'empty.csv', size: 0 }).ok, false);
  assert.equal(validateBulkUploadFile({ name: 'huge.csv', size: MAX_CSV_BYTES + 1 }).ok, false);
  assert.equal(validateBulkUploadFile({ name: 'huge.xlsx', size: MAX_EXCEL_BYTES + 1 }).ok, false);
  assert.equal(validateBulkUploadFile({ name: 'huge.zip', size: MAX_ZIP_BYTES + 1 }).ok, false);
  assert.equal(
    validateBulkUploadFile({ name: 'fake.xlsx', size: 32 }, strToU8('<html>not an xlsx</html>')).ok,
    false,
  );
  assert.equal(
    validateBulkUploadFile({ name: 'fake.xls', size: 32 }, strToU8('<script>alert(1)</script>')).ok,
    false,
  );
  assert.equal(
    validateBulkUploadFile({ name: 'fake.zip', size: 32 }, strToU8('not a zip')).ok,
    false,
  );
  // ELF binary renamed to .csv must be rejected
  assert.equal(
    validateBulkUploadFile({ name: 'malware.csv', size: 8 }, new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00])).ok,
    false,
  );

  // Prototype pollution guard across CSV headers, mappings, overrides, and specs
  assert.equal(isUnsafeObjectKey('__proto__'), true);
  assert.equal(isUnsafeObjectKey('constructor'), true);
  assert.equal(isUnsafeObjectKey('prototype'), true);
  assert.equal(isUnsafeObjectKey('toString'), true);
  assert.equal(isUnsafeObjectKey('SKU'), false);

  const hostileCsv = '__proto__,constructor,prototype,SKU,Name,Category,Price\n' +
    'polluted1,polluted2,polluted3,YIDA-SAFE-1,Safe Laptop,Laptops,49990\n';
  const parsed = parseCsvText(hostileCsv);
  assert.ok(!parsed.headers.includes('__proto__'));
  assert.ok(!parsed.headers.includes('constructor'));
  assert.ok(!parsed.headers.includes('prototype'));

  const hostileMapping = Object.assign(autoMapColumns(parsed.headers), {
    'Column 1': '__proto__',
    'Column 2': 'toString',
  });
  const preview = buildImportPreview({
    rawRows: parsed.rows,
    mapping: hostileMapping,
    existingProducts: [
      {
        ...EXISTING_PRODUCTS[0],
        specs: JSON.parse('{"CPU":"Core i5","__proto__":{"polluted":"yes"},"constructor":"bad"}'),
      },
    ],
    existingCategories: SAMPLE_CATEGORIES,
    overrides: {
      2: JSON.parse('{"__proto__":{"pwned":true},"brand":"Lenovo"}'),
    },
  });

  assert.equal(({}).polluted, undefined, 'Object.prototype must never be polluted');
  assert.equal(({}).pwned, undefined, 'Object.prototype must never be polluted via overrides');
  assert.equal(preview.rows[0].status, 'new');
  assert.equal(preview.rows[0].previewProduct.brand, 'Lenovo');

  // Verify merge strips unsafe spec keys while preserving valid specs and createdAt
  const merged = mergeProductNonDestructive(
    {
      ...EXISTING_PRODUCTS[0],
      specs: JSON.parse('{"CPU":"Core i5","__proto__":"evil","constructor":"evil"}'),
    },
    { sku: '', name: '', brand: '', category: '', price: null, mrp: null, stock: 12, desc: '', ram: null, ssd: null, tags: [], highlights: [], images: [] },
  );
  assert.deepEqual(Object.keys(merged.specs), ['CPU']);
  assert.equal(merged.specs.CPU, 'Core i5');
  assert.deepEqual(merged.createdAt, EXISTING_PRODUCTS[0].createdAt);

  // Verify manual Add, Edit, Delete product handlers remain wired in admin.js & store.js
  const [adminJs, storeJs] = await Promise.all([
    fs.readFile(path.join(ROOT, 'js', 'admin.js'), 'utf8'),
    fs.readFile(path.join(ROOT, 'js', 'store.js'), 'utf8'),
  ]);
  assert.ok(adminJs.includes('Store.createProduct('), 'Manual add product must remain wired');
  assert.ok(adminJs.includes('Store.updateProduct('), 'Manual edit product must remain wired');
  assert.ok(adminJs.includes('Store.deleteProduct('), 'Manual delete product must remain wired');
  assert.ok(adminJs.includes('validateBulkUploadFile('), 'Bulk upload must validate file type/size/magic bytes');
  assert.ok(storeJs.includes('async createProduct(') && storeJs.includes('async updateProduct(') && storeJs.includes('async deleteProduct('));
});

// ============================================================================
// 10. Category delete safety (C-1): block deletion if any product references it
// ============================================================================
test('Category deletion safety blocks deleting categories referenced by products without mutating products', async () => {
  const productsSnapshot = structuredClone(EXISTING_PRODUCTS);

  const blocked = checkCategoryDeletionSafety('laptops', productsSnapshot);
  assert.equal(blocked.canDelete, false);
  assert.equal(blocked.referencingCount, 1);
  assert.deepEqual(blocked.referencingIds, ['p01']);
  assert.match(blocked.message, /Cannot delete this category/i);
  // Products must never be auto-deleted or auto-modified
  assert.deepEqual(productsSnapshot, EXISTING_PRODUCTS);

  const allowed = checkCategoryDeletionSafety('monitors', productsSnapshot);
  assert.equal(allowed.canDelete, true);
  assert.equal(allowed.referencingCount, 0);
  assert.deepEqual(allowed.referencingIds, []);
  assert.equal(allowed.message, '');

  // Verify live Firestore reference check in firebase-client.js and guard in admin.js
  const [fbClient, adminJs] = await Promise.all([
    fs.readFile(path.join(ROOT, 'js', 'firebase-client.js'), 'utf8'),
    fs.readFile(path.join(ROOT, 'js', 'admin.js'), 'utf8'),
  ]);
  assert.ok(fbClient.includes("where('category', '==', catId)"), 'deleteCategory must query live Firestore products by category');
  assert.ok(fbClient.includes("refErr.code = 'CATEGORY_IN_USE'"), 'deleteCategory must throw CATEGORY_IN_USE when referenced');
  assert.ok(adminJs.includes('checkCategoryDeletionSafety('), 'admin.js must check category deletion safety before deleting');
  assert.ok(adminJs.includes("err.code === 'CATEGORY_IN_USE'"), 'admin.js must handle live CATEGORY_IN_USE rejection');
});

