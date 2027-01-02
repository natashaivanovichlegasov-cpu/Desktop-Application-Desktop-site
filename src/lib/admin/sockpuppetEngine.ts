export type UserRole = 'user' | 'admin' | 'bureaucrat';
export type AccountStatus = 'active' | 'suspended' | 'blocked';
export type BlockSource = 'none' | 'manual' | 'auto_sockpuppet' | 'auto_password_leak';
export type AppealKind = 'block_appeal' | 'admin_contact';
export type AppealStatus = 'open' | 'reviewing' | 'resolved' | 'rejected';
export type IpFlagStatus = 'watch' | 'flagged' | 'blocked';
export type RiskSeverity = 'none' | 'low' | 'medium' | 'high' | 'critical';

export interface BlockAppealView {
  appealId: string;
  uid: string;
  email: string;
  displayName: string;
  kind: AppealKind;
  message: string;
  status: AppealStatus;
  adminResponse?: string;
  handledBy?: string;
  createdMs: number;
  updatedMs: number;
}

export const BOOTSTRAP_BUREAUCRAT_EMAILS = [
  'natashaivanovichlegasov@gmail.com',
  'pedrohenriquecardonaperes@gmail.com',
] as const;

export const AUTO_BLOCK_SCORE_THRESHOLD = 50;

export function isProtectedBureaucratEmail(email: string | null | undefined): boolean {
  const normalized = (email || '').trim().toLowerCase();
  return (BOOTSTRAP_BUREAUCRAT_EMAILS as readonly string[]).includes(normalized);
}

export interface UserDirectoryView {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  role: UserRole;
  status: AccountStatus;
  blockSource?: BlockSource;
  autoBlockScore?: number;
  autoBlockMatchedUid?: string;
  sockpuppetExempt?: boolean;
  blockReason?: string;
  blockedBy?: string;
  riskNote?: string;
  lastIp?: string;
  lastIpPrefix?: string;
  lastIpHash?: string;
  lastDeviceHash?: string;
  lastUserAgent?: string;
  loginCount: number;
  firstSeenMs: number;
  lastSeenMs: number;
}

export interface UserSessionView {
  sessionId: string;
  uid: string;
  email: string;
  displayName: string;
  ip: string;
  ipPrefix: string;
  ipHash: string;
  deviceHash: string;
  userAgent: string;
  screenSig?: string;
  timezone?: string;
  language?: string;
  createdMs: number;
}

export interface IpFlagView {
  id: string;
  ipOrPrefix: string;
  status: IpFlagStatus;
  reason: string;
  createdBy: string;
  createdByEmail: string;
  createdMs: number;
  updatedMs: number;
}

export interface AuditLogView {
  id: string;
  actorUid: string;
  actorEmail: string;
  actorRole: 'admin' | 'bureaucrat';
  action: string;
  targetType: 'user' | 'ip' | 'session' | 'system';
  targetId: string;
  summary: string;
  createdMs: number;
}

export interface SockpuppetCluster {
  clusterId: string;
  severity: RiskSeverity;
  score: number;
  accounts: UserDirectoryView[];
  sharedIps: string[];
  sharedPrefixes: string[];
  sharedDevices: string[];
  reasons: string[];
  flaggedIpMatch: boolean;
}

export interface UserRiskSummary {
  uid: string;
  score: number;
  severity: RiskSeverity;
  linkedUids: string[];
  reasons: string[];
}

export interface IpSummaryEntry {
  ip: string;
  ipPrefix: string;
  uids: string[];
  emails: string[];
  sessionCount: number;
  lastSeenMs: number;
  flag: IpFlagView | null;
}

export interface SockpuppetAnalysis {
  clusters: SockpuppetCluster[];
  userRiskMap: Record<string, UserRiskSummary>;
  ipSummary: IpSummaryEntry[];
}

const BURST_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

export function scoreToSeverity(score: number): RiskSeverity {
  if (score >= 85) return 'critical';
  if (score >= 60) return 'high';
  if (score >= 35) return 'medium';
  if (score > 0) return 'low';
  return 'none';
}

