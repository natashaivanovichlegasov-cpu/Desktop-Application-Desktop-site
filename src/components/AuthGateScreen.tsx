import React, { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Send,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
} from 'lucide-react';
import { ASSETS } from '../lib/assets';
import type { BlockAppealView, UserRole } from '../lib/admin/sockpuppetEngine';
import {
  ENCRYPTION_MIN_DIGITS,
  ENCRYPTION_MIN_PASSWORD_LENGTH,
  PASSWORD_SHARING_FORBIDDEN_MESSAGE,
  PASSWORD_SHARING_FORBIDDEN_TITLE,
  validateEncryptionPassword,
  type EncryptionVerifierProfile,
} from '../lib/cryptoBox';
import { DATABASE_DISPLAY_NAME } from '../lib/firebase';
import { fetchOwnAppeals, submitBlockAppealOrContact } from '../services/adminService';

export type AuthGatePhase = 'loading' | 'signed_out' | 'setup' | 'unlock' | 'blocked' | 'ready';

interface AuthGateScreenProps {
  phase: Exclude<AuthGatePhase, 'ready'>;
  user: User | null;
  errorMessage: string | null;
  blockedReason?: string | null;
  verifierProfile?: EncryptionVerifierProfile | null;
  callerRole?: UserRole;
  busy: boolean;
  onSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onSetupWithEncryption: (password: string) => Promise<void>;
  onSetupWithoutEncryption: () => Promise<void>;
  onUnlock: (password: string) => Promise<boolean>;
  onClearError: () => void;
}

