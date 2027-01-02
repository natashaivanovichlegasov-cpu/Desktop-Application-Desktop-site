import { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  Cloud,
  CloudDownload,
  CloudUpload,
  Database,
  Lock,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from 'lucide-react';
import type { BlockAppealView, UserRole } from '../lib/admin/sockpuppetEngine';
import {
  ENCRYPTION_MIN_DIGITS,
  ENCRYPTION_MIN_PASSWORD_LENGTH,
  PASSWORD_SHARING_FORBIDDEN_MESSAGE,
  PASSWORD_SHARING_FORBIDDEN_TITLE,
  validateEncryptionPassword,
  type EncryptionVerifierProfile,
} from '../lib/cryptoBox';
import { fetchOwnAppeals, submitBlockAppealOrContact } from '../services/adminService';
import {
  DATABASE_DISPLAY_NAME,
  DATABASE_ID,
  signInWithGoogle,
  signOutAccount,
} from '../lib/firebase';
import {
  deleteCloudBackup,
  deleteCloudNote,
  deleteCloudPaintAsset,
  listCloudBackups,
  listCloudNotes,
  listCloudPaintAssets,
  loadCloudDesktopSettings,
  saveCloudBackup,
  saveCloudDesktopSettings,
  saveCloudNote,
  type CloudBackupRecord,
  type CloudNoteRecord,
  type CloudPaintAssetRecord,
} from '../services/cloudSyncService';
import { loadLocalGallery } from '../lib/localGallery';
import type { ThemeMode, WallpaperId } from '../types/desktop';

interface CloudSyncWindowProps {
  user: User | null;
  authReady: boolean;
  cryptoKey: CryptoKey | null;
  encryptionEnabled: boolean;
  verifierProfile?: EncryptionVerifierProfile | null;
  callerRole?: UserRole;
  onForceBlocked?: (reason: string) => void;
  onEnableEncryption?: (password: string) => Promise<{ ok: boolean; error?: string; migrated?: number }>;
  onSignOut?: () => Promise<void>;
  theme: ThemeMode;
  wallpaper: WallpaperId;
  iconCoordsJson: string;
  appearanceJson: string;
  onApplyCloudSettings: (settings: {
    theme: ThemeMode;
    wallpaper: WallpaperId;
    iconCoordsJson?: string;
    appearanceJson?: string;
  }) => void;
}

type TabId = 'overview' | 'notes' | 'backups' | 'paint' | 'contact';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function CloudSyncWindow({
  user,
  authReady,
  cryptoKey,
  encryptionEnabled,
  verifierProfile = null,
  callerRole = 'user',
  onForceBlocked,
  onEnableEncryption,
  onSignOut,
  theme,
  wallpaper,
  iconCoordsJson,
  appearanceJson,
  onApplyCloudSettings,
}: CloudSyncWindowProps) {
  const [tab, setTab] = useState<TabId>('overview');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [notes, setNotes] = useState<CloudNoteRecord[]>([]);
  const [backups, setBackups] = useState<CloudBackupRecord[]>([]);
  const [paintAssets, setPaintAssets] = useState<CloudPaintAssetRecord[]>([]);
  const [ownAppeals, setOwnAppeals] = useState<BlockAppealView[]>([]);
  const [contactMessage, setContactMessage] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  const [noteTitle, setNoteTitle] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [noteCategory, setNoteCategory] = useState('geral');

  const [backupTitle, setBackupTitle] = useState('');

  const [showEnableEncForm, setShowEnableEncForm] = useState(false);
  const [newEncPassword, setNewEncPassword] = useState('');
  const [confirmEncPassword, setConfirmEncPassword] = useState('');

  const notify = (kind: 'ok' | 'err', text: string) => {
    setMessage({ kind, text });
    window.setTimeout(() => setMessage((cur) => (cur?.text === text ? null : cur)), 5500);
  };

  const refreshAll = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const [n, b, p, ap] = await Promise.all([
        listCloudNotes(user.uid, cryptoKey),
        listCloudBackups(user.uid, cryptoKey),
        listCloudPaintAssets(user.uid, cryptoKey),
        fetchOwnAppeals(user.uid),
      ]);
      setNotes(n);
      setBackups(b);
      setPaintAssets(p);
      setOwnAppeals(ap);
      setLastSyncedAt(new Date().toLocaleTimeString('pt-BR'));
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Falha ao carregar dados da nuvem.');
    } finally {
      setLoading(false);
    }
  }, [user, cryptoKey]);

  const handleSubmitAdminContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !contactMessage.trim()) return;
    setBusy('contact');
    try {
      const outcome = await submitBlockAppealOrContact({
        user,
        callerRole,
        kind: 'admin_contact',
        message: contactMessage,
        verifierProfile,
        alreadyBlocked: false,
      });
      setContactMessage('');
      if (outcome.status === 'password_leak_blocked') {
        if (onForceBlocked) {
          onForceBlocked(outcome.reason);
          return;
        }
        notify('err', outcome.reason);
        return;
      }
      if (outcome.status === 'password_leak_protected') {
        notify('err', outcome.reason);
        return;
      }
      notify('ok', 'Mensagem enviada com segurança para a administração.');
      const updated = await fetchOwnAppeals(user.uid);
      setOwnAppeals(updated);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Não foi possível enviar sua mensagem.');
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    if (authReady && user) {
      void refreshAll();
    } else {
      setNotes([]);
      setBackups([]);
      setPaintAssets([]);
      setOwnAppeals([]);
    }
  }, [authReady, user, refreshAll]);

  const handleLogin = async () => {
    setBusy('login');
    try {
      await signInWithGoogle();
      notify('ok', `Conectado ao banco "${DATABASE_DISPLAY_NAME}".`);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Não foi possível entrar com Google.');
    } finally {
      setBusy(null);
    }
  };

  const handleLogout = async () => {
    setBusy('logout');
    try {
      if (onSignOut) {
        await onSignOut();
      } else {
        await signOutAccount();
      }
      notify('ok', 'Sessão encerrada.');
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Erro ao sair da conta.');
    } finally {
      setBusy(null);
    }
  };

  const handlePushSettings = async () => {
    if (!user) return;
    setBusy('push-settings');
    try {
      await saveCloudDesktopSettings(
        user.uid,
        {
          theme,
          wallpaper,
          iconCoordsJson,
          appearanceJson,
        },
        cryptoKey
      );
      setLastSyncedAt(new Date().toLocaleTimeString('pt-BR'));
      notify(
        'ok',
        cryptoKey
          ? `Preferências criptografadas e salvas em "${DATABASE_DISPLAY_NAME}".`
          : `Preferências salvas em "${DATABASE_DISPLAY_NAME}".`
      );
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Falha ao salvar preferências.');
    } finally {
      setBusy(null);
    }
  };

  const handlePullSettings = async () => {
    if (!user) return;
    setBusy('pull-settings');
    try {
      const result = await loadCloudDesktopSettings(user.uid, cryptoKey);
      if (result.status === 'missing') {
        notify('err', 'Nenhuma preferência salva ainda neste banco.');
        return;
      }
      if (result.status === 'locked') {
        notify('err', result.error);
        return;
      }
      const data = result.settings;
      onApplyCloudSettings({
        theme: data.theme,
        wallpaper: data.wallpaper,
        iconCoordsJson: data.iconCoordsJson,
        appearanceJson: data.appearanceJson,
      });
      setLastSyncedAt(new Date().toLocaleTimeString('pt-BR'));
      notify('ok', 'Preferências restauradas da nuvem.');
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Falha ao restaurar preferências.');
    } finally {
      setBusy(null);
    }
  };

  const handleEnableEncryptionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onEnableEncryption) return;
    const check = validateEncryptionPassword(newEncPassword);
    if (!check.valid) {
      notify('err', check.error || 'A senha não atende aos requisitos mínimos.');
      return;
    }
    if (newEncPassword !== confirmEncPassword) {
      notify('err', 'As senhas digitadas não coincidem.');
      return;
    }
    setBusy('enable-enc');
    try {
      const res = await onEnableEncryption(newEncPassword);
      if (!res.ok) {
        notify('err', res.error || 'Não foi possível ativar a criptografia.');
        return;
      }
      setNewEncPassword('');
      setConfirmEncPassword('');
      setShowEnableEncForm(false);
      notify(
        'ok',
        `Criptografia AES-256-GCM ativada (${res.migrated ?? 0} registros atualizados).`
      );
      void refreshAll();
    } finally {
      setBusy(null);
    }
  };

  const handleCreateNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !noteTitle.trim()) return;
    setBusy('create-note');
    try {
      const created = await saveCloudNote(
        user.uid,
        {
          title: noteTitle,
          body: noteBody,
          category: noteCategory,
        },
        cryptoKey
      );
      setNotes((prev) => [created, ...prev.filter((n) => n.id !== created.id)]);
      setNoteTitle('');
      setNoteBody('');
      notify(
        'ok',
        cryptoKey ? 'Nota criptografada e salva no Firestore.' : 'Nota salva no Firestore.'
      );
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Erro ao salvar nota.');
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteNote = async (id: string) => {
    if (!user) return;
    setBusy(`del-note-${id}`);
    try {
      await deleteCloudNote(user.uid, id);
      setNotes((prev) => prev.filter((n) => n.id !== id));
      notify('ok', 'Nota removida.');
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Erro ao excluir nota.');
    } finally {
      setBusy(null);
    }
  };

  const handleBackupLocalStorage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setBusy('backup');
    try {
      const userPrefix = `wazzima_u_${user.uid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)}_`;
      const snapshot: Record<string, string> = {};
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (!k) continue;
        if (k.startsWith(userPrefix)) {
          snapshot[k] = window.localStorage.getItem(k) ?? '';
        }
      }
      const payloadJson = JSON.stringify(snapshot);
      const saved = await saveCloudBackup(
        user.uid,
        {
          appKind: 'desktop-snapshot',
          title: backupTitle.trim() || `Snapshot ${new Date().toLocaleDateString('pt-BR')}`,
          payloadJson,
        },
        cryptoKey
      );
      setBackups((prev) => [saved, ...prev.filter((b) => b.id !== saved.id)]);
      setBackupTitle('');
      notify(
        'ok',
        cryptoKey
          ? `Backup criptografado salvo (${formatBytes(saved.sizeBytes)}).`
          : `Backup salvo (${formatBytes(saved.sizeBytes)}).`
      );
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Falha ao salvar backup.');
    } finally {
      setBusy(null);
    }
  };

  const handleRestoreBackup = (backup: CloudBackupRecord) => {
    if (backup.locked) {
      notify('err', backup.decryptError || 'Senha incorreta — backup bloqueado.');
      return;
    }
    try {
      const userPrefix = user
        ? `wazzima_u_${user.uid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)}_`
        : 'wazzima_';
      const parsed = JSON.parse(backup.payloadJson) as Record<string, string>;
      let restored = 0;
      for (const [k, v] of Object.entries(parsed)) {
        if ((k.startsWith(userPrefix) || k.startsWith('wazzima_u_')) && typeof v === 'string') {
          window.localStorage.setItem(k, v);
          restored++;
        }
      }
      notify('ok', `Backup restaurado (${restored} chaves). Recarregue a página se necessário.`);
    } catch {
      notify('err', 'Não foi possível ler o conteúdo deste backup.');
    }
  };

  const handleDeleteBackup = async (id: string) => {
    if (!user) return;
    setBusy(`del-bkp-${id}`);
    try {
      await deleteCloudBackup(user.uid, id);
      setBackups((prev) => prev.filter((b) => b.id !== id));
      notify('ok', 'Backup excluído.');
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Erro ao excluir backup.');
    } finally {
      setBusy(null);
    }
  };

  const handleDeletePaintAsset = async (id: string) => {
    if (!user) return;
    setBusy(`del-paint-${id}`);
    try {
      await deleteCloudPaintAsset(user.uid, id);
      setPaintAssets((prev) => prev.filter((p) => p.id !== id));
      notify('ok', 'Desenho removido da nuvem.');
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Erro ao excluir desenho.');
    } finally {
      setBusy(null);
    }
  };

  const localGalleryCount = loadLocalGallery().length;
  const lockedCount =
    notes.filter((n) => n.locked).length +
    backups.filter((b) => b.locked).length +
    paintAssets.filter((p) => p.locked).length;

  return (
    <div className="flex h-full min-h-0 flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-sky-500/30 bg-sky-500/15 text-sky-600 dark:text-sky-400">
            <Database className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold">{DATABASE_DISPLAY_NAME}</h2>
            <p className="truncate font-mono-wiki text-[11px] text-slate-500 dark:text-slate-400">
              Firestore · ID: {DATABASE_ID}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {user && (
            <button
              type="button"
              onClick={() => void refreshAll()}
              disabled={loading}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 text-xs font-medium transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>
          )}
          {user ? (
            <button
              type="button"
              onClick={() => void handleLogout()}
              disabled={busy === 'logout'}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-medium transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sair</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleLogin()}
              disabled={!authReady || busy === 'login'}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-sky-600 px-3 text-xs font-medium text-white transition-colors hover:bg-sky-500 disabled:opacity-50"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>Entrar com Google</span>
            </button>
          )}
        </div>
      </div>

      {/* Inline Toast Banner */}
      {message && (
        <div
          className={`shrink-0 border-b px-4 py-2 text-xs font-medium ${
            message.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200'
              : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-200'
          }`}
        >
          {message.text}
        </div>
      )}

      {lockedCount > 0 && (
        <div className="flex shrink-0 items-center gap-2 border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs font-medium text-rose-800 dark:border-rose-900 dark:bg-rose-950/60 dark:text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>
            {lockedCount} arquivo(s) protegido(s) não puderam ser abertos — verifique sua senha de criptografia.
          </span>
        </div>
      )}

      {!user ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <Cloud className="h-6 w-6 text-sky-500" />
          </div>
          <h3 className="mt-4 text-base font-semibold">Conecte sua conta Google</h3>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            Para salvar preferências do desktop, notas, desenhos do Paint e backups no banco{' '}
            <strong>{DATABASE_DISPLAY_NAME}</strong> ({DATABASE_ID}), entre com sua conta Google.
          </p>
          <button
            type="button"
            onClick={() => void handleLogin()}
            disabled={!authReady || busy === 'login'}
            className="mt-5 inline-flex items-center gap-2 rounded-lg bg-sky-600 px-5 py-2.5 text-xs font-medium text-white transition-colors hover:bg-sky-500 disabled:opacity-50"
          >
            <LogIn className="h-4 w-4" />
            <span>Entrar com Google</span>
          </button>
        </div>
      ) : (
        <>
          {/* Tabs */}
          <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-slate-200 bg-slate-100/70 px-4 py-1.5 dark:border-slate-800 dark:bg-slate-900/60">
            {(
              [
                { id: 'overview', label: 'Visão Geral' },
                { id: 'notes', label: `Notas (${notes.length})` },
                { id: 'backups', label: `Backups (${backups.length})` },
                { id: 'paint', label: `Paint na Nuvem (${paintAssets.length})` },
                { id: 'contact', label: 'Contato Admin' },
              ] as Array<{ id: TabId; label: string }>
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  tab === t.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-4 text-xs">
            {tab === 'overview' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <div>
                    <p className="font-semibold">Conta conectada</p>
                    <p className="mt-1 text-slate-600 dark:text-slate-400">
                      {user.displayName || 'Usuário'} · {user.email}
                    </p>
                    {lastSyncedAt && (
                      <p className="mt-1 font-mono-wiki text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                        Última sincronização: {lastSyncedAt}
                      </p>
                    )}
                  </div>
                  <div
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px] font-medium ${
                      encryptionEnabled && cryptoKey
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                        : 'border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    {encryptionEnabled && cryptoKey ? (
                      <>
                        <ShieldCheck className="h-3.5 w-3.5" />
                        <span>Criptografia AES-256-GCM ativa</span>
                      </>
                    ) : (
                      <>
                        <ShieldOff className="h-3.5 w-3.5" />
                        <span>Sem criptografia adicional</span>
                      </>
                    )}
                  </div>
                </div>

                {!encryptionEnabled && onEnableEncryption && (
                  <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold">Proteger dados com senha</h3>
                        <p className="mt-0.5 text-slate-600 dark:text-slate-400">
                          Ative criptografia AES-256-GCM para cifrar suas preferências, notas, desenhos e backups.
                        </p>
                      </div>
                      {!showEnableEncForm && (
                        <button
                          type="button"
                          onClick={() => setShowEnableEncForm(true)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 font-medium text-sky-700 transition-colors hover:bg-sky-500/20 dark:text-sky-300"
                        >
                          <ShieldCheck className="h-3.5 w-3.5" />
                          <span>Ativar criptografia</span>
                        </button>
                      )}
                    </div>

                    {showEnableEncForm && (
                      <form
                        onSubmit={(e) => void handleEnableEncryptionSubmit(e)}
                        className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2"
                      >
                        <input
                          type="password"
                          required
                          minLength={ENCRYPTION_MIN_PASSWORD_LENGTH}
                          value={newEncPassword}
                          onChange={(e) => setNewEncPassword(e.target.value)}
                          placeholder={`Nova senha (mín. ${ENCRYPTION_MIN_PASSWORD_LENGTH} caracteres)`}
                          autoComplete="new-password"
                          className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 dark:border-slate-700 dark:bg-slate-950"
                        />
                        <input
                          type="password"
                          required
                          minLength={ENCRYPTION_MIN_PASSWORD_LENGTH}
                          value={confirmEncPassword}
                          onChange={(e) => setConfirmEncPassword(e.target.value)}
                          placeholder="Confirmar nova senha"
                          autoComplete="new-password"
                          className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 dark:border-slate-700 dark:bg-slate-950"
                        />
                        {(() => {
                          const c = validateEncryptionPassword(newEncPassword);
                          return (
                            <ul className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] sm:col-span-2">
                              <li className={c.hasMinLength ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400'}>
                                {c.hasMinLength ? '✓' : '•'} Mínimo de {ENCRYPTION_MIN_PASSWORD_LENGTH} caracteres
                              </li>
                              <li className={c.hasUppercase ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400'}>
                                {c.hasUppercase ? '✓' : '•'} Letra maiúscula
                              </li>
                              <li className={c.hasLowercase ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400'}>
                                {c.hasLowercase ? '✓' : '•'} Letra minúscula
                              </li>
                              <li className={c.hasMinDigits ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400'}>
                                {c.hasMinDigits ? '✓' : '•'} Ao menos {ENCRYPTION_MIN_DIGITS} números ({c.digitCount}/{ENCRYPTION_MIN_DIGITS})
                              </li>
                            </ul>
                          );
                        })()}
                        <div
                          role="alert"
                          className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-950 sm:col-span-2 dark:border-amber-500/40 dark:bg-amber-500/12 dark:text-amber-100"
                        >
                          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" />
                          <div>
                            <p className="font-semibold text-amber-900 dark:text-amber-200">
                              Atenção: senha irrecuperável
                            </p>
                            <p className="mt-0.5">
                              É impossível resgatar a senha original caso ela seja perdida ou
                              esquecida. Nem mesmo o burocrata, administradores ou programadores
                              têm acesso à sua senha ou aos seus arquivos. Conforme a{' '}
                              <strong>LGPD</strong>, seus dados são restritos exclusivamente a você.
                            </p>
                            <p className="mt-1 font-semibold text-rose-700 dark:text-rose-200">
                              {PASSWORD_SHARING_FORBIDDEN_TITLE}: {PASSWORD_SHARING_FORBIDDEN_MESSAGE}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 sm:col-span-2">
                          <button
                            type="submit"
                            disabled={busy === 'enable-enc'}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                          >
                            <Lock className="h-3.5 w-3.5" />
                            <span>Ativar e criptografar dados</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setShowEnableEncForm(false);
                              setNewEncPassword('');
                              setConfirmEncPassword('');
                            }}
                            className="rounded-lg border border-slate-300 px-3 py-1.5 font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            Cancelar
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <p className="text-slate-500 dark:text-slate-400">Notas salvas</p>
                    <p className="mt-1.5 font-mono-wiki text-xl font-semibold tabular-nums">
                      {notes.length}
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <p className="text-slate-500 dark:text-slate-400">Backups desktop</p>
                    <p className="mt-1.5 font-mono-wiki text-xl font-semibold tabular-nums">
                      {backups.length}
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <p className="text-slate-500 dark:text-slate-400">Desenhos Paint (nuvem / local)</p>
                    <p className="mt-1.5 font-mono-wiki text-xl font-semibold tabular-nums">
                      {paintAssets.length} / {localGalleryCount}
                    </p>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <h3 className="text-sm font-semibold">Preferências do Desktop</h3>
                  <p className="mt-1 text-slate-600 dark:text-slate-400">
                    Sincroniza tema ({theme}), papel de parede ({wallpaper}), posições dos ícones e
                    configurações de aparência com o banco <strong>{DATABASE_DISPLAY_NAME}</strong>.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void handlePushSettings()}
                      disabled={busy === 'push-settings'}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 font-medium text-white transition-colors hover:bg-sky-500 disabled:opacity-50"
                    >
                      <CloudUpload className="h-3.5 w-3.5" />
                      <span>Salvar Preferências na Nuvem</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handlePullSettings()}
                      disabled={busy === 'pull-settings'}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-4 py-2 font-medium transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
                    >
                      <CloudDownload className="h-3.5 w-3.5" />
                      <span>Restaurar da Nuvem</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {tab === 'notes' && (
              <div className="space-y-4">
                <form
                  onSubmit={(e) => void handleCreateNote(e)}
                  className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      required
                      maxLength={160}
                      value={noteTitle}
                      onChange={(e) => setNoteTitle(e.target.value)}
                      placeholder="Título da nota..."
                      className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 dark:border-slate-700 dark:bg-slate-950"
                    />
                    <input
                      type="text"
                      maxLength={40}
                      value={noteCategory}
                      onChange={(e) => setNoteCategory(e.target.value)}
                      placeholder="Categoria"
                      className="w-36 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                  <textarea
                    rows={3}
                    maxLength={200000}
                    value={noteBody}
                    onChange={(e) => setNoteBody(e.target.value)}
                    placeholder={
                      cryptoKey
                        ? 'Nota será salva com criptografia AES-256-GCM...'
                        : "Escreva uma nota para salvar em Don't play fool, Chronus..."
                    }
                    className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-950"
                  />
                  <button
                    type="submit"
                    disabled={busy === 'create-note' || !noteTitle.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-1.5 font-medium text-white transition-colors hover:bg-sky-500 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Salvar Nota</span>
                  </button>
                </form>

                {notes.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-slate-500 dark:border-slate-700 dark:text-slate-400">
                    Nenhuma nota salva na nuvem ainda.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {notes.map((n) => (
                      <div
                        key={n.id}
                        className={`rounded-xl border p-3.5 ${
                          n.locked
                            ? 'border-rose-200 bg-rose-50/70 dark:border-rose-900/70 dark:bg-rose-950/30'
                            : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <h4 className="flex items-center gap-1.5 font-semibold">
                              {n.locked && <Lock className="h-3.5 w-3.5 text-rose-500" />}
                              <span>{n.title}</span>
                            </h4>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              {n.locked ? 'Bloqueado' : n.category}
                              {n.encrypted && !n.locked ? ' · Criptografada' : ''}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleDeleteNote(n.id)}
                            disabled={busy === `del-note-${n.id}`}
                            className="rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                            title="Excluir nota"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        {n.locked ? (
                          <p className="mt-2 text-rose-700 dark:text-rose-300">
                            {n.decryptError || 'Senha incorreta — não foi possível abrir esta nota.'}
                          </p>
                        ) : (
                          n.body && (
                            <p className="mt-2 whitespace-pre-wrap text-slate-700 dark:text-slate-300">
                              {n.body}
                            </p>
                          )
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {tab === 'backups' && (
              <div className="space-y-4">
                <form
                  onSubmit={(e) => void handleBackupLocalStorage(e)}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                >
                  <input
                    type="text"
                    maxLength={140}
                    value={backupTitle}
                    onChange={(e) => setBackupTitle(e.target.value)}
                    placeholder="Nome do backup (ex.: Trabalho Sexta-feira)..."
                    className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 dark:border-slate-700 dark:bg-slate-950"
                  />
                  <button
                    type="submit"
                    disabled={busy === 'backup'}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-1.5 font-medium text-white transition-colors hover:bg-sky-500 disabled:opacity-50"
                  >
                    <CloudUpload className="h-3.5 w-3.5" />
                    <span>Criar Backup Agora</span>
                  </button>
                </form>

                {backups.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-slate-500 dark:border-slate-700 dark:text-slate-400">
                    Nenhum backup salvo ainda.
                  </p>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                        <tr>
                          <th className="px-3 py-2 font-medium">Backup</th>
                          <th className="px-3 py-2 font-medium">Tipo</th>
                          <th className="px-3 py-2 text-right font-medium">Tamanho</th>
                          <th className="px-3 py-2 text-right font-medium">Ações</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {backups.map((b) => (
                          <tr key={b.id}>
                            <td className="px-3 py-2 font-medium">
                              <span className="inline-flex items-center gap-1.5">
                                {b.locked && <Lock className="h-3.5 w-3.5 text-rose-500" />}
                                <span>{b.title}</span>
                              </span>
                            </td>
                            <td className="px-3 py-2 font-mono-wiki text-slate-500 dark:text-slate-400">
                              {b.locked ? 'bloqueado' : b.appKind}
                            </td>
                            <td className="px-3 py-2 text-right font-mono-wiki tabular-nums">
                              {formatBytes(b.sizeBytes)}
                            </td>
                            <td className="px-3 py-2 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={Boolean(b.locked)}
                                  onClick={() => handleRestoreBackup(b)}
                                  className="rounded border border-slate-300 px-2.5 py-1 font-medium hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
                                >
                                  {b.locked ? 'Bloqueado' : 'Restaurar'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteBackup(b.id)}
                                  disabled={busy === `del-bkp-${b.id}`}
                                  className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                                  title="Excluir backup"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {tab === 'paint' && (
              <div className="space-y-3">
                {paintAssets.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-slate-500 dark:border-slate-700 dark:text-slate-400">
                    Nenhum desenho do Paint salvo na nuvem ainda. Salve no Paint estando conectado
                    para sincronizar automaticamente com {DATABASE_DISPLAY_NAME}.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {paintAssets.map((p) => (
                      <div
                        key={p.id}
                        className={`flex items-start justify-between gap-2 rounded-xl border p-3.5 ${
                          p.locked
                            ? 'border-rose-200 bg-rose-50/70 dark:border-rose-900/70 dark:bg-rose-950/30'
                            : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                        }`}
                      >
                        <div className="min-w-0">
                          <h4 className="flex items-center gap-1.5 truncate font-semibold">
                            {p.locked && <Lock className="h-3.5 w-3.5 shrink-0 text-rose-500" />}
                            <span className="truncate">{p.title}</span>
                          </h4>
                          <p className="font-mono-wiki text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                            {p.locked
                              ? `${formatBytes(p.sizeBytes)} · bloqueado`
                              : `${p.width}×${p.height} · ${formatBytes(p.sizeBytes)} · ${p.category}`}
                          </p>
                          {p.description && (
                            <p
                              className={`mt-1 truncate ${
                                p.locked
                                  ? 'text-rose-700 dark:text-rose-300'
                                  : 'text-slate-600 dark:text-slate-400'
                              }`}
                            >
                              {p.description}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeletePaintAsset(p.id)}
                          disabled={busy === `del-paint-${p.id}`}
                          className="rounded p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400"
                          title="Excluir desenho da nuvem"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {tab === 'contact' && (
              <div className="space-y-4">
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-rose-300 bg-rose-50 p-3.5 text-[11px] leading-relaxed text-rose-950 dark:border-rose-500/45 dark:bg-rose-500/12 dark:text-rose-100"
                >
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-300" />
                  <div>
                    <p className="font-semibold text-rose-900 dark:text-rose-200">
                      {PASSWORD_SHARING_FORBIDDEN_TITLE}
                    </p>
                    <p className="mt-0.5">{PASSWORD_SHARING_FORBIDDEN_MESSAGE}</p>
                  </div>
                </div>

                <form
                  onSubmit={(e) => void handleSubmitAdminContact(e)}
                  className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div>
                    <h3 className="text-sm font-semibold">Contatar Administração / Burocratas</h3>
                    <p className="mt-0.5 text-slate-600 dark:text-slate-400">
                      Envie dúvidas, solicitações ou relatos. O conteúdo é verificado localmente
                      antes do envio para impedir o vazamento acidental da sua senha de criptografia.
                    </p>
                  </div>
                  <textarea
                    rows={4}
                    maxLength={1500}
                    required
                    value={contactMessage}
                    onChange={(e) => setContactMessage(e.target.value)}
                    placeholder="Escreva sua mensagem para a administração (nunca inclua sua senha de criptografia)..."
                    className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                  <button
                    type="submit"
                    disabled={busy === 'contact' || !contactMessage.trim()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 font-medium text-white transition-colors hover:bg-sky-500 disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                    <span>{busy === 'contact' ? 'Verificando e enviando...' : 'Enviar mensagem'}</span>
                  </button>
                </form>

                <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <h4 className="font-semibold">Suas mensagens enviadas ({ownAppeals.length})</h4>
                  {ownAppeals.length === 0 ? (
                    <p className="text-slate-500 dark:text-slate-400">
                      Você ainda não enviou mensagens para a administração.
                    </p>
                  ) : (
                    ownAppeals.map((a) => (
                      <div
                        key={a.appealId}
                        className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950/60"
                      >
                        <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400">
                          <span className="font-semibold uppercase">
                            {a.kind === 'block_appeal' ? 'Contestação de bloqueio' : 'Contato admin'} ·{' '}
                            {a.status === 'open'
                              ? 'Aberta'
                              : a.status === 'reviewing'
                                ? 'Em análise'
                                : a.status === 'resolved'
                                  ? 'Resolvida'
                                  : 'Recusada'}
                          </span>
                          <span>{new Date(a.createdMs || Date.now()).toLocaleString('pt-BR')}</span>
                        </div>
                        <p className="mt-1 text-slate-800 dark:text-slate-200">{a.message}</p>
                        {a.adminResponse && (
                          <p className="mt-1.5 rounded border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-sky-900 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-200">
                            <strong>Resposta ({a.handledBy || 'Admin'}):</strong> {a.adminResponse}
                          </p>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
