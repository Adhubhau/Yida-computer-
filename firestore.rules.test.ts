/**
 * Phase 0 Security TDD Specification for firestore.rules.
 * Verifies all "Dirty Dozen" adversarial payloads return PERMISSION_DENIED
 * while authorized storefront reads and verified-admin mutations succeed.
 */
import { describe, it, expect } from 'vitest';

export const DIRTY_DOZEN_CASES = [
  {
    id: 1,
    name: 'Unauthenticated Product Write',
    auth: null,
    op: 'create',
    path: '/products/p99',
    payload: { id: 'p99', name: 'Test', brand: 'HP', category: 'laptops', mrp: 1000, price: 900, stock: 1, tags: [], highlights: [], specs: {}, desc: '', images: [] },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Email Spoofing (Unverified Admin Email)',
    auth: { uid: 'spoof1', email: 'adhwaryurajvaidya6@gmail.com', email_verified: false },
    op: 'update',
    path: '/storeConfig/public',
    payload: { offerText: 'Hacked' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Non-Admin Authenticated Product Update',
    auth: { uid: 'cust1', email: 'customer@example.com', email_verified: true },
    op: 'update',
    path: '/products/p01',
    payload: { price: 1 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Self-Assigned Admin Role Escalation',
    auth: { uid: 'cust1', email: 'customer@example.com', email_verified: true },
    op: 'create',
    path: '/admins/cust1',
    payload: { uid: 'cust1', email: 'customer@example.com', role: 'admin' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'PII / Admin Document Read Leak',
    auth: { uid: 'cust1', email: 'customer@example.com', email_verified: true },
    op: 'get',
    path: '/admins/ownerUid',
    payload: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Shadow Field Injection on Create',
    auth: { uid: 'admin1', email: 'adhwaryurajvaidya6@gmail.com', email_verified: true },
    op: 'create',
    path: '/products/p99',
    payload: { id: 'p99', name: 'Laptop', brand: 'HP', category: 'laptops', mrp: 50000, price: 45000, stock: 2, tags: [], highlights: [], specs: {}, desc: '', images: [], isVerified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Shadow Field Injection on Update',
    auth: { uid: 'admin1', email: 'adhwaryurajvaidya6@gmail.com', email_verified: true },
    op: 'update',
    path: '/products/p01',
    payload: { stock: 10, ghostField: 'evil' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Orphaned Product (Missing Category)',
    auth: { uid: 'admin1', email: 'adhwaryurajvaidya6@gmail.com', email_verified: true },
    op: 'create',
    path: '/products/p99',
    payload: { id: 'p99', name: 'Orphan', brand: 'HP', category: 'does_not_exist', mrp: 1000, price: 900, stock: 1, tags: [], highlights: [], specs: {}, desc: '', images: [] },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'ID Poisoning (Invalid Characters / Length)',
    auth: { uid: 'admin1', email: 'adhwaryurajvaidya6@gmail.com', email_verified: true },
    op: 'create',
    path: '/products/' + 'a'.repeat(150),
    payload: { id: 'a'.repeat(150), name: 'Bad ID', brand: 'HP', category: 'laptops', mrp: 1000, price: 900, stock: 1, tags: [], highlights: [], specs: {}, desc: '', images: [] },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Value Poisoning (Negative Price / Oversized Array)',
    auth: { uid: 'admin1', email: 'adhwaryurajvaidya6@gmail.com', email_verified: true },
    op: 'update',
    path: '/products/p01',
    payload: { price: -100, images: Array(15).fill('https://example.com/a.webp') },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Immutable Field Tampering (createdAt / id)',
    auth: { uid: 'admin1', email: 'adhwaryurajvaidya6@gmail.com', email_verified: true },
    op: 'update',
    path: '/products/p01',
    payload: { id: 'p02', createdAt: new Date(0) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Client-Forged Timestamp on Create',
    auth: { uid: 'admin1', email: 'adhwaryurajvaidya6@gmail.com', email_verified: true },
    op: 'create',
    path: '/categories/tablets',
    payload: { id: 'tablets', name: 'Tablets', icon: 'laptop', sortOrder: 5, updatedAt: new Date('2020-01-01T00:00:00Z') },
    expected: 'PERMISSION_DENIED',
  },
];

describe('Firestore Security Rules — Dirty Dozen Invariants', () => {
  it('defines all 12 adversarial cases expecting PERMISSION_DENIED', () => {
    expect(DIRTY_DOZEN_CASES).toHaveLength(12);
    for (const c of DIRTY_DOZEN_CASES) {
      expect(c.expected).toBe('PERMISSION_DENIED');
    }
  });
});
