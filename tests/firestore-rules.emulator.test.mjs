// Genuine Firebase Security Rules emulator test suite for Yida Computers.
// Run with Java 11+ installed via: npm run test:emulator
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} from '@firebase/rules-unit-testing';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import { ref, uploadBytes, getBytes, listAll, deleteObject } from 'firebase/storage';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const PROJECT_ID = 'gen-lang-client-0182607708';
const ADMIN_EMAIL = 'adhwaryurajvaidya6@gmail.com';
const RANDOM_EMAIL = 'random-customer@example.com';

const GOOGLE_ADMIN_TOKEN = {
  email: ADMIN_EMAIL,
  email_verified: true,
  firebase: { sign_in_provider: 'google.com' },
};

const PASSWORD_PROVIDER_TOKEN = {
  email: ADMIN_EMAIL,
  email_verified: true,
  firebase: { sign_in_provider: 'password' },
};

const GOOGLE_NON_ADMIN_TOKEN = {
  email: RANDOM_EMAIL,
  email_verified: true,
  firebase: { sign_in_provider: 'google.com' },
};

let testEnv;

test.before(async () => {
  const [firestoreRules, storageRules] = await Promise.all([
    fs.readFile(path.join(ROOT, 'firestore.rules'), 'utf8'),
    fs.readFile(path.join(ROOT, 'storage.rules'), 'utf8'),
  ]);

  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: firestoreRules,
      host: '127.0.0.1',
      port: 8080,
    },
    storage: {
      rules: storageRules,
      host: '127.0.0.1',
      port: 9199,
    },
  });
});

test.after(async () => {
  if (testEnv) await testEnv.cleanup();
});

test.beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.clearStorage();
});

function validProductPayload(overrides = {}) {
  return {
    id: 'p-test-1',
    sku: 'YIDA-TEST-01',
    name: 'HP Pavilion 15',
    brand: 'HP',
    category: 'laptops',
    mrp: 65000,
    price: 54990,
    stock: 5,
    tags: ['bestseller'],
    highlights: ['16GB RAM'],
    specs: { CPU: 'i5' },
    desc: 'Reliable everyday laptop',
    ram: 16,
    ssd: 512,
    images: ['img/p/p01-1.webp'],
    rev: 1,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

function validStoreConfigPayload(overrides = {}) {
  return {
    shopName: 'Yida Computers',
    shortName: 'Yida Computers',
    brandSubtitle: 'Yida · By Intus Infotech',
    firmName: 'Intus Infotech',
    gstin: '27ADEPW8378E1ZY',
    tagline: 'Laptops & Desktops',
    phone: '9921949444',
    servicePhone: '9607949444',
    whatsapp: '919921949444',
    whatsappCatalog: 'https://wa.me/c/919921949444',
    address: '',
    mapQuery: '',
    timing: '',
    instagram: '',
    heroKicker: 'Yida Computers',
    heroTitle: 'Quality PCs',
    heroSub: 'Sales & Service',
    offerText: '',
    offerActive: false,
    showOutOfStock: true,
    lowStockAt: 3,
    version: 1,
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

test('Firestore: public can read catalog, non-Google providers and non-admins are denied, and self-escalation on /admins is blocked', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'categories', 'laptops'), {
      id: 'laptops',
      name: 'Laptops',
      icon: 'laptop',
      sortOrder: 0,
      updatedAt: Timestamp.now(),
    });
    await setDoc(doc(db, 'products', 'p-test-1'), {
      ...validProductPayload(),
      createdAt: Timestamp.fromMillis(1700000000000),
      updatedAt: Timestamp.now(),
    });
  });

  // Unauthenticated read allowed on products/categories
  const guestDb = testEnv.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(guestDb, 'products', 'p-test-1')));
  await assertSucceeds(getDoc(doc(guestDb, 'categories', 'laptops')));

  // Unauthenticated write denied
  await assertFails(setDoc(doc(guestDb, 'products', 'p-guest'), validProductPayload({ id: 'p-guest' })));
  await assertFails(deleteDoc(doc(guestDb, 'products', 'p-test-1')));

  // Non-Google sign_in_provider MUST fail even with owner email
  const passwordDb = testEnv.authenticatedContext('owner-pw', PASSWORD_PROVIDER_TOKEN).firestore();
  await assertFails(setDoc(doc(passwordDb, 'products', 'p-pw'), validProductPayload({ id: 'p-pw' })));

  // Authenticated Google non-admin cannot write catalog or escalate self to /admins
  const userDb = testEnv.authenticatedContext('user-1', GOOGLE_NON_ADMIN_TOKEN).firestore();
  await assertFails(setDoc(doc(userDb, 'products', 'p-user'), validProductPayload({ id: 'p-user' })));
  await assertFails(setDoc(doc(userDb, 'admins', 'user-1'), {
    uid: 'user-1',
    email: RANDOM_EMAIL,
    role: 'admin',
    createdAt: serverTimestamp(),
  }));
});

