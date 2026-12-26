import React, { useState } from 'react';
import { Check, Clock, Copy, KeyRound, Lock, RefreshCw, Trash2, UserPlus } from 'lucide-react';
import type { AuthStatus, WhitelistEntry } from '../types';

interface WhitelistViewProps {
  authStatus: AuthStatus;
  entries: WhitelistEntry[];
  onRequireAuth: () => void;
  onAddOrRenew: (email: string, password?: string) => Promise<{ entry: WhitelistEntry; issuedPassword: string } | null>;
  onRemove: (email: string) => Promise<void>;
}

function formatDateFr(iso: string | null): string {
  if (!iso) return 'Permanent';
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function formatRemaining(iso: string | null): string {
  if (!iso) return 'Permanent';
  const diffMs = Date.parse(iso) - Date.now();
  if (diffMs <= 0) return 'Expiré';
  const totalMinutes = Math.floor(diffMs / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${String(minutes).padStart(2, '0')}m restantes`;
}

export function WhitelistView({
  authStatus,
  entries,
  onRequireAuth,
  onAddOrRenew,
  onRemove,
}: WhitelistViewProps) {
  const [newEmail, setNewEmail] = useState('');
  const [customPassword, setCustomPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [issuedNotice, setIssuedNotice] = useState<{
    email: string;
    password: string;
    expiresAt: string | null;
  } | null>(null);
  const [copiedIssued, setCopiedIssued] = useState(false);

  const [renewTarget, setRenewTarget] = useState<string | null>(null);
  const [renewPassword, setRenewPassword] = useState('');
  const [confirmRemoveEmail, setConfirmRemoveEmail] = useState<string | null>(null);

  const isAdmin = authStatus.authenticated && authStatus.role === 'admin';

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) {
      onRequireAuth();
      return;
    }
    setSubmitting(true);
    try {
      const result = await onAddOrRenew(newEmail.trim(), customPassword.trim() || undefined);
      if (result) {
        setIssuedNotice({
          email: result.entry.email,
          password: result.issuedPassword,
          expiresAt: result.entry.passwordExpiresAt,
        });
        setCopiedIssued(false);
        setNewEmail('');
        setCustomPassword('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRenewSubmit = async (email: string) => {
    setSubmitting(true);
    try {
      const result = await onAddOrRenew(email, renewPassword.trim() || undefined);
      if (result) {
        setIssuedNotice({
          email: result.entry.email,
          password: result.issuedPassword,
          expiresAt: result.entry.passwordExpiresAt,
        });
        setCopiedIssued(false);
        setRenewTarget(null);
        setRenewPassword('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyIssued = async () => {
    if (!issuedNotice) return;
    const text = `Adresse autorisée : ${issuedNotice.email}\nMot de passe (valide 48h jusqu'au ${formatDateFr(issuedNotice.expiresAt)}) : ${issuedNotice.password}`;
    await navigator.clipboard.writeText(text);
    setCopiedIssued(true);
    setTimeout(() => setCopiedIssued(false), 1800);
  };

  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-xl rounded-xl border border-slate-200 bg-white p-8 text-center">
        <Lock className="mx-auto h-8 w-8 text-slate-400" />
        <h1 className="mt-3 text-lg font-semibold text-slate-900">
          Gestion de la liste blanche &amp; mots de passe 48h
        </h1>
        <p className="mt-1.5 text-sm text-slate-600">
          {authStatus.authenticated
            ? `Vous êtes connecté en tant que membre autorisé (${authStatus.email}). Seul l’administrateur principal peut modifier la liste blanche.`
            : 'Connectez-vous avec le compte administrateur pour autoriser des adresses e-mail et attribuer des mots de passe valides 48 heures.'}
        </p>
        {!authStatus.authenticated && (
          <button
            type="button"
            onClick={onRequireAuth}
            className="mt-5 inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
          >
            <KeyRound className="h-4 w-4" />
            {authStatus.configured ? 'Connexion administrateur' : 'Initialiser l’administrateur'}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-6">
        <p className="font-mono text-xs text-slate-500">
          Espace administrateur privé · {entries.length} utilisateur(s) en liste blanche
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
          Liste blanche &amp; génération de mots de passe 48 heures
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm text-slate-600">
          Saisissez l’adresse e-mail transmise par un utilisateur pour lui générer un mot de passe temporaire valide
          48 heures. Votre adresse administrateur reste strictement masquée des autres utilisateurs.
        </p>
      </div>

      {/* Add Email + 48h Password Form */}
      <form
        onSubmit={handleAddSubmit}
        className="rounded-xl border border-slate-200 bg-white p-5"
      >
        <h2 className="text-sm font-semibold text-slate-900">
          Générer un accès 48h pour une adresse e-mail
        </h2>
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-12">
          <div className="md:col-span-5">
            <label htmlFor="wl-email" className="block text-xs font-medium text-slate-700">
              Adresse e-mail à ajouter en liste blanche
            </label>
            <input
              id="wl-email"
              type="email"
              required
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="collaborateur@exemple.fr"
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          <div className="md:col-span-4">
            <label htmlFor="wl-password" className="block text-xs font-medium text-slate-700">
              Mot de passe 48h (optionnel — auto-généré si vide)
            </label>
            <input
              id="wl-password"
              type="text"
              value={customPassword}
              onChange={(e) => setCustomPassword(e.target.value)}
              placeholder="Laisser vide pour générer automatiquement"
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          <div className="flex items-end md:col-span-3">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap"
            >
              <UserPlus className="h-4 w-4" />
              {submitting ? 'Génération...' : 'Générer mot de passe 48h'}
            </button>
          </div>
        </div>
      </form>

      {/* One-time Issued Password Banner */}
      {issuedNotice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="text-xs font-semibold text-emerald-900">
                Mot de passe 48h attribué pour {issuedNotice.email}
              </div>
              <p className="text-xs text-emerald-800">
                Transmettez ce mot de passe directement à l’utilisateur. Il ne sera plus affiché après fermeture de cet encart
                (valide jusqu’au <span className="font-mono">{formatDateFr(issuedNotice.expiresAt)}</span>).
              </p>
              <div className="mt-2 inline-block rounded-lg border border-emerald-200 bg-white px-3.5 py-2 font-mono text-sm font-semibold tracking-wider text-slate-900 select-all">
                {issuedNotice.password}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopyIssued}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-medium text-emerald-900 hover:bg-emerald-100"
              >
                {copiedIssued ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedIssued ? 'Copié' : 'Copier les accès'}
              </button>
              <button
                type="button"
                onClick={() => setIssuedNotice(null)}
                className="text-xs font-medium text-emerald-800 hover:text-emerald-950"
              >
                Masquer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Whitelist Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="px-4 py-3">Adresse e-mail</th>
                <th className="px-4 py-3">Rôle</th>
                <th className="px-4 py-3">Validité du mot de passe</th>
                <th className="px-4 py-3 text-right">Expiration</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {entries.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-500">
                    Aucun utilisateur en liste blanche pour le moment. Saisissez une adresse e-mail ci-dessus pour générer un mot de passe valide 48 heures.
                  </td>
                </tr>
              ) : (
                entries.map((entry) => {
                  const isRenewing = renewTarget === entry.email;
                  const isConfirmingRemove = confirmRemoveEmail === entry.email;
                  return (
                    <tr key={entry.email} className="hover:bg-slate-50/80">
                      <td className="px-4 py-3.5 font-mono text-xs font-medium text-slate-900">
                        {entry.email}
                      </td>
                      <td className="px-4 py-3.5 text-xs text-slate-600">
                        Liste blanche 48h
                      </td>
                      <td className="px-4 py-3.5 text-xs tabular-nums">
                        <span
                          className={`inline-flex items-center gap-1.5 font-medium ${
                            entry.isExpired ? 'text-red-700' : 'text-emerald-700'
                          }`}
                        >
                          <Clock className="h-3.5 w-3.5" />
                          {formatRemaining(entry.passwordExpiresAt)}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                        {formatDateFr(entry.passwordExpiresAt)}
                      </td>
                      <td className="px-4 py-3.5 text-right whitespace-nowrap">
                        {isRenewing ? (
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <input
                              type="text"
                              value={renewPassword}
                              onChange={(e) => setRenewPassword(e.target.value)}
                              placeholder="Vide = auto"
                              className="w-32 rounded-md border border-slate-300 px-2 py-1 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => handleRenewSubmit(entry.email)}
                              className="rounded-lg bg-blue-700 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                            >
                              Valider 48h
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRenewTarget(null);
                                setRenewPassword('');
                              }}
                              className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-100"
                            >
                              Annuler
                            </button>
                          </div>
                        ) : isConfirmingRemove ? (
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={async () => {
                                await onRemove(entry.email);
                                setConfirmRemoveEmail(null);
                              }}
                              className="rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-red-700"
                            >
                              Confirmer retrait
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveEmail(null)}
                              className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-100"
                            >
                              Annuler
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setRenewTarget(entry.email);
                                setRenewPassword('');
                                setConfirmRemoveEmail(null);
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                              Nouveau mot de passe 48h
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmRemoveEmail(entry.email);
                                setRenewTarget(null);
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Retirer
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
