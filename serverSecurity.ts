import crypto from 'crypto';
import net from 'net';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import helmet from 'helmet';
import path from 'path';

export interface DictApiSense {
  meaning: string;
  register?: string;
}

export interface DictApiEntry {
  word: string;
  partOfSpeech: string;
  etymology: string;
  definitions: DictApiSense[];
  source: 'dicionario-aberto';
}

export function isInsideRoot(target: string, root: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function decodePathSafely(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function isSafeMusicRelPath(rawPath: string): string | null {
  const decoded = decodePathSafely(rawPath || '/');
  if (!decoded || decoded.includes('\0') || decoded.includes('\\')) {
    return null;
  }
  if (!/\.mp3$/i.test(decoded)) {
    return null;
  }
  const rel = decoded.replace(/^\/+/, '');
  const segments = rel.split('/');
  if (
    segments.length === 0 ||
    segments.some((seg) => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))
  ) {
    return null;
  }
  return rel;
}

export function toSafeText(raw: string, maxLen: number): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function parseDicionarioAbertoXml(xml: string, fallbackWord: string): DictApiEntry[] {
  const entries: DictApiEntry[] = [];
  const entryMatches =
    xml.match(/<entry\b[^>]*>[\s\S]*?<\/entry>/gi) ?? (xml.includes('<sense') ? [xml] : []);
  for (const block of entryMatches.slice(0, 6)) {
    const formMatch = block.match(/<orth[^>]*>([\s\S]*?)<\/orth>/i);
    const word = toSafeText(formMatch?.[1] ?? fallbackWord, 80) || fallbackWord;
    const gramMatch = block.match(/<gramGrp[^>]*>([\s\S]*?)<\/gramGrp>/i);
    const partOfSpeech = toSafeText(gramMatch?.[1] ?? '', 80) || 'verbete';
    const etymMatch = block.match(/<etym[^>]*>([\s\S]*?)<\/etym>/i);
    const etymology = toSafeText(etymMatch?.[1] ?? '', 400);
    const senseMatches = block.match(/<sense\b[^>]*>[\s\S]*?<\/sense>/gi) ?? [];
    const definitions: DictApiSense[] = [];
    for (const senseBlock of senseMatches.slice(0, 12)) {
      const usgMatch = senseBlock.match(/<usg[^>]*>([\s\S]*?)<\/usg>/i);
      const register = usgMatch ? toSafeText(usgMatch[1], 60) : '';
      const defMatch = senseBlock.match(/<def[^>]*>([\s\S]*?)<\/def>/i);
      if (!defMatch) continue;
      const rawLines = defMatch[1]
        .split(/\n+/)
        .map((l) => toSafeText(l, 500))
        .filter(Boolean);
      const meaning = rawLines
        .join(' ')
        .replace(/_([^_]+)_/g, '$1')
        .replace(/\s*;\s*$/, '')
        .trim();
      if (meaning) {
        definitions.push(register ? { meaning, register } : { meaning });
      }
    }
    if (definitions.length > 0) {
      entries.push({
        word,
        partOfSpeech,
        etymology,
        definitions,
        source: 'dicionario-aberto',
      });
    }
  }
  return entries;
}

export function createHelmetMiddleware(isProd: boolean): RequestHandler {
  return helmet({
    // Preview & hosted environments embed this app in an iframe; do not emit X-Frame-Options.
    frameguard: false,
    // Keep Google Sign-In popup (signInWithPopup) working smoothly with Firebase Auth.
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    // Allow loading Google Fonts, Firebase SDK assets, and local media across origins.
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    noSniff: true,
    originAgentCluster: true,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    xDnsPrefetchControl: { allow: false },
    xDownloadOptions: true,
    xPermittedCrossDomainPolicies: { permittedPolicies: 'none' },
    hsts: isProd
      ? {
          maxAge: 31536000,
          includeSubDomains: true,
          preload: false,
        }
      : false,
    contentSecurityPolicy: isProd
      ? {
          useDefaults: false,
          directives: {
            defaultSrc: ["'self'"],
            baseUri: ["'self'"],
            objectSrc: ["'none'"],
            formAction: ["'self'"],
            scriptSrc: [
              "'self'",
              "'wasm-unsafe-eval'",
              'https://apis.google.com',
              'https://www.gstatic.com',
            ],
            styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
            fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
            imgSrc: [
              "'self'",
              'data:',
              'blob:',
              'https://*.googleusercontent.com',
              'https://www.gstatic.com',
            ],
            mediaSrc: ["'self'", 'data:', 'blob:'],
            connectSrc: [
              "'self'",
              'https://*.googleapis.com',
              'https://*.firebaseio.com',
              'wss://*.firebaseio.com',
              'https://*.firebaseapp.com',
              'https://identitytoolkit.googleapis.com',
              'https://securetoken.googleapis.com',
              'https://firestore.googleapis.com',
              'https://apis.google.com',
              'https://api.dicionario-aberto.net',
            ],
            frameSrc: [
              "'self'",
              'https://*.firebaseapp.com',
              'https://accounts.google.com',
            ],
            workerSrc: ["'self'", 'blob:'],
            // Allow embedding in trusted preview hosts and same origin.
            frameAncestors: ["'self'", 'https://*.google.com', 'https://*.run.app'],
          },
        }
      : {
          useDefaults: false,
          reportOnly: true,
          directives: {
            defaultSrc: ["'self'"],
            objectSrc: ["'none'"],
            baseUri: ["'self'"],
            scriptSrc: [
              "'self'",
              "'unsafe-inline'",
              "'unsafe-eval'",
              "'wasm-unsafe-eval'",
              'https://apis.google.com',
              'https://www.gstatic.com',
            ],
            styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
            fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
            imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
            mediaSrc: ["'self'", 'data:', 'blob:'],
            connectSrc: ["'self'", 'https:', 'wss:', 'http://localhost:*', 'ws://localhost:*'],
            frameSrc: ["'self'", 'https://*.firebaseapp.com', 'https://accounts.google.com'],
            workerSrc: ["'self'", 'blob:'],
            frameAncestors: ["'self'", 'https://*.google.com', 'https://*.run.app'],
          },
        },
  });
}

export function permissionsPolicyMiddleware(_req: Request, res: Response, next: NextFunction) {
  res.setHeader(
    'Permissions-Policy',
    'camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=(), bluetooth=(), magnetometer=()'
  );
  next();
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  now?: () => number;
}

export function createRateLimiter(options: RateLimiterOptions): RequestHandler {
  const { windowMs, maxRequests, now = () => Date.now() } = options;
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    const currentTime = now();
    let bucket = buckets.get(key);

    if (!bucket || currentTime >= bucket.resetAt) {
      bucket = { count: 0, resetAt: currentTime + windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;

    if (buckets.size > 1000) {
      for (const [ip, entry] of buckets) {
        if (currentTime >= entry.resetAt) {
          buckets.delete(ip);
        }
      }
    }

    if (bucket.count > maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - currentTime) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'Muitas requisições em sequência. Aguarde alguns segundos e tente novamente.',
      });
      return;
    }

    next();
  };
}

export function normalizeClientIp(rawIp: string | undefined | null): string {
  const trimmed = (rawIp || '').trim();
  if (!trimmed) return '0.0.0.0';
  // Strip IPv4-mapped IPv6 prefix (e.g. ::ffff:127.0.0.1)
  const unmapped = trimmed.replace(/^::ffff:/i, '');
  if (net.isIP(unmapped) !== 0) {
    return unmapped.slice(0, 64);
  }
  return '0.0.0.0';
}

export function deriveIpPrefix(ip: string): string {
  const norm = normalizeClientIp(ip);
  if (norm.includes('.') && !norm.includes(':')) {
    const parts = norm.split('.');
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
    }
  }
  if (norm.includes(':')) {
    const expanded = norm.split(':').filter((p) => p.length > 0);
    if (expanded.length >= 4) {
      return `${expanded.slice(0, 4).join(':')}::/64`;
    }
    return `${norm}/64`;
  }
  return norm;
}

export function computeIpHash(ip: string, secret: string): string {
  const norm = normalizeClientIp(ip);
  return crypto.createHmac('sha256', secret).update(norm).digest('hex').slice(0, 32);
}
