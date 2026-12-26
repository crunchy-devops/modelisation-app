import React, { useState } from 'react';
import { KeyRound, ShieldCheck, X } from 'lucide-react';
import type { AuthStatus, UserRole } from '../types';

interface AuthModalProps {
  open: boolean;
  authStatus: AuthStatus;
  onClose: () => void;
  onAuthenticated: (token: string, email: string, role: UserRole, passwordExpiresAt: string | null) => void;
}

export function AuthModal({ open, authStatus, onClose, onAuthenticated }: AuthModalProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  if (!open) return null;

  const isFirstRun = !authStatus.configured;

  const resetAndClose = () => {
    setError('');
    setPassword('');
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const endpoint = isFirstRun ? '/api/auth/setup' : '/api/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Connexion refusée.');
      }
      onAuthenticated(data.token, data.email, data.role, data.passwordExpiresAt ?? null);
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
              {isFirstRun ? 'Initialiser l’administrateur' : 'Connexion par liste blanche'}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {isFirstRun
                ? 'Définissez le compte administrateur principal qui gérera la liste blanche et les mots de passe 48h.'
                : 'Utilisez votre adresse e-mail autorisée et le mot de passe temporaire (valide 48h) fourni par l’administrateur.'}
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
          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700">
              Adresse e-mail {isFirstRun ? 'administrateur' : 'en liste blanche'}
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
              {isFirstRun ? 'Mot de passe administrateur (8 caractères minimum)' : 'Mot de passe (validité 48h)'}
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={isFirstRun ? 8 : 1}
              autoComplete={isFirstRun ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••••••"
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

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
              {isFirstRun ? <ShieldCheck className="h-4 w-4" /> : <KeyRound className="h-4 w-4" />}
              {loading
                ? 'Vérification...'
                : isFirstRun
                  ? 'Activer le compte admin'
                  : 'Se connecter'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
