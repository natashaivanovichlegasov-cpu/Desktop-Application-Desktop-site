import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ClipboardList,
  Crown,
  Download,
  Eye,
  EyeOff,
  Fingerprint,
  Flag,
  Globe,
  Info,
  KeyRound,
  Loader2,
  Lock,
  LockKeyhole,
  MessageSquare,
  RefreshCw,
  ScanSearch,
  Search,
  Shield,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  analyzeSockpuppetClusters,
  AUTO_BLOCK_SCORE_THRESHOLD,
  BOOTSTRAP_BUREAUCRAT_EMAILS,
  exportAuditCsv,
  exportUsersCsv,
  isProtectedBureaucratEmail,
  maskIpForPrivacy,
  type AccountStatus,
  type AppealStatus,
  type AuditLogView,
  type BlockAppealView,
  type IpFlagStatus,
  type IpFlagView,
  type RiskSeverity,
  type UserDirectoryView,
  type UserRole,
  type UserSessionView,
} from '../lib/admin/sockpuppetEngine';
import {
  approveAndExemptUser,
  autoBlockSuspectedUsersBatch,
  fetchAuditLogs,
  fetchBlockAppeals,
  fetchIpFlags,
  fetchUserDirectory,
  fetchUserSessions,
  getStaffUnlockCooldownSeconds,
  loadStaffSecurityProfile,
  removeIpFlag,
  saveStaffSecurityProfile,
  toggleSockpuppetExemption,
  updateBlockAppealStatus,
  updateManagedUserRiskNote,
  updateManagedUserRole,
  updateManagedUserStatus,
  upsertIpFlag,
} from '../services/adminService';
import {
  ENCRYPTION_MIN_DIGITS,
  ENCRYPTION_MIN_PASSWORD_LENGTH,
  PASSWORD_SHARING_FORBIDDEN_MESSAGE,
  PASSWORD_SHARING_FORBIDDEN_TITLE,
  unlockWithPassword,
  validateEncryptionPassword,
  type EncryptionVerifierProfile,
} from '../lib/cryptoBox';

type AdminTab = 'overview' | 'users' | 'ipcheck' | 'sockpuppets' | 'sockpuppet_blocks' | 'appeals' | 'audit';
type StaffGateState = 'loading' | 'setup' | 'locked' | 'unlocked' | 'error';

interface AdminPanelWindowProps {
  user: User | null;
  callerRole: UserRole;
  accountVerifierProfile?: EncryptionVerifierProfile | null;
}

const ROLE_LABELS: Record<UserRole, string> = {
  bureaucrat: 'Burocrata',
  admin: 'Administrador',
  user: 'Usuário',
};

const STATUS_LABELS: Record<AccountStatus, string> = {
  active: 'Ativa',
  suspended: 'Suspensa',
  blocked: 'Bloqueada',
};

const IP_FLAG_LABELS: Record<IpFlagStatus, string> = {
  watch: 'Observação',
  flagged: 'Sinalizado',
  blocked: 'Bloqueado',
};

const SEVERITY_LABELS: Record<RiskSeverity, string> = {
  none: 'Normal',
  low: 'Baixo',
  medium: 'Médio',
  high: 'Alto',
  critical: 'Crítico',
};

function roleBadgeClass(role: UserRole): string {
  if (role === 'bureaucrat') return 'border-amber-500/50 bg-amber-500/15 text-amber-300';
  if (role === 'admin') return 'border-sky-500/50 bg-sky-500/15 text-sky-300';
  return 'border-slate-600/60 bg-slate-800/80 text-slate-300';
}

function statusBadgeClass(status: AccountStatus): string {
  if (status === 'active') return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300';
  if (status === 'suspended') return 'border-amber-500/40 bg-amber-500/15 text-amber-300';
  return 'border-rose-500/50 bg-rose-500/15 text-rose-300';
}

function riskBadgeClass(sev: RiskSeverity): string {
  if (sev === 'critical') return 'border-rose-500/60 bg-rose-950/80 text-rose-200';
  if (sev === 'high') return 'border-orange-500/50 bg-orange-950/70 text-orange-200';
  if (sev === 'medium') return 'border-amber-500/50 bg-amber-950/60 text-amber-200';
  if (sev === 'low') return 'border-sky-500/40 bg-sky-950/60 text-sky-200';
  return 'border-slate-700 bg-slate-900/70 text-slate-400';
}

function ipFlagBadgeClass(status: IpFlagStatus): string {
  if (status === 'blocked') return 'border-rose-500/60 bg-rose-500/20 text-rose-200';
  if (status === 'flagged') return 'border-amber-500/60 bg-amber-500/20 text-amber-200';
  return 'border-sky-500/50 bg-sky-500/20 text-sky-200';
}