test('Firestore: verified Google Admin can CRUD products & settings, createdAt is immutable, and SVG/base64/http-instagram/>10 images are rejected', async () => {
  const adminDb = testEnv.authenticatedContext('owner-1', GOOGLE_ADMIN_TOKEN).firestore();

  // Valid StoreConfig with HTTPS instagram succeeds; http:// instagram fails
  await assertSucceeds(setDoc(doc(adminDb, 'storeConfig', 'public'), validStoreConfigPayload()));
  await assertFails(setDoc(doc(adminDb, 'storeConfig', 'public'), validStoreConfigPayload({ instagram: 'http://instagram.com/yida' })));
  await assertSucceeds(setDoc(doc(adminDb, 'storeConfig', 'public'), validStoreConfigPayload({ instagram: 'https://instagram.com/yidacomputers' })));

  // Create category first
  await assertSucceeds(setDoc(doc(adminDb, 'categories', 'laptops'), {
    id: 'laptops',
    name: 'Laptops',
    icon: 'laptop',
    sortOrder: 0,
    updatedAt: serverTimestamp(),
  }));

  // Create valid product succeeds
  await assertSucceeds(setDoc(doc(adminDb, 'products', 'p-test-1'), validProductPayload()));

  // Read back persisted createdAt
  const snap = await getDoc(doc(adminDb, 'products', 'p-test-1'));
  const origCreatedAt = snap.data().createdAt;

  // Update preserving createdAt succeeds
  await assertSucceeds(updateDoc(doc(adminDb, 'products', 'p-test-1'), {
    stock: 9,
    rev: 2,
    updatedAt: serverTimestamp(),
  }));

  // Mutating createdAt MUST fail
  await assertFails(setDoc(doc(adminDb, 'products', 'p-test-1'), {
    ...validProductPayload(),
    createdAt: Timestamp.fromMillis(origCreatedAt.toMillis() + 60000),
  }));

  // Base64 data URL and remote SVG image MUST fail
  await assertFails(setDoc(doc(adminDb, 'products', 'p-bad-b64'), validProductPayload({
    id: 'p-bad-b64',
    images: ['data:image/jpeg;base64,/9j/4AAQSkZJRg=='],
  })));
  await assertFails(setDoc(doc(adminDb, 'products', 'p-bad-svg'), validProductPayload({
    id: 'p-bad-svg',
    images: ['https://cdn.example.com/vector.svg'],
  })));

  // More than 10 images MUST fail
  await assertFails(setDoc(doc(adminDb, 'products', 'p-too-many'), validProductPayload({
    id: 'p-too-many',
    images: Array.from({ length: 11 }, (_, i) => `https://cdn.example.com/img-${i}.webp`),
  })));
});