export function maskIpForPrivacy(ip: string | undefined): string {
  if (!ip) return '—';
  const clean = ip.trim();
  if (clean.includes('.') && !clean.includes(':')) {
    const parts = clean.split('.');
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.${parts[2]}.***`;
    }
  }
  if (clean.includes(':')) {
    const parts = clean.split(':').filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]}:${parts[1]}::****`;
    }
  }
  return clean.slice(0, 6) + '***';
}

function findFlagForIp(ip: string, prefix: string, flags: IpFlagView[]): IpFlagView | null {
  for (const f of flags) {
    const target = f.ipOrPrefix.trim();
    if (target === ip || target === prefix) return f;
  }
  return null;
}

/**
 * Pure CheckUser / sockpuppet correlation engine.
 * Groups Google accounts sharing exact IPs, IP hashes, /24 or /64 subnets,
 * browser/device hashes, timezone/screen signatures, or rapid sign-in bursts.
 */
export function analyzeSockpuppetClusters(
  users: UserDirectoryView[],
  sessions: UserSessionView[],
  ipFlags: IpFlagView[]
): SockpuppetAnalysis {
  const userById = new Map<string, UserDirectoryView>();
  for (const u of users) userById.set(u.uid, u);

  // Collect observed IPs, prefixes, hashes, device hashes, and screen signatures per UID
  const ipsByUid = new Map<string, Set<string>>();
  const ipHashesByUid = new Map<string, Set<string>>();
  const prefixesByUid = new Map<string, Set<string>>();
  const devicesByUid = new Map<string, Set<string>>();
  const envSigsByUid = new Map<string, Set<string>>();
  const sessionsByIp = new Map<string, UserSessionView[]>();

  const ensureSet = (map: Map<string, Set<string>>, key: string) => {
    let s = map.get(key);
    if (!s) {
      s = new Set<string>();
      map.set(key, s);
    }
    return s;
  };

  for (const u of users) {
    if (u.lastIp && u.lastIp !== '0.0.0.0') ensureSet(ipsByUid, u.uid).add(u.lastIp);
    if (u.lastIpHash) ensureSet(ipHashesByUid, u.uid).add(u.lastIpHash);
    if (u.lastIpPrefix) ensureSet(prefixesByUid, u.uid).add(u.lastIpPrefix);
    if (u.lastDeviceHash) ensureSet(devicesByUid, u.uid).add(u.lastDeviceHash);
  }

  for (const s of sessions) {
    if (s.ip && s.ip !== '0.0.0.0') {
      ensureSet(ipsByUid, s.uid).add(s.ip);
      const list = sessionsByIp.get(s.ip) || [];
      list.push(s);
      sessionsByIp.set(s.ip, list);
    }
    if (s.ipHash) ensureSet(ipHashesByUid, s.uid).add(s.ipHash);
    if (s.ipPrefix) ensureSet(prefixesByUid, s.uid).add(s.ipPrefix);
    if (s.deviceHash) ensureSet(devicesByUid, s.uid).add(s.deviceHash);
    if (s.screenSig && s.timezone) {
      ensureSet(envSigsByUid, s.uid).add(`${s.screenSig}|${s.timezone}|${s.language || ''}`);
    }
  }

  // Build IP summary table
  const ipSummaryMap = new Map<string, IpSummaryEntry>();
  for (const s of sessions) {
    if (!s.ip || s.ip === '0.0.0.0') continue;
    const existing = ipSummaryMap.get(s.ip) || {
      ip: s.ip,
      ipPrefix: s.ipPrefix || s.ip,
      uids: [],
      emails: [],
      sessionCount: 0,
      lastSeenMs: 0,
      flag: findFlagForIp(s.ip, s.ipPrefix || s.ip, ipFlags),
    };
    existing.sessionCount += 1;
    if (!existing.uids.includes(s.uid)) existing.uids.push(s.uid);
    if (!existing.emails.includes(s.email)) existing.emails.push(s.email);
    if (s.createdMs > existing.lastSeenMs) existing.lastSeenMs = s.createdMs;
    ipSummaryMap.set(s.ip, existing);
  }
  for (const u of users) {
    if (!u.lastIp || u.lastIp === '0.0.0.0') continue;
    const existing = ipSummaryMap.get(u.lastIp) || {
      ip: u.lastIp,
      ipPrefix: u.lastIpPrefix || u.lastIp,
      uids: [],
      emails: [],
      sessionCount: 0,
      lastSeenMs: u.lastSeenMs,
      flag: findFlagForIp(u.lastIp, u.lastIpPrefix || u.lastIp, ipFlags),
    };
    if (!existing.uids.includes(u.uid)) existing.uids.push(u.uid);
    if (!existing.emails.includes(u.email)) existing.emails.push(u.email);
    if (u.lastSeenMs > existing.lastSeenMs) existing.lastSeenMs = u.lastSeenMs;
    ipSummaryMap.set(u.lastIp, existing);
  }
  const ipSummary = Array.from(ipSummaryMap.values()).sort(
    (a, b) => b.uids.length - a.uids.length || b.lastSeenMs - a.lastSeenMs
  );

  // Pairwise scoring between distinct accounts
  const uids = users.map((u) => u.uid);
  const pairScore = new Map<string, { score: number; reasons: Set<string>; ips: Set<string>; prefixes: Set<string>; devices: Set<string>; flagged: boolean }>();
  const adj = new Map<string, Set<string>>();

  const addEdge = (a: string, b: string) => {
    ensureSet(adj, a).add(b);
    ensureSet(adj, b).add(a);
  };

  for (let i = 0; i < uids.length; i++) {
    for (let j = i + 1; j < uids.length; j++) {
      const a = uids[i];
      const b = uids[j];
      let score = 0;
      const reasons = new Set<string>();
      const sharedIps = new Set<string>();
      const sharedPrefixes = new Set<string>();
      const sharedDevices = new Set<string>();
      let flagged = false;

      const ipsA = ipsByUid.get(a);
      const ipsB = ipsByUid.get(b);
      if (ipsA && ipsB) {
        for (const ip of ipsA) {
          if (ipsB.has(ip)) {
            sharedIps.add(ip);
            if (ipFlags.some((f) => f.ipOrPrefix.trim() === ip)) {
              flagged = true;
            }
          }
        }
      }
      if (sharedIps.size > 0) {
        score += 50;
        reasons.add(`Mesmo endereço IP exato (${Array.from(sharedIps).slice(0, 2).join(', ')})`);
      }

      const hashesA = ipHashesByUid.get(a);
      const hashesB = ipHashesByUid.get(b);
      if (sharedIps.size === 0 && hashesA && hashesB) {
        for (const h of hashesA) {
          if (hashesB.has(h)) {
            score += 45;
            reasons.add('Mesmo hash HMAC de IP');
            break;
          }
        }
      }

      const prefA = prefixesByUid.get(a);
      const prefB = prefixesByUid.get(b);
      if (prefA && prefB) {
        for (const p of prefA) {
          if (prefB.has(p)) {
            sharedPrefixes.add(p);
            if (ipFlags.some((f) => f.ipOrPrefix.trim() === p)) {
              flagged = true;
            }
          }
        }
      }
      if (sharedIps.size === 0 && sharedPrefixes.size > 0) {
        score += 25;
        reasons.add(`Mesma sub-rede (${Array.from(sharedPrefixes).slice(0, 2).join(', ')})`);
      }

      const devA = devicesByUid.get(a);
      const devB = devicesByUid.get(b);
      if (devA && devB) {
        for (const d of devA) {
          if (devB.has(d)) sharedDevices.add(d);
        }
      }
      if (sharedDevices.size > 0) {
        score += 40;
        reasons.add('Mesma assinatura de dispositivo/navegador');
      }

      const envA = envSigsByUid.get(a);
      const envB = envSigsByUid.get(b);
      if (envA && envB) {
        for (const e of envA) {
          if (envB.has(e)) {
            score += 10;
            reasons.add('Mesma resolução, fuso horário e idioma');
            break;
          }
        }
      }

      // Rapid login burst detection on same IP
      if (sharedIps.size > 0) {
        outer: for (const ip of sharedIps) {
          const list = sessionsByIp.get(ip) || [];
          const timesA = list.filter((s) => s.uid === a).map((s) => s.createdMs);
          const timesB = list.filter((s) => s.uid === b).map((s) => s.createdMs);
          for (const ta of timesA) {
            for (const tb of timesB) {
              if (Math.abs(ta - tb) <= BURST_WINDOW_MS) {
                score += 20;
                reasons.add('Alternância rápida de contas no mesmo IP (< 10 min)');
                break outer;
              }
            }
          }
        }
      }

      if (flagged) {
        score += 30;
        reasons.add('Associação com IP ou sub-rede sinalizado/bloqueado');
      }

      if (score >= 25) {
        const clamped = Math.min(100, score);
        pairScore.set(`${a}|${b}`, {
          score: clamped,
          reasons,
          ips: sharedIps,
          prefixes: sharedPrefixes,
          devices: sharedDevices,
          flagged,
        });
        addEdge(a, b);
      }
    }
  }

  // Connected components -> clusters
  const visited = new Set<string>();
  const clusters: SockpuppetCluster[] = [];
  let clusterIdx = 1;

  for (const uid of uids) {
    if (visited.has(uid) || !adj.has(uid)) continue;
    const queue = [uid];
    const comp: string[] = [];
    visited.add(uid);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(cur);
      const neighbors = adj.get(cur);
      if (!neighbors) continue;
      for (const n of neighbors) {
        if (!visited.has(n)) {
          visited.add(n);
          queue.push(n);
        }
      }
    }
    if (comp.length < 2) continue;

    let maxScore = 0;
    const sharedIps = new Set<string>();
    const sharedPrefixes = new Set<string>();
    const sharedDevices = new Set<string>();
    const reasons = new Set<string>();
    let flaggedIpMatch = false;

    for (let i = 0; i < comp.length; i++) {
      for (let j = i + 1; j < comp.length; j++) {
        const key1 = `${comp[i]}|${comp[j]}`;
        const key2 = `${comp[j]}|${comp[i]}`;
        const edge = pairScore.get(key1) || pairScore.get(key2);
        if (!edge) continue;
        if (edge.score > maxScore) maxScore = edge.score;
        for (const ip of edge.ips) sharedIps.add(ip);
        for (const pr of edge.prefixes) sharedPrefixes.add(pr);
        for (const dv of edge.devices) sharedDevices.add(dv);
        for (const rs of edge.reasons) reasons.add(rs);
        if (edge.flagged) flaggedIpMatch = true;
      }
    }

    const accounts = comp
      .map((id) => userById.get(id))
      .filter((u): u is UserDirectoryView => Boolean(u))
      .sort((a, b) => a.firstSeenMs - b.firstSeenMs);

    clusters.push({
      clusterId: `cluster_${clusterIdx++}`,
      severity: scoreToSeverity(maxScore),
      score: maxScore,
      accounts,
      sharedIps: Array.from(sharedIps),
      sharedPrefixes: Array.from(sharedPrefixes),
      sharedDevices: Array.from(sharedDevices),
      reasons: Array.from(reasons),
      flaggedIpMatch,
    });
  }

  clusters.sort((a, b) => b.score - a.score || b.accounts.length - a.accounts.length);

  // Per-user risk map
  const userRiskMap: Record<string, UserRiskSummary> = {};
  for (const u of users) {
    const flaggedOwn = Boolean(u.lastIp && findFlagForIp(u.lastIp, u.lastIpPrefix || '', ipFlags));
    userRiskMap[u.uid] = {
      uid: u.uid,
      score: flaggedOwn ? 30 : 0,
      severity: flaggedOwn ? 'low' : 'none',
      linkedUids: [],
      reasons: flaggedOwn ? ['Último IP consta na lista de observação/bloqueio'] : [],
    };
  }
  for (const c of clusters) {
    for (const acc of c.accounts) {
      const peers = c.accounts.filter((p) => p.uid !== acc.uid).map((p) => p.uid);
      const cur = userRiskMap[acc.uid];
      cur.score = Math.max(cur.score, c.score);
      cur.severity = scoreToSeverity(cur.score);
      cur.linkedUids = Array.from(new Set([...cur.linkedUids, ...peers]));
      cur.reasons = Array.from(new Set([...cur.reasons, ...c.reasons]));
    }
  }

  return { clusters, userRiskMap, ipSummary };
}