function formatDatePt(ms: number): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function triggerCsvDownload(csv: string, fileName: string) {
  const safeName = fileName.replace(/[^a-zA-Z0-9_.-]/g, '_');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AdminPanelWindow({ user, callerRole, accountVerifierProfile }: AdminPanelWindowProps) {
  const isAuthorized = callerRole === 'admin' || callerRole === 'bureaucrat';
  const isBureaucrat = callerRole === 'bureaucrat';

  // Staff additional encrypted passphrase gate state (key strictly in memory)
  const [staffGate, setStaffGate] = useState<StaffGateState>('loading');
  const [staffProfile, setStaffProfile] = useState<EncryptionVerifierProfile | null>(null);
  const [, setStaffCryptoKey] = useState<CryptoKey | null>(null);
  const [staffPassInput, setStaffPassInput] = useState('');
  const [staffConfirmInput, setStaffConfirmInput] = useState('');
  const [showStaffPass, setShowStaffPass] = useState(false);
  const [staffError, setStaffError] = useState<string | null>(null);
  const [staffBusy, setStaffBusy] = useState(false);
  const [failedUnlockCount, setFailedUnlockCount] = useState(0);
  const [cooldownUntilMs, setCooldownUntilMs] = useState(0);
  const [cooldownRemainingSec, setCooldownRemainingSec] = useState(0);

  // Staff passphrase rotation modal state
  const [showRotateModal, setShowRotateModal] = useState(false);
  const [rotCurrent, setRotCurrent] = useState('');
  const [rotNew, setRotNew] = useState('');
  const [rotConfirm, setRotConfirm] = useState('');
  const [showRotPass, setShowRotPass] = useState(false);
  const [rotError, setRotError] = useState<string | null>(null);
  const [rotBusy, setRotBusy] = useState(false);

  const [tab, setTab] = useState<AdminTab>('overview');
  const [maskIps, setMaskIps] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err' | 'info'; text: string } | null>(null);

  const [users, setUsers] = useState<UserDirectoryView[]>([]);
  const [sessions, setSessions] = useState<UserSessionView[]>([]);
  const [ipFlags, setIpFlags] = useState<IpFlagView[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogView[]>([]);
  const [appeals, setAppeals] = useState<BlockAppealView[]>([]);
  const [appealReplyDrafts, setAppealReplyDrafts] = useState<Record<string, string>>({});

  // Filters
  const [userQuery, setUserQuery] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState<'all' | UserRole>('all');
  const [userStatusFilter, setUserStatusFilter] = useState<'all' | AccountStatus>('all');
  const [ipQuery, setIpQuery] = useState('');
  const [blockedQuery, setBlockedQuery] = useState('');
  const [appealQuery, setAppealQuery] = useState('');
  const [auditQuery, setAuditQuery] = useState('');

  // Inline Moderation Modal / Drawer state
  const [selectedUser, setSelectedUser] = useState<UserDirectoryView | null>(null);
  const [modStatus, setModStatus] = useState<AccountStatus>('active');
  const [modReason, setModReason] = useState('');
  const [modNote, setModNote] = useState('');
  const [modRole, setModRole] = useState<UserRole>('user');

  // Inline IP Flag form state
  const [flagIpInput, setFlagIpInput] = useState('');
  const [flagStatusInput, setFlagStatusInput] = useState<IpFlagStatus>('watch');
  const [flagReasonInput, setFlagReasonInput] = useState('');

  const displayIp = (ip: string | undefined) => (maskIps ? maskIpForPrivacy(ip) : ip || '—');

  const checkStaffSecurityProfile = useCallback(async () => {
    if (!isAuthorized || !user?.uid) {
      setStaffProfile(null);
      setStaffCryptoKey(null);
      setStaffGate('locked');
      return;
    }
    setStaffGate('loading');
    setStaffError(null);
    setStaffCryptoKey(null);
    try {
      const profile = await loadStaffSecurityProfile(user.uid);
      setStaffProfile(profile);
      setStaffGate(profile ? 'locked' : 'setup');
    } catch {
      setStaffError('Não foi possível consultar a proteção adicional da equipe no Firestore.');
      setStaffGate('error');
    }
  }, [isAuthorized, user?.uid]);

  useEffect(() => {
    void checkStaffSecurityProfile();
    return () => {
      setStaffCryptoKey(null);
    };
  }, [checkStaffSecurityProfile]);

  useEffect(() => {
    if (cooldownUntilMs <= Date.now()) {
      setCooldownRemainingSec(0);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((cooldownUntilMs - Date.now()) / 1000));
      setCooldownRemainingSec(rem);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownUntilMs]);

  const loadAllData = useCallback(async () => {
    if (!isAuthorized || staffGate !== 'unlocked') return;
    setLoading(true);
    setNotice(null);
    try {
      const [uList, sList, fList, aList, apList] = await Promise.all([
        fetchUserDirectory(),
        fetchUserSessions(),
        fetchIpFlags(),
        fetchAuditLogs(),
        fetchBlockAppeals(),
      ]);
      setUsers(uList);
      setSessions(sList);
      setIpFlags(fList);
      setAuditLogs(aList);
      setAppeals(apList);
    } catch (err) {
      setNotice({
        kind: 'err',
        text: err instanceof Error
          ? 'Permissão negada ou falha ao consultar dados administrativos no Firestore.'
          : 'Erro ao carregar dados.',
      });
    } finally {
      setLoading(false);
    }
  }, [isAuthorized, staffGate]);

  useEffect(() => {
    if (staffGate === 'unlocked') {
      void loadAllData();
    }
  }, [staffGate, loadAllData]);

  const handleLockAdminPanel = () => {
    setStaffCryptoKey(null);
    setStaffPassInput('');
    setStaffConfirmInput('');
    setShowStaffPass(false);
    setStaffError(null);
    setShowRotateModal(false);
    setRotCurrent('');
    setRotNew('');
    setRotConfirm('');
    setRotError(null);
    setUsers([]);
    setSessions([]);
    setIpFlags([]);
    setAuditLogs([]);
    setAppeals([]);
    setSelectedUser(null);
    setNotice(null);
    setStaffGate(staffProfile ? 'locked' : 'setup');
  };

  const handleSetupStaffPassphrase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setStaffError(null);
    const check = validateEncryptionPassword(staffPassInput);
    if (!check.valid) {
      setStaffError(check.error || 'A senha adicional não atende aos requisitos mínimos.');
      return;
    }
    if (staffPassInput !== staffConfirmInput) {
      setStaffError('A confirmação da senha adicional não coincide.');
      return;
    }
    setStaffBusy(true);
    try {
      const res = await saveStaffSecurityProfile({
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: isBureaucrat ? 'bureaucrat' : 'admin',
        newPassword: staffPassInput,
        existingProfile: null,
        accountVerifierProfile: accountVerifierProfile ?? null,
      });
      if (!res.ok) {
        setStaffError(res.error);
        return;
      }
      setStaffProfile(res.profile);
      setStaffCryptoKey(res.key);
      setStaffPassInput('');
      setStaffConfirmInput('');
      setShowStaffPass(false);
      setFailedUnlockCount(0);
      setCooldownUntilMs(0);
      setStaffGate('unlocked');
    } catch {
      setStaffError('Não foi possível salvar a senha adicional criptografada. Verifique suas permissões.');
    } finally {
      setStaffBusy(false);
    }
  };

  const handleUnlockStaffPanel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!staffProfile) return;
    if (cooldownUntilMs > Date.now()) {
      const rem = Math.ceil((cooldownUntilMs - Date.now()) / 1000);
      setStaffError(`Muitas tentativas incorretas. Aguarde ${rem}s para tentar novamente.`);
      return;
    }
    if (!staffPassInput) {
      setStaffError('Digite sua senha adicional criptografada.');
      return;
    }
    setStaffError(null);
    setStaffBusy(true);
    try {
      const res = await unlockWithPassword(staffPassInput, staffProfile);
      if (!res.ok) {
        const nextFails = failedUnlockCount + 1;
        setFailedUnlockCount(nextFails);
        const waitSec = getStaffUnlockCooldownSeconds(nextFails);
        if (waitSec > 0) {
          setCooldownUntilMs(Date.now() + waitSec * 1000);
          setStaffError(`Senha adicional incorreta. Bloqueio temporário por ${waitSec}s após ${nextFails} tentativas.`);
        } else {
          setStaffError('Senha adicional criptografada incorreta.');
        }
        return;
      }
      setStaffCryptoKey(res.key);
      setStaffPassInput('');
      setShowStaffPass(false);
      setFailedUnlockCount(0);
      setCooldownUntilMs(0);
      setStaffGate('unlocked');
    } finally {
      setStaffBusy(false);
    }
  };

  const handleRotateStaffPassphrase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !staffProfile) return;
    setRotError(null);
    if (!rotCurrent) {
      setRotError('Informe a senha adicional atual.');
      return;
    }
    const check = validateEncryptionPassword(rotNew);
    if (!check.valid) {
      setRotError(check.error || 'A nova senha adicional não atende aos requisitos mínimos.');
      return;
    }
    if (rotNew !== rotConfirm) {
      setRotError('A confirmação da nova senha não coincide.');
      return;
    }
    setRotBusy(true);
    try {
      const res = await saveStaffSecurityProfile({
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: isBureaucrat ? 'bureaucrat' : 'admin',
        currentPassword: rotCurrent,
        newPassword: rotNew,
        existingProfile: staffProfile,
        accountVerifierProfile: accountVerifierProfile ?? null,
      });
      if (!res.ok) {
        setRotError(res.error);
        return;
      }
      setStaffProfile(res.profile);
      setStaffCryptoKey(res.key);
      setRotCurrent('');
      setRotNew('');
      setRotConfirm('');
      setShowRotPass(false);
      setShowRotateModal(false);
      setNotice({ kind: 'ok', text: 'Senha adicional criptografada atualizada com sucesso.' });
      await loadAllData();
    } catch {
      setRotError('Não foi possível atualizar a senha adicional criptografada.');
    } finally {
      setRotBusy(false);
    }
  };

  const staffStrength = useMemo(() => validateEncryptionPassword(staffPassInput), [staffPassInput]);
  const rotStrength = useMemo(() => validateEncryptionPassword(rotNew), [rotNew]);

  const analysis = useMemo(
    () => analyzeSockpuppetClusters(users, sessions, ipFlags),
    [users, sessions, ipFlags]
  );

  const autoBlockedUsers = useMemo(
    () =>
      users.filter(
        (u) =>
          u.status !== 'active' &&
          (u.blockSource === 'auto_sockpuppet' ||
            /fantoche|sockpuppet/i.test(u.blockReason || ''))
      ),
    [users]
  );

  const manualBlockedUsers = useMemo(
    () =>
      users.filter(
        (u) =>
          u.status !== 'active' &&
          !(
            u.blockSource === 'auto_sockpuppet' ||
            /fantoche|sockpuppet/i.test(u.blockReason || '')
          )
      ),
    [users]
  );

  const exemptUsers = useMemo(
    () => users.filter((u) => u.sockpuppetExempt === true),
    [users]
  );

  const eligibleSuspectCount = useMemo(() => {
    const uids = new Set<string>();
    for (const c of analysis.clusters) {
      if (c.score < AUTO_BLOCK_SCORE_THRESHOLD) continue;
      for (const acc of c.accounts) {
        if (
          acc.status === 'active' &&
          acc.role === 'user' &&
          !isProtectedBureaucratEmail(acc.email) &&
          !acc.sockpuppetExempt
        ) {
          uids.add(acc.uid);
        }
      }
    }
    return uids.size;
  }, [analysis.clusters]);

  const kpis = useMemo(() => {
    const active = users.filter((u) => u.status === 'active').length;
    const restricted = users.filter((u) => u.status !== 'active').length;
    const staff = users.filter((u) => u.role === 'admin' || u.role === 'bureaucrat').length;
    const criticalClusters = analysis.clusters.filter(
      (c) => c.severity === 'critical' || c.severity === 'high'
    ).length;
    return {
      totalUsers: users.length,
      active,
      restricted,
      autoBlocked: autoBlockedUsers.length,
      manualBlocked: manualBlockedUsers.length,
      exempt: exemptUsers.length,
      eligibleSuspects: eligibleSuspectCount,
      staff,
      clusters: analysis.clusters.length,
      criticalClusters,
      flaggedIps: ipFlags.length,
      sessions: sessions.length,
    };
  }, [
    users,
    autoBlockedUsers.length,
    manualBlockedUsers.length,
    exemptUsers.length,
    eligibleSuspectCount,
    analysis.clusters,
    ipFlags.length,
    sessions.length,
  ]);

  const filteredUsers = useMemo(() => {
    const q = userQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (userRoleFilter !== 'all' && u.role !== userRoleFilter) return false;
      if (userStatusFilter !== 'all' && u.status !== userStatusFilter) return false;
      if (!q) return true;
      return (
        u.displayName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.uid.toLowerCase().includes(q) ||
        (u.lastIp || '').toLowerCase().includes(q)
      );
    });
  }, [users, userQuery, userRoleFilter, userStatusFilter]);

  const filteredIpSummary = useMemo(() => {
    const q = ipQuery.trim().toLowerCase();
    if (!q) return analysis.ipSummary;
    return analysis.ipSummary.filter(
      (entry) =>
        entry.ip.toLowerCase().includes(q) ||
        entry.ipPrefix.toLowerCase().includes(q) ||
        entry.emails.some((e) => e.toLowerCase().includes(q)) ||
        entry.uids.some((id) => id.toLowerCase().includes(q))
    );
  }, [analysis.ipSummary, ipQuery]);

  const filteredSessions = useMemo(() => {
    const q = ipQuery.trim().toLowerCase();
    const base = !q
      ? sessions
      : sessions.filter(
          (s) =>
            s.ip.toLowerCase().includes(q) ||
            s.ipPrefix.toLowerCase().includes(q) ||
            s.email.toLowerCase().includes(q) ||
            s.uid.toLowerCase().includes(q) ||
            s.deviceHash.toLowerCase().includes(q)
        );
    return base.slice(0, 120);
  }, [sessions, ipQuery]);

  const filteredBlockedSockpuppets = useMemo(() => {
    const q = blockedQuery.trim().toLowerCase();
    if (!q) return autoBlockedUsers;
    return autoBlockedUsers.filter(
      (u) =>
        u.displayName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.uid.toLowerCase().includes(q) ||
        (u.blockReason || '').toLowerCase().includes(q) ||
        (u.lastIp || '').toLowerCase().includes(q)
    );
  }, [autoBlockedUsers, blockedQuery]);

  const filteredAudit = useMemo(() => {
    const q = auditQuery.trim().toLowerCase();
    if (!q) return auditLogs;
    return auditLogs.filter(
      (l) =>
        l.actorEmail.toLowerCase().includes(q) ||
        l.action.toLowerCase().includes(q) ||
        l.targetId.toLowerCase().includes(q) ||
        l.summary.toLowerCase().includes(q)
    );
  }, [auditLogs, auditQuery]);

  const openModeration = (target: UserDirectoryView) => {
    setSelectedUser(target);
    setModStatus(target.status);
    setModReason(target.blockReason || '');
    setModNote(target.riskNote || '');
    setModRole(target.role);
  };

  const handleSaveStatus = async () => {
    if (!user || !selectedUser) return;
    if (isProtectedBureaucratEmail(selectedUser.email) && modStatus !== 'active') {
      setNotice({ kind: 'err', text: 'As contas burocratas protegidas não podem ser bloqueadas ou suspensas.' });
      return;
    }
    if (modStatus !== 'active' && !modReason.trim()) {
      setNotice({ kind: 'err', text: 'Informe o motivo para bloquear ou suspender a conta.' });
      return;
    }
    setBusyAction(true);
    try {
      await updateManagedUserStatus({
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: isBureaucrat ? 'bureaucrat' : 'admin',
        targetUid: selectedUser.uid,
        targetEmail: selectedUser.email,
        status: modStatus,
        blockReason: modReason,
        blockSource: modStatus === 'active' ? 'none' : 'manual',
      });
      setNotice({ kind: 'ok', text: `Status de ${selectedUser.email} atualizado para "${STATUS_LABELS[modStatus]}".` });
      setSelectedUser(null);
      await loadAllData();
    } catch {
      setNotice({ kind: 'err', text: 'Não foi possível alterar o status deste usuário.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleApproveAndExempt = async (target: UserDirectoryView) => {
    if (!user) return;
    setBusyAction(true);
    try {
      await approveAndExemptUser({
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: isBureaucrat ? 'bureaucrat' : 'admin',
        targetUid: target.uid,
        targetEmail: target.email,
      });
      setNotice({
        kind: 'ok',
        text: `${target.email} foi liberado e adicionado à lista de isenção contra bloqueio automático.`,
      });
      await loadAllData();
    } catch {
      setNotice({ kind: 'err', text: 'Erro ao liberar e isentar esta conta.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleReactivateWithoutExempt = async (target: UserDirectoryView) => {
    if (!user) return;
    setBusyAction(true);
    try {
      await updateManagedUserStatus({
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: isBureaucrat ? 'bureaucrat' : 'admin',
        targetUid: target.uid,
        targetEmail: target.email,
        status: 'active',
        blockReason: '',
        blockSource: 'none',
        sockpuppetExempt: false,
      });
      setNotice({
        kind: 'ok',
        text: `${target.email} foi reativado (continua sujeito ao monitoramento automático).`,
      });
      await loadAllData();
    } catch {
      setNotice({ kind: 'err', text: 'Erro ao reativar esta conta.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleToggleExempt = async (target: UserDirectoryView, exempt: boolean) => {
    if (!user) return;
    setBusyAction(true);
    try {
      await toggleSockpuppetExemption({
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: isBureaucrat ? 'bureaucrat' : 'admin',
        targetUid: target.uid,
        targetEmail: target.email,
        exempt,
      });
      setNotice({
        kind: 'ok',
        text: exempt
          ? `${target.email} agora está isento do bloqueio automático.`
          : `Isenção removida de ${target.email}.`,
      });
      if (selectedUser && selectedUser.uid === target.uid) {
        setSelectedUser({ ...selectedUser, sockpuppetExempt: exempt });
      }
      await loadAllData();
    } catch {
      setNotice({ kind: 'err', text: 'Erro ao atualizar isenção de conta.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleBatchAutoBlock = async () => {
    if (!user) return;
    setBusyAction(true);
    try {
      const result = await autoBlockSuspectedUsersBatch({
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: isBureaucrat ? 'bureaucrat' : 'admin',
        clusters: analysis.clusters,
      });
      if (result.blockedEmails.length === 0) {
        setNotice({
          kind: 'info',
          text: `Nenhuma nova conta elegível atingiu o limiar (${AUTO_BLOCK_SCORE_THRESHOLD} pts). ${result.skippedProtected} conta(s) protegida(s)/isenta(s) preservada(s).`,
        });
      } else {
        setNotice({
          kind: 'ok',
          text: `${result.blockedEmails.length} conta(s) suspeita(s) bloqueada(s) automaticamente (${result.skippedProtected} protegida(s)/isenta(s) ignorada(s)).`,
        });
      }
      await loadAllData();
    } catch {
      setNotice({ kind: 'err', text: 'Falha ao executar varredura de bloqueio automático.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveRole = async () => {
    if (!user || !selectedUser || !isBureaucrat) return;
    if (isProtectedBureaucratEmail(selectedUser.email) && modRole !== 'bureaucrat') {
      setNotice({ kind: 'err', text: 'As contas burocratas protegidas não podem ser rebaixadas.' });
      return;
    }
    setBusyAction(true);
    try {
      await updateManagedUserRole({
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: 'bureaucrat',
        targetUid: selectedUser.uid,
        targetEmail: selectedUser.email,
        nextRole: modRole,
      });
      setNotice({ kind: 'ok', text: `Papel de ${selectedUser.email} alterado para "${ROLE_LABELS[modRole]}".` });
      setSelectedUser(null);
      await loadAllData();
    } catch {
      setNotice({ kind: 'err', text: 'Erro ao atualizar o papel (somente burocratas podem alterar papéis).' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveNote = async () => {
    if (!user || !selectedUser) return;
    setBusyAction(true);
    try {
      await updateManagedUserRiskNote({
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: isBureaucrat ? 'bureaucrat' : 'admin',
        targetUid: selectedUser.uid,
        targetEmail: selectedUser.email,
        riskNote: modNote,
      });
      setNotice({ kind: 'ok', text: `Nota interna salva para ${selectedUser.email}.` });
      await loadAllData();
    } catch {
      setNotice({ kind: 'err', text: 'Erro ao salvar nota interna.' });
    } finally {
      setBusyAction(false);
    }
  };

  const collectIpHashesForTarget = (ipOrPrefix: string): string[] => {
    const target = ipOrPrefix.trim();
    const hashes = new Set<string>();
    for (const s of sessions) {
      if ((s.ip === target || s.ipPrefix === target) && s.ipHash && s.ipHash !== 'unavailable') {
        hashes.add(s.ipHash);
      }
    }
    for (const u of users) {
      if ((u.lastIp === target || u.lastIpPrefix === target) && u.lastIpHash && u.lastIpHash !== 'unavailable') {
        hashes.add(u.lastIpHash);
      }
    }
    return Array.from(hashes);
  };

  const handleSubmitIpFlag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !flagIpInput.trim() || !flagReasonInput.trim()) {
      setNotice({ kind: 'err', text: 'Preencha o IP/prefixo e o motivo.' });
      return;
    }
    const existing = ipFlags.find((f) => f.ipOrPrefix === flagIpInput.trim());
    setBusyAction(true);
    try {
      await upsertIpFlag({
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: isBureaucrat ? 'bureaucrat' : 'admin',
        ipOrPrefix: flagIpInput.trim(),
        status: flagStatusInput,
        reason: flagReasonInput.trim(),
        existingId: existing?.id,
        relatedIpHashes: collectIpHashesForTarget(flagIpInput.trim()),
      });
      setNotice({ kind: 'ok', text: `IP/prefixo "${flagIpInput.trim()}" salvo como ${IP_FLAG_LABELS[flagStatusInput]}.` });
      setFlagIpInput('');
      setFlagReasonInput('');
      await loadAllData();
    } catch {
      setNotice({ kind: 'err', text: 'Erro ao registrar marcação de IP.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleRemoveIpFlag = async (flag: IpFlagView) => {
    if (!user) return;
    setBusyAction(true);
    try {
      await removeIpFlag({
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: isBureaucrat ? 'bureaucrat' : 'admin',
        flagId: flag.id,
        ipOrPrefix: flag.ipOrPrefix,
        relatedIpHashes: collectIpHashesForTarget(flag.ipOrPrefix),
      });
      setNotice({ kind: 'ok', text: `Marcação removida para ${flag.ipOrPrefix}.` });
      await loadAllData();
    } catch {
      setNotice({ kind: 'err', text: 'Erro ao remover marcação de IP.' });
    } finally {
      setBusyAction(false);
    }
  };

  const handleUpdateAppeal = async (appeal: BlockAppealView, nextStatus: AppealStatus) => {
    if (!user) return;
    setBusyAction(true);
    try {
      const reply = (appealReplyDrafts[appeal.appealId] ?? appeal.adminResponse ?? '').trim();
      await updateBlockAppealStatus({
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: isBureaucrat ? 'bureaucrat' : 'admin',
        appealId: appeal.appealId,
        targetUid: appeal.uid,
        targetEmail: appeal.email,
        status: nextStatus,
        adminResponse: reply,
      });
      setNotice({ kind: 'ok', text: `Contestação de ${appeal.email} atualizada.` });
      await loadAllData();
    } catch {
      setNotice({ kind: 'err', text: 'Não foi possível atualizar esta contestação.' });
    } finally {
      setBusyAction(false);
    }
  };

  if (!isAuthorized) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-[#0e141f] p-8 text-center text-slate-200">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-rose-500/40 bg-rose-500/15 text-rose-300">
          <Lock className="h-7 w-7" />
        </div>
        <h2 className="mt-4 text-lg font-semibold text-white">Acesso Restrito</h2>
        <p className="mt-2 max-w-md text-sm text-slate-400">
          A área de administração, checagem de IP e gestão de contas Google é exclusiva para
          <strong> Administradores</strong> e <strong>Burocratas</strong> autorizados pelas regras de segurança do banco de dados.
        </p>
      </div>
    );
  }

  if (staffGate === 'loading') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-[#0e141f] p-8 text-center text-slate-200">
        <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
        <p className="text-sm text-slate-300">Verificando proteção adicional criptografada da equipe...</p>
      </div>
    );
  }

  if (staffGate === 'error') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-[#0e141f] p-8 text-center text-slate-200">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-rose-500/40 bg-rose-500/15 text-rose-300">
          <AlertTriangle className="h-6 w-6" />
        </div>
        <h2 className="text-base font-semibold text-white">Falha ao verificar senha adicional</h2>
        <p className="max-w-md text-xs text-slate-400">{staffError || 'Erro inesperado ao consultar seu perfil de segurança.'}</p>
        <button
          type="button"
          onClick={() => void checkStaffSecurityProfile()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-sky-600/60 bg-sky-950/60 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-900/60"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Tentar novamente
        </button>
      </div>
    );
  }

  if (staffGate === 'setup' || staffGate === 'locked') {
    const isSetup = staffGate === 'setup';
    return (
      <div className="flex h-full min-h-0 flex-col items-center justify-center overflow-y-auto bg-[#0d131d] p-5 text-slate-100">
        <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#121a27] p-5 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-amber-500/40 bg-amber-500/15 text-amber-300">
              {isSetup ? <KeyRound className="h-5 w-5" /> : <LockKeyhole className="h-5 w-5" />}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white">
                  {isSetup ? 'Configurar Senha Adicional da Equipe' : 'Painel Bloqueado por Senha Adicional'}
                </h2>
                <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${roleBadgeClass(callerRole)}`}>
                  {ROLE_LABELS[callerRole]}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-400">
                {isSetup
                  ? 'Crie uma senha criptografada exclusiva (AES-256-GCM + PBKDF2 210k), distinta da senha principal da conta.'
                  : 'Digite sua senha criptografada adicional para desbloquear os dados administrativos e de CheckUser.'}
              </p>
            </div>
          </div>

          <div className="mt-4 rounded-xl border border-rose-500/45 bg-rose-950/45 p-3 text-[11px] text-rose-100">
            <div className="flex items-center gap-1.5 font-semibold text-rose-200">
              <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
              <span>{PASSWORD_SHARING_FORBIDDEN_TITLE}</span>
            </div>
            <p className="mt-1 leading-relaxed text-rose-200/90">
              {PASSWORD_SHARING_FORBIDDEN_MESSAGE} Esta senha adicional é verificada apenas localmente no seu navegador e nunca pode ser recuperada caso esquecida.
            </p>
          </div>

          <form
            onSubmit={(e) => void (isSetup ? handleSetupStaffPassphrase(e) : handleUnlockStaffPanel(e))}
            className="mt-4 space-y-3"
          >
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-300">
                {isSetup ? 'Nova senha adicional criptografada' : 'Senha adicional criptografada'}
              </label>
              <div className="relative">
                <input
                  type={showStaffPass ? 'text' : 'password'}
                  value={staffPassInput}
                  onChange={(e) => setStaffPassInput(e.target.value)}
                  autoComplete={isSetup ? 'new-password' : 'current-password'}
                  placeholder={isSetup ? 'Mínimo 12 caracteres, maiús., minús. e 3 números' : 'Digite sua senha adicional...'}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-3 pr-9 text-xs text-white focus:border-amber-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowStaffPass((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                  title={showStaffPass ? 'Ocultar senha' : 'Mostrar senha'}
                >
                  {showStaffPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {isSetup && (
              <>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-300">
                    Confirmar senha adicional
                  </label>
                  <input
                    type={showStaffPass ? 'text' : 'password'}
                    value={staffConfirmInput}
                    onChange={(e) => setStaffConfirmInput(e.target.value)}
                    autoComplete="new-password"
                    placeholder="Repita a senha adicional..."
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 text-[10px]">
                  <span className={staffStrength.hasMinLength ? 'text-emerald-300' : 'text-slate-400'}>
                    {staffStrength.hasMinLength ? '✓' : '•'} Mínimo {ENCRYPTION_MIN_PASSWORD_LENGTH} caracteres
                  </span>
                  <span className={staffStrength.hasUppercase ? 'text-emerald-300' : 'text-slate-400'}>
                    {staffStrength.hasUppercase ? '✓' : '•'} 1+ letra maiúscula
                  </span>
                  <span className={staffStrength.hasLowercase ? 'text-emerald-300' : 'text-slate-400'}>
                    {staffStrength.hasLowercase ? '✓' : '•'} 1+ letra minúscula
                  </span>
                  <span className={staffStrength.hasMinDigits ? 'text-emerald-300' : 'text-slate-400'}>
                    {staffStrength.hasMinDigits ? '✓' : '•'} {ENCRYPTION_MIN_DIGITS}+ números ({staffStrength.digitCount})
                  </span>
                </div>
              </>
            )}

            {!isSetup && cooldownRemainingSec > 0 && (
              <div className="rounded-lg border border-amber-600/50 bg-amber-950/50 px-3 py-2 text-[11px] text-amber-200">
                Aguarde <strong>{cooldownRemainingSec}s</strong> antes de tentar desbloquear novamente.
              </div>
            )}

            {staffError && (
              <div className="rounded-lg border border-rose-700/60 bg-rose-950/60 px-3 py-2 text-[11px] text-rose-200">
                {staffError}
              </div>
            )}

            <button
              type="submit"
              disabled={staffBusy || (!isSetup && cooldownRemainingSec > 0)}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-amber-500 px-3 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-400 disabled:opacity-50"
            >
              {staffBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isSetup ? (
                <ShieldCheck className="h-4 w-4" />
              ) : (
                <LockKeyhole className="h-4 w-4" />
              )}
              {isSetup ? 'Salvar e Desbloquear Painel' : 'Desbloquear Painel'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-[#0d131d] text-slate-100">
      {/* Header Bar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#121a27] px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-amber-500/40 bg-amber-500/15 text-amber-300">
            {isBureaucrat ? <Crown className="h-4 w-4" /> : <Shield className="h-4 w-4" />}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-white">Painel de Administração & CheckUser</h2>
              <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${roleBadgeClass(callerRole)}`}>
                {ROLE_LABELS[callerRole]}
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Gestão de contas Google, checagem de IP, detecção de contas fantoches e auditoria
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setRotError(null);
              setRotCurrent('');
              setRotNew('');
              setRotConfirm('');
              setShowRotateModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-700/60 bg-amber-950/50 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 hover:bg-amber-900/50"
            title="Trocar senha adicional criptografada da equipe"
          >
            <KeyRound className="h-3.5 w-3.5" />
            Trocar Senha
          </button>
          <button
            type="button"
            onClick={handleLockAdminPanel}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-700/60 bg-rose-950/50 px-2.5 py-1.5 text-[11px] font-medium text-rose-200 hover:bg-rose-900/50"
            title="Bloquear painel imediatamente e limpar chave da memória"
          >
            <Lock className="h-3.5 w-3.5" />
            Bloquear Painel
          </button>
          <button
            type="button"
            onClick={() => setMaskIps((m) => !m)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
            title="Alternar mascaramento parcial de endereços IP (privacidade em tela / LGPD)"
          >
            {maskIps ? <Eye className="h-3.5 w-3.5 text-sky-400" /> : <EyeOff className="h-3.5 w-3.5 text-amber-400" />}
            {maskIps ? 'Mostrar IPs' : 'Ocultar IPs'}
          </button>
          <button
            type="button"
            onClick={() => void loadAllData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-700/60 bg-sky-950/60 px-2.5 py-1.5 text-[11px] font-medium text-sky-200 hover:bg-sky-900/60 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </button>
        </div>
      </header>

      {showRotateModal && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-[#121a27] p-5 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-amber-400" />
                <h3 className="text-sm font-semibold text-white">Trocar Senha Adicional da Equipe</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowRotateModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              Confirme sua senha adicional atual e defina uma nova senha criptografada distinta da senha principal da conta.
            </p>
            <form onSubmit={(e) => void handleRotateStaffPassphrase(e)} className="mt-3 space-y-2.5">
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Senha adicional atual</label>
                <div className="relative">
                  <input
                    type={showRotPass ? 'text' : 'password'}
                    value={rotCurrent}
                    onChange={(e) => setRotCurrent(e.target.value)}
                    autoComplete="current-password"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-3 pr-9 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowRotPass((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                  >
                    {showRotPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Nova senha adicional</label>
                <input
                  type={showRotPass ? 'text' : 'password'}
                  value={rotNew}
                  onChange={(e) => setRotNew(e.target.value)}
                  autoComplete="new-password"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-300">Confirmar nova senha adicional</label>
                <input
                  type={showRotPass ? 'text' : 'password'}
                  value={rotConfirm}
                  onChange={(e) => setRotConfirm(e.target.value)}
                  autoComplete="new-password"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-slate-950/60 p-2 text-[10px]">
                <span className={rotStrength.hasMinLength ? 'text-emerald-300' : 'text-slate-400'}>
                  {rotStrength.hasMinLength ? '✓' : '•'} {ENCRYPTION_MIN_PASSWORD_LENGTH}+ caracteres
                </span>
                <span className={rotStrength.hasUppercase ? 'text-emerald-300' : 'text-slate-400'}>
                  {rotStrength.hasUppercase ? '✓' : '•'} 1+ maiúscula
                </span>
                <span className={rotStrength.hasLowercase ? 'text-emerald-300' : 'text-slate-400'}>
                  {rotStrength.hasLowercase ? '✓' : '•'} 1+ minúscula
                </span>
                <span className={rotStrength.hasMinDigits ? 'text-emerald-300' : 'text-slate-400'}>
                  {rotStrength.hasMinDigits ? '✓' : '•'} {ENCRYPTION_MIN_DIGITS}+ números ({rotStrength.digitCount})
                </span>
              </div>
              {rotError && (
                <div className="rounded-lg border border-rose-700/60 bg-rose-950/60 px-3 py-2 text-[11px] text-rose-200">
                  {rotError}
                </div>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowRotateModal(false)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={rotBusy}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                >
                  {rotBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Atualizar Senha
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Tabs */}
      <nav className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-slate-800 bg-[#101723] px-3 py-1.5 text-xs">
        {(
          [
            ['overview', 'Visão Geral', ShieldCheck],
            ['users', `Usuários (${users.length})`, Users],
            ['ipcheck', `Checagem de IP (${analysis.ipSummary.length})`, Globe],
            ['sockpuppets', `Fantoches (${analysis.clusters.length})`, Fingerprint],
            ['sockpuppet_blocks', `Bloqueios Fantoches (${kpis.autoBlocked})`, ShieldBan],
            ['appeals', `Contestações (${appeals.filter((a) => a.status === 'open').length})`, MessageSquare],
            ['audit', `Auditoria (${auditLogs.length})`, ClipboardList],
          ] as Array<[AdminTab, string, React.ComponentType<{ className?: string }>]>
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition-colors ${
              tab === id
                ? 'bg-sky-600/20 text-sky-200 border border-sky-500/40'
                : 'border border-transparent text-slate-400 hover:bg-slate-800/70 hover:text-slate-100'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {/* Notice Banner */}
      {notice && (
        <div
          className={`flex shrink-0 items-center justify-between gap-2 border-b px-4 py-1.5 text-xs ${
            notice.kind === 'err'
              ? 'border-rose-800 bg-rose-950/70 text-rose-200'
              : notice.kind === 'ok'
                ? 'border-emerald-800 bg-emerald-950/60 text-emerald-200'
                : 'border-sky-800 bg-sky-950/60 text-sky-200'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-[11px] opacity-80 hover:opacity-100"
          >
            Fechar
          </button>
        </div>
      )}

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {loading && users.length === 0 ? (
          <div className="flex h-48 items-center justify-center gap-2 text-sm text-slate-400">
            <Loader2 className="h-5 w-5 animate-spin text-sky-400" />
            Carregando diretório e sessões de segurança...
          </div>
        ) : (
          <>
            {/* TAB: OVERVIEW */}
            {tab === 'overview' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <div className="rounded-xl border border-slate-800 bg-[#121a27] p-3.5">
                    <div className="text-[11px] text-slate-400">Contas Google cadastradas</div>
                    <div className="mt-1 font-mono-wiki text-2xl font-bold text-white">{kpis.totalUsers}</div>
                    <div className="mt-0.5 text-[10px] text-emerald-400">{kpis.active} ativa(s) · {kpis.staff} da equipe</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTab('sockpuppet_blocks')}
                    className="rounded-xl border border-slate-800 bg-[#121a27] p-3.5 text-left transition-colors hover:border-rose-500/50"
                  >
                    <div className="text-[11px] text-slate-400">Suspensas / Bloqueadas</div>
                    <div className="mt-1 font-mono-wiki text-2xl font-bold text-rose-300">{kpis.restricted}</div>
                    <div className="mt-0.5 text-[10px] text-rose-200/80">
                      {kpis.autoBlocked} auto-fantoche · Gerenciar →
                    </div>
                  </button>
                  <div className="rounded-xl border border-slate-800 bg-[#121a27] p-3.5">
                    <div className="text-[11px] text-slate-400">Grupos suspeitos (Fantoches)</div>
                    <div className="mt-1 font-mono-wiki text-2xl font-bold text-amber-300">{kpis.clusters}</div>
                    <div className="mt-0.5 text-[10px] text-orange-300">{kpis.criticalClusters} de risco alto/crítico</div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-[#121a27] p-3.5">
                    <div className="text-[11px] text-slate-400">Sessões & IPs monitorados</div>
                    <div className="mt-1 font-mono-wiki text-2xl font-bold text-sky-300">{kpis.sessions}</div>
                    <div className="mt-0.5 text-[10px] text-slate-400">{kpis.flaggedIps} IP(s) na lista</div>
                  </div>
                </div>

                {/* LGPD & E2E Encryption Notice */}
                <div className="flex items-start gap-3 rounded-xl border border-sky-800/60 bg-sky-950/30 p-3.5 text-xs text-sky-100">
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                  <div className="space-y-1">
                    <p className="font-semibold text-sky-200">Garantia LGPD & Criptografia Ponta-a-Ponta</p>
                    <p className="text-[11px] leading-relaxed text-slate-300">
                      Este painel exibe exclusivamente metadados de conta e sessão (e-mail Google verificado, papel, status,
                      IP, sub-rede, assinatura anônima de navegador e trilha de auditoria). Arquivos, notas, desenhos e
                      preferências protegidos com senha pessoal <strong>AES-256-GCM</strong> permanecem matematicamente
                      inacessíveis mesmo para administradores e burocratas.
                    </p>
                  </div>
                </div>

                {/* Highlighted Sockpuppet Alerts */}
                <div className="rounded-xl border border-slate-800 bg-[#121a27] p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-amber-300">
                      <ShieldAlert className="h-4 w-4" />
                      Alertas Recentes de Possíveis Contas Fantoches
                    </h3>
                    <button
                      type="button"
                      onClick={() => setTab('sockpuppets')}
                      className="text-[11px] text-sky-400 hover:underline"
                    >
                      Ver análise completa →
                    </button>
                  </div>
                  {analysis.clusters.length === 0 ? (
                    <div className="flex items-center gap-2 rounded-lg border border-emerald-900/50 bg-emerald-950/30 p-3 text-xs text-emerald-200">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      Nenhum padrão suspeito de contas compartilhando IP ou dispositivo foi detectado até o momento.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {analysis.clusters.slice(0, 4).map((cluster) => (
                        <div
                          key={cluster.clusterId}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${riskBadgeClass(cluster.severity)}`}>
                                {SEVERITY_LABELS[cluster.severity]} · {cluster.score} pts
                              </span>
                              <span className="truncate font-medium text-white">
                                {cluster.accounts.map((a) => a.email).join(' ↔ ')}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[11px] text-slate-400">
                              {cluster.reasons.join(' · ')}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setTab('sockpuppets')}
                            className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                          >
                            Investigar
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Recent Audit */}
                <div className="rounded-xl border border-slate-800 bg-[#121a27] p-4">
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-300">
                      Últimas Ações da Equipe
                    </h3>
                    <button
                      type="button"
                      onClick={() => setTab('audit')}
                      className="text-[11px] text-sky-400 hover:underline"
                    >
                      Ver auditoria →
                    </button>
                  </div>
                  {auditLogs.length === 0 ? (
                    <p className="text-xs text-slate-400">Nenhuma ação registrada ainda.</p>
                  ) : (
                    <div className="space-y-1.5 text-xs">
                      {auditLogs.slice(0, 5).map((log) => (
                        <div key={log.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-1.5 last:border-0 last:pb-0">
                          <span className="text-slate-200">{log.summary}</span>
                          <span className="font-mono-wiki text-[10px] text-slate-400">
                            {log.actorEmail} · {formatDatePt(log.createdMs)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB: USERS */}
            {tab === 'users' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="search"
                      value={userQuery}
                      onChange={(e) => setUserQuery(e.target.value)}
                      placeholder="Buscar por nome, e-mail Google, UID ou IP..."
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-3 text-xs focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                  <select
                    aria-label="Filtrar por papel"
                    value={userRoleFilter}
                    onChange={(e) => setUserRoleFilter(e.target.value as 'all' | UserRole)}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs"
                  >
                    <option value="all">Todos os papéis</option>
                    <option value="bureaucrat">Burocrata</option>
                    <option value="admin">Administrador</option>
                    <option value="user">Usuário</option>
                  </select>
                  <select
                    aria-label="Filtrar por status"
                    value={userStatusFilter}
                    onChange={(e) => setUserStatusFilter(e.target.value as 'all' | AccountStatus)}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs"
                  >
                    <option value="all">Todos os status</option>
                    <option value="active">Ativa</option>
                    <option value="suspended">Suspensa</option>
                    <option value="blocked">Bloqueada</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => triggerCsvDownload(exportUsersCsv(filteredUsers, analysis.userRiskMap), 'usuarios_wazzima.csv')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-700/60 bg-emerald-950/50 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-900/60"
                  >
                    <Download className="h-3.5 w-3.5" />
                    CSV
                  </button>
                </div>

                {/* Inline Moderation Drawer */}
                {selectedUser && (
                  <div className="space-y-3 rounded-xl border border-amber-500/40 bg-[#141d2d] p-4 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="font-semibold text-white">{selectedUser.displayName}</h3>
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${roleBadgeClass(selectedUser.role)}`}>
                            {ROLE_LABELS[selectedUser.role]}
                          </span>
                        </div>
                        <p className="font-mono-wiki text-[11px] text-slate-400">
                          {selectedUser.email} · UID: {selectedUser.uid}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedUser(null)}
                        className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                      >
                        Fechar painel
                      </button>
                    </div>

                    <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
                      {/* Status & Block */}
                      <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-rose-300">Status & Bloqueio</span>
                          {isProtectedBureaucratEmail(selectedUser.email) && (
                            <span className="rounded border border-amber-500/50 bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-amber-200">
                              Protegido
                            </span>
                          )}
                        </div>
                        <select
                          aria-label="Status da conta"
                          value={modStatus}
                          onChange={(e) => setModStatus(e.target.value as AccountStatus)}
                          disabled={
                            isProtectedBureaucratEmail(selectedUser.email) ||
                            (!isBureaucrat && selectedUser.role === 'bureaucrat')
                          }
                          className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs disabled:opacity-50"
                        >
                          <option value="active">Ativa</option>
                          <option value="suspended">Suspensa temporariamente</option>
                          <option value="blocked">Bloqueada</option>
                        </select>
                        <input
                          type="text"
                          value={modReason}
                          onChange={(e) => setModReason(e.target.value)}
                          disabled={isProtectedBureaucratEmail(selectedUser.email)}
                          placeholder="Motivo (obrigatório ao bloquear/suspender)"
                          className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs disabled:opacity-50"
                        />
                        <button
                          type="button"
                          disabled={
                            busyAction ||
                            isProtectedBureaucratEmail(selectedUser.email) ||
                            (!isBureaucrat && selectedUser.role === 'bureaucrat')
                          }
                          onClick={() => void handleSaveStatus()}
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded bg-rose-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-rose-500 disabled:opacity-40"
                        >
                          <Ban className="h-3.5 w-3.5" />
                          Aplicar Status
                        </button>
                        {!isProtectedBureaucratEmail(selectedUser.email) && selectedUser.role === 'user' && (
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => void handleToggleExempt(selectedUser, !selectedUser.sockpuppetExempt)}
                            className="inline-flex w-full items-center justify-center gap-1.5 rounded border border-emerald-600/60 bg-emerald-950/50 px-3 py-1.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-900/50 disabled:opacity-40"
                          >
                            <UserCheck className="h-3.5 w-3.5" />
                            {selectedUser.sockpuppetExempt ? 'Remover isenção automática' : 'Isentar de bloqueio automático'}
                          </button>
                        )}
                      </div>

                      {/* Role (Bureaucrat only) */}
                      <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                        <div className="font-semibold text-amber-300">Papel (Exclusivo Burocrata)</div>
                        <select
                          aria-label="Papel da conta"
                          value={modRole}
                          onChange={(e) => setModRole(e.target.value as UserRole)}
                          disabled={!isBureaucrat || isProtectedBureaucratEmail(selectedUser.email)}
                          className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs disabled:opacity-50"
                        >
                          <option value="user">Usuário padrão</option>
                          <option value="admin">Administrador (Sysop)</option>
                          <option value="bureaucrat">Burocrata</option>
                        </select>
                        <p className="text-[10px] text-slate-400">
                          {isProtectedBureaucratEmail(selectedUser.email)
                            ? 'Burocrata protegido do sistema: papel e status são imutáveis.'
                            : isBureaucrat
                              ? 'Burocratas podem promover ou rebaixar administradores e usuários.'
                              : 'Apenas burocratas têm permissão para alterar papéis.'}
                        </p>
                        <button
                          type="button"
                          disabled={!isBureaucrat || isProtectedBureaucratEmail(selectedUser.email) || busyAction}
                          onClick={() => void handleSaveRole()}
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded bg-amber-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-500 disabled:opacity-40"
                        >
                          <Crown className="h-3.5 w-3.5" />
                          Salvar Papel
                        </button>
                      </div>

                      {/* Internal Risk Note */}
                      <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                        <div className="font-semibold text-sky-300">Nota Interna de Investigação</div>
                        <textarea
                          rows={2}
                          value={modNote}
                          onChange={(e) => setModNote(e.target.value)}
                          placeholder="Anotações sobre IP compartilhado ou histórico..."
                          className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs"
                        />
                        <button
                          type="button"
                          disabled={busyAction || (!isBureaucrat && selectedUser.role === 'bureaucrat')}
                          onClick={() => void handleSaveNote()}
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded bg-sky-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-sky-500 disabled:opacity-40"
                        >
                          Salvar Nota
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Users Table */}
                <div className="overflow-x-auto rounded-xl border border-slate-800 bg-[#121a27]">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="border-b border-slate-800 bg-slate-900/90 text-[11px] font-semibold text-slate-300">
                      <tr>
                        <th className="px-3 py-2">Conta Google</th>
                        <th className="px-2.5 py-2">Papel</th>
                        <th className="px-2.5 py-2">Status</th>
                        <th className="px-2.5 py-2">Último IP</th>
                        <th className="px-2.5 py-2 text-center">Logins</th>
                        <th className="px-2.5 py-2">Risco Fantoche</th>
                        <th className="px-2.5 py-2">Último Acesso</th>
                        <th className="px-3 py-2 text-right">Ações</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {filteredUsers.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="px-4 py-6 text-center text-slate-400">
                            Nenhuma conta encontrada para o filtro selecionado.
                          </td>
                        </tr>
                      ) : (
                        filteredUsers.map((u) => {
                          const risk = analysis.userRiskMap[u.uid];
                          return (
                            <tr key={u.uid} className="hover:bg-slate-800/40">
                              <td className="px-3 py-2">
                                <div className="flex items-center gap-2">
                                  {u.photoURL ? (
                                    <img
                                      src={u.photoURL}
                                      alt={u.displayName}
                                      referrerPolicy="no-referrer"
                                      className="h-7 w-7 rounded-full border border-slate-700 object-cover"
                                    />
                                  ) : (
                                    <div className="flex h-7 w-7 items-center justify-center rounded-full border border-slate-700 bg-slate-800 text-[11px] font-bold text-slate-200">
                                      {u.displayName.charAt(0).toUpperCase()}
                                    </div>
                                  )}
                                  <div className="min-w-0">
                                    <p className="truncate font-medium text-white">{u.displayName}</p>
                                    <p className="truncate font-mono-wiki text-[10px] text-slate-400">{u.email}</p>
                                  </div>
                                </div>
                              </td>
                              <td className="px-2.5 py-2">
                                <div className="flex flex-wrap items-center gap-1">
                                  <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${roleBadgeClass(u.role)}`}>
                                    {ROLE_LABELS[u.role]}
                                  </span>
                                  {isProtectedBureaucratEmail(u.email) && (
                                    <span className="rounded border border-amber-500/40 bg-amber-950/60 px-1 py-0.5 text-[9px] font-semibold text-amber-200">
                                      Protegido
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-2.5 py-2">
                                <div className="flex flex-wrap items-center gap-1">
                                  <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${statusBadgeClass(u.status)}`}>
                                    {STATUS_LABELS[u.status]}
                                  </span>
                                  {u.blockSource === 'auto_sockpuppet' && u.status !== 'active' && (
                                    <span className="rounded border border-rose-500/50 bg-rose-950/70 px-1 py-0.5 text-[9px] font-semibold text-rose-200">
                                      Auto-Fantoche
                                    </span>
                                  )}
                                  {u.blockSource === 'auto_password_leak' && u.status !== 'active' && (
                                    <span className="rounded border border-amber-500/60 bg-amber-950/80 px-1 py-0.5 text-[9px] font-semibold text-amber-200">
                                      Vazamento de Senha
                                    </span>
                                  )}
                                  {u.sockpuppetExempt && (
                                    <span className="rounded border border-emerald-500/40 bg-emerald-950/60 px-1 py-0.5 text-[9px] font-semibold text-emerald-200">
                                      Isento
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-2.5 py-2 font-mono-wiki text-[11px] text-slate-300">
                                {displayIp(u.lastIp)}
                              </td>
                              <td className="px-2.5 py-2 text-center font-mono-wiki text-slate-300">
                                {u.loginCount}
                              </td>
                              <td className="px-2.5 py-2">
                                <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${riskBadgeClass(risk?.severity || 'none')}`}>
                                  {SEVERITY_LABELS[risk?.severity || 'none']}
                                  {risk && risk.score > 0 ? ` (${risk.score})` : ''}
                                </span>
                              </td>
                              <td className="px-2.5 py-2 font-mono-wiki text-[10px] text-slate-400">
                                {formatDatePt(u.lastSeenMs)}
                              </td>
                              <td className="px-3 py-2 text-right">
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setIpQuery(u.email);
                                      setTab('ipcheck');
                                    }}
                                    className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-sky-300 hover:bg-slate-800"
                                  >
                                    IPs
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => openModeration(u)}
                                    className="rounded border border-amber-700/60 bg-amber-950/50 px-2 py-1 text-[10px] text-amber-200 hover:bg-amber-900/60"
                                  >
                                    Gerenciar
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* TAB: IP CHECK (CHECKUSER) */}
            {tab === 'ipcheck' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[220px]">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="search"
                      value={ipQuery}
                      onChange={(e) => setIpQuery(e.target.value)}
                      placeholder="Checar IP exato, sub-rede (/24), e-mail, UID ou hash de dispositivo..."
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-3 text-xs focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                </div>

                {/* Add/Update IP Flag Form */}
                <form
                  onSubmit={(e) => void handleSubmitIpFlag(e)}
                  className="grid grid-cols-1 gap-2 rounded-xl border border-slate-800 bg-[#121a27] p-3 text-xs sm:grid-cols-12"
                >
                  <input
                    type="text"
                    value={flagIpInput}
                    onChange={(e) => setFlagIpInput(e.target.value)}
                    placeholder="IP ou prefixo (ex.: 203.0.113.0/24)"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono-wiki text-xs sm:col-span-3"
                  />
                  <select
                    aria-label="Classificação do IP"
                    value={flagStatusInput}
                    onChange={(e) => setFlagStatusInput(e.target.value as IpFlagStatus)}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs sm:col-span-2"
                  >
                    <option value="watch">Observação</option>
                    <option value="flagged">Sinalizado</option>
                    <option value="blocked">Bloqueado</option>
                  </select>
                  <input
                    type="text"
                    value={flagReasonInput}
                    onChange={(e) => setFlagReasonInput(e.target.value)}
                    placeholder="Motivo da sinalização ou bloqueio..."
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs sm:col-span-5"
                  />
                  <button
                    type="submit"
                    disabled={busyAction}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50 sm:col-span-2"
                  >
                    <Flag className="h-3.5 w-3.5" />
                    Marcar IP
                  </button>
                </form>

                {/* Active IP Flags List */}
                {ipFlags.length > 0 && (
                  <div className="rounded-xl border border-slate-800 bg-[#121a27] p-3">
                    <h3 className="mb-2 text-xs font-semibold text-amber-300">IPs e Sub-redes Marcados ({ipFlags.length})</h3>
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                      {ipFlags.map((flag) => (
                        <div key={flag.id} className="flex items-start justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-xs">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-mono-wiki font-semibold text-white">{displayIp(flag.ipOrPrefix)}</span>
                              <span className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold ${ipFlagBadgeClass(flag.status)}`}>
                                {IP_FLAG_LABELS[flag.status]}
                              </span>
                            </div>
                            <p className="mt-1 text-[11px] text-slate-300">{flag.reason}</p>
                            <p className="mt-0.5 text-[10px] text-slate-500">
                              Por {flag.createdByEmail} · {formatDatePt(flag.updatedMs)}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => void handleRemoveIpFlag(flag)}
                            title="Remover marcação"
                            className="rounded p-1 text-slate-400 hover:bg-rose-950/60 hover:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Aggregated IPs Table */}
                <div className="overflow-x-auto rounded-xl border border-slate-800 bg-[#121a27]">
                  <div className="border-b border-slate-800 bg-slate-900/90 px-3 py-2 text-xs font-semibold text-slate-200">
                    Resumo por Endereço IP ({filteredIpSummary.length})
                  </div>
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="border-b border-slate-800 text-[11px] text-slate-400">
                      <tr>
                        <th className="px-3 py-2">IP</th>
                        <th className="px-2.5 py-2">Sub-rede</th>
                        <th className="px-2.5 py-2">Contas associadas</th>
                        <th className="px-2.5 py-2 text-center">Sessões</th>
                        <th className="px-2.5 py-2">Status</th>
                        <th className="px-3 py-2 text-right">Ação</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {filteredIpSummary.map((entry) => (
                        <tr key={entry.ip} className="hover:bg-slate-800/40">
                          <td className="px-3 py-2 font-mono-wiki text-white">{displayIp(entry.ip)}</td>
                          <td className="px-2.5 py-2 font-mono-wiki text-[10px] text-slate-400">{displayIp(entry.ipPrefix)}</td>
                          <td className="px-2.5 py-2">
                            <span className={`font-semibold ${entry.uids.length > 1 ? 'text-amber-300' : 'text-slate-300'}`}>
                              {entry.uids.length} conta(s)
                            </span>
                            <div className="text-[10px] text-slate-400">{entry.emails.slice(0, 3).join(', ')}</div>
                          </td>
                          <td className="px-2.5 py-2 text-center font-mono-wiki text-slate-300">{entry.sessionCount}</td>
                          <td className="px-2.5 py-2">
                            {entry.flag ? (
                              <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${ipFlagBadgeClass(entry.flag.status)}`}>
                                {IP_FLAG_LABELS[entry.flag.status]}
                              </span>
                            ) : (
                              <span className="text-[10px] text-slate-500">Neutro</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setFlagIpInput(entry.ip);
                                setFlagStatusInput(entry.uids.length > 1 ? 'flagged' : 'watch');
                                setFlagReasonInput(
                                  entry.uids.length > 1
                                    ? `Múltiplas contas (${entry.uids.length}) detectadas no mesmo IP.`
                                    : 'Monitoramento preventivo.'
                                );
                              }}
                              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-amber-300 hover:bg-slate-800"
                            >
                              Selecionar
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Raw CheckUser Session History */}
                <div className="overflow-x-auto rounded-xl border border-slate-800 bg-[#121a27]">
                  <div className="border-b border-slate-800 bg-slate-900/90 px-3 py-2 text-xs font-semibold text-slate-200">
                    Histórico de Sessões CheckUser ({filteredSessions.length})
                  </div>
                  <table className="w-full border-collapse text-left text-[11px]">
                    <thead className="border-b border-slate-800 text-slate-400">
                      <tr>
                        <th className="px-3 py-2">Data</th>
                        <th className="px-2.5 py-2">Conta Google</th>
                        <th className="px-2.5 py-2">IP</th>
                        <th className="px-2.5 py-2">Hash Dispositivo</th>
                        <th className="px-2.5 py-2">Ambiente</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70 font-mono-wiki">
                      {filteredSessions.map((s) => (
                        <tr key={s.sessionId} className="hover:bg-slate-800/35">
                          <td className="px-3 py-1.5 text-slate-400">{formatDatePt(s.createdMs)}</td>
                          <td className="px-2.5 py-1.5 font-sans text-slate-200">{s.email}</td>
                          <td className="px-2.5 py-1.5 text-sky-300">{displayIp(s.ip)}</td>
                          <td className="px-2.5 py-1.5 text-slate-400">{s.deviceHash.slice(0, 12)}</td>
                          <td className="max-w-[260px] truncate px-2.5 py-1.5 font-sans text-[10px] text-slate-400" title={s.userAgent}>
                            {s.screenSig || '—'} · {s.timezone || '—'} · {s.userAgent}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* TAB: SOCKPUPPETS */}
            {tab === 'sockpuppets' && (
              <div className="space-y-4">
                <div className="rounded-xl border border-slate-800 bg-[#121a27] p-3.5 text-xs text-slate-300">
                  O motor de correlação compara contas Google distintas usando <strong>IP exato</strong> (+50),
                  <strong> hash HMAC de IP</strong> (+45), <strong>mesma sub-rede /24 ou /64</strong> (+25),
                  <strong> assinatura de dispositivo/navegador</strong> (+40), <strong>resolução/fuso/idioma</strong> (+10),
                  <strong> alternância rápida &lt;10 min</strong> (+20) e <strong>IP sinalizado</strong> (+30).
                </div>

                {analysis.clusters.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-emerald-900/50 bg-emerald-950/20 p-10 text-center">
                    <CheckCircle2 className="h-9 w-9 text-emerald-400" />
                    <h3 className="mt-3 text-sm font-semibold text-emerald-200">Nenhum grupo suspeito encontrado</h3>
                    <p className="mt-1 max-w-md text-xs text-slate-400">
                      As contas Google registradas não apresentaram sobreposição forte de endereço IP, sub-rede ou assinatura de dispositivo.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {analysis.clusters.map((cluster) => (
                      <div key={cluster.clusterId} className="space-y-3 rounded-xl border border-slate-700/80 bg-[#121a27] p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <AlertTriangle className="h-4 w-4 text-amber-400" />
                            <h3 className="text-sm font-semibold text-white">
                              Grupo #{cluster.clusterId.replace('cluster_', '')} — {cluster.accounts.length} contas correlacionadas
                            </h3>
                            <span className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${riskBadgeClass(cluster.severity)}`}>
                              Risco {SEVERITY_LABELS[cluster.severity]} ({cluster.score}/100)
                            </span>
                          </div>
                          {cluster.sharedIps[0] && (
                            <button
                              type="button"
                              onClick={() => {
                                setIpQuery(cluster.sharedIps[0]);
                                setTab('ipcheck');
                              }}
                              className="rounded border border-sky-700/60 bg-sky-950/60 px-2.5 py-1 text-[11px] text-sky-200 hover:bg-sky-900/60"
                            >
                              Ver no CheckUser
                            </button>
                          )}
                        </div>

                        <div className="flex flex-wrap gap-1.5 text-[11px]">
                          {cluster.reasons.map((r, i) => (
                            <span key={i} className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-300">
                              {r}
                            </span>
                          ))}
                        </div>

                        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                          {cluster.accounts.map((acc) => (
                            <div
                              key={acc.uid}
                              className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate font-medium text-white">{acc.displayName}</span>
                                  <span className={`rounded border px-1 py-0.2 text-[9px] font-semibold ${statusBadgeClass(acc.status)}`}>
                                    {STATUS_LABELS[acc.status]}
                                  </span>
                                </div>
                                <p className="truncate font-mono-wiki text-[10px] text-slate-400">
                                  {acc.email} · {displayIp(acc.lastIp)} · {acc.loginCount} login(s)
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  openModeration(acc);
                                  setTab('users');
                                }}
                                className="shrink-0 rounded border border-amber-700/60 bg-amber-950/50 px-2 py-1 text-[10px] text-amber-200 hover:bg-amber-900/60"
                              >
                                Moderar
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* TAB: BLOCKED SOCKPUPPETS */}
            {tab === 'sockpuppet_blocks' && (
              <div className="space-y-4">
                {/* Protected Bureaucrats Guarantee Banner */}
                <div className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-950/25 p-3.5 text-xs text-amber-100">
                  <Crown className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                  <div className="space-y-1">
                    <p className="font-semibold text-amber-200">
                      Burocratas protegidos contra bloqueio automático e manual
                    </p>
                    <p className="text-[11px] leading-relaxed text-slate-300">
                      As contas{' '}
                      <span className="font-mono-wiki text-amber-200">
                        {BOOTSTRAP_BUREAUCRAT_EMAILS[0]}
                      </span>{' '}
                      e{' '}
                      <span className="font-mono-wiki text-amber-200">
                        {BOOTSTRAP_BUREAUCRAT_EMAILS[1]}
                      </span>{' '}
                      possuem imunidade permanente nas regras do Firestore e no motor antifantoche.
                      Elas nunca serão bloqueadas, suspensas ou rebaixadas, mesmo compartilhando rede ou dispositivo.
                    </p>
                  </div>
                </div>

                {/* Auto-block KPIs */}
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <div className="rounded-xl border border-rose-900/60 bg-[#121a27] p-3">
                    <div className="text-[11px] text-slate-400">Bloqueados por Fantoche</div>
                    <div className="mt-1 font-mono-wiki text-2xl font-bold text-rose-300">{kpis.autoBlocked}</div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-[#121a27] p-3">
                    <div className="text-[11px] text-slate-400">Outros bloqueios manuais</div>
                    <div className="mt-1 font-mono-wiki text-2xl font-bold text-amber-300">{kpis.manualBlocked}</div>
                  </div>
                  <div className="rounded-xl border border-emerald-900/60 bg-[#121a27] p-3">
                    <div className="text-[11px] text-slate-400">Isentos / Aprovados</div>
                    <div className="mt-1 font-mono-wiki text-2xl font-bold text-emerald-300">{kpis.exempt}</div>
                  </div>
                  <div className="rounded-xl border border-orange-900/60 bg-[#121a27] p-3">
                    <div className="text-[11px] text-slate-400">Suspeitos ativos (&gt;={AUTO_BLOCK_SCORE_THRESHOLD} pts)</div>
                    <div className="mt-1 font-mono-wiki text-2xl font-bold text-orange-300">{kpis.eligibleSuspects}</div>
                  </div>
                </div>

                {/* Filter + Batch Scan Action */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="search"
                      value={blockedQuery}
                      onChange={(e) => setBlockedQuery(e.target.value)}
                      placeholder="Buscar por e-mail, motivo, UID ou IP..."
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-3 text-xs focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busyAction || kpis.eligibleSuspects === 0}
                    onClick={() => void handleBatchAutoBlock()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-40"
                    title="Avalia grupos de risco alto e bloqueia automaticamente contas comuns não isentas"
                  >
                    <ScanSearch className="h-3.5 w-3.5" />
                    Reavaliar e bloquear suspeitos ({kpis.eligibleSuspects})
                  </button>
                </div>

                {/* Blocked Sockpuppet Accounts */}
                <div className="space-y-2.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-rose-300">
                    Contas bloqueadas por suspeita de fantoche ({filteredBlockedSockpuppets.length})
                  </h3>
                  {filteredBlockedSockpuppets.length === 0 ? (
                    <div className="flex flex-col items-center justify-center rounded-xl border border-emerald-900/50 bg-emerald-950/20 p-8 text-center">
                      <CheckCircle2 className="h-8 w-8 text-emerald-400" />
                      <p className="mt-2 text-sm font-semibold text-emerald-200">
                        Nenhuma conta bloqueada por suspeita de fantoche
                      </p>
                      <p className="mt-1 text-xs text-slate-400">
                        Quando uma conta comum coincidir em IP ou dispositivo com outra conta (score &gt;= {AUTO_BLOCK_SCORE_THRESHOLD}),
                        ela será bloqueada automaticamente e listada aqui para revisão.
                      </p>
                    </div>
                  ) : (
                    filteredBlockedSockpuppets.map((acc) => {
                      const matchedPeer = acc.autoBlockMatchedUid
                        ? users.find((u) => u.uid === acc.autoBlockMatchedUid)
                        : null;
                      return (
                        <div
                          key={acc.uid}
                          className="space-y-2.5 rounded-xl border border-rose-800/60 bg-[#141720] p-4 text-xs"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-white">{acc.displayName}</span>
                                <span className="rounded border border-rose-500/50 bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-200">
                                  {acc.blockSource === 'auto_sockpuppet' ? 'Auto-Fantoche' : 'Bloqueio Manual'}
                                </span>
                                {typeof acc.autoBlockScore === 'number' && (
                                  <span className="rounded border border-orange-500/50 bg-orange-950/70 px-1.5 py-0.5 text-[10px] font-semibold text-orange-200">
                                    Score: {acc.autoBlockScore}/100
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 font-mono-wiki text-[11px] text-slate-300">
                                {acc.email} · UID: {acc.uid}
                              </p>
                              <p className="mt-0.5 text-[11px] text-slate-400">
                                Último IP: <span className="font-mono-wiki text-slate-200">{displayIp(acc.lastIp)}</span> ·{' '}
                                Logins: {acc.loginCount} · Último acesso: {formatDatePt(acc.lastSeenMs)}
                              </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void handleApproveAndExempt(acc)}
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
                              >
                                <UserCheck className="h-3.5 w-3.5" />
                                Aprovar e Liberar (Isentar)
                              </button>
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void handleReactivateWithoutExempt(acc)}
                                className="rounded-lg border border-sky-700/60 bg-sky-950/60 px-2.5 py-1.5 text-[11px] text-sky-200 hover:bg-sky-900/60 disabled:opacity-40"
                              >
                                Reativar sem isenção
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  openModeration(acc);
                                  setTab('users');
                                }}
                                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-200 hover:bg-slate-800"
                              >
                                Nota / Detalhes
                              </button>
                            </div>
                          </div>

                          <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-[11px] text-slate-200">
                            <span className="font-semibold text-slate-400">Motivo registrado: </span>
                            {acc.blockReason || 'Bloqueado por suspeita de conta fantoche.'}
                            {acc.autoBlockMatchedUid && (
                              <span className="block mt-1 text-slate-400">
                                Conta correlacionada:{' '}
                                <span className="font-mono-wiki text-amber-200">
                                  {matchedPeer ? `${matchedPeer.email} (${matchedPeer.uid})` : acc.autoBlockMatchedUid}
                                </span>
                              </span>
                            )}
                            {acc.riskNote && (
                              <span className="block mt-1 text-sky-300">
                                Nota interna: {acc.riskNote}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Exempt / Approved Whitelist Section */}
                <div className="rounded-xl border border-slate-800 bg-[#121a27] p-4">
                  <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-emerald-300">
                    <UserCheck className="h-4 w-4" />
                    Contas legítimas aprovadas / isentas ({exemptUsers.length})
                  </h3>
                  {exemptUsers.length === 0 ? (
                    <p className="text-xs text-slate-400">
                      Nenhuma conta comum está marcada como isenta no momento.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {exemptUsers.map((u) => (
                        <div
                          key={u.uid}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-white">{u.displayName}</p>
                            <p className="truncate font-mono-wiki text-[10px] text-slate-400">
                              {u.email} · Último IP: {displayIp(u.lastIp)}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => void handleToggleExempt(u, false)}
                            className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[10px] text-rose-300 hover:bg-rose-950/60 disabled:opacity-40"
                          >
                            Remover isenção
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB: APPEALS & ADMIN CONTACT */}
            {tab === 'appeals' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="search"
                      value={appealQuery}
                      onChange={(e) => setAppealQuery(e.target.value)}
                      placeholder="Buscar por e-mail, mensagem ou status..."
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-3 text-xs focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-3">
                  {appeals
                    .filter((a) => {
                      const q = appealQuery.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        a.email.toLowerCase().includes(q) ||
                        a.displayName.toLowerCase().includes(q) ||
                        a.message.toLowerCase().includes(q) ||
                        a.status.toLowerCase().includes(q)
                      );
                    })
                    .map((appeal) => {
                      const linkedUser = users.find((u) => u.uid === appeal.uid);
                      const draftReply = appealReplyDrafts[appeal.appealId] ?? appeal.adminResponse ?? '';
                      return (
                        <div
                          key={appeal.appealId}
                          className="space-y-2.5 rounded-xl border border-slate-800 bg-[#121a27] p-4 text-xs"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-white">{appeal.displayName}</span>
                                <span className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200">
                                  {appeal.kind === 'block_appeal' ? 'Contestação de Bloqueio' : 'Contato Admin'}
                                </span>
                                <span className="rounded border border-slate-600 bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-slate-200">
                                  {appeal.status === 'open'
                                    ? 'Aberta'
                                    : appeal.status === 'reviewing'
                                      ? 'Em análise'
                                      : appeal.status === 'resolved'
                                        ? 'Resolvida'
                                        : 'Recusada'}
                                </span>
                              </div>
                              <p className="mt-0.5 font-mono-wiki text-[10px] text-slate-400">
                                {appeal.email} · {formatDatePt(appeal.createdMs)}
                              </p>
                            </div>
                            {linkedUser && (
                              <button
                                type="button"
                                onClick={() => {
                                  openModeration(linkedUser);
                                  setTab('users');
                                }}
                                className="rounded border border-amber-700/60 bg-amber-950/50 px-2.5 py-1 text-[10px] text-amber-200 hover:bg-amber-900/60"
                              >
                                Gerenciar conta
                              </button>
                            )}
                          </div>

                          <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-slate-200">
                            {appeal.message}
                          </div>

                          <div className="flex flex-col gap-2 sm:flex-row">
                            <input
                              type="text"
                              maxLength={600}
                              value={draftReply}
                              onChange={(e) =>
                                setAppealReplyDrafts((prev) => ({
                                  ...prev,
                                  [appeal.appealId]: e.target.value,
                                }))
                              }
                              placeholder="Resposta opcional visível ao usuário..."
                              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs"
                            />
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void handleUpdateAppeal(appeal, 'reviewing')}
                                className="rounded border border-amber-600/60 bg-amber-950/50 px-2.5 py-1 text-[11px] text-amber-200 hover:bg-amber-900/60 disabled:opacity-40"
                              >
                                Em análise
                              </button>
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void handleUpdateAppeal(appeal, 'resolved')}
                                className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
                              >
                                Resolver
                              </button>
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void handleUpdateAppeal(appeal, 'rejected')}
                                className="rounded bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500 disabled:opacity-40"
                              >
                                Recusar
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}

                  {appeals.length === 0 && (
                    <div className="rounded-xl border border-slate-800 bg-[#121a27] p-8 text-center text-xs text-slate-400">
                      Nenhuma contestação ou mensagem de contato registrada até o momento.
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB: AUDIT LOGS */}
            {tab === 'audit' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="search"
                      value={auditQuery}
                      onChange={(e) => setAuditQuery(e.target.value)}
                      placeholder="Filtrar por responsável, ação, alvo ou resumo..."
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-3 text-xs focus:border-sky-500 focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => triggerCsvDownload(exportAuditCsv(filteredAudit), 'auditoria_wazzima.csv')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-700/60 bg-emerald-950/50 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-900/60"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Exportar CSV
                  </button>
                </div>

                <div className="overflow-x-auto rounded-xl border border-slate-800 bg-[#121a27]">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="border-b border-slate-800 bg-slate-900/90 text-[11px] font-semibold text-slate-300">
                      <tr>
                        <th className="px-3 py-2">Data</th>
                        <th className="px-2.5 py-2">Responsável</th>
                        <th className="px-2.5 py-2">Ação</th>
                        <th className="px-2.5 py-2">Resumo</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {filteredAudit.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="px-4 py-6 text-center text-slate-400">
                            Nenhum registro de auditoria encontrado.
                          </td>
                        </tr>
                      ) : (
                        filteredAudit.map((log) => (
                          <tr key={log.id} className="hover:bg-slate-800/40">
                            <td className="whitespace-nowrap px-3 py-2 font-mono-wiki text-[10px] text-slate-400">
                              {formatDatePt(log.createdMs)}
                            </td>
                            <td className="px-2.5 py-2">
                              <div className="text-slate-200">{log.actorEmail}</div>
                              <span className={`rounded border px-1 py-0.2 text-[9px] font-semibold ${roleBadgeClass(log.actorRole)}`}>
                                {ROLE_LABELS[log.actorRole]}
                              </span>
                            </td>
                            <td className="px-2.5 py-2 font-mono-wiki text-[10px] text-sky-300">{log.action}</td>
                            <td className="px-2.5 py-2 text-slate-300">{log.summary}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
