import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  DELIVERY_METHODS,
  canTransitionOrderStatus,
  canTransitionPaymentStatus,
  canCustomerCancelOrder,
  canCustomerRequestReturn,
  generateOrderId,
  normalizeUtr,
  validateUtr,
  validateMobile,
  validatePincode,
  validateAddress,
  calculateDeliveryCharge,
  calculateOrderTotals,
  validateUpiId,
  buildUpiDeepLink,
  computeOrderStats,
  aggregateOrderRestoreItems,
  executeAdminOrderUpdateTx,
} from '../js/ecommerce-engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// ============================================================================
// 1. Order & Payment Status Models + Transitions
// ============================================================================
test('ecommerce-engine defines all 13 order statuses, 6 payment statuses, and enforces valid state transitions', () => {
  assert.deepEqual(ORDER_STATUSES, [
    'Pending',
    'Payment Verification',
    'Confirmed',
    'Processing',
    'Packed',
    'Shipped',
    'Out for Delivery',
    'Delivered',
    'Cancelled',
    'Return Requested',
    'Returned',
    'Refund Pending',
    'Refunded',
  ]);
  assert.deepEqual(PAYMENT_STATUSES, [
    'Pending',
    'Submitted',
    'Verified',
    'Rejected',
    'Refund Pending',
    'Refunded',
  ]);
  assert.deepEqual(DELIVERY_METHODS, ['Home delivery', 'Store pickup']);

  // Valid forward transitions
  assert.equal(canTransitionOrderStatus('Pending', 'Payment Verification'), true);
  assert.equal(canTransitionOrderStatus('Payment Verification', 'Confirmed'), true);
  assert.equal(canTransitionOrderStatus('Confirmed', 'Processing'), true);
  assert.equal(canTransitionOrderStatus('Processing', 'Packed'), true);
  assert.equal(canTransitionOrderStatus('Packed', 'Shipped'), true);
  assert.equal(canTransitionOrderStatus('Shipped', 'Out for Delivery'), true);
  assert.equal(canTransitionOrderStatus('Out for Delivery', 'Delivered'), true);
  assert.equal(canTransitionOrderStatus('Delivered', 'Return Requested'), true);
  assert.equal(canTransitionOrderStatus('Return Requested', 'Returned'), true);
  assert.equal(canTransitionOrderStatus('Returned', 'Refund Pending'), true);
  assert.equal(canTransitionOrderStatus('Refund Pending', 'Refunded'), true);

  // Idempotent same-status allowed
  assert.equal(canTransitionOrderStatus('Confirmed', 'Confirmed'), true);

  // Invalid backward / skip transitions blocked
  assert.equal(canTransitionOrderStatus('Pending', 'Delivered'), false);
  assert.equal(canTransitionOrderStatus('Delivered', 'Pending'), false);
  assert.equal(canTransitionOrderStatus('Refunded', 'Confirmed'), false);
  assert.equal(canTransitionOrderStatus('Cancelled', 'Shipped'), false);

  // Payment transitions
  assert.equal(canTransitionPaymentStatus('Pending', 'Submitted'), true);
  assert.equal(canTransitionPaymentStatus('Submitted', 'Verified'), true);
  assert.equal(canTransitionPaymentStatus('Submitted', 'Rejected'), true);
  assert.equal(canTransitionPaymentStatus('Rejected', 'Submitted'), true);
  assert.equal(canTransitionPaymentStatus('Verified', 'Refunded'), true);
  assert.equal(canTransitionPaymentStatus('Pending', 'Refunded'), false);
  assert.equal(canTransitionPaymentStatus('Refunded', 'Verified'), false);

  // Customer self-service guards
  assert.equal(canCustomerCancelOrder({ status: 'Pending' }), true);
  assert.equal(canCustomerCancelOrder({ status: 'Payment Verification' }), true);
  assert.equal(canCustomerCancelOrder({ status: 'Confirmed' }), false);
  assert.equal(canCustomerCancelOrder({ status: 'Shipped' }), false);
  assert.equal(canCustomerRequestReturn({ status: 'Delivered' }), true);
  assert.equal(canCustomerRequestReturn({ status: 'Shipped' }), false);
});

