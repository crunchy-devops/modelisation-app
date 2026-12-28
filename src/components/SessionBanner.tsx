import React, { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Clock,
  Database,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import type { AuthStatus } from '../types';

interface SessionBannerProps {
  authStatus: AuthStatus;
  detailsOpen: boolean;
  onToggleDetails: () => void;
  onRequireAuth: () => void;
  onRotateOwnPassword: (currentPassword: string, newPassword: string) => Promise<boolean>;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '—';
  return new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(ts));
}

function formatRemaining(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return '—';
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return '—';
  const diffMs = target - nowMs;
  if (diffMs <= 0) return 'Expirée';
  const totalMinutes = Math.floor(diffMs / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours >= 1) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  return `${Math.max(1, minutes)} min`;
}

export function SessionBanner({
  authStatus,
  detailsOpen,
  onToggleDetails,
  onRequireAuth,
  onRotateOwnPassword,
}: SessionBannerProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [rotateOpen, setRotateOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [rotateError, setRotateError] = useState('');
  const [rotating, setRotating] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const session = authStatus.session ?? null;
  const isAdmin = authStatus.authenticated && authStatus.role === 'admin';

  const handleOwnRotateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRotateError('');
    if (newPassword.length < 8 || !/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
      setRotateError('Le nouveau mot de passe doit contenir au moins 8 caractères, dont une lettre et un chiffre.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setRotateError('La confirmation du mot de passe ne correspond pas.');
      return;
    }
    setRotating(true);
    try {
      const ok = await onRotateOwnPassword(currentPassword, newPassword);
      if (ok) {
        setRotateOpen(false);
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        setShowPasswords(false);
      }
    } finally {
      setRotating(false);
    }
  };

  if (!authStatus.authenticated) {
    return (
      <section
        aria-label="État de la session"
        className="mb-5 rounded-xl border border-slate-200 bg-white px-4 py-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
              <Lock className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                <span className="font-semibold text-slate-900">Aucun compte connecté</span>
                <span className="text-slate-300" aria-hidden="true">
                  ·
                </span>
                <span className="text-xs text-slate-600">
                  Mode lecture seule (navigation, archives Git et lecture des commentaires ouverts)
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                {authStatus.configured
                  ? 'Ouvrez une session pour éditer les fichiers, importer des dossiers ou publier des commentaires.'
                  : 'Première utilisation : initialisez le compte administrateur pour enregistrer son login dans SQLite3.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleDetails}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              <Info className="h-3.5 w-3.5 text-slate-500" />
              Valeur d’une session
              {detailsOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={onRequireAuth}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-800"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              {authStatus.configured ? 'Se connecter' : 'Initialiser l’admin'}
            </button>
          </div>
        </div>

        {detailsOpen && (
          <div className="mt-3 border-t border-slate-100 pt-3 text-xs text-slate-600">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <h3 className="font-semibold text-slate-900">À quoi sert une session ouverte ?</h3>
                <p className="mt-1 leading-relaxed">
                  Une session ouverte prouve votre identité auprès du serveur pour autoriser l’écriture
                  (édition HTML/CSS, import de dossiers, commits Git automatiques et ajout de vos propres
                  commentaires dans SQLite3). Sans session, l’application reste en consultation seule.
                </p>
              </div>
              <div>
                <h3 className="font-semibold text-slate-900">Enregistrement SQLite3 & sécurité</h3>
                <p className="mt-1 leading-relaxed">
                  À la première connexion de l’administrateur, son login et son empreinte chiffrée (scrypt)
                  sont enregistrés durablement dans <span className="font-mono">workspace/.db/comments.sqlite3</span>.
                  Chaque session ouverte repose sur un jeton signé <span className="font-mono">HMAC-SHA256</span>{' '}
                  protégé par un cookie <span className="font-mono">HttpOnly</span> et une authentification 2FA TOTP.
                </p>
              </div>
            </div>
          </div>
        )}
      </section>
    );
  }

  return (
    <section
      aria-label="Utilisateur connecté et valeur de la session"
      className="mb-5 rounded-xl border border-blue-200/80 bg-white px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
              isAdmin ? 'bg-blue-50 text-blue-700' : 'bg-emerald-50 text-emerald-700'
            }`}
          >
            {isAdmin ? <ShieldCheck className="h-4.5 w-4.5" /> : <UserCheck className="h-4.5 w-4.5" />}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
              <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Connecté :
              </span>
              <span className="truncate font-semibold text-slate-900">{authStatus.email}</span>
              <span className="text-slate-300" aria-hidden="true">
                ·
              </span>
              <span className={`text-xs font-semibold ${isAdmin ? 'text-blue-700' : 'text-emerald-700'}`}>
                {isAdmin
                  ? session?.twoFactorEnabled
                    ? 'Administrateur · 2FA TOTP active'
                    : 'Administrateur permanent'
                  : 'Utilisateur autorisé · 2FA TOTP'}
              </span>
            </div>

            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 tabular-nums">
              {session && (
                <>
                  <span className="inline-flex items-center gap-1">
                    <KeyRound className="h-3 w-3 text-slate-400" />
                    Session <span className="font-mono text-slate-700">{session.sessionId}</span>
                  </span>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3 text-slate-400" />
                    Reste <strong className="font-medium text-slate-700">{formatRemaining(session.expiresAt, nowMs)}</strong>{' '}
                    (jusqu’au {formatDateTime(session.expiresAt)})
                  </span>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Database className="h-3 w-3 text-slate-400" />
                    Enregistré SQLite3
                    {session.loginCount > 0 ? ` (${session.loginCount} connexion${session.loginCount > 1 ? 's' : ''})` : ''}
                  </span>
                  {session.daysUntilPasswordRotation !== null && (
                    <>
                      <span className="text-slate-300" aria-hidden="true">
                        ·
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 font-medium ${
                          session.passwordRotationDueSoon ? 'text-amber-700' : 'text-slate-600'
                        }`}
                      >
                        <RefreshCw className="h-3 w-3" />
                        Rotation mot de passe : J-{session.daysUntilPasswordRotation}
                      </span>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setRotateOpen((prev) => !prev);
              setRotateError('');
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              session?.passwordRotationDueSoon
                ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Changer mot de passe
          </button>
          <button
            type="button"
            onClick={onToggleDetails}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 whitespace-nowrap"
          >
            <Info className="h-3.5 w-3.5 text-blue-700" />
            {detailsOpen ? 'Masquer l’explication' : 'Valeur de la session ouverte'}
            {detailsOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {rotateOpen && (
        <form
          onSubmit={handleOwnRotateSubmit}
          className="mt-3.5 rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-slate-900">
                Rotation mensuelle du mot de passe (tous les {session?.passwordRotationDays ?? 30} jours)
              </h3>
              <p className="text-[11px] text-slate-500">
                8 caractères min., dont 1 lettre et 1 chiffre. Les 5 derniers mots de passe ne peuvent pas être réutilisés.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowPasswords((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900"
            >
              {showPasswords ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              {showPasswords ? 'Masquer' : 'Afficher'}
            </button>
          </div>

          {rotateError && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
              {rotateError}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 md:grid-cols-12 items-end">
            <div className="md:col-span-3">
              <label className="block text-[11px] font-medium text-slate-700">Mot de passe actuel</label>
              <input
                type={showPasswords ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
              />
            </div>
            <div className="md:col-span-3">
              <label className="block text-[11px] font-medium text-slate-700">Nouveau mot de passe</label>
              <input
                type={showPasswords ? 'text' : 'password'}
                required
                minLength={8}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
              />
            </div>
            <div className="md:col-span-3">
              <label className="block text-[11px] font-medium text-slate-700">Confirmer</label>
              <input
                type={showPasswords ? 'text' : 'password'}
                required
                minLength={8}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
              />
            </div>
            <div className="md:col-span-3 flex items-center gap-2">
              <button
                type="submit"
                disabled={rotating}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {rotating ? 'Mise à jour...' : 'Mettre à jour'}
              </button>
              <button
                type="button"
                onClick={() => setRotateOpen(false)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100"
              >
                Annuler
              </button>
            </div>
          </div>
        </form>
      )}

      {detailsOpen && session && (
        <div className="mt-3.5 border-t border-slate-100 pt-3.5">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Left: Concrete values carried by the open session */}
            <div className="lg:col-span-7">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Valeurs de la session ouverte
              </h3>
              <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
                <div className="flex flex-col border-b border-slate-100 pb-1.5">
                  <dt className="text-slate-500">Compte authentifié</dt>
                  <dd className="mt-0.5 font-medium text-slate-900 break-all">{session.email}</dd>
                </div>
                <div className="flex flex-col border-b border-slate-100 pb-1.5">
                  <dt className="text-slate-500">Identifiant de session (SQLite3)</dt>
                  <dd className="mt-0.5 font-mono text-slate-900">
                    {session.sessionId} · mot de passe v{session.passwordVersion}
                  </dd>
                </div>
                <div className="flex flex-col border-b border-slate-100 pb-1.5">
                  <dt className="text-slate-500">Ouverture → Expiration</dt>
                  <dd className="mt-0.5 font-medium text-slate-900 tabular-nums">
                    {formatDateTime(session.issuedAt)} → {formatDateTime(session.expiresAt)}
                  </dd>
                </div>
                <div className="flex flex-col border-b border-slate-100 pb-1.5">
                  <dt className="text-slate-500">1re connexion enregistrée (SQLite3)</dt>
                  <dd className="mt-0.5 font-medium text-slate-900 tabular-nums">
                    {formatDateTime(session.firstLoginAt)} · {session.loginCount} connexion(s)
                  </dd>
                </div>
                <div className="flex flex-col border-b border-slate-100 pb-1.5 sm:col-span-2">
                  <dt className="text-slate-500">
                    Politique de rotation mensuelle ({session.passwordRotationDays} jours)
                  </dt>
                  <dd className="mt-0.5 font-medium text-slate-900 tabular-nums">
                    Prochaine rotation obligatoire le {formatDateTime(session.passwordExpiresAt)}
                    {session.daysUntilPasswordRotation !== null
                      ? ` (${session.daysUntilPasswordRotation} jour${session.daysUntilPasswordRotation > 1 ? 's' : ''} restant${session.daysUntilPasswordRotation > 1 ? 's' : ''})`
                      : ''}
                    {' · '}historique anti-réutilisation des 5 derniers mots de passe actif.
                  </dd>
                </div>
                <div className="flex flex-col border-b border-slate-100 pb-1.5 sm:col-span-2">
                  <dt className="text-slate-500">Jeton & mode de protection</dt>
                  <dd className="mt-0.5 text-slate-800">
                    Jeton signé <span className="font-mono">HMAC-SHA256</span> côté serveur, protégé par un cookie{' '}
                    <span className="font-mono">HttpOnly</span> (jamais dans <span className="font-mono">localStorage</span> ni
                    accessible aux scripts des pages HTML prévisualisées). La table SQLite3{' '}
                    <span className="font-mono">auth_sessions</span> en conserve l’empreinte pour permettre une
                    révocation instantanée à la déconnexion.
                  </dd>
                </div>
              </dl>
            </div>

            {/* Right: Practical meaning & permissions unlocked */}
            <div className="rounded-lg border border-slate-200/80 bg-slate-50/80 p-3.5 lg:col-span-5">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Ce que vous autorise cette session
              </h3>
              <ul className="mt-2 space-y-1.5 text-xs text-slate-700 leading-relaxed">
                {isAdmin ? (
                  <>
                    <li>
                      <strong className="text-slate-900">Import, édition &amp; Git local (Admin) :</strong> vous seul
                      pouvez importer des dossiers, créer/éditer/supprimer des fichiers et restaurer des commits Git.
                    </li>
                    <li>
                      <strong className="text-slate-900">Accès 2FA &amp; SQLite3 :</strong> votre login est
                      enregistré dans SQLite3 (<span className="font-mono">auth_accounts</span>) dès la première
                      connexion ; vous invitez les utilisateurs 2FA depuis l’onglet <strong>Accès</strong> et gérez les sauvegardes SQLite3.
                    </li>
                    <li>
                      <strong className="text-slate-900">Commentaires SQLite3 :</strong> vous pouvez ajouter et gérer
                      vos propres commentaires ; ceux des autres utilisateurs restent en lecture seule.
                    </li>
                  </>
                ) : (
                  <>
                    <li>
                      <strong className="text-slate-900">Consultation &amp; commentaires (2FA) :</strong> vous pouvez
                      naviguer dans la modélisation, consulter l’historique Git et ajouter ou modifier vos propres
                      commentaires dans SQLite3.
                    </li>
                    <li>
                      <strong className="text-slate-900">Import &amp; édition réservés à l’admin :</strong> la
                      modification ou l’import de fichiers est strictement réservée au compte administrateur.
                    </li>
                    <li>
                      <strong className="text-slate-900">Authentification forte 2FA :</strong> votre mot de passe
                      personnel et votre code TOTP à 6 chiffres protègent votre compte (révocable à tout moment par l’administrateur).
                    </li>
                  </>
                )}
                <li className="text-slate-500">
                  La session reste active lors d’un rechargement grâce au cookie <span className="font-mono">HttpOnly</span> ;
                  cliquer sur <strong>Déconnexion</strong> ferme immédiatement la session et la révoque dans SQLite3.
                </li>
              </ul>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
