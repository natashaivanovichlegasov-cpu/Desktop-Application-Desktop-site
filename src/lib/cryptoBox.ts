/**
 * Client-side AES-256-GCM encryption module backed by Web Crypto API.
 * Passwords and derived CryptoKeys are kept strictly in runtime memory
 * and are never persisted to Firestore, localStorage, or sessionStorage.
 */

export const ENCRYPTION_ITERATIONS = 210000;
export const ENCRYPTION_MIN_PASSWORD_LENGTH = 12;
export const ENCRYPTION_MIN_DIGITS = 3;
export const VERIFIER_PLAINTEXT = 'WAZZIMA_CHRONUS_OK_V1';

export interface PasswordValidationResult {
  valid: boolean;
  hasMinLength: boolean;
  hasUppercase: boolean;
  hasLowercase: boolean;
  hasMinDigits: boolean;
  digitCount: number;
  error: string | null;
}

export function validateEncryptionPassword(password: string): PasswordValidationResult {
  const hasMinLength = password.length >= ENCRYPTION_MIN_PASSWORD_LENGTH;
  const hasUppercase = /\p{Lu}/u.test(password);
  const hasLowercase = /\p{Ll}/u.test(password);
  const digitCount = (password.match(/\d/g) ?? []).length;
  const hasMinDigits = digitCount >= ENCRYPTION_MIN_DIGITS;

  const missing: string[] = [];
  if (!hasMinLength) missing.push(`no mínimo ${ENCRYPTION_MIN_PASSWORD_LENGTH} caracteres`);
  if (!hasUppercase) missing.push('pelo menos 1 letra maiúscula');
  if (!hasLowercase) missing.push('pelo menos 1 letra minúscula');
  if (!hasMinDigits) missing.push(`pelo menos ${ENCRYPTION_MIN_DIGITS} números`);

  return {
    valid: missing.length === 0,
    hasMinLength,
    hasUppercase,
    hasLowercase,
    hasMinDigits,
    digitCount,
    error: missing.length > 0 ? `A senha deve conter: ${missing.join(', ')}.` : null,
  };
}

export const WRONG_PASSWORD_MESSAGE =
  'Senha de criptografia incorreta. Os arquivos protegidos não puderam ser abertos.';

export const PASSWORD_SHARING_FORBIDDEN_TITLE =
  'Proibido divulgar sua senha de criptografia';

export const PASSWORD_SHARING_FORBIDDEN_MESSAGE =
  'Nunca informe sua senha de criptografia a ninguém — nem mesmo a um administrador ou burocrata. A divulgação é estritamente proibida e, se a senha for detectada em uma mensagem de contestação ou contato com a administração, a conta será bloqueada automaticamente.';

export const PASSWORD_LEAK_BLOCK_REASON =
  'Bloqueio automático: tentativa de divulgação da senha de criptografia em mensagem de contestação ou contato com a administração.';

export interface EncryptionSetupResult {
  saltBase64: string;
  iterations: number;
  verifierIv: string;
  verifierCiphertext: string;
  key: CryptoKey;
}

export interface EncryptionVerifierProfile {
  saltBase64: string;
  iterations: number;
  verifierIv: string;
  verifierCiphertext: string;
}

export type DecryptResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export type UnlockResult =
  | { ok: true; key: CryptoKey }
  | { ok: false; error: string };

const CHUNK_SIZE = 0x8000;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, i + CHUNK_SIZE);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function deriveKeyFromPassword(
  password: string,
  saltBytes: Uint8Array,
  iterations: number = ENCRYPTION_ITERATIONS
): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return globalThis.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(saltBytes),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptString(
  key: CryptoKey,
  plaintext: string
): Promise<{ iv: string; ciphertext: string }> {
  const ivBytes = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const encryptedBuffer = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(ivBytes) },
    key,
    encoded
  );
  return {
    iv: bytesToBase64(ivBytes),
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuffer)),
  };
}

async function decryptString(
  key: CryptoKey,
  ivBase64: string,
  ciphertextBase64: string
): Promise<string> {
  const ivBytes = base64ToBytes(ivBase64);
  const cipherBytes = base64ToBytes(ciphertextBase64);
  const decryptedBuffer = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(ivBytes) },
    key,
    toArrayBuffer(cipherBytes)
  );
  return new TextDecoder().decode(decryptedBuffer);
}

export async function createEncryptionSetup(
  password: string
): Promise<EncryptionSetupResult> {
  const check = validateEncryptionPassword(password);
  if (!check.valid) {
    throw new Error(check.error || 'A senha de criptografia não atende aos requisitos mínimos.');
  }
  const saltBytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKeyFromPassword(password, saltBytes, ENCRYPTION_ITERATIONS);
  const verifier = await encryptString(key, VERIFIER_PLAINTEXT);

  return {
    saltBase64: bytesToBase64(saltBytes),
    iterations: ENCRYPTION_ITERATIONS,
    verifierIv: verifier.iv,
    verifierCiphertext: verifier.ciphertext,
    key,
  };
}