// ============================================================================
// 2. Order ID, UTR, Contact, Address & UPI Helpers
// ============================================================================
test('Order ID, UTR, mobile, pincode, address, and UPI deep link validators work accurately', () => {
  const fixedDate = new Date('2026-05-14T10:00:00Z');
  const orderId = generateOrderId('YIDA', fixedDate);
  assert.match(orderId, /^YIDA-20260514-[A-Z2-9]{6}$/);

  assert.equal(normalizeUtr('  4123 5678 abcd  '), '41235678ABCD');
  assert.equal(validateUtr('4123 5678 9012').ok, true);
  assert.equal(validateUtr('4123 5678 9012').utr, '412356789012');
  assert.equal(validateUtr('123').ok, false);
  assert.equal(validateUtr('bad!utr@id').ok, false);

  assert.equal(validateMobile('99219 49444').ok, true);
  assert.equal(validateMobile('99219').ok, false);

  assert.equal(validatePincode('411001').ok, true);
  assert.equal(validatePincode('4110').ok, false);

  const goodAddr = validateAddress({
    fullName: 'Rohan Patil',
    phone: '9921949444',
    line1: '12 MG Road, Camp',
    landmark: 'Near Bus Stand',
    city: 'Pune',
    state: 'Maharashtra',
    pincode: '411001',
  });
  assert.equal(goodAddr.ok, true);
  assert.equal(goodAddr.address.pincode, '411001');

  assert.equal(validateAddress({ fullName: 'A' }).ok, false);
  assert.equal(validateAddress(null).ok, false);

  assert.equal(validateUpiId('').ok, true);
  assert.equal(validateUpiId('yidacomputers@okaxis').ok, true);
  assert.equal(validateUpiId('not-a-upi-id').ok, false);

  const link = buildUpiDeepLink({
    upiId: 'yidacomputers@okaxis',
    payeeName: 'Yida Computers',
    amount: 45999,
    orderId: 'YIDA-20260514-ABC234',
  });
  assert.ok(link.startsWith('upi://pay?'));
  const parsed = new URL(link);
  assert.equal(parsed.searchParams.get('pa'), 'yidacomputers@okaxis');
  assert.equal(parsed.searchParams.get('am'), '45999.00');
  assert.equal(parsed.searchParams.get('cu'), 'INR');
  assert.equal(buildUpiDeepLink({ upiId: 'invalid' }), '');
});