test('Firestore: /importLogs allows admin create/read, bounds errorsSample item lengths, and denies non-admin access plus update/delete', async () => {
  const adminDb = testEnv.authenticatedContext('owner-1', GOOGLE_ADMIN_TOKEN).firestore();
  const guestDb = testEnv.unauthenticatedContext().firestore();

  const logPayload = {
    id: 'imp-123',
    fileName: 'catalog.xlsx',
    format: 'xlsx',
    totalRows: 10,
    createdCount: 6,
    updatedCount: 4,
    skippedCount: 0,
    failedCount: 0,
    imagesUploaded: 8,
    errorsSample: ['Row 3: missing price'],
    adminEmail: ADMIN_EMAIL,
    createdAt: serverTimestamp(),
  };

  await assertSucceeds(setDoc(doc(adminDb, 'importLogs', 'imp-123'), logPayload));
  await assertSucceeds(getDoc(doc(adminDb, 'importLogs', 'imp-123')));
  await assertFails(getDoc(doc(guestDb, 'importLogs', 'imp-123')));
  await assertFails(updateDoc(doc(adminDb, 'importLogs', 'imp-123'), { createdCount: 99 }));
  await assertFails(deleteDoc(doc(adminDb, 'importLogs', 'imp-123')));

  // Oversized individual errorsSample entry (>240 chars) MUST fail
  await assertFails(setDoc(doc(adminDb, 'importLogs', 'imp-bad'), {
    ...logPayload,
    id: 'imp-bad',
    errorsSample: ['x'.repeat(241)],
  }));
});

test('Storage: public GET allowed on product images, public LIST & draft GET denied, non-Google provider rejected, and MIME/ext mismatch blocked', async () => {
  const adminStorage = testEnv.authenticatedContext('owner-1', GOOGLE_ADMIN_TOKEN).storage();
  const passwordStorage = testEnv.authenticatedContext('owner-pw', PASSWORD_PROVIDER_TOKEN).storage();
  const userStorage = testEnv.authenticatedContext('user-1', GOOGLE_NON_ADMIN_TOKEN).storage();
  const guestStorage = testEnv.unauthenticatedContext().storage();

  const okBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

  // Admin valid JPEG upload with matching .jpg extension succeeds
  const validRef = ref(adminStorage, 'products/p01/photo-1.jpg');
  await assertSucceeds(uploadBytes(validRef, okBytes, { contentType: 'image/jpeg' }));

  // Admin upload to draft folder succeeds, but public GET on draft is DENIED
  await assertSucceeds(uploadBytes(ref(adminStorage, 'products/draft/temp-1.jpg'), okBytes, { contentType: 'image/jpeg' }));
  await assertFails(getBytes(ref(guestStorage, 'products/draft/temp-1.jpg')));

  // Public storefront GET succeeds on published product image, while public LIST is DENIED
  await assertSucceeds(getBytes(ref(guestStorage, 'products/p01/photo-1.jpg')));
  await assertFails(listAll(ref(guestStorage, 'products/p01')));
  await assertFails(listAll(ref(guestStorage, 'products/draft')));

  // Authorized Google Admin LIST succeeds
  await assertSucceeds(listAll(ref(adminStorage, 'products/p01')));

  // Non-Google provider upload denied even with owner email
  await assertFails(uploadBytes(ref(passwordStorage, 'products/p01/photo-pw.jpg'), okBytes, { contentType: 'image/jpeg' }));

  // Non-admin upload & delete denied
  await assertFails(uploadBytes(ref(userStorage, 'products/p01/photo-2.jpg'), okBytes, { contentType: 'image/jpeg' }));
  await assertFails(deleteObject(ref(userStorage, 'products/p01/photo-1.jpg')));

  // MIME/extension mismatch denied even for admin (image/jpeg saved as .png)
  await assertFails(uploadBytes(ref(adminStorage, 'products/p01/mismatch.png'), okBytes, { contentType: 'image/jpeg' }));

  // Disallowed MIME (SVG) & oversized (>2MB) upload denied even for admin
  await assertFails(uploadBytes(ref(adminStorage, 'products/p01/xss.svg'), okBytes, { contentType: 'image/svg+xml' }));
  const oversized = new Uint8Array(2 * 1024 * 1024 + 10);
  await assertFails(uploadBytes(ref(adminStorage, 'products/p01/huge.jpg'), oversized, { contentType: 'image/jpeg' }));

  // Unmatched private path denied
  await assertFails(uploadBytes(ref(adminStorage, 'private/secret.jpg'), okBytes, { contentType: 'image/jpeg' }));

  // Admin delete on valid filename succeeds; invalid filename fails
  await assertSucceeds(deleteObject(validRef));
  await assertFails(deleteObject(ref(adminStorage, 'products/p01/bad.svg')));
});

