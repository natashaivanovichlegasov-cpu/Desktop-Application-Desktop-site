import React, { useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  ShieldCheck,
  ShieldOff,
} from 'lucide-react';
import { ASSETS } from '../lib/assets';
import {
  ENCRYPTION_MIN_DIGITS,
  ENCRYPTION_MIN_PASSWORD_LENGTH,
  validateEncryptionPassword,
} from '../lib/cryptoBox';
import { DATABASE_DISPLAY_NAME } from '../lib/firebase';

export type AuthGatePhase = 'loading' | 'signed_out' | 'setup' | 'unlock' | 'ready';

interface AuthGateScreenProps {
  phase: Exclude<AuthGatePhase, 'ready'>;
  user: User | null;
  errorMessage: string | null;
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

  const displayedError = localError || errorMessage;
  const passwordCheck = validateEncryptionPassword(password);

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

      <div className="relative z-10 w-full max-w-md overflow-hidden rounded-2xl border border-white/15 bg-slate-950/78 shadow-2xl backdrop-blur-2xl">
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
        </div>
      </div>
    </div>
  );
}