// ============================================================================
// 3. Authoritative Pricing, Stock Guards & KPI Computation
// ============================================================================
test('calculateOrderTotals recomputes prices from live catalog, blocks inactive/missing/out-of-stock items, and computes delivery', () => {
  const catalog = new Map([
    ['p1', { id: 'p1', sku: 'LAP-1', name: 'Office Laptop', brand: 'HP', price: 40000, mrp: 45000, stock: 3, active: true, images: ['https://example.com/a.jpg'] }],
    ['p2', { id: 'p2', sku: 'MOU-1', name: 'Wireless Mouse', brand: 'Logitech', price: 500, mrp: 800, stock: 0, active: true }],
    ['p3', { id: 'p3', sku: 'OLD-1', name: 'Discontinued Keyboard', brand: 'Dell', price: 900, mrp: 1200, stock: 5, active: false }],
  ]);

  // Client tries to pass tampered price: 1 — engine must ignore it and use catalog price 40000
  const okRes = calculateOrderTotals(
    [{ id: 'p1', qty: 2, price: 1 }],
    catalog,
    { deliveryCharge: 150, freeDeliveryAbove: 50000 },
    'Home delivery'
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.subtotal, 80000);
  assert.equal(okRes.mrpTotal, 90000);
  assert.equal(okRes.discount, 10000);
  assert.equal(okRes.deliveryCharge, 0);
  assert.equal(okRes.total, 80000);

  // Under freeDeliveryAbove charges flat fee for Home delivery, zero for Store pickup
  const feeRes = calculateOrderTotals(
    [{ id: 'p1', qty: 1 }],
    catalog,
    { deliveryCharge: 150, freeDeliveryAbove: 50000 },
    'Home delivery'
  );
  assert.equal(feeRes.deliveryCharge, 150);
  assert.equal(feeRes.total, 40150);
  assert.equal(calculateDeliveryCharge(1000, 'Store pickup', { deliveryCharge: 150 }), 0);

  // Rejects overselling, missing, out-of-stock, and inactive products
  assert.equal(calculateOrderTotals([{ id: 'p1', qty: 4 }], catalog).ok, false);
  assert.equal(calculateOrderTotals([{ id: 'p2', qty: 1 }], catalog).ok, false);
  assert.equal(calculateOrderTotals([{ id: 'p3', qty: 1 }], catalog).ok, false);
  assert.equal(calculateOrderTotals([{ id: 'missing', qty: 1 }], catalog).ok, false);
  assert.equal(calculateOrderTotals([], catalog).ok, false);

  // Dashboard KPI calculation excludes Cancelled & Refunded from verifiedSales
  const stats = computeOrderStats([
    { status: 'Pending', paymentStatus: 'Submitted', total: 1000 },
    { status: 'Confirmed', paymentStatus: 'Verified', total: 5000 },
    { status: 'Processing', paymentStatus: 'Verified', total: 3000 },
    { status: 'Shipped', paymentStatus: 'Verified', total: 2000 },
    { status: 'Delivered', paymentStatus: 'Verified', total: 4000 },
    { status: 'Cancelled', paymentStatus: 'Verified', total: 9999 },
    { status: 'Refunded', paymentStatus: 'Refunded', total: 7777 },
    { status: 'Return Requested', paymentStatus: 'Verified', total: 1500 },
  ]);
  assert.equal(stats.totalOrders, 8);
  assert.equal(stats.newOrders, 1);
  assert.equal(stats.pendingPayment, 1);
  assert.equal(stats.confirmed, 1);
  assert.equal(stats.processing, 1);
  assert.equal(stats.shipped, 1);
  assert.equal(stats.delivered, 1);
  assert.equal(stats.cancelled, 1);
  assert.equal(stats.returnedRefunded, 2);
  assert.equal(stats.verifiedSales, 15500);
});