test('Firestore: /customers isolates PII per UID, blocks unauthenticated and cross-customer access, prevents role escalation, and allows verified Google Admin access', async () => {
  const custAUid = 'Wl0OrkzMMqO1oCBMZg3QzdS4vvR2';
  const custBUid = 'cust-other-uid-999';
  const custADb = testEnv.authenticatedContext(custAUid, {
    email: 'customer-a@example.com',
    email_verified: true,
    firebase: { sign_in_provider: 'password' },
  }).firestore();
  const custBDb = testEnv.authenticatedContext(custBUid, {
    email: 'customer-b@example.com',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' },
  }).firestore();
  const adminDb = testEnv.authenticatedContext('owner-1', GOOGLE_ADMIN_TOKEN).firestore();
  const guestDb = testEnv.unauthenticatedContext().firestore();

  const validCustomer = (uid, email, overrides = {}) => ({
    uid,
    name: 'Test Customer',
    email,
    phone: '9921949444',
    provider: 'password',
    addresses: [],
    wishlist: [],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  });

  // 1. Customer cannot create another customer's profile or inject role/isAdmin
  await assertFails(setDoc(doc(custADb, 'customers', custBUid), validCustomer(custBUid, 'customer-a@example.com')));
  await assertFails(setDoc(doc(custADb, 'customers', custAUid), validCustomer(custAUid, 'customer-a@example.com', { role: 'admin' })));
  await assertFails(setDoc(doc(custADb, 'customers', custAUid), validCustomer(custAUid, 'customer-a@example.com', { isAdmin: true })));

  // 2. Customer creates and reads own profile (PASS)
  await assertSucceeds(setDoc(doc(custADb, 'customers', custAUid), validCustomer(custAUid, 'customer-a@example.com')));
  await assertSucceeds(getDoc(doc(custADb, 'customers', custAUid)));

  // 3. Customer cannot assign admin role on update (DENIED)
  await assertFails(updateDoc(doc(custADb, 'customers', custAUid), { role: 'admin', updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(custADb, 'customers', custAUid), { isAdmin: true, updatedAt: serverTimestamp() }));

  // 4. Customer updates own profile safely (PASS)
  await assertSucceeds(updateDoc(doc(custADb, 'customers', custAUid), { name: 'Updated Customer', updatedAt: serverTimestamp() }));

  // 5. Customer reads another customer's profile (DENIED)
  await assertFails(getDoc(doc(custBDb, 'customers', custAUid)));
  await assertFails(updateDoc(doc(custBDb, 'customers', custAUid), { name: 'Hijacked', updatedAt: serverTimestamp() }));

  // 6. Unauthenticated read (DENIED)
  await assertFails(getDoc(doc(guestDb, 'customers', custAUid)));

  // 7. Verified Google Admin can read and manage customer profile (PASS)
  await assertSucceeds(getDoc(doc(adminDb, 'customers', custAUid)));
  await assertSucceeds(updateDoc(doc(adminDb, 'customers', custAUid), { phone: '9607949444', updatedAt: serverTimestamp() }));
});

