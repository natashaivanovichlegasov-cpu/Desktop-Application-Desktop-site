# Security Summary

**Reviewed Files**: 10 (`server.ts`, `serverSecurity.ts`, `vite.config.ts`, `index.html`, `src/lib/docsCodec.ts`, `src/components/DocsEditorWindow.tsx`, `src/components/AuthGateScreen.tsx`, `src/lib/cryptoBox.ts`, `src/lib/localGallery.ts`, `src/lib/safety.ts`)
**Issues Resolved**: 4

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Stored HTML Sanitization | `src/lib/docsCodec.ts` | 501 | Documents and revisions loaded from `localStorage` were returned without passing through `sanitizeDocHtml`. | Medium | Fixed | Applied `sanitizeDocHtml` on loaded `contentHtml` and revision entries, and stripped unsafe `style` values (`expression(`, `javascript:`, `vbscript:`, `url(`, `@import`), `background`/`poster`/`data`/`ping` attributes, and added `rel="noopener noreferrer"` on `target="_blank"` links. |
| Editor HTML Assignment | `src/components/DocsEditorWindow.tsx` | 337, 762 | Switching documents or restoring snapshots assigned HTML directly to `innerHTML` without re-sanitizing. | Medium | Fixed | Wrapped both assignments in `sanitizeDocHtml(...)` before inserting into the editor DOM. |
| Missing HTTP Security Headers | `server.ts` / `serverSecurity.ts` | 66–70 | Express did not send standard Helmet security headers (`CSP`, `nosniff`, `Referrer-Policy`, `COOP`, `Permissions-Policy`, `HSTS` in prod). | Medium | Fixed | Added `createHelmetMiddleware` (configured for iframe previews and Google Sign-In popups) and `permissionsPolicyMiddleware` on every response. |
| Dictionary Proxy Rate Limit | `server.ts` | 127 | `/api/dictionary` had caching and input sanitization, but no per-IP request throttling. | Low | Fixed | Added `createRateLimiter` (60 requests/min per IP with `429` JSON response and `Retry-After` header). |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Dependency Audit | `package.json` / `bun.lock` | `bun audit` checked 612 packages with 0 vulnerabilities. |
| Client-Side Encryption | `src/lib/cryptoBox.ts` | PBKDF2-HMAC-SHA256 (210,000 iterations, random 16-byte salt) + AES-256-GCM (random 12-byte IV), 12-character minimum password, non-extractable keys held only in memory. |
| Per-Account Isolation | `src/lib/localGallery.ts` / `firestore.rules` | Browser storage keys and Firestore paths are strictly scoped to the authenticated, email-verified user ID. |
| Path Confinement | `serverSecurity.ts` / `server.ts` | `/music/*` blocks traversal (`..`, `%2e%2e`), backslashes, null bytes, dotfiles, and non-`.mp3` files; verified with `realpathSync` and `path.relative`. |
| Vite Dev Exposure | `vite.config.ts` | Denies serving `.env*`, `*.rules`, `server.ts`, `serverSecurity.ts`, `security_spec.md`, `firebase-blueprint.json`, test configs, and keys. |
| Safe URL Handling | `src/lib/safety.ts` | Allows only `http:`, `https:`, `mailto:`, relative `/`, and `#` links; rejects `javascript:`, `data:`, `vbscript:`, and `ftp:`. |

## PoC Verification

### Stored Document HTML Script & Style Injection
#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsanitized HTML Rendering |
| Impact | Medium |
| Affected File | `src/lib/docsCodec.ts:468-515`, `src/components/DocsEditorWindow.tsx:337,762` |
| Test Scenario | `<script>alert('xss')</script><svg onload="alert(1)"><p onclick="alert(1)" style="background:url(javascript:alert(1))">Texto seguro</p><a href="javascript:alert(2)" target="_blank">Link</a>` |

#### How It Was Fixed
Extended `sanitizeDocHtml` to strip dangerous tags, event handlers, unsafe CSS declarations, and unsafe link/media attributes, enforce `rel="noopener noreferrer"` on external links, and invoke it on load and before `innerHTML` writes.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Untrusted HTML enters `loadStoredDocs()` or `handleRestoreSnapshot()` | Passed to `sanitizeDocHtml()` |
| 2 | `sanitizeDocHtml` strips `<script>`, `<iframe>`, `<svg>`, `on*`, `javascript:`, unsafe `style` values, and sets `rel="noopener noreferrer"` | Malicious nodes and attributes removed |
| 3 | Output is written into editor DOM (`tests/unit/docsSanitizer.test.ts`) | **Handled Safely** |

#### Conclusion
**Fix Verified** - Automated Vitest tests confirm dangerous tags, handlers, and unsafe URLs are stripped while safe formatting remains intact.

### Missing HTTP Security Headers & Music Path Traversal
#### Summary
| Field | Value |
|---|---|
| Issue Type | HTTP Hardening & Path Traversal |
| Impact | Medium |
| Affected File | `serverSecurity.ts`, `server.ts` |
| Test Scenario | Requests to `/api/health`, `/`, `/music/..%2f..%2fpackage.json`, `/music/%2e%2e/%2e%2e/server.ts`, `/music/.env`, `/music/test.js` |

#### How It Was Fixed
Added Helmet security headers (`nosniff`, `COOP: same-origin-allow-popups`, `Referrer-Policy`, `CSP`, `HSTS` in prod, `Permissions-Policy`), kept iframe compatibility (`frameguard: false`), added per-IP rate limiting on `/api/dictionary`, and unified `/music` traversal checks into `isSafeMusicRelPath`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request reaches Express middleware stack | Helmet and `Permissions-Policy` headers attached; `X-Powered-By` stripped |
| 2 | Traversal or dotfile request hits `/music` guard (`isSafeMusicRelPath`) or Vite `fs.deny` | Returns HTTP `403` or `404` with no file contents |
| 3 | Excess `/api/dictionary` requests exceed 60/min per IP | Returns HTTP `429` with `Retry-After` header |

#### Conclusion
**Fix Verified** - Both Vitest unit tests and Playwright HTTP tests confirm headers are emitted and traversal/rate-limit safeguards block abuse.
