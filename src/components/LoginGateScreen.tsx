import React, { useState } from 'react';
import { Eye, EyeOff, KeyRound, ShieldCheck } from 'lucide-react';
import type { AuthStatus, SessionInfo, UserRole } from '../types';
import { tracedFetch } from '../utils/errorTrace';

interface LoginGateScreenProps {
  authStatus: AuthStatus;
  checkingAuth: boolean;
  sessionError?: string;
  onAuthenticated: (
    token: string,
    email: string,
    role: UserRole,
    passwordExpiresAt: string | null,
    session?: SessionInfo | null
  ) => void;
}

function VisualParadigmLogo() {
  return (
    <div className="flex flex-col items-center">
      <svg
        width="68"
        height="68"
        viewBox="0 0 68 68"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-label="Logo Visual Paradigm"
        className="shrink-0"
      >
        <rect x="2" y="2" width="64" height="64" rx="14" fill="#CC2229" />
        <path
          d="M14 21H23.2L30.2 41.2L37.2 21H45.8L34.1 50H26.1L14 21Z"
          fill="#FFFFFF"
        />
        <path
          d="M41.5 21H51.2C56.4 21 59.8 24.1 59.8 28.9C59.8 33.7 56.4 36.8 51.2 36.8H46.7V50H41.5V21ZM46.7 25.5V32.3H50.7C53.2 32.3 54.6 31 54.6 28.9C54.6 26.8 53.2 25.5 50.7 25.5H46.7Z"
          fill="#FFFFFF"
          fillOpacity="0.92"
        />
      </svg>
      <div className="mt-4 text-center">
        <div className="text-xl font-bold tracking-tight text-slate-900">
          Visual Paradigm
        </div>
        <div className="mt-0.5 text-xs font-medium text-slate-500">
          modelisation-app
        </div>
      </div>
    </div>
  );
}

export function LoginGateScreen({
  authStatus,
  checkingAuth,
  sessionError,
  onAuthenticated,
}: LoginGateScreenProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const isFirstRun = !authStatus.configured;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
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
      onAuthenticated(
        data.token,
        data.email,
        data.role,
        data.passwordExpiresAt ?? null,
        data.session ?? null
      );
      setPassword('');
      setShowPassword(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur de connexion.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 py-12 text-slate-900">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-xs">
        <VisualParadigmLogo />

        <div className="mt-6 border-t border-slate-100 pt-6 text-center">
          <h1 className="text-lg font-semibold tracking-tight text-slate-900">
            {checkingAuth
              ? 'Vérification de l’accès...'
              : isFirstRun
                ? 'Initialiser le compte administrateur'
                : 'Connexion requise'}
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
            {checkingAuth
              ? 'Chargement de l’espace de modélisation.'
              : isFirstRun
                ? 'Le login administrateur sera enregistré dans la base SQLite3 dès cette première connexion.'
                : 'Identifiez-vous pour consulter les modèles, ajouter des commentaires ou administrer le répertoire.'}
          </p>
        </div>

        {!checkingAuth && (
          <>
            {(error || sessionError) && (
              <div
                className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700"
                role="alert"
              >
                {error || sessionError}
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-5 space-y-4">
              <div>
                <label htmlFor="gate-email" className="block text-xs font-medium text-slate-700">
                  Adresse e-mail {isFirstRun ? 'administrateur' : ''}
                </label>
                <input
                  id="gate-email"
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
                <label htmlFor="gate-password" className="block text-xs font-medium text-slate-700">
                  {isFirstRun ? 'Mot de passe administrateur (8 caractères min.)' : 'Mot de passe'}
                </label>
                <div className="relative mt-1.5">
                  <input
                    id="gate-password"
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
                    title={showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
              >
                {isFirstRun ? <ShieldCheck className="h-4 w-4" /> : <KeyRound className="h-4 w-4" />}
                {loading
                  ? 'Connexion en cours...'
                  : isFirstRun
                    ? 'Activer le compte administrateur'
                    : 'Se connecter'}
              </button>
            </form>

            <p className="mt-6 border-t border-slate-100 pt-4 text-center text-[11px] leading-relaxed text-slate-500">
              Administrateur : import, édition &amp; gestion · Utilisateurs en liste blanche (48h) : consultation &amp; commentaires
            </p>
          </>
        )}
      </div>
    </div>
  );
}
