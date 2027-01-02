import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  createEncryptionSetup,
  detectEncryptionPasswordLeak,
  PASSWORD_LEAK_BLOCK_REASON,
  unlockWithPassword,
  validateEncryptionPassword,
  type EncryptionVerifierProfile,
} from '../lib/cryptoBox';
import {
  AUTO_BLOCK_SCORE_THRESHOLD,
  BOOTSTRAP_BUREAUCRAT_EMAILS,
  evaluateAutoSockpuppetBlock,
  getStaffUnlockCooldownSeconds,
  isProtectedBureaucratEmail,
  type AccountStatus,
  type AppealKind,
  type AppealStatus,
  type AuditLogView,
  type BlockAppealView,
  type BlockSource,
  type IpFlagStatus,
  type IpFlagView,
  type SockpuppetCluster,
  type SockpuppetSignalRef,
  type UserDirectoryView,
  type UserRole,
  type UserSessionView,
} from '../lib/admin/sockpuppetEngine';

export { BOOTSTRAP_BUREAUCRAT_EMAILS, getStaffUnlockCooldownSeconds, isProtectedBureaucratEmail };

interface ClientIpInfo {
  ip: string;
  ipPrefix: string;
  ipHash: string;
  userAgent: string;
}

export function isBootstrapBureaucratEmail(email: string | null | undefined): boolean {
  return isProtectedBureaucratEmail(email);
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128) || `id_${Date.now().toString(36)}`;
}

function tsToMs(val: unknown): number {
  if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as Timestamp).toMillis === 'function') {
    return (val as Timestamp).toMillis();
  }
  return 0;
}

async function fetchClientIpInfo(): Promise<ClientIpInfo> {
  try {
    const res = await fetch('/api/client-ip', {
      headers: { Accept: 'application/json', 'X-Requested-With': 'WazzimaDesktop' },
      cache: 'no-store',
    });
    if (res.ok) {
      const data = (await res.json()) as Partial<ClientIpInfo>;
      return {
        ip: String(data.ip || '0.0.0.0').slice(0, 64),
        ipPrefix: String(data.ipPrefix || '0.0.0.0/24').slice(0, 64),
        ipHash: String(data.ipHash || 'unavailable').slice(0, 128),
        userAgent: String(data.userAgent || navigator.userAgent || 'Web').slice(0, 260),
      };
    }
  } catch {
    // Graceful fallback when API unreachable
  }
  return {
    ip: '0.0.0.0',
    ipPrefix: '0.0.0.0/24',
    ipHash: 'unavailable',
    userAgent: (navigator.userAgent || 'Web').slice(0, 260),
  };
}

async function computeDeviceHash(userAgent: string): Promise<{
  deviceHash: string;
  screenSig: string;
  timezone: string;
  language: string;
}> {
  const screenSig = `${window.screen?.width || 0}x${window.screen?.height || 0}x${window.screen?.colorDepth || 24}`.slice(0, 64);
  let timezone = 'UTC';
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone.slice(0, 64) || 'UTC';
  } catch {
    timezone = 'UTC';
  }
  const language = (navigator.language || 'pt-BR').slice(0, 32);
  const hw = (navigator as Navigator & { hardwareConcurrency?: number }).hardwareConcurrency || 0;
  const plat = (navigator.platform || 'web').slice(0, 40);
  const raw = `${userAgent}|${screenSig}|${timezone}|${language}|${hw}|${plat}`;

  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, 32);
    return { deviceHash: hex, screenSig, timezone, language };
  } catch {
    // Lightweight fallback hash
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return { deviceHash: (h >>> 0).toString(16).padStart(8, '0'), screenSig, timezone, language };
  }
}

export interface SyncLoginResult {
  role: UserRole;
  status: AccountStatus;
  blockReason?: string;
}

async function lookupSockpuppetSignal(signalId: string): Promise<SockpuppetSignalRef | null> {
  try {
    const snap = await getDoc(doc(db, 'sockpuppetSignals', signalId));
    if (!snap.exists()) return null;
    const data = snap.data() as Record<string, unknown>;
    return {
      ownerUid: String(data.ownerUid || ''),
      flagged: data.flagged === true,
      isProtectedBureaucrat: data.isProtectedBureaucrat === true,
    };
  } catch {
    return null;
  }
}

