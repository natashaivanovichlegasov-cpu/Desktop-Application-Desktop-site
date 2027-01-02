# Security Specification — Wazzima Desktop (`dont-play-fool-chronus`)

Display Name: **Don't play fool, Chronus**  
Firestore Database ID: `dont-play-fool-chronus`

## 1. Data Invariants
1. Every document under `/users/{userId}/...` belongs strictly to the authenticated, email-verified user whose `request.auth.uid == userId` and `request.resource.data.ownerId == request.auth.uid`.
2. Unauthenticated users and unverified/malformed emails cannot read, list, create, update, or delete any document.
3. No document ID may exceed 128 characters or contain characters outside `^[a-zA-Z0-9_\-]+$`. Singleton documents are pinned to exact IDs: `encryption/profile`, `staffSecurity/passphrase`, and `settings/desktop`.
4. `ownerId` and `createdAt` are immutable after creation; `createdAt` on create and `updatedAt` on create/update strictly equal `request.time`.
5. Every collection enforces strict allowed keys (`hasAll` + `hasOnly` on create, `affectedKeys().hasOnly(...)` on update), strict format/regex checks (`isValidEmail`, `isValidIpText`, `isValidHashText`, `isValidHttpsUrl`, `isValidBase64Short` for short Base64 fields), and hard length/range caps.
6. **Active-account RBAC**: `isAdmin()` and `isBureaucrat()` verify both `role` AND `status == 'active'` on `userDirectory/{uid}` (except the two verified protected bootstrap bureaucrat emails), so blocked/suspended staff lose all privileged access immediately.
7. **Blocked-account mutation freeze**: `isAccountActive()` blocks `create`/`update`/`delete` on private data (`encryption`, `settings`, `paintAssets`, `cloudNotes`, `cloudBackups`) and `sockpuppetSignals` for blocked/suspended users, while keeping `get` of `encryption/profile` and `blockAppeals` available so users can inspect blocks and submit appeals safely.
8. **Encrypted/plaintext mutual exclusion**: In `settings`, `paintAssets`, `cloudNotes`, and `cloudBackups`, `encrypted == true` strictly forbids leftover plaintext fields, and plaintext mode strictly forbids leftover `iv`/`ciphertext` fields.
9. **Anti-spoofing & integrity**:
   - Case-insensitive verified auth email matching (`emailMatchesAuth`) on `userDirectory`, `userSessions`, `ipFlags`, `auditLogs`, and `blockAppeals`.
   - `userDirectory` enforces monotonic `loginCount` (`+1`, capped at `10000000`), forbids `riskNote`/block fields on active create, forbids `autoBlockMatchedUid == userId`, and validates staff `blockedBy` attribution (`isValidStaffBlockAttribution`).
   - `sockpuppetSignals` binds `signalId` strictly to `ip_<hash>` or `dev_<hash>`.
   - `auditLogs` requires `actorRole == getCallerRole()` and lowercase action pattern `^[a-z0-9_]{2,64}$`.
   - `blockAppeals` binds `handledBy` to the acting admin/bureaucrat email and locks `resolved`/`rejected` appeals so only bureaucrats can reopen/modify them.

## 2. Adversarial "Dirty Dozen" Payloads (All MUST Return `PERMISSION_DENIED`)
1. **Unauthenticated read**: `GET /users/uid1/settings/desktop` with `auth == null`.
2. **Unverified email write**: `CREATE /users/uid1/cloudNotes/n1` with `email_verified: false`.
3. **Cross-user read**: `GET /users/uid2/cloudNotes/n1` as `uid1`.
4. **Cross-user list**: `LIST /users/uid2/paintAssets` as `uid1`.
5. **Owner spoofing**: `CREATE /users/uid1/cloudNotes/n2` with `ownerId: "uid2"`.
6. **Ghost field / Shadow update**: `UPDATE /users/uid1/settings/desktop` adding `{ isAdmin: true }`.
7. **Immutable field overwrite**: `UPDATE /users/uid1/cloudNotes/n1` changing `ownerId` or `createdAt`.
8. **Fake client timestamp**: `CREATE /users/uid1/cloudNotes/n3` with `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time`.
9. **ID poisoning**: `CREATE /users/uid1/cloudNotes/` with ID containing spaces or > 128 chars, or creating `/users/uid1/staffSecurity/fake`.
10. **Mixed plaintext + encrypted envelope**: `CREATE /users/uid1/cloudNotes/n4` with `{ encrypted: true, iv, ciphertext, title: "leak" }`.
11. **Suspended admin escalation**: `UPDATE /userDirectory/u2` or `LIST /userSessions` by an `admin` whose `status == 'suspended'`.
12. **Signal key poisoning & audit role spoof**: `CREATE /sockpuppetSignals/ip_deadbeef` with `signalHash: "otherhash"`, or `CREATE /auditLogs/l1` with `actorRole: "bureaucrat"` as an `admin`.

## 3. Red Team Audit Summary
- **Identity & Role Spoofing**: Blocked by `isOwner(userId)`, `emailMatchesAuth(...)`, `isAdmin()`/`isBureaucrat()` active-status check, `actorRole == getCallerRole()`, and `handledBy`/`blockedBy` attribution checks.
- **Email Spoofing**: Blocked by `request.auth.token.email_verified == true` and `isValidEmail(request.auth.token.email)`.
- **Shadow Update / Ghost Fields**: Blocked by `hasAll` + `hasOnly` on create and `affectedKeys().hasOnly(...)` on update across every collection.
- **Value Poisoning**: Blocked by `isValid[Entity]` on both create and update plus regex guards for emails, IPs/CIDRs, hashes, HTTPS-only `photoURL`, Base64 verifiers/IVs, and audit actions.
- **State Shortcutting & Rollback**: Blocked by monotonic `loginCount`, terminal appeal locking (`resolved`/`rejected` editable only by bureaucrats), and mutual exclusion between encrypted envelopes and plaintext fields.
- **Protected Bootstrap Bureaucrats**: `natashaivanovichlegasov@gmail.com` and `pedrohenriquecardonaperes@gmail.com` (with `email_verified == true`) can never be blocked, suspended, or demoted.
- **PII Isolation**: User files stay strictly under owner-only subcollections; `staffSecurity/passphrase` requires both `isOwner` and active `isAdmin()` with `allow list: if false` and `allow delete: if false`.