export function AuthGateScreen({
  phase,
  user,
  errorMessage,
  blockedReason,
  verifierProfile = null,
  callerRole = 'user',
  busy,
  onSignIn,
  onSignOut,
  onSetupWithEncryption,
  onSetupWithoutEncryption,
  onUnlock,
  onClearError,
}: AuthGateScreenProps) {
  const [setupMode, setSetupMode] = useState<'choice' | 'password'>('choice');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Blocked-screen appeal form state
  const [appealMessage, setAppealMessage] = useState('');
  const [appealBusy, setAppealBusy] = useState(false);
  const [appealNotice, setAppealNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [ownAppeals, setOwnAppeals] = useState<BlockAppealView[]>([]);

  useEffect(() => {
    if (phase !== 'blocked' || !user) {
      setOwnAppeals([]);
      return;
    }
    let cancelled = false;
    void fetchOwnAppeals(user.uid).then((list) => {
      if (!cancelled) setOwnAppeals(list);
    });
    return () => {
      cancelled = true;
    };
  }, [phase, user]);

  const displayedError = localError || errorMessage;
  const passwordCheck = validateEncryptionPassword(password);

  const handleSubmitAppeal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !appealMessage.trim()) return;
    setAppealBusy(true);
    setAppealNotice(null);
    try {
      const outcome = await submitBlockAppealOrContact({
        user,
        callerRole,
        kind: 'block_appeal',
        message: appealMessage,
        verifierProfile,
        alreadyBlocked: true,
      });
      if (outcome.status === 'password_leak_blocked' || outcome.status === 'password_leak_protected') {
        setAppealMessage('');
        setAppealNotice({
          kind: 'err',
          text: 'Mensagem bloqueada e descartada localmente: foi detectada a sua senha de criptografia. A divulgação é estritamente proibida (inclusive para administradores ou burocratas) e resulta no bloqueio da conta.',
        });
        return;
      }
      setAppealMessage('');
      setAppealNotice({
        kind: 'ok',
        text: 'Sua contestação foi enviada com segurança para análise da administração.',
      });
      const updated = await fetchOwnAppeals(user.uid);
      setOwnAppeals(updated);
    } catch {
      setAppealNotice({
        kind: 'err',
        text: 'Não foi possível enviar sua contestação no momento. Tente novamente.',
      });
    } finally {
      setAppealBusy(false);
    }
  };

  const handleEnableEncryptionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    onClearError();

    if (!passwordCheck.valid) {
      setLocalError(passwordCheck.error);
      return;
    }
    if (password !== confirmPassword) {
      setLocalError('As senhas digitadas não coincidem.');
      return;
    }
    await onSetupWithEncryption(password);
    setPassword('');
    setConfirmPassword('');
  };

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    onClearError();

    if (!password) {
      setLocalError('Digite sua senha de criptografia para abrir seus arquivos.');
      return;
    }
    const ok = await onUnlock(password);
    if (ok) {
      setPassword('');
    }
  };

  return (
    <div className="relative flex h-screen w-screen items-center justify-center overflow-hidden bg-[#0b111c] p-4 text-slate-100 select-none">
      <img
        src={ASSETS.desktopWallpaper}
        alt="Papel de parede Wazzima Desktop"
        referrerPolicy="no-referrer"
        className="pointer-events-none fixed inset-0 h-full w-full object-cover opacity-80"
      />
      <div className="pointer-events-none fixed inset-0 bg-gradient-to-br from-slate-950/75 via-slate-950/60 to-sky-950/55 backdrop-blur-[6px]" />

      <div className="relative z-10 max-h-[92vh] w-full max-w-md overflow-y-auto rounded-2xl border border-white/15 bg-slate-950/78 shadow-2xl backdrop-blur-2xl">
        {/* Top brand bar */}
        <div className="flex items-center gap-3.5 border-b border-white/10 px-6 py-5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-white/20 bg-slate-900 shadow-lg">
            <img
              src={ASSETS.coreEmblem}
              alt="Wazzima Desktop"
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold tracking-tight text-white">
              Wazzima Desktop
            </h1>
            <p className="truncate text-xs text-slate-300/80">
              Armazenamento pessoal · {DATABASE_DISPLAY_NAME}
            </p>
          </div>
        </div>

        <div className="p-6">
          {phase === 'loading' && (
            <div className="flex flex-col items-center justify-center py-8 text-center">
              <Loader2 className="h-7 w-7 animate-spin text-sky-400" />
              <p className="mt-3 text-sm font-medium text-slate-200">
                Carregando sua conta...
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Verificando preferências e proteção de dados.
              </p>
            </div>
          )}

          {phase === 'signed_out' && (
            <div>
              <h2 className="text-lg font-semibold text-white">
                Seu desktop personalizado
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-300">
                Entre com sua conta Google para carregar seu ambiente individual — tema,
                papel de parede, posição dos ícones, notas e desenhos salvos na nuvem.
              </p>

              {displayedError && (
                <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-100">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                  <span>{displayedError}</span>
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  setLocalError(null);
                  onClearError();
                  void onSignIn();
                }}
                disabled={busy}
                className="mt-6 flex w-full items-center justify-center gap-2.5 rounded-xl bg-sky-500 px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-sky-950/50 transition-colors hover:bg-sky-400 disabled:opacity-60"
              >
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <LogIn className="h-4 w-4" />
                )}
                <span>Entrar com Google</span>
              </button>

              <p className="mt-4 text-center text-[11px] leading-relaxed text-slate-400">
                No primeiro acesso, você poderá escolher se deseja criptografar seus
                dados no banco com uma senha pessoal.
              </p>
            </div>
          )}

          {phase === 'setup' && (
            <div>
              <div className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-white">
                    {user?.displayName || 'Conta Google'}
                  </p>
                  <p className="truncate text-[11px] text-slate-400">{user?.email}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void onSignOut()}
                  disabled={busy}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/15 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:bg-white/10 disabled:opacity-50"
                >
                  <LogOut className="h-3 w-3" />
                  <span>Sair</span>
                </button>
              </div>

              <h2 className="text-lg font-semibold text-white">
                Proteger seus dados na nuvem?
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                Este é o seu primeiro acesso com esta conta. Escolha se deseja gravar
                suas configurações, notas, desenhos e backups com criptografia AES-256-GCM.
              </p>

              {displayedError && (
                <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-100">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                  <span>{displayedError}</span>
                </div>
              )}

              {setupMode === 'choice' ? (
                <div className="mt-5 space-y-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setLocalError(null);
                      onClearError();
                      setSetupMode('password');
                    }}
                    disabled={busy}
                    className="flex w-full items-start gap-3 rounded-xl border border-sky-400/40 bg-sky-500/15 p-3.5 text-left transition-colors hover:bg-sky-500/25 disabled:opacity-60"
                  >
                    <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-sky-300" />
                    <div>
                      <p className="text-sm font-semibold text-white">
                        Ativar criptografia com senha
                      </p>
                      <p className="mt-0.5 text-xs text-slate-300">
                        Todos os dados gravados serão cifrados antes de sair do navegador.
                        Você informará a senha ao entrar novamente.
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setLocalError(null);
                      onClearError();
                      void onSetupWithoutEncryption();
                    }}
                    disabled={busy}
                    className="flex w-full items-start gap-3 rounded-xl border border-white/15 bg-white/5 p-3.5 text-left transition-colors hover:bg-white/10 disabled:opacity-60"
                  >
                    <ShieldOff className="mt-0.5 h-5 w-5 shrink-0 text-slate-300" />
                    <div>
                      <p className="text-sm font-semibold text-slate-100">
                        Usar sem criptografia adicional
                      </p>
                      <p className="mt-0.5 text-xs text-slate-400">
                        Apenas sua conta Google terá acesso, mas sem senha extra para abrir
                        os arquivos. Você pode ativar depois em Chronus DB.
                      </p>
                    </div>
                  </button>
                </div>
              ) : (
                <form onSubmit={(e) => void handleEnableEncryptionSubmit(e)} className="mt-5 space-y-3">
                  <div>
                    <label
                      htmlFor="setup-enc-password"
                      className="block text-xs font-medium text-slate-200"
                    >
                      Senha de criptografia
                    </label>
                    <div className="relative mt-1">
                      <input
                        id="setup-enc-password"
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={ENCRYPTION_MIN_PASSWORD_LENGTH}
                        autoFocus
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder={`Mínimo de ${ENCRYPTION_MIN_PASSWORD_LENGTH} caracteres`}
                        autoComplete="new-password"
                        className="w-full rounded-xl border border-white/15 bg-slate-900/90 px-3.5 py-2.5 pr-10 text-sm text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-200"
                        aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                        title={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    <ul className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
                      <li className={passwordCheck.hasMinLength ? 'text-emerald-300' : 'text-slate-400'}>
                        {passwordCheck.hasMinLength ? '✓' : '•'} Mínimo de {ENCRYPTION_MIN_PASSWORD_LENGTH} caracteres
                      </li>
                      <li className={passwordCheck.hasUppercase ? 'text-emerald-300' : 'text-slate-400'}>
                        {passwordCheck.hasUppercase ? '✓' : '•'} Letra maiúscula
                      </li>
                      <li className={passwordCheck.hasLowercase ? 'text-emerald-300' : 'text-slate-400'}>
                        {passwordCheck.hasLowercase ? '✓' : '•'} Letra minúscula
                      </li>
                      <li className={passwordCheck.hasMinDigits ? 'text-emerald-300' : 'text-slate-400'}>
                        {passwordCheck.hasMinDigits ? '✓' : '•'} Ao menos {ENCRYPTION_MIN_DIGITS} números ({passwordCheck.digitCount}/{ENCRYPTION_MIN_DIGITS})
                      </li>
                    </ul>
                  </div>

                  <div>
                    <label
                      htmlFor="setup-enc-confirm"
                      className="block text-xs font-medium text-slate-200"
                    >
                      Confirmar senha
                    </label>
                    <input
                      id="setup-enc-confirm"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={ENCRYPTION_MIN_PASSWORD_LENGTH}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Repita a senha"
                      autoComplete="new-password"
                      className="mt-1 w-full rounded-xl border border-white/15 bg-slate-900/90 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                    />
                  </div>

                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-xl border border-amber-400/40 bg-amber-500/12 px-3.5 py-2.5 text-[11px] leading-relaxed text-amber-100"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                    <div>
                      <p className="font-semibold text-amber-200">
                        Atenção: senha irrecuperável
                      </p>
                      <p className="mt-0.5">
                        É impossível resgatar a senha original caso ela seja perdida ou esquecida.
                        Nem mesmo o burocrata, administradores ou programadores têm acesso à sua
                        senha ou aos seus arquivos. Conforme a <strong>LGPD</strong>, seus dados
                        são restritos exclusivamente a você.
                      </p>
                      <p className="mt-1.5 font-semibold text-rose-200">
                        {PASSWORD_SHARING_FORBIDDEN_TITLE}: {PASSWORD_SHARING_FORBIDDEN_MESSAGE}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setSetupMode('choice');
                        setPassword('');
                        setConfirmPassword('');
                        setLocalError(null);
                        onClearError();
                      }}
                      disabled={busy}
                      className="rounded-xl border border-white/15 px-4 py-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 disabled:opacity-50"
                    >
                      Voltar
                    </button>
                    <button
                      type="submit"
                      disabled={busy}
                      className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-sky-400 disabled:opacity-60"
                    >
                      {busy ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <ShieldCheck className="h-4 w-4" />
                      )}
                      <span>Ativar criptografia e entrar</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {phase === 'unlock' && (
            <div>
              <div className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-xs font-semibold text-white">
                    {user?.displayName || 'Conta Google'}
                  </p>
                  <p className="truncate text-[11px] text-slate-400">{user?.email}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPassword('');
                    setLocalError(null);
                    void onSignOut();
                  }}
                  disabled={busy}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/15 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:bg-white/10 disabled:opacity-50"
                >
                  <LogOut className="h-3 w-3" />
                  <span>Sair</span>
                </button>
              </div>

              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-sky-400/35 bg-sky-500/15 text-sky-300">
                  <Lock className="h-4.5 w-4.5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-white">
                    Desbloquear seus arquivos
                  </h2>
                  <p className="text-xs text-slate-400">
                    Esta conta usa criptografia no banco de dados.
                  </p>
                </div>
              </div>

              {displayedError && (
                <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-rose-500/45 bg-rose-500/15 px-3.5 py-2.5 text-xs leading-relaxed text-rose-100">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                  <span>{displayedError}</span>
                </div>
              )}

              <form onSubmit={(e) => void handleUnlockSubmit(e)} className="mt-5 space-y-3">
                <div>
                  <label
                    htmlFor="unlock-enc-password"
                    className="block text-xs font-medium text-slate-200"
                  >
                    Senha de criptografia
                  </label>
                  <div className="relative mt-1">
                    <input
                      id="unlock-enc-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoFocus
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (localError) setLocalError(null);
                      }}
                      placeholder="Digite sua senha pessoal"
                      autoComplete="current-password"
                      className="w-full rounded-xl border border-white/15 bg-slate-900/90 px-3.5 py-2.5 pr-10 text-sm text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-200"
                      aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      title={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-rose-500/45 bg-rose-500/12 px-3.5 py-2.5 text-[11px] leading-relaxed text-rose-100"
                >
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                  <div>
                    <p className="font-semibold text-rose-200">
                      {PASSWORD_SHARING_FORBIDDEN_TITLE}
                    </p>
                    <p className="mt-0.5">
                      {PASSWORD_SHARING_FORBIDDEN_MESSAGE}
                    </p>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-sky-950/40 transition-colors hover:bg-sky-400 disabled:opacity-60"
                >
                  {busy ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Lock className="h-4 w-4" />
                  )}
                  <span>Desbloquear Desktop</span>
                </button>
              </form>
            </div>
          )}

          {phase === 'blocked' && (
            <div>
              <div className="mb-4 flex items-center gap-3 rounded-xl border border-rose-500/40 bg-rose-500/15 p-3.5">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-rose-400/40 bg-rose-950/70 text-rose-300">
                  <Ban className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-rose-100">
                    Conta Suspensa ou Bloqueada
                  </h2>
                  <p className="truncate text-xs text-rose-200/80">{user?.email || 'Conta Google'}</p>
                </div>
              </div>

              <p className="text-xs leading-relaxed text-slate-300">
                {blockedReason && /fantoche|sockpuppet|automátic/i.test(blockedReason)
                  ? 'Esta conta foi bloqueada automaticamente pelo sistema antifantoche por coincidência de IP ou dispositivo com outra conta. Caso seja um acesso legítimo, um administrador ou burocrata pode liberar e isentar a conta no painel de Administração.'
                  : 'O acesso desta conta ao ambiente Wazzima Desktop foi restringido pela administração ou pela burocracia do sistema.'}
              </p>

              {blockedReason && (
                <div className="mt-3 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5 text-xs text-slate-200">
                  <p className="text-[11px] font-semibold text-slate-400">Motivo informado:</p>
                  <p className="mt-1 leading-relaxed">{blockedReason}</p>
                </div>
              )}

              {/* Strict prohibition warning on blocked screen */}
              <div
                role="alert"
                className="mt-3 flex items-start gap-2.5 rounded-xl border border-amber-400/45 bg-amber-500/12 px-3.5 py-2.5 text-[11px] leading-relaxed text-amber-100"
              >
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                <div>
                  <p className="font-semibold text-amber-200">
                    {PASSWORD_SHARING_FORBIDDEN_TITLE}
                  </p>
                  <p className="mt-0.5">{PASSWORD_SHARING_FORBIDDEN_MESSAGE}</p>
                </div>
              </div>

              {/* Appeal / Admin Contact Form */}
              <form onSubmit={(e) => void handleSubmitAppeal(e)} className="mt-3 space-y-2">
                <label
                  htmlFor="blocked-appeal-message"
                  className="block text-[11px] font-semibold text-slate-200"
                >
                  Contestar bloqueio ou contatar a administração
                </label>
                <textarea
                  id="blocked-appeal-message"
                  rows={3}
                  maxLength={1500}
                  value={appealMessage}
                  onChange={(e) => setAppealMessage(e.target.value)}
                  placeholder="Explique por que solicita a revisão do bloqueio (não inclua sua senha de criptografia)..."
                  className="w-full rounded-xl border border-white/15 bg-slate-900/90 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                />
                {appealNotice && (
                  <div
                    role="alert"
                    className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[11px] leading-relaxed ${
                      appealNotice.kind === 'err'
                        ? 'border-rose-500/50 bg-rose-500/15 text-rose-100'
                        : 'border-emerald-500/45 bg-emerald-500/15 text-emerald-100'
                    }`}
                  >
                    {appealNotice.kind === 'err' ? (
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-300" />
                    ) : (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-300" />
                    )}
                    <span>{appealNotice.text}</span>
                  </div>
                )}
                <button
                  type="submit"
                  disabled={appealBusy || !appealMessage.trim()}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-sky-500 disabled:opacity-50"
                >
                  {appealBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  <span>Enviar contestação para análise</span>
                </button>
              </form>

              {ownAppeals.length > 0 && (
                <div className="mt-3 max-h-28 space-y-1.5 overflow-y-auto rounded-xl border border-white/10 bg-slate-900/70 p-2.5 text-[11px]">
                  <p className="font-semibold text-slate-300">Suas contestações recentes</p>
                  {ownAppeals.map((a) => (
                    <div key={a.appealId} className="border-t border-white/10 pt-1.5 first:border-0 first:pt-0">
                      <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
                        <span>
                          {a.status === 'open'
                            ? 'Aberta'
                            : a.status === 'reviewing'
                              ? 'Em análise'
                              : a.status === 'resolved'
                                ? 'Resolvida'
                                : 'Recusada'}
                        </span>
                        <span>{new Date(a.createdMs || Date.now()).toLocaleDateString('pt-BR')}</span>
                      </div>
                      <p className="line-clamp-2 text-slate-200">{a.message}</p>
                      {a.adminResponse && (
                        <p className="mt-0.5 text-sky-300">Resposta: {a.adminResponse}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <p className="mt-3 text-[11px] leading-relaxed text-slate-400">
                Seus arquivos criptografados permanecem inacessíveis para administradores,
                burocratas e programadores, conforme a LGPD.
              </p>

              <button
                type="button"
                onClick={() => void onSignOut()}
                disabled={busy}
                className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/10 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-white/15 disabled:opacity-60"
              >
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <LogOut className="h-4 w-4" />
                )}
                <span>Sair da Conta</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
