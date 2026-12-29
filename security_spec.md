# Firestore Security Specification (`GO Live on radio`)

## 1. Data Invariants

1. **Identity & PII Isolation**:
   - A `UserProfile` at `/users/{userId}` may only be created, read, or updated by the authenticated, email-verified user whose `request.auth.uid == userId`.
    - `UserProfile` never stores `email` or `phone`; PII is strictly isolated in `/users/{userId}/private/{docId}` and guarded by both `isOwner(userId)` and a Master Gate lookup on `/users/$(userId)`.
    - `StudioWorkspace` data at `/users/{userId}/studio/{docId}` (`docId == 'workspace'`) is strictly owner-only (`isOwner(userId)` + Master Gate on `/users/$(userId)`), bounds `stations` (`<= 20` maps), validates `workspaceMode in ['live', 'station']`, and uses server timestamps.
    - `uid` and `createdAt` are immutable after creation; `createdAt` and `updatedAt` must equal `request.time`.

2. **Station Ownership & Credential Protection**:
   - Every `HostedStationRecord` at `/hostedStations/{stationId}` belongs to an existing creator (`users/$(request.auth.uid)`), enforces `ownerUid == request.auth.uid`, and is readable/listable/writable/deletable **only** by that owner.
   - `hostingCredentials.sourcePassword` exists only inside `/hostedStations/{stationId}` and never inside `/publicStations/{slug}`.
   - Creating, updating, or deleting a station in `/hostedStations/{stationId}` must atomically synchronize `/publicStations/{slug}` via `existsAfter` / `!existsAfter` batch invariants so no orphaned public or private records can exist.

3. **Schema & Resource Exhaustion Bounds**:
   - All document IDs (`userId`, `docId`, `stationId`, `slug`) must match `^[a-zA-Z0-9_\-]+$` and be at most 128 characters.
   - Every string field enforces strict `.size()` bounds; every array (`playlists <= 25`, `tracks <= 200`, `queueIds <= 200`) enforces bounded lengths and element-type guards.
   - Shadow fields (ghost properties like `isAdmin`, `role`, `sourcePassword` on `publicStations`) are rejected via `keys().hasOnly(...)` and `affectedKeys().hasOnly(...)`.

## 2. The "Dirty Dozen" Attack Payloads

1. **Unauthenticated Write**: Create `/hostedStations/st-1` with `request.auth == null` -> `PERMISSION_DENIED`.
2. **Unverified Email Spoof**: Create `/users/usr-1` with `email_verified: false` -> `PERMISSION_DENIED`.
3. **Owner UID Spoofing**: Authenticated as `usr-attacker`, create `/hostedStations/st-1` with `ownerUid: "usr-victim"` -> `PERMISSION_DENIED`.
4. **Cross-Tenant Station Read / List**: Authenticated as `usr-attacker`, read or list `/hostedStations` belonging to `usr-victim` -> `PERMISSION_DENIED`.
5. **Cross-Tenant PII Read**: Authenticated as `usr-attacker`, read `/users/usr-victim/private/contact` -> `PERMISSION_DENIED`.
6. **Shadow / Ghost Field Injection**: Create `/users/usr-1` with extra field `isAdmin: true` or update `/hostedStations/st-1` with `ownerUid: "usr-other"` -> `PERMISSION_DENIED`.
7. **Secret Leakage into Public Directory**: Create `/publicStations/my-radio` containing `sourcePassword` -> `PERMISSION_DENIED`.
8. **ID Poisoning**: Read or write `/hostedStations/a... (200 chars)` or `/hostedStations/bad$id` -> `PERMISSION_DENIED`.
9. **Client Timestamp Forgery**: Create `/hostedStations/st-1` with backdated `createdAt` not equal to `request.time` -> `PERMISSION_DENIED`.
10. **Immortal Field Tampering**: Update `/hostedStations/st-1` changing `createdAt` or `id` or `slug` -> `PERMISSION_DENIED`.
11. **Array / Payload Exhaustion**: Create `/hostedStations/st-1` with `playlists` length > 25 or non-map element `[ "bad" ]` -> `PERMISSION_DENIED`.
12. **Orphaned Atomic Split Write**: Create `/hostedStations/st-1` without creating `/publicStations/{slug}` in the same atomic batch -> `PERMISSION_DENIED`.
