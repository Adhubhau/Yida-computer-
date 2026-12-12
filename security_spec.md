# Security Specification (Phase 0 — Payload-First Security TDD)

## 1. Data Invariants
1. **Default Deny**: Any path not explicitly matched in `firestore.rules` is denied for both reads and writes.
2. **Public Catalog / Admin-Only Writes**: Storefront visitors can read `/storeConfig/public`, `/categories`, `/products`, `/services`, and `/reviews`, but ONLY verified administrators (`request.auth != null && request.auth.token.email_verified == true` and either a bootstrapped admin email or an existing `/admins/{uid}` document) can create, update, or delete catalog documents.
3. **Referential Integrity**: Creating a product in `/products/{productId}` requires its `category` to reference an existing document in `/categories/{categoryId}`.
4. **Immutable Fields**: Document `id` and `createdAt` cannot change on update.
5. **Temporal Integrity**: `createdAt` (on create) and `updatedAt` (on create and update) MUST equal `request.time`.
6. **Bounded Strings & Arrays**: Every string enforces a `.size()` limit; every array (`tags`, `highlights`, `images`) enforces a maximum count and validates element types/sizes.
7. **No Shadow Fields**: Every `create` enforces `hasAll` + `hasOnly`; every `update` uses action-based `affectedKeys().hasOnly(...)` combined with `isValid[Entity](incoming())`.
8. **PII & RBAC Isolation**: `/admins/{userId}` is private (readable only by the matching verified user or an admin; writable only by an existing verified admin). Users cannot self-assign admin privileges.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Product Write**: Anonymous user attempts `create` on `/products/p99` -> `PERMISSION_DENIED`.
2. **Email Spoofing (Unverified Admin Email)**: Authenticated user with `email: "adhwaryurajvaidya6@gmail.com"` and `email_verified: false` attempts `update` on `/storeConfig/public` -> `PERMISSION_DENIED`.
3. **Non-Admin Authenticated Write**: Verified regular user (`user@example.com`) attempts `update` on `/products/p01` -> `PERMISSION_DENIED`.
4. **Self-Assigned Admin Privilege Escalation**: Verified non-admin user attempts `create` on `/admins/{theirUid}` with `{ uid, email, role: "admin" }` -> `PERMISSION_DENIED`.
5. **PII / Admin Enumeration Leak**: Verified non-admin user attempts `get` on `/admins/otherAdminUid` or `list` on `/admins` -> `PERMISSION_DENIED`.
6. **Shadow Field Injection on Create**: Verified admin attempts `create` on `/products/p99` with an extra ghost field `isFeaturedOverride: true` -> `PERMISSION_DENIED`.
7. **Shadow Field Injection on Update**: Verified admin attempts `update` on `/products/p01` adding `secretFlag: true` -> `PERMISSION_DENIED`.
8. **Orphaned Product (Missing Category)**: Verified admin attempts `create` on `/products/p99` referencing non-existent `category: "nonexistent"` -> `PERMISSION_DENIED`.
9. **ID Poisoning / Oversized Document ID**: Verified admin attempts `create` on `/products/<200-char-id>` or `/products/bad$id` -> `PERMISSION_DENIED`.
10. **Value Poisoning / Oversized String & Array**: Verified admin attempts `update` on `/products/p01` with `price: -500`, `name` > 160 chars, or `images` containing 15 entries -> `PERMISSION_DENIED`.
11. **Immutable Field Tampering**: Verified admin attempts `update` on `/products/p01` changing `createdAt` or `id` -> `PERMISSION_DENIED`.
12. **Client-Forged Timestamp**: Verified admin attempts `create` on `/categories/newcat` with a client timestamp instead of `request.time` -> `PERMISSION_DENIED`.