export async function unlockWithPassword(
  password: string,
  profile: EncryptionVerifierProfile
): Promise<UnlockResult> {
  try {
    const saltBytes = base64ToBytes(profile.saltBase64);
    const iterations =
      Number.isInteger(profile.iterations) &&
      profile.iterations >= 100000 &&
      profile.iterations <= 600000
        ? profile.iterations
        : ENCRYPTION_ITERATIONS;
    const key = await deriveKeyFromPassword(password, saltBytes, iterations);
    const decoded = await decryptString(key, profile.verifierIv, profile.verifierCiphertext);
    if (decoded !== VERIFIER_PLAINTEXT) {
      return { ok: false, error: WRONG_PASSWORD_MESSAGE };
    }
    return { ok: true, key };
  } catch {
    return { ok: false, error: WRONG_PASSWORD_MESSAGE };
  }
}

export async function encryptJson(
  key: CryptoKey,
  value: unknown
): Promise<{ iv: string; ciphertext: string }> {
  return encryptString(key, JSON.stringify(value));
}

export async function decryptJson<T>(
  key: CryptoKey,
  ivBase64: string,
  ciphertextBase64: string
): Promise<DecryptResult<T>> {
  try {
    const plaintext = await decryptString(key, ivBase64, ciphertextBase64);
    return { ok: true, data: JSON.parse(plaintext) as T };
  } catch {
    return { ok: false, error: WRONG_PASSWORD_MESSAGE };
  }
}

const MAX_LEAK_CANDIDATES = 8;

/**
 * Extracts bounded candidate substrings from a user message (appeal or admin contact)
 * that could plausibly contain the account's encryption password.
 * Candidates are checked strictly in memory against the local PBKDF2/AES-GCM verifier
 * and are never logged or transmitted.
 */
export function extractPasswordCandidates(message: string): string[] {
  const seen = new Set<string>();
  const candidates: string[] = [];

  const push = (raw: string | undefined) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (trimmed.length < ENCRYPTION_MIN_PASSWORD_LENGTH || trimmed.length > 256) return;
    if (seen.has(trimmed)) return;
    seen.add(trimmed);
    candidates.push(trimmed);
  };

  // 1. Whole trimmed message (e.g., user pasted only the password)
  const fullTrimmed = message.trim();
  if (fullTrimmed.length >= ENCRYPTION_MIN_PASSWORD_LENGTH && fullTrimmed.length <= 256 && !/\s/.test(fullTrimmed)) {
    push(fullTrimmed);
  }

  // 2. Explicit password-introduction patterns (Portuguese/English)
  const labelRegex = /(?:senha|password|chave|pass)\s*(?:é|e|is|:|=)\s*["'`]?([^\s"'`,;]{12,128})["'`]?/gi;
  let match: RegExpExecArray | null;
  while ((match = labelRegex.exec(message)) !== null) {
    push(match[1]);
    if (candidates.length >= MAX_LEAK_CANDIDATES) return candidates;
  }

  // 3. Quoted substrings that satisfy minimum strength characteristics
  const quoteRegex = /["'`]([^"'`\r\n]{12,128})["'`]/g;
  while ((match = quoteRegex.exec(message)) !== null) {
    const val = match[1].trim();
    if (validateEncryptionPassword(val).valid) {
      push(val);
      if (candidates.length >= MAX_LEAK_CANDIDATES) return candidates;
    }
  }

  // 4. Standalone whitespace-separated tokens matching password strength rules
  const tokens = message.split(/[\s,;()[\]{}<>]+/);
  for (const tok of tokens) {
    if (tok.length < ENCRYPTION_MIN_PASSWORD_LENGTH) continue;
    const cleaned = tok.replace(/^[.!?"'`]+|[.!?"'`]+$/g, '');
    if (validateEncryptionPassword(cleaned).valid) {
      push(cleaned);
      if (candidates.length >= MAX_LEAK_CANDIDATES) return candidates;
    }
  }

  return candidates;
}

/**
 * Checks locally (Zero-Knowledge) whether a free-text appeal/contact message
 * contains the user's real encryption password by testing bounded candidates
 * against the account's AES-256-GCM verifier profile.
 */
export async function detectEncryptionPasswordLeak(
  message: string,
  profile: EncryptionVerifierProfile | null | undefined
): Promise<boolean> {
  if (!profile || !message || !message.trim()) return false;
  const candidates = extractPasswordCandidates(message);
  if (candidates.length === 0) return false;

  for (const candidate of candidates) {
    const res = await unlockWithPassword(candidate, profile);
    if (res.ok) {
      return true;
    }
  }
  return false;
}
