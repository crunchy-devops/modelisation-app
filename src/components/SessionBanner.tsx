import React, { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Clock,
  Database,
  Info,
  KeyRound,
  Lock,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import type { AuthStatus } from '../types';

interface SessionBannerProps {
  authStatus: AuthStatus;
  detailsOpen: boolean;
  onToggleDetails: () => void;
  onRequireAuth: () => void;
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
}: SessionBannerProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const session = authStatus.session ?? null;
  const isAdmin = authStatus.authenticated && authStatus.role === 'admin';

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
                  Chaque session ouverte repose sur un jeton signé <span className="font-mono">Bearer HMAC-SHA256</span>{' '}
                  conservé uniquement en mémoire vive du navigateur (valide 48h maximum).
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
                {isAdmin ? 'Administrateur permanent' : 'Membre liste blanche (48h)'}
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
                </>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onToggleDetails}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 whitespace-nowrap shrink-0"
        >
          <Info className="h-3.5 w-3.5 text-blue-700" />
          {detailsOpen ? 'Masquer l’explication' : 'Valeur de la session ouverte'}
          {detailsOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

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
                      <strong className="text-slate-900">Liste blanche 48h &amp; SQLite3 :</strong> votre login est
                      enregistré dans SQLite3 (<span className="font-mono">auth_accounts</span>) dès la première
                      connexion ; vous gérez l’onglet <strong>Accès</strong> et les sauvegardes SQLite3.
                    </li>
                    <li>
                      <strong className="text-slate-900">Commentaires SQLite3 :</strong> vous pouvez ajouter et gérer
                      vos propres commentaires ; ceux des autres utilisateurs restent en lecture seule.
                    </li>
                  </>
                ) : (
                  <>
                    <li>
                      <strong className="text-slate-900">Consultation &amp; commentaires (48h) :</strong> vous pouvez
                      naviguer dans la modélisation, consulter l’historique Git et ajouter ou modifier vos propres
                      commentaires dans SQLite3.
                    </li>
                    <li>
                      <strong className="text-slate-900">Import &amp; édition réservés à l’admin :</strong> la
                      modification ou l’import de fichiers est strictement réservée au compte administrateur.
                    </li>
                    <li>
                      <strong className="text-slate-900">Validité 48h :</strong> cette session expire automatiquement
                      à la fin de validité du mot de passe ou dès révocation par l’administrateur.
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