export interface SockpuppetSignalRef {
  ownerUid: string;
  flagged: boolean;
  isProtectedBureaucrat?: boolean;
}

export interface AutoSockpuppetDecision {
  shouldBlock: boolean;
  score: number;
  matchedUid?: string;
  reasons: string[];
}

/**
 * Pure policy decision for automatic sockpuppet blocking on login.
 * Protected bootstrap bureaucrats, admins, bureaucrats, and explicitly
 * exempt accounts are ALWAYS spared from automatic blocking.
 */
export function evaluateAutoSockpuppetBlock(params: {
  uid: string;
  email: string | null | undefined;
  role: UserRole;
  sockpuppetExempt?: boolean;
  ipMatch?: SockpuppetSignalRef | null;
  deviceMatch?: SockpuppetSignalRef | null;
  threshold?: number;
}): AutoSockpuppetDecision {
  if (
    isProtectedBureaucratEmail(params.email) ||
    params.role === 'bureaucrat' ||
    params.role === 'admin' ||
    params.sockpuppetExempt === true
  ) {
    return { shouldBlock: false, score: 0, reasons: [] };
  }

  let score = 0;
  let matchedUid: string | undefined;
  const reasons: string[] = [];
  let flaggedBonusApplied = false;

  if (params.ipMatch && params.ipMatch.ownerUid && params.ipMatch.ownerUid !== params.uid) {
    score += 50;
    matchedUid = params.ipMatch.ownerUid;
    reasons.push('Mesmo endereço IP já vinculado a outra conta Google');
    if (params.ipMatch.flagged && !flaggedBonusApplied) {
      score += 40;
      flaggedBonusApplied = true;
      reasons.push('IP sinalizado pela moderação');
    }
  }

  if (params.deviceMatch && params.deviceMatch.ownerUid && params.deviceMatch.ownerUid !== params.uid) {
    score += 45;
    if (!matchedUid) matchedUid = params.deviceMatch.ownerUid;
    reasons.push('Mesma assinatura de dispositivo/navegador já vinculada a outra conta');
    if (params.deviceMatch.flagged && !flaggedBonusApplied) {
      score += 40;
      flaggedBonusApplied = true;
      reasons.push('Dispositivo sinalizado pela moderação');
    }
  }

  const clampedScore = Math.min(100, score);
  const threshold = params.threshold ?? AUTO_BLOCK_SCORE_THRESHOLD;
  return {
    shouldBlock: clampedScore >= threshold,
    score: clampedScore,
    matchedUid,
    reasons,
  };
}