// ============================================================================
// 4. Security Rules & UI Integration Assertions
// ============================================================================
test('Firestore rules, Storage rules, storefront, admin panel, and service worker enforce e-commerce security & honest payment flow', async () => {
  const [fsRules, stRules, indexHtml, adminHtml, appJs, adminJs, swJs, envExample] = await Promise.all([
    fs.readFile(path.join(ROOT, 'firestore.rules'), 'utf8'),
    fs.readFile(path.join(ROOT, 'storage.rules'), 'utf8'),
    fs.readFile(path.join(ROOT, 'index.html'), 'utf8'),
    fs.readFile(path.join(ROOT, 'admin.html'), 'utf8'),
    fs.readFile(path.join(ROOT, 'js', 'app.js'), 'utf8'),
    fs.readFile(path.join(ROOT, 'js', 'admin.js'), 'utf8'),
    fs.readFile(path.join(ROOT, 'sw.js'), 'utf8'),
    fs.readFile(path.join(ROOT, '.env.example'), 'utf8'),
  ]);

  // Firestore rules keep Google-only admin check and protect all new e-commerce collections
  assert.ok(fsRules.includes("sign_in_provider == 'google.com'"));
  assert.ok(fsRules.includes('function isSignedInCustomer()'));
  for (const col of ['customers', 'carts', 'orders', 'payments', 'order_tracking', 'payment_settings', 'admin_settings', 'banners', 'offers', 'reviews', 'support_requests']) {
    assert.ok(fsRules.includes(`match /${col}/`), `firestore.rules must cover /${col}/`);
  }
  assert.ok(fsRules.includes("allow get: if isValidId(settingId) && settingId == 'public';"), 'payment_settings must allow public get only for the public doc');

  // Storage rules isolate private payment proofs
  assert.ok(stRules.includes('/paymentProofs/{orderId}/{ownerUid}/{fileName}'));
  assert.ok(stRules.includes('allow list: if isAuthorizedAdmin();'));

  // Storefront & Admin include e-commerce views and scripts without ERPNext
  assert.ok(indexHtml.includes('id="vCheckout"'));
  assert.ok(indexHtml.includes('id="vOrderConfirm"'));
  assert.ok(indexHtml.includes('id="vAccount"'));
  assert.ok(indexHtml.includes('id="vTrack"'));
  assert.match(indexHtml, /js\/ecommerce-engine\.js\?v=\d+/);
  assert.match(indexHtml, /js\/ai-assistant-engine\.js\?v=\d+/);

  assert.match(adminHtml, /js\/ecommerce-engine\.js\?v=\d+/);
  assert.ok(!/erpnext/i.test(adminHtml), 'admin.html must not reference ERPNext');
  assert.ok(!/erpnext/i.test(adminJs), 'admin.js must not reference ERPNext');
  assert.ok(!/erpnext/i.test(fsRules), 'firestore.rules must not reference ERPNext');
  assert.ok(!/erpnext/i.test(envExample), '.env.example must not reference ERPNext');
  assert.ok(adminJs.includes('openOrderModal('));
  assert.ok(adminJs.includes('renderPaymentSettings('));
  assert.ok(adminJs.includes('renderBanners('));
  assert.ok(adminJs.includes('renderOffers('));
  assert.ok(adminJs.includes('renderReviews('));
  assert.ok(adminJs.includes('renderCustomers('));
  assert.ok(adminJs.includes('renderSupport('));
  assert.ok(!adminJs.includes('Bhushan Computer'));

  // Service worker excludes authenticated routes and bumps cache
  assert.match(swJs, /const CACHE_NAME = 'yida-store-v\d+';/);
  assert.ok(swJs.includes("pathname.startsWith('/account')"));
  assert.ok(swJs.includes("pathname.startsWith('/checkout')"));

  // No browser alert/confirm
  assert.ok(!/\b(?:window\.)?(?:confirm|alert)\s*\(/.test(appJs));
  assert.ok(!/\b(?:window\.)?(?:confirm|alert)\s*\(/.test(adminJs));

  // Optional server-side Gemini key placeholder exists without hardcoding secrets
  assert.ok(envExample.includes('GEMINI_API_KEY='));
});

test('Customer profile rules and client sync prevent permission races, role escalation, and redundant reads', async () => {
  const [fsRules, fbClient, appJs] = await Promise.all([
    fs.readFile(path.join(ROOT, 'firestore.rules'), 'utf8'),
    fs.readFile(path.join(ROOT, 'js', 'firebase-client.js'), 'utf8'),
    fs.readFile(path.join(ROOT, 'js', 'app.js'), 'utf8'),
  ]);

  // Extract /customers/{userId} block from firestore.rules
  const custBlockMatch = fsRules.match(/match \/customers\/\{userId\} \{[\s\S]*?\n    \}/);
  assert.ok(custBlockMatch, 'firestore.rules must define match /customers/{userId}');
  const custBlock = custBlockMatch[0];

  // Owner UID check must precede isAdmin() in allow get so normal customers never invoke /admins/{uid} lookups
  const allowGet = custBlock.slice(custBlock.indexOf('allow get:'), custBlock.indexOf('allow list:'));
  const selfIdx = allowGet.indexOf('request.auth.uid == userId');
  const adminIdx = allowGet.indexOf('isAdmin()');
  assert.ok(selfIdx > -1 && adminIdx > -1 && selfIdx < adminIdx, 'allow get must evaluate owner UID check before isAdmin()');
  assert.ok(custBlock.includes('allow list: if isAdmin() && request.query.limit != null && request.query.limit <= 200;'));
  assert.ok(custBlock.includes('allow delete: if false;'));
  assert.ok(custBlock.includes('isValidCustomer(incoming(), userId)'));
  assert.ok(custBlock.includes("((isSignedInCustomer() && request.auth.uid == userId) || isAdmin())"));

  // isValidCustomer uses strict hasOnly without role/isAdmin fields
  const validCustMatch = fsRules.match(/function isValidCustomer\(data, userId\) \{[\s\S]*?\n    \}/);
  assert.ok(validCustMatch, 'firestore.rules must define isValidCustomer');
  assert.ok(!/['"](?:role|isAdmin|admin)['"]/.test(validCustMatch[0]), 'isValidCustomer must not allow role/isAdmin/admin fields');

  // Client waits for initialAuthPromise and caches customer profile per UID
  const loadFn = fbClient.slice(fbClient.indexOf('async function loadCustomerProfile('), fbClient.indexOf('async function saveCustomerProfile('));
  const saveFn = fbClient.slice(fbClient.indexOf('async function saveCustomerProfile('), fbClient.indexOf('async function loadCustomerCart('));
  assert.ok(loadFn.includes('await initialAuthPromise;'), 'loadCustomerProfile must wait for initialAuthPromise');
  assert.ok(saveFn.includes('await initialAuthPromise;'), 'saveCustomerProfile must wait for initialAuthPromise');
  assert.ok(fbClient.includes('auth.currentUser || currentUser'), 'firebase-client must prefer auth.currentUser');
  assert.ok(fbClient.includes('cachedCustomerProfile = null;'), 'firebase-client must clear customer profile cache on logout/switch');

  // App deduplicates concurrent customer profile syncs and waits for authReady in boot
  assert.ok(appJs.includes('custSyncPromise'), 'app.js must deduplicate concurrent syncCustomerStateOnAuth calls');
  assert.ok(appJs.includes('if (snap && snap.authReady === false) return;'), 'app.js must wait for authReady before syncing customer state');
});

test('adminUpdateOrder transaction enforces strict reads-before-writes, aggregates duplicate product IDs, prevents duplicate restore, handles missing products, and keeps admin guard', async () => {
  // Build a strict Firestore-like mock transaction that THROWS if any get() runs after any update()/set()
  function createMockDb(initialDocs) {
    const store = new Map(Object.entries(initialDocs).map(([k, v]) => [k, structuredClone(v)]));
    const makeRef = (pathKey) => ({ path: pathKey });
    const makeTx = () => {
      let sawWrite = false;
      const ops = [];
      const pending = [];
      return {
        ops,
        async get(ref) {
          if (sawWrite) {
            throw new Error(`Firestore transactions require all reads to be executed before all writes (read ${ref.path} after write).`);
          }
          ops.push(`get:${ref.path}`);
          const data = store.get(ref.path);
          return {
            exists: () => data !== undefined,
            data: () => structuredClone(data),
          };
        },
        update(ref, patch) {
          sawWrite = true;
          ops.push(`update:${ref.path}`);
          pending.push(() => {
            const cur = store.get(ref.path);
            if (!cur) throw new Error(`Missing document on update: ${ref.path}`);
            store.set(ref.path, { ...cur, ...patch });
          });
        },
        commit() {
          for (const fn of pending) fn();
        },
      };
    };
    return { store, makeRef, makeTx };
  }

  const ts = () => ({ __serverTimestamp: true });
  const runCancel = async (db, orderId, opts = {}) => {
    const tx = db.makeTx();
    const res = await executeAdminOrderUpdateTx({
      tx,
      orderRef: db.makeRef(`orders/${orderId}`),
      trackingRef: db.makeRef(`order_tracking/${orderId}`),
      getProductRef: (pid) => db.makeRef(`products/${pid}`),
      status: opts.status ?? 'Cancelled',
      cancelReason: opts.cancelReason ?? 'Customer requested cancel',
      adminNote: opts.adminNote ?? 'Cancelled in admin',
      courierName: '',
      trackingNumber: '',
      trackingUrl: '',
      estimatedDelivery: '',
      restoreStock: opts.restoreStock ?? true,
      adminEmail: 'adhwaryurajvaidya6@gmail.com',
      nowIso: '2026-12-24T09:00:00.000Z',
      serverTimestamp: ts,
    });
    tx.commit();
    return { res, ops: tx.ops };
  };

  // 1. One-item order cancellation restores stock cleanly
  {
    const db = createMockDb({
      'orders/ord-1': { status: 'Confirmed', items: [{ id: 'p1', qty: 2 }] },
      'order_tracking/ord-1': { events: [{ status: 'Confirmed', note: 'OK' }] },
      'products/p1': { stock: 5, rev: 1 },
    });
    const { res, ops } = await runCancel(db, 'ord-1');
    assert.equal(res.stockRestored, true);
    assert.equal(db.store.get('products/p1').stock, 7);
    assert.equal(db.store.get('products/p1').rev, 2);
    assert.equal(db.store.get('orders/ord-1').status, 'Cancelled');
    assert.equal(db.store.get('order_tracking/ord-1').events.length, 2);
    const firstWrite = ops.findIndex((o) => o.startsWith('update:'));
    const lastRead = ops.findLastIndex((o) => o.startsWith('get:'));
    assert.ok(lastRead < firstWrite);
  }

  // 2. Two-item order cancellation executes ALL reads before ANY writes
  {
    const db = createMockDb({
      'orders/ord-2': { status: 'Pending', items: [{ id: 'p1', qty: 1 }, { id: 'p2', qty: 3 }] },
      'order_tracking/ord-2': { events: [{ status: 'Pending', note: 'Placed' }] },
      'products/p1': { stock: 4, rev: 2 },
      'products/p2': { stock: 0, rev: 7 },
    });
    const { res, ops } = await runCancel(db, 'ord-2');
    assert.equal(res.restoredItems.length, 2);
    assert.equal(db.store.get('products/p1').stock, 5);
    assert.equal(db.store.get('products/p1').rev, 3);
    assert.equal(db.store.get('products/p2').stock, 3);
    assert.equal(db.store.get('products/p2').rev, 8);
    assert.deepEqual(ops.slice(0, 4).every((o) => o.startsWith('get:')), true);
    assert.deepEqual(ops.slice(4).every((o) => o.startsWith('update:')), true);
  }

  // 3. Repeated product IDs aggregate quantities and read each product once
  {
    assert.deepEqual(
      aggregateOrderRestoreItems([{ id: 'p1', qty: 1 }, { id: 'p2', qty: 2 }, { id: 'p1', qty: 4 }, { id: 'p1', qty: 0 }, { id: '../bad', qty: 5 }]),
      [{ id: 'p1', qty: 5 }, { id: 'p2', qty: 2 }],
    );
    const db = createMockDb({
      'orders/ord-dup': { status: 'Processing', items: [{ id: 'p1', qty: 2 }, { id: 'p2', qty: 1 }, { id: 'p1', qty: 3 }] },
      'order_tracking/ord-dup': { events: [{ status: 'Processing', note: 'Packed' }] },
      'products/p1': { stock: 1, rev: 0 },
      'products/p2': { stock: 10, rev: 4 },
    });
    const { res, ops } = await runCancel(db, 'ord-dup');
    assert.equal(ops.filter((o) => o === 'get:products/p1').length, 1);
    assert.equal(ops.filter((o) => o === 'update:products/p1').length, 1);
    assert.equal(db.store.get('products/p1').stock, 6);
    assert.equal(db.store.get('products/p2').stock, 11);
    assert.equal(res.restoredItems.find((x) => x.id === 'p1').qty, 5);
  }

  // 4. Cancel without stock restoration leaves stock untouched and does not read product docs
  {
    const db = createMockDb({
      'orders/ord-no-restore': { status: 'Confirmed', items: [{ id: 'p1', qty: 2 }] },
      'order_tracking/ord-no-restore': { events: [{ status: 'Confirmed', note: 'OK' }] },
      'products/p1': { stock: 5, rev: 1 },
    });
    const { res, ops } = await runCancel(db, 'ord-no-restore', { restoreStock: false });
    assert.equal(res.stockRestored, false);
    assert.equal(ops.some((o) => o.startsWith('get:products/')), false);
    assert.equal(db.store.get('products/p1').stock, 5);
    assert.equal(db.store.get('orders/ord-no-restore').status, 'Cancelled');
  }

  // 5. Duplicate cancellation does NOT restore stock twice
  {
    const db = createMockDb({
      'orders/ord-dup-cancel': { status: 'Confirmed', items: [{ id: 'p1', qty: 2 }, { id: 'p2', qty: 1 }] },
      'order_tracking/ord-dup-cancel': { events: [{ status: 'Confirmed', note: 'OK' }] },
      'products/p1': { stock: 5, rev: 1 },
      'products/p2': { stock: 2, rev: 3 },
    });
    await runCancel(db, 'ord-dup-cancel', { restoreStock: true });
    assert.equal(db.store.get('products/p1').stock, 7);
    assert.equal(db.store.get('products/p2').stock, 3);
    const second = await runCancel(db, 'ord-dup-cancel', { restoreStock: true });
    assert.equal(second.res.stockRestored, false);
    assert.equal(second.ops.some((o) => o.startsWith('get:products/')), false);
    assert.equal(db.store.get('products/p1').stock, 7);
    assert.equal(db.store.get('products/p2').stock, 3);
  }

  // 6. Missing product document is skipped safely while existing items still restore
  {
    const db = createMockDb({
      'orders/ord-missing': { status: 'Confirmed', items: [{ id: 'p-deleted', qty: 2 }, { id: 'p2', qty: 1 }] },
      'order_tracking/ord-missing': { events: [{ status: 'Confirmed', note: 'OK' }] },
      'products/p2': { stock: 8, rev: 2 },
    });
    const { res } = await runCancel(db, 'ord-missing', { restoreStock: true });
    assert.deepEqual(res.missingProductIds, ['p-deleted']);
    assert.equal(db.store.get('products/p2').stock, 9);
    assert.equal(db.store.get('orders/ord-missing').status, 'Cancelled');
  }

  // 7. Unauthorized customers remain blocked by admin guard in firebase-client.js and Firestore rules
  const [fbClient, fsRules] = await Promise.all([
    fs.readFile(path.join(ROOT, 'js', 'firebase-client.js'), 'utf8'),
    fs.readFile(path.join(ROOT, 'firestore.rules'), 'utf8'),
  ]);
  const adminUpdateBlock = fbClient.slice(fbClient.indexOf('async function adminUpdateOrder('), fbClient.indexOf('async function adminVerifyPayment('));
  assert.ok(adminUpdateBlock.startsWith('async function adminUpdateOrder('));
  assert.ok(adminUpdateBlock.includes('assertActiveAdmin();'), 'adminUpdateOrder must enforce assertActiveAdmin()');
  assert.ok(adminUpdateBlock.includes('executeAdminOrderUpdateTx({'), 'adminUpdateOrder must delegate to executeAdminOrderUpdateTx');
  assert.ok(fsRules.includes("incoming().status == 'Cancelled'") && fsRules.includes("existing().status in ['Pending', 'Payment Verification']"));
  assert.ok(fsRules.includes('isVerifiedUser() &&') && fsRules.includes('isAdmin()'));
});


