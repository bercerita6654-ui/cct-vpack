# Security Specification — PackGuard CCTV

## 1. Data Invariants

1. **User Isolation (`users/{userId}`)**: A user profile document can only be read, created, or updated by the verified owner (`request.auth.uid == userId`), with `allow list: if false` to prevent user enumeration or PII leakage.
2. **Station Ownership (`stations/{stationId}`)**: Every packing station belongs to `ownerId == request.auth.uid`. Queries (`list`) must filter by `resource.data.ownerId == request.auth.uid`.
3. **Order Integrity (`packingOrders/{orderId}`)**: A packing order cannot exist without a valid `stationId` that exists in `/stations/{stationId}` and is owned by `request.auth.uid`. `orderNumber` and `ownerId` are immutable after creation.
4. **Timeline Event Master Gate (`packingOrders/{orderId}/timelineEvents/{eventId}`)**: A timeline event belongs to its parent `packingOrders/{orderId}`, inherits ownership via `get(/databases/$(database)/documents/packingOrders/$(orderId)).data.ownerId == request.auth.uid`, and cannot change `orderId`, `orderNumber`, or `ownerId`.
5. **Temporal Integrity & Strict Payloads**: All `createdAt` fields must equal `request.time` on creation and remain immutable on update; `updatedAt` must equal `request.time` on create/update. Every write enforces `keys().hasAll(...) && keys().hasOnly(...)` on create and `affectedKeys().hasOnly(...)` on update.

## 2. The "Dirty Dozen" Adversarial Payloads

1. **Unauthenticated Create**: Creating a `packingOrders` document when `request.auth == null` -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: Creating a `stations` document when `request.auth.token.email_verified == false` -> `PERMISSION_DENIED`.
3. **Identity Spoofing on Create**: Creating a `packingOrders` document with `ownerId: "victim-uid"` different from `request.auth.uid` -> `PERMISSION_DENIED`.
4. **Cross-Tenant Station Reference**: Creating a `packingOrders` document referencing a `stationId` owned by another user -> `PERMISSION_DENIED`.
5. **Orphaned Order Creation**: Creating a `packingOrders` document with a non-existent `stationId` -> `PERMISSION_DENIED`.
6. **Shadow / Ghost Field Injection**: Creating or updating a `stations` document with an extra field `isAdmin: true` -> `PERMISSION_DENIED`.
7. **ID Poisoning**: Creating a document at `/stations/invalid$$id_over_128_chars...` violating `isValidId()` -> `PERMISSION_DENIED`.
8. **Resource Exhaustion (1MB String)**: Creating a `packingOrders` document with `notes` > 500 chars -> `PERMISSION_DENIED`.
9. **Immutable Field Mutation**: Updating `packingOrders` to change `orderNumber` or `createdAt` -> `PERMISSION_DENIED`.
10. **Recording Tamper After Terminal Completion**: Updating `durationSec` or `startedAtIso` when `existing().status` is already `'completed'` -> `PERMISSION_DENIED`.
11. **Blanket User List Scraping**: Listing `/users` as a signed-in user -> `PERMISSION_DENIED`.
12. **Unscoped List Query**: Listing `/packingOrders` without matching `resource.data.ownerId == request.auth.uid` -> `PERMISSION_DENIED`.