/** Formula-injection-safe CSV cell escaping (RFC 4180). */
export function csvEscapeCell(raw: string | number | boolean | null | undefined): string {
  const str = String(raw ?? '').replace(/\r?\n/g, ' ');
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export function exportUsersCsv(
  users: UserDirectoryView[],
  riskMap: Record<string, UserRiskSummary>
): string {
  const header = [
    'UID',
    'Email',
    'Nome',
    'Papel',
    'Status',
    'OrigemBloqueio',
    'ScoreAutoBloqueio',
    'IsentoFantoche',
    'UltimoIP',
    'Prefixo',
    'Logins',
    'RiscoFantoche',
    'MotivoBloqueio',
  ];
  const rows = users.map((u) => {
    const r = riskMap[u.uid];
    return [
      u.uid,
      u.email,
      u.displayName,
      u.role,
      u.status,
      u.blockSource || 'none',
      u.autoBlockScore ?? 0,
      u.sockpuppetExempt ? 'sim' : 'nao',
      u.lastIp || '',
      u.lastIpPrefix || '',
      u.loginCount,
      r ? `${r.score} (${r.severity})` : '0 (none)',
      u.blockReason || '',
    ].map(csvEscapeCell).join(',');
  });
  return [header.map(csvEscapeCell).join(','), ...rows].join('\n');
}

export function exportAuditCsv(logs: AuditLogView[]): string {
  const header = ['DataISO', 'Responsavel', 'Papel', 'Acao', 'AlvoTipo', 'AlvoID', 'Resumo'];
  const rows = logs.map((l) =>
    [
      new Date(l.createdMs).toISOString(),
      l.actorEmail,
      l.actorRole,
      l.action,
      l.targetType,
      l.targetId,
      l.summary,
    ].map(csvEscapeCell).join(',')
  );
  return [header.map(csvEscapeCell).join(','), ...rows].join('\n');
}

export function getStaffUnlockCooldownSeconds(failedAttempts: number): number {
  if (failedAttempts < 3) return 0;
  if (failedAttempts < 5) return 15;
  if (failedAttempts < 7) return 30;
  return 60;
}
