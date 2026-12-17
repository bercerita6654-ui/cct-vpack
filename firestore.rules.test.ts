/**
 * Firestore Security Rules Test Specification (Dirty Dozen Adversarial Suite)
 * Verifies all 12 adversarial payloads against PackGuard CCTV Firestore rules.
 */

export const dirtyDozenPayloads = [
  {
    name: '1. Unauthenticated Create',
    path: 'packingOrders/order_unauth',
    auth: null,
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '2. Unverified Email Write',
    path: 'stations/st_unverified',
    auth: { uid: 'user_1', token: { email_verified: false } },
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '3. Identity Spoofing on Create',
    path: 'packingOrders/order_spoof',
    auth: { uid: 'attacker_uid', token: { email_verified: true } },
    data: { ownerId: 'victim_uid', orderNumber: 'ORD-999' },
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '4. Cross-Tenant Station Reference',
    path: 'packingOrders/order_cross_station',
    auth: { uid: 'user_a', token: { email_verified: true } },
    data: { ownerId: 'user_a', stationId: 'station_owned_by_user_b' },
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '5. Orphaned Order Creation',
    path: 'packingOrders/order_orphan',
    auth: { uid: 'user_a', token: { email_verified: true } },
    data: { ownerId: 'user_a', stationId: 'nonexistent_station' },
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '6. Shadow / Ghost Field Injection',
    path: 'stations/st_shadow',
    auth: { uid: 'user_a', token: { email_verified: true } },
    data: { ownerId: 'user_a', isAdmin: true },
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '7. ID Poisoning',
    path: 'stations/invalid$$id',
    auth: { uid: 'user_a', token: { email_verified: true } },
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '8. Resource Exhaustion (Oversized String)',
    path: 'packingOrders/order_huge',
    auth: { uid: 'user_a', token: { email_verified: true } },
    data: { notes: 'x'.repeat(600) },
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '9. Immutable Field Mutation',
    path: 'packingOrders/order_1',
    auth: { uid: 'user_a', token: { email_verified: true } },
    data: { orderNumber: 'ORD-TAMPERED' },
    operation: 'update',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '10. Recording Tamper After Terminal Completion',
    path: 'packingOrders/order_completed',
    auth: { uid: 'user_a', token: { email_verified: true } },
    data: { durationSec: 9999 },
    operation: 'update',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '11. Blanket User List Scraping',
    path: 'users',
    auth: { uid: 'user_a', token: { email_verified: true } },
    operation: 'list',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '12. Unscoped List Query',
    path: 'packingOrders',
    auth: { uid: 'user_a', token: { email_verified: true } },
    query: 'unscoped',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
  },
];
