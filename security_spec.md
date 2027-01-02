# Security Specification — Wazzima Desktop (`dont-play-fool-chronus`)

Display Name: **Don't play fool, Chronus**  
Firestore Database ID: `dont-play-fool-chronus`

## 1. Data Invariants
1. Every document under `/users/{userId}/...` belongs strictly to the authenticated, email-verified user whose `request.auth.uid == userId` and `request.resource.data.ownerId == request.auth.uid`.
2. Unauthenticated users and unverified/malformed emails cannot read, list, create, update, or delete any document.
3. No document ID may exceed 128 characters or contain characters outside `^[a-zA-Z0-9_\-]+$`. Singleton documents are pinned to exact IDs: `encryption/profile`, `staffSecurity/passphrase`, and `settings/desktop` (with `allow list: if false` on all three).
4. `ownerId` and `createdAt` are immutable after creation; `createdAt` on create and `updatedAt` on create/update strictly equal `request.time`.
5. Every collection enforces strict allowed keys (`hasAll` + `hasOnly` on create, `affectedKeys().hasOnly(...)` on update), strict format/regex checks (`isValidEmail`, structural `isValidIpOrCidr`, `isValidHashText`, `isValidHexHash`, `isValidHttpsUrl`, `isValidBase64Short`, multiline-safe `isValidShortText`), and hard length/range caps.
6. **Active-account RBAC & peer protection**: `isAdmin()` and `isBureaucrat()` verify both `role` AND `status == 'active'` on `userDirectory/{uid}` (except the two verified protected bootstrap bureaucrat emails). Regular `admin` accounts can only moderate `role == 'user'` accounts — only `bureaucrat` accounts can suspend, block, or promote/demote admins.
7. **Blocked-account freeze**: `isAccountActive()` blocks `create`/`update`/`delete` on private collections and `sockpuppetSignals` for blocked/suspended accounts; blocked users also cannot alter their `displayName` or `photoURL` during login telemetry retries. `get` of `encryption/profile` and `blockAppeals` remains available so blocked users can view reasons and submit appeals safely.
8. **Encryption hardening**: `iterations` requires `210000..600000`, short Base64 fields enforce strict lengths (`salt >= 20`, `iv >= 12`, `verifier >= 32`), `encryption/profile` cannot be downgraded from `enabled: true` back to `false`, `databaseLabel` is pinned to `"Don't play fool, Chronus"`, and encrypted vs. plaintext fields are mutually exclusive on `settings`, `paintAssets`, `cloudNotes`, and `cloudBackups`.
9. **Anti-spoofing & integrity**:
   - Case-insensitive verified auth email matching (`emailMatchesAuth`).
   - `userDirectory`: monotonic `loginCount` (`+1`, capped at `10000000`), forbids `riskNote`/block fields on active create, forbids `autoBlockMatchedUid == userId`, requires empty `blockReason`/`blockedBy` when active and non-empty `blockReason` when blocked/suspended, and validates staff `blockedBy` attribution.
   - `userSessions`: enforces `^sess_[a-z0-9_]{6,64}$`, structural IP/CIDR, `>= 8`-char hashes, and non-empty `userAgent`.
   - `sockpuppetSignals`: enforces lowercase hex hash (`^[0-9a-f]{8,64}$`) bound strictly to `ip_<hash>` / `dev_<hash>`; only bureaucrats can delete a protected bureaucrat signal.
   - `auditLogs`: finite allowlist of 19 actions, `actorRole == getCallerRole()`, `user_role_change` restricted to bureaucrats, `staff_passphrase_*` locked to `targetType == 'system'` and `targetId == request.auth.uid`, and `targetType == 'user'` constrained to `isValidId(targetId)`.
   - `blockAppeals`: enforces `^app_[a-z0-9_]{6,64}$`, restricts `kind == 'block_appeal'` to non-active accounts, binds `handledBy` to acting staff email, enforces monotonic transitions (`open` → `reviewing` → `resolved`/`rejected`), and locks terminal states so only bureaucrats can reopen/modify them.
10. **Denial-of-Wallet evaluation order**: All single-document operations evaluate `isVerifiedUser()` and `isValidId()` before any `get()`/`exists()` RBAC or status lookup.

## 2. Adversarial "Dirty Dozen" Payloads (All MUST Return `PERMISSION_DENIED`)
1. **Unauthenticated read / unverified email**: Any request with `auth == null` or `email_verified == false`.
2. **Cross-user access**: `GET`/`LIST` `/users/uid2/cloudNotes` as `uid1`.
3. **Owner/email spoofing**: `CREATE` with `ownerId: "uid2"` or mismatched `email`.
4. **Shadow fields & ID poisoning**: Extra ghost fields, spaces/junk in IDs, or non-singleton IDs like `/users/uid1/staffSecurity/fake` or `/users/uid1/encryption/alt`.
5. **Mixed plaintext + encrypted envelope**: `CREATE /users/uid1/cloudNotes/n4` with `{ encrypted: true, iv, ciphertext, title: "leak" }`.
6. **Encryption / PBKDF2 downgrade**: `UPDATE /users/uid1/encryption/profile` from `enabled: true` to `false`, or `iterations: 100000`.
7. **Suspended admin escalation**: `UPDATE /userDirectory/u2` or `LIST /userSessions` by an `admin` with `status == 'suspended'`.
8. **Admin-vs-admin sabotage**: `UPDATE /userDirectory/admin2` by peer `admin1` setting `status: 'blocked'`.
9. **Signal key poisoning & bureaucrat signal delete**: `CREATE /sockpuppetSignals/ip_deadbeef` with `signalHash: "01234567"`, or non-bureaucrat deleting a protected bureaucrat signal.
10. **Forged audit log**: `CREATE /auditLogs/l1` with unknown `action: "fake"`, `actorRole: "bureaucrat"` as an `admin`, or `staff_passphrase_rotate` targeting another UID.
11. **Malformed IP/CIDR or whitespace-only text**: `ipFlags` with `ipOrPrefix: "::::"` or `reason: "   \n  "`, or `blockAppeals` with blank `message`.
12. **Appeal state bypass**: Active user submitting `kind: "block_appeal"`, or non-bureaucrat reopening a `resolved`/`rejected` appeal.

## 3. Red Team Audit Summary
- **Identity, Role & Peer Protection**: Enforced by `isOwner`, `emailMatchesAuth`, active-status `isAdmin()`/`isBureaucrat()`, `existing().role == 'user'` for regular admin moderation, `actorRole == getCallerRole()`, and `handledBy`/`blockedBy` attribution checks.
- **Zero-Read Ordering**: Rejects unauthenticated and malformed-ID requests before performing Firestore document lookups.
- **State & Cryptographic Integrity**: Enforces monotonic `loginCount`, encryption downgrade lock, PBKDF2 210k floor, mutual exclusion between cipher envelopes and plaintext, pinned `databaseLabel`, finite audit action allowlist, and monotonic/terminal appeal transitions.
- **Protected Bootstrap Bureaucrats**: `natashaivanovichlegasov@gmail.com` and `pedrohenriquecardonaperes@gmail.com` (with `email_verified == true`) can never be blocked, suspended, or demoted, and their hashed signals can only be deleted by a bureaucrat.
