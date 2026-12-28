import React, { useState } from 'react';
import { ArrowLeft, Eye, EyeOff, KeyRound, ShieldCheck, Smartphone, X } from 'lucide-react';
import type { AuthStatus, SessionInfo, UserRole } from '../types';
import { tracedFetch } from '../utils/errorTrace';

interface AuthModalProps {
  open: boolean;
  authStatus: AuthStatus;
  onClose: () => void;
  onAuthenticated: (
    token: string,
    email: string,
    role: UserRole,
    passwordExpiresAt: string | null,
    session?: SessionInfo | null
  ) => void;
}

export function AuthModal({ open, authStatus, onClose, onAuthenticated }: AuthModalProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [challengeToken, setChallengeToken] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [recoveryRemaining, setRecoveryRemaining] = useState(0);

  const [rotationToken, setRotationToken] = useState('');
  const [rotationDays, setRotationDays] = useState(30);
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  if (!open) return null;

  const isFirstRun = !authStatus.configured;
  const isTwoFactorStep = Boolean(challengeToken) && !rotationToken;
  const isRotationStep = Boolean(rotationToken);

  const resetAndClose = () => {
    setError('');
    setPassword('');
    setShowPassword(false);
    setChallengeToken('');
    setTotpCode('');
    setUseRecoveryCode(false);
    setRotationToken('');
    setNewPassword('');
    setConfirmNewPassword('');
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (isRotationStep) {
        if (newPassword.length < 8 || !/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
          throw new Error('Le nouveau mot de passe doit contenir au moins 8 caractères, dont une lettre et un chiffre.');
        }
        if (newPassword !== confirmNewPassword) {
          throw new Error('La confirmation du mot de passe ne correspond pas.');
        }
        const res = await tracedFetch('/api/auth/password/rotate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rotationToken, newPassword }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Rotation du mot de passe refusée.');
        }
        onAuthenticated(
          data.token,
          data.email,
          data.role,
          data.passwordExpiresAt ?? null,
          data.session ?? null
        );
        resetAndClose();
        return;
      }

      if (isTwoFactorStep) {
        const res = await tracedFetch('/api/auth/login/verify-2fa', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            challengeToken,
            code: totpCode,
            useRecoveryCode,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Code 2FA invalide.');
        }
        if (data.requiresPasswordRotation && data.rotationToken) {
          setRotationToken(data.rotationToken);
          setRotationDays(Number(data.rotationDays || 30));
          setChallengeToken('');
          setTotpCode('');
          return;
        }
        onAuthenticated(
          data.token,
          data.email,
          data.role,
          data.passwordExpiresAt ?? null,
          data.session ?? null
        );
        resetAndClose();
        return;
      }

      const endpoint = isFirstRun ? '/api/auth/setup' : '/api/auth/login';
      const res = await tracedFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Connexion refusée.');
      }
      if (data.requiresTwoFactor && data.challengeToken) {
        setChallengeToken(data.challengeToken);
        setRecoveryRemaining(Number(data.recoveryCodesRemaining || 0));
        setPassword('');
        setShowPassword(false);
        return;
      }
      if (data.requiresPasswordRotation && data.rotationToken) {
        setRotationToken(data.rotationToken);
        setRotationDays(Number(data.rotationDays || 30));
        setPassword('');
        setShowPassword(false);
        return;
      }
      if (data.requiresTwoFactorSetup) {
        throw new Error(
          'Ce compte doit finaliser son activation 2FA depuis l’écran d’accueil (« Activer mon compte 2FA »).'
        );
      }
      onAuthenticated(
        data.token,
        data.email,
        data.role,
        data.passwordExpiresAt ?? null,
        data.session ?? null
      );
      resetAndClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur de connexion.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 id="auth-modal-title" className="text-lg font-semibold text-slate-900">
              {isFirstRun
                ? 'Initialiser l’administrateur'
                : isRotationStep
                  ? 'Rotation mensuelle du mot de passe'
                  : isTwoFactorStep
                    ? 'Vérification 2FA (TOTP)'
                    : 'Connexion sécurisée'}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {isFirstRun
                ? 'Le login administrateur et son empreinte sécurisée seront enregistrés dans SQLite3.'
                : isRotationStep
                  ? `Votre mot de passe a atteint sa limite de ${rotationDays} jours. Choisissez un nouveau mot de passe (différent des 5 derniers).`
                  : isTwoFactorStep
                    ? 'Saisissez le code à 6 chiffres généré par votre application d’authentification.'
                    : 'Utilisez votre adresse e-mail autorisée et votre mot de passe personnel.'}
            </p>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            aria-label="Fermer"
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div
            className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
            role="alert"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          {isRotationStep ? (
            <>
              <div>
                <label htmlFor="auth-rotate-new" className="block text-xs font-medium text-slate-700">
                  Nouveau mot de passe (8 car. min., lettre + chiffre)
                </label>
                <div className="relative mt-1.5">
                  <input
                    id="auth-rotate-new"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoFocus
                    minLength={8}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Nouveau mot de passe"
                    className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-3.5 pr-11 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Masquer' : 'Afficher'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <div>
                <label htmlFor="auth-rotate-confirm" className="block text-xs font-medium text-slate-700">
                  Confirmer le nouveau mot de passe
                </label>
                <input
                  id="auth-rotate-confirm"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmNewPassword}
                  onChange={(e) => setConfirmNewPassword(e.target.value)}
                  placeholder="Retapez le nouveau mot de passe"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
              </div>
            </>
          ) : !isTwoFactorStep ? (
            <>
              <div>
                <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700">
                  Adresse e-mail {isFirstRun ? 'administrateur' : 'autorisée'}
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  autoFocus
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="utilisateur@domaine.fr"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
              </div>

              <div>
                <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700">
                  {isFirstRun ? 'Mot de passe administrateur (8 caractères minimum)' : 'Mot de passe'}
                </label>
                <div className="relative mt-1.5">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={isFirstRun ? 8 : 1}
                    autoComplete={isFirstRun ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••••••"
                    className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-3.5 pr-11 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                    aria-pressed={showPassword}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div>
              <label htmlFor="auth-totp" className="block text-xs font-medium text-slate-700">
                {useRecoveryCode ? 'Code de récupération (ex: ABCD-EFGH)' : 'Code 2FA à 6 chiffres'}
              </label>
              <input
                id="auth-totp"
                type="text"
                required
                autoFocus
                inputMode={useRecoveryCode ? 'text' : 'numeric'}
                autoComplete="one-time-code"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder={useRecoveryCode ? 'ABCD-EFGH' : '123456'}
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-center font-mono text-lg tracking-widest text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
              <div className="mt-2 flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setChallengeToken('');
                    setTotpCode('');
                    setError('');
                  }}
                  className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Retour
                </button>
                {recoveryRemaining > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setUseRecoveryCode((prev) => !prev);
                      setTotpCode('');
                      setError('');
                    }}
                    className="font-medium text-blue-700 hover:underline"
                  >
                    {useRecoveryCode ? 'Utiliser TOTP 6 chiffres' : 'Code de secours'}
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={resetAndClose}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-800 disabled:opacity-60"
            >
              {isFirstRun ? (
                <ShieldCheck className="h-4 w-4" />
              ) : isTwoFactorStep ? (
                <Smartphone className="h-4 w-4" />
              ) : (
                <KeyRound className="h-4 w-4" />
              )}
              {loading
                ? 'Vérification...'
                : isFirstRun
                  ? 'Activer le compte admin'
                  : isRotationStep
                    ? 'Enregistrer le nouveau mot de passe'
                    : isTwoFactorStep
                      ? 'Valider 2FA'
                      : 'Se connecter'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
