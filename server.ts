import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createServer as createViteServer, type ViteDevServer } from 'vite';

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

function isInsideRoot(target: string, root: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function decodePathSafely(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function toSafeText(raw: string, maxLen: number): string {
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

interface DictApiSense {
  meaning: string;
  register?: string;
}

interface DictApiEntry {
  word: string;
  partOfSpeech: string;
  etymology: string;
  definitions: DictApiSense[];
  source: 'dicionario-aberto';
}

function parseDicionarioAbertoXml(xml: string, fallbackWord: string): DictApiEntry[] {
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

async function start() {
  const app = express();
  app.disable('x-powered-by');

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'wazzima-desktop' });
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
      const decoded = decodePathSafely(req.path || '/');
      if (!decoded || decoded.includes('\0') || !/\.mp3$/i.test(decoded)) {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      const rel = decoded.replace(/^\/+/, '').replace(/\\/g, '/');
      if (rel.split('/').some((seg) => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))) {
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

  app.get('/api/dictionary', async (req, res) => {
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
