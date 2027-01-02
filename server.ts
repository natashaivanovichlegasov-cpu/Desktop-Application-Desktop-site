import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import {
  computeIpHash,
  createHelmetMiddleware,
  createRateLimiter,
  deriveIpPrefix,
  isInsideRoot,
  isSafeMusicRelPath,
  normalizeClientIp,
  parseDicionarioAbertoXml,
  permissionsPolicyMiddleware,
  type DictApiEntry,
} from './serverSecurity.ts';

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';
const ROOT_DIR = process.cwd();
const DIST_DIR = path.resolve(ROOT_DIR, 'dist');
const MUSIC_DIR = path.resolve(ROOT_DIR, 'public', 'music');
const REAL_MUSIC_DIR = fs.existsSync(MUSIC_DIR) ? fs.realpathSync(MUSIC_DIR) : MUSIC_DIR;

interface RepoMusicTrack {
  id: string;
  title: string;
  category: string;
  fileName: string;
  url: string;
  sizeBytes: number;
}

function scanMusicDir(dir: string, relParts: string[], depth: number, out: RepoMusicTrack[]) {
  if (depth > 3) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanMusicDir(full, [...relParts, entry.name], depth + 1, out);
    } else if (entry.isFile() && /\.mp3$/i.test(entry.name)) {
      let sizeBytes = 0;
      try {
        sizeBytes = fs.statSync(full).size;
      } catch {
        continue;
      }
      const relPath = [...relParts, entry.name].join('/');
      const baseTitle = entry.name
        .replace(/\.mp3$/i, '')
        .replace(/[_-]+/g, ' ')
        .trim();
      const category = relParts[0] || 'geral';
      out.push({
        id: `music-${relPath}`,
        title: baseTitle.charAt(0).toUpperCase() + baseTitle.slice(1),
        category,
        fileName: entry.name,
        url: `/music/${relParts.map(encodeURIComponent).join('/')}${relParts.length ? '/' : ''}${encodeURIComponent(entry.name)}`,
        sizeBytes,
      });
    }
  }
}

async function start() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // HTTP security headers powered by Helmet + Permissions-Policy
  app.use(createHelmetMiddleware(IS_PROD));
  app.use(permissionsPolicyMiddleware);

  const dictionaryRateLimit = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 60,
  });

  const clientIpRateLimit = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 30,
  });

  // Session IP hash secret: use configured env var or ephemeral in-memory random bytes
  const ipHashSecret =
    (process.env.IP_HASH_SECRET && process.env.IP_HASH_SECRET.trim()) ||
    crypto.randomBytes(32).toString('hex');

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'wazzima-desktop' });
  });

  app.get('/api/client-ip', clientIpRateLimit, (req, res) => {
    const rawIp = req.ip || req.socket?.remoteAddress || '0.0.0.0';
    const ip = normalizeClientIp(rawIp);
    const ipPrefix = deriveIpPrefix(ip);
    const ipHash = computeIpHash(ip, ipHashSecret);
    const rawUa = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : 'Navegador Web';
    const userAgent = rawUa.replace(/[\r\n\0]/g, ' ').trim().slice(0, 260);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ip,
      ipPrefix,
      ipHash,
      userAgent,
      serverTime: new Date().toISOString(),
    });
  });

  app.get('/api/music', (_req, res) => {
    const tracks: RepoMusicTrack[] = [];
    if (fs.existsSync(MUSIC_DIR)) {
      scanMusicDir(MUSIC_DIR, [], 0, tracks);
    }
    res.json({ folder: 'public/music', total: tracks.length, tracks });
  });

  app.use(
    '/music',
    (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.status(405).type('text/plain').send('Method Not Allowed');
        return;
      }
      const rel = isSafeMusicRelPath(req.path || '/');
      if (!rel) {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      const candidate = path.resolve(MUSIC_DIR, rel);
      if (!isInsideRoot(candidate, MUSIC_DIR)) {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      let realTarget: string;
      try {
        realTarget = fs.realpathSync(candidate);
      } catch {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      if (!isInsideRoot(realTarget, REAL_MUSIC_DIR)) {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      next();
    },
    express.static(MUSIC_DIR, { dotfiles: 'deny', index: false, fallthrough: true })
  );

  const dictCache = new Map<
    string,
    { createdAt: number; payload: { word: string; found: boolean; entries: DictApiEntry[] } }
  >();
  const DICT_CACHE_TTL_MS = 15 * 60 * 1000;

  app.get('/api/dictionary', dictionaryRateLimit, async (req, res) => {
    const rawWord = typeof req.query.word === 'string' ? req.query.word.trim().toLowerCase() : '';
    const cleanedWord = rawWord.replace(/[^\p{L}-]/gu, '').slice(0, 60);
    if (!cleanedWord) {
      res.status(400).json({ error: 'Informe uma palavra válida em português.' });
      return;
    }
    const cached = dictCache.get(cleanedWord);
    if (cached && Date.now() - cached.createdAt < DICT_CACHE_TTL_MS) {
      res.json({ ...cached.payload, cached: true });
      return;
    }
    try {
      const apiUrl = `https://api.dicionario-aberto.net/word/${encodeURIComponent(cleanedWord)}`;
      const upstream = await fetch(apiUrl, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'WazzimaDesktop-Dictionary/1.0',
        },
        signal: AbortSignal.timeout(6000),
      });
      if (!upstream.ok) {
        res.status(502).json({ error: 'Não foi possível consultar o dicionário online no momento.' });
        return;
      }
      const data = (await upstream.json()) as Array<{ word?: string; xml?: string }>;
      const entries: DictApiEntry[] = [];
      if (Array.isArray(data)) {
        for (const item of data.slice(0, 4)) {
          if (typeof item?.xml === 'string') {
            entries.push(...parseDicionarioAbertoXml(item.xml, item.word || cleanedWord));
          }
        }
      }
      const payload = { word: cleanedWord, found: entries.length > 0, entries: entries.slice(0, 6) };
      dictCache.set(cleanedWord, { createdAt: Date.now(), payload });
      if (dictCache.size > 200) {
        const oldest = dictCache.keys().next().value;
        if (oldest) dictCache.delete(oldest);
      }
      res.json({ ...payload, cached: false });
    } catch {
      res.status(502).json({ error: 'Serviço de dicionário online indisponível no momento.' });
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Endpoint não encontrado.' });
  });

  const httpServer = http.createServer(app);
  let vite: ViteDevServer | null = null;

  if (!IS_PROD) {
    vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(DIST_DIR, { dotfiles: 'deny' }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(DIST_DIR, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Wazzima Desktop listening on http://localhost:${PORT}`);
  });
}

void start();
