import type { Request, Response } from 'express';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import {
  createHelmetMiddleware,
  createRateLimiter,
  decodePathSafely,
  isInsideRoot,
  isSafeMusicRelPath,
  parseDicionarioAbertoXml,
  permissionsPolicyMiddleware,
  toSafeText,
} from '../../serverSecurity';
import { isSafeUrl } from '../../src/lib/safety';

function createMockRes() {
  const headers = new Map<string, string | number | readonly string[]>();
  let statusCode = 200;
  let body: unknown = undefined;
  const res = {
    getHeader: (name: string) => headers.get(name.toLowerCase()),
    setHeader: (name: string, value: string | number | readonly string[]) => {
      headers.set(name.toLowerCase(), value);
      return res;
    },
    removeHeader: (name: string) => {
      headers.delete(name.toLowerCase());
    },
    status: (code: number) => {
      statusCode = code;
      return res;
    },
    json: (payload: unknown) => {
      body = payload;
      return res;
    },
    _headers: headers,
    _getStatus: () => statusCode,
    _getBody: () => body,
  };
  return res as unknown as Response & {
    _headers: Map<string, string | number | readonly string[]>;
    _getStatus: () => number;
    _getBody: () => unknown;
  };
}

describe('safety.ts — validação de URLs', () => {
  it('permite apenas esquemas seguros e caminhos relativos', () => {
    expect(isSafeUrl('https://example.com')).toBe(true);
    expect(isSafeUrl('http://localhost:3000/app')).toBe(true);
    expect(isSafeUrl('mailto:user@example.com')).toBe(true);
    expect(isSafeUrl('/assets/icon.png')).toBe(true);
    expect(isSafeUrl('#secao')).toBe(true);
  });

  it('bloqueia esquemas perigosos ou entradas inválidas', () => {
    expect(isSafeUrl('')).toBe(false);
    expect(isSafeUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeUrl('JAVASCRIPT:alert(1)')).toBe(false);
    expect(isSafeUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeUrl('vbscript:msgbox(1)')).toBe(false);
    expect(isSafeUrl('ftp://evil.example')).toBe(false);
  });
});

describe('serverSecurity.ts — confinamento de caminhos e sanitização XML', () => {
  it('bloqueia path traversal, dotfiles, bytes nulos e extensões não-mp3', () => {
    expect(isSafeMusicRelPath('/faixa.mp3')).toBe('faixa.mp3');
    expect(isSafeMusicRelPath('/pasta/minha_musica.mp3')).toBe('pasta/minha_musica.mp3');
    expect(isSafeMusicRelPath('/../../package.json')).toBeNull();
    expect(isSafeMusicRelPath('/%2e%2e/%2e%2e/etc/passwd.mp3')).toBeNull();
    expect(isSafeMusicRelPath('/.env.mp3')).toBeNull();
    expect(isSafeMusicRelPath('/script.js')).toBeNull();
    expect(isSafeMusicRelPath('/faixa\0.mp3')).toBeNull();
    expect(isSafeMusicRelPath('/pasta\\faixa.mp3')).toBeNull();
    expect(decodePathSafely('%E0%A4%A')).toBeNull();
  });

  it('valida confinamento de diretório via path.relative', () => {
    const root = path.resolve('/srv/app/public/music');
    expect(isInsideRoot(path.resolve(root, 'song.mp3'), root)).toBe(true);
    expect(isInsideRoot(path.resolve(root, '../secret.txt'), root)).toBe(false);
    expect(isInsideRoot('/srv/app/public/music2/evil.mp3', root)).toBe(false);
  });

  it('remove tags HTML e aplica limite de tamanho ao processar dicionário XML', () => {
    expect(toSafeText('<script>alert(1)</script>Olá &amp; mundo', 40)).toBe('alert(1) Olá & mundo');
    const xml = `
      <entry>
        <form><orth><b>Casa</b></orth></form>
        <gramGrp>subst.</gramGrp>
        <sense><def>Edificação destinada à habitação.</def></sense>
      </entry>`;
    const entries = parseDicionarioAbertoXml(xml, 'casa');
    expect(entries).toHaveLength(1);
    expect(entries[0].word).toBe('Casa');
    expect(entries[0].definitions[0].meaning).toBe('Edificação destinada à habitação.');
  });
});

describe('serverSecurity.ts — Helmet, Permissions-Policy e rate limiting', () => {
  it('aplica cabeçalhos de segurança Helmet em produção sem bloquear iframe preview', async () => {
    const mw = createHelmetMiddleware(true);
    const req = { headers: {} } as Request;
    const res = createMockRes();
    const next = vi.fn();

    await new Promise<void>((resolve) => {
      mw(req, res, () => {
        next();
        resolve();
      });
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(res._headers.get('x-content-type-options')).toBe('nosniff');
    expect(res._headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(res._headers.get('cross-origin-opener-policy')).toBe('same-origin-allow-popups');
    expect(res._headers.get('x-frame-options')).toBeUndefined();
    expect(String(res._headers.get('strict-transport-security'))).toContain('max-age=31536000');

    const csp = String(res._headers.get('content-security-policy'));
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("wasm-unsafe-eval");
    expect(csp).toContain('frame-ancestors');
  });

  it('define Permissions-Policy restritiva mantendo captura local para o estúdio', () => {
    const res = createMockRes();
    const next = vi.fn();
    permissionsPolicyMiddleware({} as Request, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    const header = String(res._headers.get('permissions-policy'));
    expect(header).toContain('geolocation=()');
    expect(header).toContain('payment=()');
    expect(header).toContain('camera=(self)');
  });

  it('bloqueia excesso de requisições com HTTP 429 e Retry-After', () => {
    let clock = 1000;
    const limiter = createRateLimiter({ windowMs: 10000, maxRequests: 2, now: () => clock });
    const req = { ip: '127.0.0.1' } as Request;

    const r1 = createMockRes();
    const n1 = vi.fn();
    limiter(req, r1, n1);
    expect(n1).toHaveBeenCalledTimes(1);

    const r2 = createMockRes();
    const n2 = vi.fn();
    limiter(req, r2, n2);
    expect(n2).toHaveBeenCalledTimes(1);

    const r3 = createMockRes();
    const n3 = vi.fn();
    limiter(req, r3, n3);
    expect(n3).not.toHaveBeenCalled();
    expect(r3._getStatus()).toBe(429);
    expect(r3._headers.get('retry-after')).toBeDefined();

    // After window expires, requests are allowed again
    clock += 10001;
    const r4 = createMockRes();
    const n4 = vi.fn();
    limiter(req, r4, n4);
    expect(n4).toHaveBeenCalledTimes(1);
  });
});