async function upsertOwnSockpuppetSignal(params: {
  signalId: string;
  signalType: 'ip' | 'device';
  signalHash: string;
  ownerUid: string;
  isProtectedBureaucrat: boolean;
  existing: SockpuppetSignalRef | null;
}): Promise<void> {
  try {
    const ref = doc(db, 'sockpuppetSignals', params.signalId);
    if (!params.existing) {
      await setDoc(ref, {
        signalId: params.signalId,
        signalType: params.signalType,
        signalHash: params.signalHash.slice(0, 128),
        ownerUid: params.ownerUid,
        isProtectedBureaucrat: params.isProtectedBureaucrat,
        flagged: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (params.existing.ownerUid === params.ownerUid) {
      await updateDoc(ref, {
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    console.warn('Signal index sync warning:', error instanceof Error ? error.message : String(error));
  }
}

/**
 * Registers or updates the signed-in Google account in `/userDirectory/{uid}`,
 * evaluates automatic sockpuppet blocking via privacy-preserving hashed signals
 * (always sparing protected bootstrap bureaucrats, staff, and exempt users),
 * and appends an immutable CheckUser session record in `/userSessions/{sessionId}`.
 */
export async function syncUserDirectoryOnLogin(user: User): Promise<SyncLoginResult> {
  const uid = user.uid;
  const email = (user.email || '').trim().toLowerCase().slice(0, 160);
  const displayName = (user.displayName || email.split('@')[0] || 'Usuário Google').trim().slice(0, 120);
  const photoURL = user.photoURL && /^https:\/\//i.test(user.photoURL) ? user.photoURL.slice(0, 500) : undefined;
  const bootstrap = isProtectedBureaucratEmail(email);

  const ipInfo = await fetchClientIpInfo();
  const dev = await computeDeviceHash(ipInfo.userAgent);

  const dirRef = doc(db, 'userDirectory', uid);
  const hasRealIpHash = Boolean(ipInfo.ipHash && ipInfo.ipHash !== 'unavailable');
  const ipSignalId = hasRealIpHash ? sanitizeId(`ip_${ipInfo.ipHash}`) : null;
  const devSignalId = sanitizeId(`dev_${dev.deviceHash}`);

  let role: UserRole = bootstrap ? 'bureaucrat' : 'user';
  let status: AccountStatus = 'active';
  let blockReason: string | undefined;

  try {
    const [snap, ipSignal, devSignal] = await Promise.all([
      getDoc(dirRef),
      ipSignalId ? lookupSockpuppetSignal(ipSignalId) : Promise.resolve(null),
      lookupSockpuppetSignal(devSignalId),
    ]);

    const existingData = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
    const sockpuppetExempt = existingData?.sockpuppetExempt === true;

    if (existingData) {
      role = bootstrap
        ? 'bureaucrat'
        : ((existingData.role as UserRole) || 'user');
      status = bootstrap
        ? 'active'
        : ((existingData.status as AccountStatus) || 'active');
      blockReason = typeof existingData.blockReason === 'string' ? existingData.blockReason : undefined;
    }

    const canEvaluateAutoBlock = !bootstrap && role === 'user' && status === 'active' && !sockpuppetExempt;
    const autoDecision = canEvaluateAutoBlock
      ? evaluateAutoSockpuppetBlock({
          uid,
          email,
          role,
          sockpuppetExempt,
          ipMatch: ipSignal,
          deviceMatch: devSignal,
        })
      : { shouldBlock: false, score: 0, reasons: [] };

    const autoReason = autoDecision.shouldBlock
      ? `Bloqueio automático por suspeita de conta fantoche (${autoDecision.score} pts): ${autoDecision.reasons.join('; ')}.`.slice(0, 300)
      : '';

    if (!existingData) {
      const payload: Record<string, unknown> = {
        uid,
        email,
        displayName,
        role,
        status: autoDecision.shouldBlock ? 'blocked' : 'active',
        lastIp: ipInfo.ip,
        lastIpPrefix: ipInfo.ipPrefix,
        lastIpHash: ipInfo.ipHash,
        lastDeviceHash: dev.deviceHash,
        lastUserAgent: ipInfo.userAgent,
        loginCount: 1,
        firstSeenAt: serverTimestamp(),
        lastSeenAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (autoDecision.shouldBlock) {
        status = 'blocked';
        blockReason = autoReason;
        payload.blockSource = 'auto_sockpuppet';
        payload.autoBlockScore = autoDecision.score;
        payload.blockReason = autoReason;
        payload.blockedBy = 'sistema-antifantoche';
        if (autoDecision.matchedUid) {
          payload.autoBlockMatchedUid = sanitizeId(autoDecision.matchedUid);
        }
      }
      if (photoURL) payload.photoURL = photoURL;
      await setDoc(dirRef, payload);
    } else {
      const prevLogins = typeof existingData.loginCount === 'number' && Number.isFinite(existingData.loginCount)
        ? existingData.loginCount
        : 1;
      const updatePayload: Record<string, unknown> = {
        displayName,
        lastIp: ipInfo.ip,
        lastIpPrefix: ipInfo.ipPrefix,
        lastIpHash: ipInfo.ipHash,
        lastDeviceHash: dev.deviceHash,
        lastUserAgent: ipInfo.userAgent,
        loginCount: Math.min(10000000, prevLogins + 1),
        lastSeenAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (autoDecision.shouldBlock) {
        status = 'blocked';
        blockReason = autoReason;
        updatePayload.status = 'blocked';
        updatePayload.blockSource = 'auto_sockpuppet';
        updatePayload.autoBlockScore = autoDecision.score;
        updatePayload.blockReason = autoReason;
        updatePayload.blockedBy = 'sistema-antifantoche';
        if (autoDecision.matchedUid) {
          updatePayload.autoBlockMatchedUid = sanitizeId(autoDecision.matchedUid);
        }
      }
      if (photoURL) updatePayload.photoURL = photoURL;
      await updateDoc(dirRef, updatePayload);
    }

    // Index anonymized signal hashes if unclaimed (or refresh timestamp if already owned by this user)
    await Promise.all([
      ipSignalId
        ? upsertOwnSockpuppetSignal({
            signalId: ipSignalId,
            signalType: 'ip',
            signalHash: ipInfo.ipHash,
            ownerUid: uid,
            isProtectedBureaucrat: bootstrap,
            existing: ipSignal,
          })
        : Promise.resolve(),
      upsertOwnSockpuppetSignal({
        signalId: devSignalId,
        signalType: 'device',
        signalHash: dev.deviceHash,
        ownerUid: uid,
        isProtectedBureaucrat: bootstrap,
        existing: devSignal,
      }),
    ]);
  } catch (error) {
    console.warn('Directory sync warning:', error instanceof Error ? error.message : String(error));
  }

  // Append immutable session log for IP check & sockpuppet analysis
  try {
    const rand = Math.random().toString(36).slice(2, 10);
    const sessionId = sanitizeId(`sess_${Date.now().toString(36)}_${rand}`);
    await setDoc(doc(db, 'userSessions', sessionId), {
      sessionId,
      uid,
      email,
      displayName,
      ip: ipInfo.ip,
      ipPrefix: ipInfo.ipPrefix,
      ipHash: ipInfo.ipHash,
      deviceHash: dev.deviceHash,
      userAgent: ipInfo.userAgent,
      screenSig: dev.screenSig,
      timezone: dev.timezone,
      language: dev.language,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Session log warning:', error instanceof Error ? error.message : String(error));
  }

  return { role, status, blockReason };
}

export async function fetchUserDirectory(): Promise<UserDirectoryView[]> {
  const path = 'userDirectory';
  try {
    const q = query(
      collection(db, 'userDirectory'),
      where('role', 'in', ['user', 'admin', 'bureaucrat']),
      limit(200)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          uid: String(data.uid || d.id),
          email: String(data.email || ''),
          displayName: String(data.displayName || 'Sem nome'),
          photoURL: typeof data.photoURL === 'string' ? data.photoURL : undefined,
          role: (data.role as UserRole) || 'user',
          status: (data.status as AccountStatus) || 'active',
          blockSource: (data.blockSource as BlockSource) || 'none',
          autoBlockScore: typeof data.autoBlockScore === 'number' ? data.autoBlockScore : undefined,
          autoBlockMatchedUid: typeof data.autoBlockMatchedUid === 'string' ? data.autoBlockMatchedUid : undefined,
          sockpuppetExempt: data.sockpuppetExempt === true,
          blockReason: typeof data.blockReason === 'string' ? data.blockReason : undefined,
          blockedBy: typeof data.blockedBy === 'string' ? data.blockedBy : undefined,
          riskNote: typeof data.riskNote === 'string' ? data.riskNote : undefined,
          lastIp: typeof data.lastIp === 'string' ? data.lastIp : undefined,
          lastIpPrefix: typeof data.lastIpPrefix === 'string' ? data.lastIpPrefix : undefined,
          lastIpHash: typeof data.lastIpHash === 'string' ? data.lastIpHash : undefined,
          lastDeviceHash: typeof data.lastDeviceHash === 'string' ? data.lastDeviceHash : undefined,
          lastUserAgent: typeof data.lastUserAgent === 'string' ? data.lastUserAgent : undefined,
          loginCount: typeof data.loginCount === 'number' ? data.loginCount : 1,
          firstSeenMs: tsToMs(data.firstSeenAt),
          lastSeenMs: tsToMs(data.lastSeenAt),
        } satisfies UserDirectoryView;
      })
      .sort((a, b) => b.lastSeenMs - a.lastSeenMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchUserSessions(): Promise<UserSessionView[]> {
  const path = 'userSessions';
  try {
    const q = query(collection(db, 'userSessions'), where('uid', '!=', ''), limit(250));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          sessionId: String(data.sessionId || d.id),
          uid: String(data.uid || ''),
          email: String(data.email || ''),
          displayName: String(data.displayName || ''),
          ip: String(data.ip || '0.0.0.0'),
          ipPrefix: String(data.ipPrefix || '0.0.0.0/24'),
          ipHash: String(data.ipHash || ''),
          deviceHash: String(data.deviceHash || ''),
          userAgent: String(data.userAgent || ''),
          screenSig: typeof data.screenSig === 'string' ? data.screenSig : undefined,
          timezone: typeof data.timezone === 'string' ? data.timezone : undefined,
          language: typeof data.language === 'string' ? data.language : undefined,
          createdMs: tsToMs(data.createdAt),
        } satisfies UserSessionView;
      })
      .sort((a, b) => b.createdMs - a.createdMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchIpFlags(): Promise<IpFlagView[]> {
  const path = 'ipFlags';
  try {
    const q = query(
      collection(db, 'ipFlags'),
      where('status', 'in', ['watch', 'flagged', 'blocked']),
      limit(150)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          id: d.id,
          ipOrPrefix: String(data.ipOrPrefix || ''),
          status: (data.status as IpFlagStatus) || 'watch',
          reason: String(data.reason || ''),
          createdBy: String(data.createdBy || ''),
          createdByEmail: String(data.createdByEmail || ''),
          createdMs: tsToMs(data.createdAt),
          updatedMs: tsToMs(data.updatedAt),
        } satisfies IpFlagView;
      })
      .sort((a, b) => b.updatedMs - a.updatedMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchAuditLogs(): Promise<AuditLogView[]> {
  const path = 'auditLogs';
  try {
    const q = query(
      collection(db, 'auditLogs'),
      where('actorRole', 'in', ['admin', 'bureaucrat']),
      limit(200)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          id: d.id,
          actorUid: String(data.actorUid || ''),
          actorEmail: String(data.actorEmail || ''),
          actorRole: (data.actorRole as 'admin' | 'bureaucrat') || 'admin',
          action: String(data.action || ''),
          targetType: (data.targetType as 'user' | 'ip' | 'session' | 'system') || 'system',
          targetId: String(data.targetId || ''),
          summary: String(data.summary || ''),
          createdMs: tsToMs(data.createdAt),
        } satisfies AuditLogView;
      })
      .sort((a, b) => b.createdMs - a.createdMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function writeAuditLog(params: {
  actorUid: string;
  actorEmail: string;
  actorRole: 'admin' | 'bureaucrat';
  action: string;
  targetType: 'user' | 'ip' | 'session' | 'system';
  targetId: string;
  summary: string;
}): Promise<void> {
  const logId = sanitizeId(`log_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
  const path = `auditLogs/${logId}`;
  try {
    await setDoc(doc(db, 'auditLogs', logId), {
      actorUid: sanitizeId(params.actorUid),
      actorEmail: params.actorEmail.slice(0, 160),
      actorRole: params.actorRole,
      action: params.action.slice(0, 64),
      targetType: params.targetType,
      targetId: params.targetId.slice(0, 160),
      summary: params.summary.slice(0, 400),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateManagedUserStatus(params: {
  actorUid: string;
  actorEmail: string;
  actorRole: 'admin' | 'bureaucrat';
  targetUid: string;
  targetEmail: string;
  status: AccountStatus;
  blockReason: string;
  blockSource?: BlockSource;
  autoBlockScore?: number;
  sockpuppetExempt?: boolean;
}): Promise<void> {
  if (isProtectedBureaucratEmail(params.targetEmail) && params.status !== 'active') {
    throw new Error('Contas burocratas protegidas não podem ser bloqueadas ou suspensas.');
  }
  const path = `userDirectory/${params.targetUid}`;
  const payload: Record<string, unknown> = {
    status: params.status,
    blockSource: params.status === 'active' ? 'none' : (params.blockSource || 'manual'),
    blockReason: params.status === 'active' ? '' : params.blockReason.trim().slice(0, 300),
    blockedBy: params.status === 'active' ? '' : params.actorEmail.slice(0, 128),
    updatedAt: serverTimestamp(),
  };
  if (typeof params.autoBlockScore === 'number') {
    payload.autoBlockScore = Math.max(0, Math.min(100, Math.round(params.autoBlockScore)));
  }
  if (typeof params.sockpuppetExempt === 'boolean') {
    payload.sockpuppetExempt = params.sockpuppetExempt;
  }
  try {
    await updateDoc(doc(db, 'userDirectory', params.targetUid), payload);
    await writeAuditLog({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      action: params.status === 'active' ? 'user_unblock' : `user_${params.status}`,
      targetType: 'user',
      targetId: params.targetUid,
      summary:
        params.status === 'active'
          ? `Conta ${params.targetEmail} reativada${params.sockpuppetExempt ? ' e isenta do bloqueio automático' : ''}.`
          : `Conta ${params.targetEmail} definida como "${params.status}". Motivo: ${params.blockReason.trim().slice(0, 200)}`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function approveAndExemptUser(params: {
  actorUid: string;
  actorEmail: string;
  actorRole: 'admin' | 'bureaucrat';
  targetUid: string;
  targetEmail: string;
}): Promise<void> {
  const path = `userDirectory/${params.targetUid}`;
  try {
    await updateDoc(doc(db, 'userDirectory', params.targetUid), {
      status: 'active',
      blockSource: 'none',
      blockReason: '',
      blockedBy: '',
      sockpuppetExempt: true,
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      action: 'sockpuppet_approve_exempt',
      targetType: 'user',
      targetId: params.targetUid,
      summary: `Conta ${params.targetEmail} liberada e marcada como legítima (isenta do bloqueio automático).`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function toggleSockpuppetExemption(params: {
  actorUid: string;
  actorEmail: string;
  actorRole: 'admin' | 'bureaucrat';
  targetUid: string;
  targetEmail: string;
  exempt: boolean;
}): Promise<void> {
  const path = `userDirectory/${params.targetUid}`;
  try {
    await updateDoc(doc(db, 'userDirectory', params.targetUid), {
      sockpuppetExempt: params.exempt,
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      action: params.exempt ? 'sockpuppet_exempt_on' : 'sockpuppet_exempt_off',
      targetType: 'user',
      targetId: params.targetUid,
      summary: params.exempt
        ? `Isenção de bloqueio automático ativada para ${params.targetEmail}.`
        : `Isenção de bloqueio automático removida de ${params.targetEmail}.`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function autoBlockSuspectedUsersBatch(params: {
  actorUid: string;
  actorEmail: string;
  actorRole: 'admin' | 'bureaucrat';
  clusters: SockpuppetCluster[];
  threshold?: number;
}): Promise<{ blockedEmails: string[]; skippedProtected: number }> {
  const threshold = params.threshold ?? AUTO_BLOCK_SCORE_THRESHOLD;
  const candidates = new Map<string, { user: UserDirectoryView; score: number; matchedUid?: string; reasons: string[] }>();
  let skippedProtected = 0;

  for (const cluster of params.clusters) {
    if (cluster.score < threshold) continue;
    for (const acc of cluster.accounts) {
      if (isProtectedBureaucratEmail(acc.email) || acc.role === 'bureaucrat' || acc.role === 'admin' || acc.sockpuppetExempt) {
        skippedProtected += 1;
        continue;
      }
      if (acc.status !== 'active') continue;
      const peer = cluster.accounts.find((p) => p.uid !== acc.uid);
      const existing = candidates.get(acc.uid);
      if (!existing || cluster.score > existing.score) {
        candidates.set(acc.uid, {
          user: acc,
          score: cluster.score,
          matchedUid: peer?.uid,
          reasons: cluster.reasons,
        });
      }
    }
  }

  const blockedEmails: string[] = [];
  for (const item of candidates.values()) {
    const reason = `Bloqueio automático em varredura (${item.score} pts): ${item.reasons.join('; ')}.`.slice(0, 300);
    const payload: Record<string, unknown> = {
      status: 'blocked',
      blockSource: 'auto_sockpuppet',
      autoBlockScore: Math.max(50, Math.min(100, Math.round(item.score))),
      blockReason: reason,
      blockedBy: 'sistema-antifantoche',
      updatedAt: serverTimestamp(),
    };
    if (item.matchedUid) {
      payload.autoBlockMatchedUid = sanitizeId(item.matchedUid);
    }
    try {
      await updateDoc(doc(db, 'userDirectory', item.user.uid), payload);
      blockedEmails.push(item.user.email);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `userDirectory/${item.user.uid}`);
    }
  }

  if (blockedEmails.length > 0) {
    await writeAuditLog({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      action: 'sockpuppet_batch_autoblock',
      targetType: 'system',
      targetId: 'antifantoche',
      summary: `Varredura bloqueou automaticamente ${blockedEmails.length} conta(s) suspeita(s): ${blockedEmails.slice(0, 5).join(', ')}.`,
    });
  }

  return { blockedEmails, skippedProtected };
}

export async function updateManagedUserRole(params: {
  actorUid: string;
  actorEmail: string;
  actorRole: 'bureaucrat';
  targetUid: string;
  targetEmail: string;
  nextRole: UserRole;
}): Promise<void> {
  if (isProtectedBureaucratEmail(params.targetEmail) && params.nextRole !== 'bureaucrat') {
    throw new Error('Contas burocratas protegidas não podem ser rebaixadas.');
  }
  const path = `userDirectory/${params.targetUid}`;
  try {
    await updateDoc(doc(db, 'userDirectory', params.targetUid), {
      role: params.nextRole,
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      action: 'user_role_change',
      targetType: 'user',
      targetId: params.targetUid,
      summary: `Papel de ${params.targetEmail} alterado para "${params.nextRole}".`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateManagedUserRiskNote(params: {
  actorUid: string;
  actorEmail: string;
  actorRole: 'admin' | 'bureaucrat';
  targetUid: string;
  targetEmail: string;
  riskNote: string;
}): Promise<void> {
  const path = `userDirectory/${params.targetUid}`;
  try {
    await updateDoc(doc(db, 'userDirectory', params.targetUid), {
      riskNote: params.riskNote.trim().slice(0, 400),
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      action: 'user_risk_note',
      targetType: 'user',
      targetId: params.targetUid,
      summary: `Nota interna atualizada para ${params.targetEmail}.`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function upsertIpFlag(params: {
  actorUid: string;
  actorEmail: string;
  actorRole: 'admin' | 'bureaucrat';
  ipOrPrefix: string;
  status: IpFlagStatus;
  reason: string;
  existingId?: string;
  relatedIpHashes?: string[];
}): Promise<void> {
  const cleanIp = params.ipOrPrefix.trim().replace(/[^0-9a-fA-F.:/]/g, '').slice(0, 64);
  const flagId = sanitizeId(params.existingId || `ip_${cleanIp.replace(/[.:/]/g, '_')}`);
  const path = `ipFlags/${flagId}`;
  try {
    if (params.existingId) {
      await updateDoc(doc(db, 'ipFlags', flagId), {
        ipOrPrefix: cleanIp,
        status: params.status,
        reason: params.reason.trim().slice(0, 300),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, 'ipFlags', flagId), {
        ipOrPrefix: cleanIp,
        status: params.status,
        reason: params.reason.trim().slice(0, 300),
        createdBy: sanitizeId(params.actorUid),
        createdByEmail: params.actorEmail.slice(0, 160),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    if (params.relatedIpHashes && params.relatedIpHashes.length > 0) {
      const flagged = params.status === 'flagged' || params.status === 'blocked';
      await Promise.all(
        Array.from(new Set(params.relatedIpHashes))
          .filter((h) => h && h !== 'unavailable')
          .slice(0, 10)
          .map(async (h) => {
            try {
              const sigRef = doc(db, 'sockpuppetSignals', sanitizeId(`ip_${h}`));
              const sigSnap = await getDoc(sigRef);
              if (sigSnap.exists()) {
                await updateDoc(sigRef, { flagged, updatedAt: serverTimestamp() });
              }
            } catch {
              // Best-effort sync
            }
          })
      );
    }
    await writeAuditLog({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      action: `ip_${params.status}`,
      targetType: 'ip',
      targetId: cleanIp,
      summary: `IP/Prefixo ${cleanIp} marcado como "${params.status}". Motivo: ${params.reason.trim().slice(0, 200)}`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function removeIpFlag(params: {
  actorUid: string;
  actorEmail: string;
  actorRole: 'admin' | 'bureaucrat';
  flagId: string;
  ipOrPrefix: string;
  relatedIpHashes?: string[];
}): Promise<void> {
  const path = `ipFlags/${params.flagId}`;
  try {
    await deleteDoc(doc(db, 'ipFlags', params.flagId));
    if (params.relatedIpHashes && params.relatedIpHashes.length > 0) {
      await Promise.all(
        Array.from(new Set(params.relatedIpHashes))
          .filter((h) => h && h !== 'unavailable')
          .slice(0, 10)
          .map(async (h) => {
            try {
              const sigRef = doc(db, 'sockpuppetSignals', sanitizeId(`ip_${h}`));
              const sigSnap = await getDoc(sigRef);
              if (sigSnap.exists()) {
                await updateDoc(sigRef, { flagged: false, updatedAt: serverTimestamp() });
              }
            } catch {
              // Best-effort sync
            }
          })
      );
    }
    await writeAuditLog({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      action: 'ip_unflag',
      targetType: 'ip',
      targetId: params.ipOrPrefix,
      summary: `Marcação removida do IP/Prefixo ${params.ipOrPrefix}.`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export type SubmitAppealOutcome =
  | { status: 'submitted'; appealId: string }
  | { status: 'password_leak_blocked'; reason: string }
  | { status: 'password_leak_protected'; reason: string };

/**
 * Automatically locks a regular user's account when they attempt to disclose
 * their encryption password in a block appeal or admin contact message.
 * Protected bootstrap bureaucrats, admins, and bureaucrats are never locked.
 */
export async function lockAccountForPasswordLeak(
  user: User,
  callerRole: UserRole
): Promise<{ locked: boolean; reason: string; protectedSkipped: boolean }> {
  if (isProtectedBureaucratEmail(user.email) || callerRole === 'admin' || callerRole === 'bureaucrat') {
    return {
      locked: false,
      reason: PASSWORD_LEAK_BLOCK_REASON,
      protectedSkipped: true,
    };
  }
  const path = `userDirectory/${user.uid}`;
  try {
    await updateDoc(doc(db, 'userDirectory', user.uid), {
      status: 'blocked',
      blockSource: 'auto_password_leak',
      blockReason: PASSWORD_LEAK_BLOCK_REASON,
      blockedBy: 'sistema-antivazamento',
      updatedAt: serverTimestamp(),
    });
    return { locked: true, reason: PASSWORD_LEAK_BLOCK_REASON, protectedSkipped: false };
  } catch (error) {
    console.warn('Password-leak lock warning:', error instanceof Error ? error.message : String(error));
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Zero-Knowledge additional encrypted passphrase helpers for admins and bureaucrats.
 * The passphrase itself never leaves browser memory; only PBKDF2 salt/iterations and
 * an AES-256-GCM verifier are persisted under /users/{uid}/staffSecurity/passphrase.
 */
export const STAFF_PASSPHRASE_DOC_ID = 'passphrase';

export async function loadStaffSecurityProfile(uid: string): Promise<EncryptionVerifierProfile | null> {
  const path = `users/${uid}/staffSecurity/${STAFF_PASSPHRASE_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'staffSecurity', STAFF_PASSPHRASE_DOC_ID));
    if (!snap.exists()) return null;
    const data = snap.data() as Record<string, unknown>;
    if (
      typeof data.saltBase64 !== 'string' ||
      typeof data.verifierIv !== 'string' ||
      typeof data.verifierCiphertext !== 'string'
    ) {
      return null;
    }
    const iterations =
      typeof data.iterations === 'number' &&
      Number.isInteger(data.iterations) &&
      data.iterations >= 100000 &&
      data.iterations <= 600000
        ? data.iterations
        : 210000;
    return {
      saltBase64: data.saltBase64,
      iterations,
      verifierIv: data.verifierIv,
      verifierCiphertext: data.verifierCiphertext,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveStaffSecurityProfile(params: {
  actorUid: string;
  actorEmail: string;
  actorRole: 'admin' | 'bureaucrat';
  newPassword: string;
  currentPassword?: string;
  existingProfile: EncryptionVerifierProfile | null;
  accountVerifierProfile?: EncryptionVerifierProfile | null;
}): Promise<
  | { ok: true; profile: EncryptionVerifierProfile; key: CryptoKey }
  | { ok: false; error: string }
> {
  const strength = validateEncryptionPassword(params.newPassword);
  if (!strength.valid) {
    return {
      ok: false,
      error: strength.error || 'A senha adicional não atende aos requisitos mínimos de segurança.',
    };
  }

  if (params.existingProfile) {
    if (!params.currentPassword) {
      return { ok: false, error: 'Informe a senha adicional atual para realizar a troca.' };
    }
    const currentCheck = await unlockWithPassword(params.currentPassword, params.existingProfile);
    if (!currentCheck.ok) {
      return { ok: false, error: 'A senha adicional atual está incorreta.' };
    }
    if (params.currentPassword === params.newPassword) {
      return { ok: false, error: 'A nova senha adicional deve ser diferente da senha atual.' };
    }
  }

  if (params.accountVerifierProfile) {
    const sameAsMain = await unlockWithPassword(params.newPassword, params.accountVerifierProfile);
    if (sameAsMain.ok) {
      return {
        ok: false,
        error: 'A senha adicional da equipe deve ser diferente da sua senha principal de criptografia.',
      };
    }
  }

  const setup = await createEncryptionSetup(params.newPassword);
  const path = `users/${params.actorUid}/staffSecurity/${STAFF_PASSPHRASE_DOC_ID}`;
  const docRef = doc(db, 'users', params.actorUid, 'staffSecurity', STAFF_PASSPHRASE_DOC_ID);
  const isRotate = Boolean(params.existingProfile);

  try {
    if (isRotate) {
      await updateDoc(docRef, {
        saltBase64: setup.saltBase64,
        iterations: setup.iterations,
        verifierIv: setup.verifierIv,
        verifierCiphertext: setup.verifierCiphertext,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(docRef, {
        ownerId: params.actorUid,
        saltBase64: setup.saltBase64,
        iterations: setup.iterations,
        verifierIv: setup.verifierIv,
        verifierCiphertext: setup.verifierCiphertext,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    await writeAuditLog({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      action: isRotate ? 'staff_passphrase_rotate' : 'staff_passphrase_setup',
      targetType: 'system',
      targetId: params.actorUid,
      summary: isRotate
        ? `Senha criptografada adicional da equipe atualizada por ${params.actorEmail}.`
        : `Senha criptografada adicional da equipe configurada por ${params.actorEmail}.`,
    });

    return {
      ok: true,
      profile: {
        saltBase64: setup.saltBase64,
        iterations: setup.iterations,
        verifierIv: setup.verifierIv,
        verifierCiphertext: setup.verifierCiphertext,
      },
      key: setup.key,
    };
  } catch (error) {
    handleFirestoreError(error, isRotate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function submitBlockAppealOrContact(params: {
  user: User;
  callerRole: UserRole;
  kind: AppealKind;
  message: string;
  verifierProfile: EncryptionVerifierProfile | null;
  extraVerifierProfile?: EncryptionVerifierProfile | null;
  alreadyBlocked?: boolean;
}): Promise<SubmitAppealOutcome> {
  const cleanMsg = params.message.trim().slice(0, 1500);
  if (!cleanMsg) {
    throw new Error('Digite uma mensagem antes de enviar.');
  }

  const isStaffMember =
    isProtectedBureaucratEmail(params.user.email) ||
    params.callerRole === 'admin' ||
    params.callerRole === 'bureaucrat';

  let leaked = await detectEncryptionPasswordLeak(cleanMsg, params.verifierProfile);
  if (!leaked) {
    let staffVerifier = params.extraVerifierProfile ?? null;
    if (!staffVerifier && isStaffMember) {
      try {
        staffVerifier = await loadStaffSecurityProfile(params.user.uid);
      } catch {
        staffVerifier = null;
      }
    }
    if (staffVerifier) {
      leaked = await detectEncryptionPasswordLeak(cleanMsg, staffVerifier);
    }
  }

  if (leaked) {
    if (isStaffMember) {
      return {
        status: 'password_leak_protected',
        reason:
          'Envio cancelado localmente: foi detectada sua senha de criptografia ou senha adicional da equipe na mensagem. Nunca divulgue suas senhas a ninguém. Como esta conta é protegida/administrativa, ela não foi bloqueada.',
      };
    }

    if (!params.alreadyBlocked) {
      await lockAccountForPasswordLeak(params.user, params.callerRole);
    }

    return {
      status: 'password_leak_blocked',
      reason: PASSWORD_LEAK_BLOCK_REASON,
    };
  }

  const appealId = sanitizeId(`app_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
  const email = (params.user.email || '').trim().toLowerCase().slice(0, 160);
  const displayName = (params.user.displayName || email.split('@')[0] || 'Usuário Google').trim().slice(0, 120);
  const path = `blockAppeals/${appealId}`;
  try {
    await setDoc(doc(db, 'blockAppeals', appealId), {
      appealId,
      uid: params.user.uid,
      email,
      displayName,
      kind: params.kind,
      message: cleanMsg,
      status: 'open',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { status: 'submitted', appealId };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchOwnAppeals(uid: string): Promise<BlockAppealView[]> {
  const path = 'blockAppeals';
  try {
    const q = query(
      collection(db, 'blockAppeals'),
      where('uid', '==', uid),
      where('status', 'in', ['open', 'reviewing', 'resolved', 'rejected']),
      limit(20)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          appealId: String(data.appealId || d.id),
          uid: String(data.uid || ''),
          email: String(data.email || ''),
          displayName: String(data.displayName || ''),
          kind: (data.kind as AppealKind) || 'block_appeal',
          message: String(data.message || ''),
          status: (data.status as AppealStatus) || 'open',
          adminResponse: typeof data.adminResponse === 'string' ? data.adminResponse : undefined,
          handledBy: typeof data.handledBy === 'string' ? data.handledBy : undefined,
          createdMs: tsToMs(data.createdAt),
          updatedMs: tsToMs(data.updatedAt),
        } satisfies BlockAppealView;
      })
      .sort((a, b) => b.createdMs - a.createdMs);
  } catch {
    return [];
  }
}

export async function fetchBlockAppeals(): Promise<BlockAppealView[]> {
  const path = 'blockAppeals';
  try {
    const q = query(
      collection(db, 'blockAppeals'),
      where('status', 'in', ['open', 'reviewing', 'resolved', 'rejected']),
      limit(150)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          appealId: String(data.appealId || d.id),
          uid: String(data.uid || ''),
          email: String(data.email || ''),
          displayName: String(data.displayName || ''),
          kind: (data.kind as AppealKind) || 'block_appeal',
          message: String(data.message || ''),
          status: (data.status as AppealStatus) || 'open',
          adminResponse: typeof data.adminResponse === 'string' ? data.adminResponse : undefined,
          handledBy: typeof data.handledBy === 'string' ? data.handledBy : undefined,
          createdMs: tsToMs(data.createdAt),
          updatedMs: tsToMs(data.updatedAt),
        } satisfies BlockAppealView;
      })
      .sort((a, b) => b.createdMs - a.createdMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function updateBlockAppealStatus(params: {
  actorUid: string;
  actorEmail: string;
  actorRole: 'admin' | 'bureaucrat';
  appealId: string;
  targetUid: string;
  targetEmail: string;
  status: AppealStatus;
  adminResponse: string;
}): Promise<void> {
  const path = `blockAppeals/${params.appealId}`;
  try {
    await updateDoc(doc(db, 'blockAppeals', params.appealId), {
      status: params.status,
      adminResponse: params.adminResponse.trim().slice(0, 600),
      handledBy: params.actorEmail.slice(0, 160),
      updatedAt: serverTimestamp(),
    });
    await writeAuditLog({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      action: `appeal_${params.status}`,
      targetType: 'user',
      targetId: params.targetUid,
      summary: `Contestação/contato de ${params.targetEmail} marcada como "${params.status}".`,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}
