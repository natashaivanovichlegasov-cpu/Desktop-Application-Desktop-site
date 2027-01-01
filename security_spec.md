# Security Specification — Wazzima Desktop (`dont-play-fool-chronus`)

Display Name: **Don't play fool, Chronus**  
Firestore Database ID: `dont-play-fool-chronus`

## 1. Data Invariants
1. Every document under `/users/{userId}/...` belongs strictly to the authenticated, email-verified user whose `request.auth.uid == userId` and `request.resource.data.ownerId == request.auth.uid`.
2. Unauthenticated users and unverified emails cannot read, list, create, update, or delete any document.
3. No document ID may exceed 128 characters or contain characters outside `^[a-zA-Z0-9_\-]+$`.
4. `ownerId` and `createdAt` are immutable after creation.
5. `createdAt` on create and `updatedAt` on create/update must strictly equal `request.time`.
6. Every collection enforces strict allowed keys (`hasAll` + `hasOnly` on create, `affectedKeys().hasOnly(...)` on update) and hard length/range caps on every field.

## 2. Adversarial "Dirty Dozen" Payloads (All MUST Return `PERMISSION_DENIED`)
1. **Unauthenticated read**: `GET /users/uid1/settings/desktop` with `auth == null`.
2. **Unverified email write**: `CREATE /users/uid1/cloudNotes/n1` with `email_verified: false`.
3. **Cross-user read**: `GET /users/uid2/cloudNotes/n1` as `uid1`.
4. **Cross-user list**: `LIST /users/uid2/paintAssets` as `uid1`.
5. **Owner spoofing**: `CREATE /users/uid1/cloudNotes/n2` with `ownerId: "uid2"`.
6. **Ghost field / Shadow update**: `UPDATE /users/uid1/settings/desktop` adding `{ isAdmin: true }`.
7. **Immutable field overwrite**: `UPDATE /users/uid1/cloudNotes/n1` changing `ownerId` or `createdAt`.
8. **Fake client timestamp**: `CREATE /users/uid1/cloudNotes/n3` with `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time`.
9. **ID poisoning**: `CREATE /users/uid1/cloudNotes/` with ID containing spaces or > 128 chars.
10. **Invalid enum value**: `UPDATE /users/uid1/settings/desktop` with `{ theme: "neon" }`.
11. **Oversized string payload**: `CREATE /users/uid1/cloudBackups/b1` with `title` length > 140 chars or `payloadJson` > 700000 chars.
12. **Blanket root write**: `WRITE /global/config` as any signed-in user.

## 3. Red Team Audit Summary
- **Identity Spoofing**: Blocked by `isOwner(userId)` and `data.ownerId == request.auth.uid` on create/update/list.
- **Email Spoofing**: Blocked by `request.auth.token.email_verified == true`.
- **Shadow Update / Ghost Fields**: Blocked by `hasAll` + `hasOnly` on create and `affectedKeys().hasOnly(...)` on update.
- **Value Poisoning**: Blocked because `isValid[Entity](incoming())` runs on BOTH create and update.
- **PII Isolation**: No email/phone/address stored in any shared path; all records reside strictly inside private owner-only subcollections.
- **Client-Side Encryption Profile (`/users/{userId}/encryption/{profileId}`)**: Cannot be deleted (`allow delete: if false`). When `enabled == true`, requires PBKDF2 salt, iteration count (`100000..600000`), and AES-256-GCM verifier blob; when `enabled == false`, forbids leftover salt/verifier fields. Raw passwords and derived keys are never stored in Firestore or browser storage.
- **Encrypted Envelopes**: `settings`, `paintAssets`, `cloudNotes`, and `cloudBackups` validate either strict plaintext fields OR `{ encrypted: true, iv, ciphertext }` envelopes with size bounds.

