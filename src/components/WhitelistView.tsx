import React, { useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Lock,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Smartphone,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type { AuthStatus, WhitelistEntry } from '../types';

export interface InviteResult {
  entry: WhitelistEntry;
  inviteCode: string;
  inviteExpiresAt: string;
}

export interface Admin2faSetupResult {
  setupToken: string;
  email: string;
  manualSecret: string;
  otpAuthUri: string;
  qrCodeDataUrl: string;
}

interface WhitelistViewProps {
  authStatus: AuthStatus;
  entries: WhitelistEntry[];
  onRequireAuth: () => void;
  onInviteMember: (email: string) => Promise<InviteResult | null>;
  onResetMember2fa: (email: string) => Promise<InviteResult | null>;
  onForcePasswordRotation: (email: string) => Promise<void>;
  onUpdateAdmin: (email: string, password?: string) => Promise<boolean>;
  onStartAdmin2fa: () => Promise<Admin2faSetupResult | null>;
  onConfirmAdmin2fa: (setupToken: string, code: string) => Promise<string[] | null>;
  onDisableAdmin2fa: (password: string, code: string, useRecoveryCode: boolean) => Promise<boolean>;
  onRemove: (email: string) => Promise<void>;
}

function formatDateFr(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function buildActivationLink(email: string, inviteCode: string): string {
  if (typeof window === 'undefined') return '';
  return `${window.location.origin}/?activate=${encodeURIComponent(inviteCode)}&email=${encodeURIComponent(email)}`;
}

export function WhitelistView({
  authStatus,
  entries,
  onRequireAuth,
  onInviteMember,
  onResetMember2fa,
  onForcePasswordRotation,
  onUpdateAdmin,
  onStartAdmin2fa,
  onConfirmAdmin2fa,
  onDisableAdmin2fa,
  onRemove,
}: WhitelistViewProps) {
  const [newEmail, setNewEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [inviteNotice, setInviteNotice] = useState<{
    email: string;
    inviteCode: string;
    inviteExpiresAt: string;
    isReset: boolean;
  } | null>(null);
  const [copiedMode, setCopiedMode] = useState<'none' | 'link' | 'full'>('none');

  const [confirmResetEmail, setConfirmResetEmail] = useState<string | null>(null);
  const [confirmForceRotateEmail, setConfirmForceRotateEmail] = useState<string | null>(null);
  const [confirmRemoveEmail, setConfirmRemoveEmail] = useState<string | null>(null);

  // Admin credential editing
  const [editingAdmin, setEditingAdmin] = useState(false);
  const [adminEmailInput, setAdminEmailInput] = useState('');
  const [adminPasswordInput, setAdminPasswordInput] = useState('');
  const [showAdminPassword, setShowAdminPassword] = useState(false);

  // Admin 2FA setup / disable flow
  const [admin2faSetup, setAdmin2faSetup] = useState<Admin2faSetupResult | null>(null);
  const [admin2faCode, setAdmin2faCode] = useState('');
  const [admin2faRecoveryCodes, setAdmin2faRecoveryCodes] = useState<string[] | null>(null);
  const [copiedAdminSecret, setCopiedAdminSecret] = useState(false);
  const [copiedAdminRecovery, setCopiedAdminRecovery] = useState(false);

  const [disablingAdmin2fa, setDisablingAdmin2fa] = useState(false);
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [disableUseRecovery, setDisableUseRecovery] = useState(false);

  const isAdmin = authStatus.authenticated && authStatus.role === 'admin';
  const memberEntries = entries.filter((entry) => entry.role !== 'admin');
  const active2faMembers = memberEntries.filter((e) => e.totpEnabled && e.accountStatus === 'active').length;

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) {
      onRequireAuth();
      return;
    }
    setSubmitting(true);
    try {
      const result = await onInviteMember(newEmail.trim());
      if (result) {
        setInviteNotice({
          email: result.entry.email,
          inviteCode: result.inviteCode,
          inviteExpiresAt: result.inviteExpiresAt,
          isReset: false,
        });
        setCopiedMode('none');
        setNewEmail('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset2faConfirm = async (email: string) => {
    setSubmitting(true);
    try {
      const result = await onResetMember2fa(email);
      if (result) {
        setInviteNotice({
          email: result.entry.email,
          inviteCode: result.inviteCode,
          inviteExpiresAt: result.inviteExpiresAt,
          isReset: true,
        });
        setCopiedMode('none');
        setConfirmResetEmail(null);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const ok = await onUpdateAdmin(
        adminEmailInput.trim(),
        adminPasswordInput.trim() || undefined
      );
      if (ok) {
        setEditingAdmin(false);
        setAdminPasswordInput('');
        setShowAdminPassword(false);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleBeginAdmin2fa = async () => {
    setSubmitting(true);
    setDisablingAdmin2fa(false);
    setAdmin2faRecoveryCodes(null);
    try {
      const setup = await onStartAdmin2fa();
      if (setup) {
        setAdmin2faSetup(setup);
        setAdmin2faCode('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmAdmin2faSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!admin2faSetup) return;
    setSubmitting(true);
    try {
      const codes = await onConfirmAdmin2fa(admin2faSetup.setupToken, admin2faCode);
      if (codes) {
        setAdmin2faSetup(null);
        setAdmin2faCode('');
        setAdmin2faRecoveryCodes(codes);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleDisableAdmin2faSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const ok = await onDisableAdmin2fa(disablePassword, disableCode, disableUseRecovery);
      if (ok) {
        setDisablingAdmin2fa(false);
        setDisablePassword('');
        setDisableCode('');
        setDisableUseRecovery(false);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyInviteLink = async () => {
    if (!inviteNotice) return;
    const link = buildActivationLink(inviteNotice.email, inviteNotice.inviteCode);
    await navigator.clipboard.writeText(link);
    setCopiedMode('link');
    window.setTimeout(() => setCopiedMode('none'), 2000);
  };

  const handleCopyInviteFull = async () => {
    if (!inviteNotice) return;
    const link = buildActivationLink(inviteNotice.email, inviteNotice.inviteCode);
    const text = [
      `Invitation d'accès 2FA — modelisation-app`,
      `Adresse autorisée : ${inviteNotice.email}`,
      `Code d'invitation (usage unique, valide jusqu'au ${formatDateFr(inviteNotice.inviteExpiresAt)}) : ${inviteNotice.inviteCode}`,
      `Lien direct d'activation : ${link}`,
      `À votre première connexion, choisissez votre mot de passe personnel puis scannez le QR code 2FA (Google/Microsoft Authenticator, Authy ou 1Password).`,
    ].join('\n');
    await navigator.clipboard.writeText(text);
    setCopiedMode('full');
    window.setTimeout(() => setCopiedMode('none'), 2000);
  };

  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-xl rounded-xl border border-slate-200 bg-white p-8 text-center">
        <Lock className="mx-auto h-8 w-8 text-slate-400" />
        <h1 className="mt-3 text-lg font-semibold text-slate-900">
          Gestion des accès &amp; authentification 2FA
        </h1>
        <p className="mt-1.5 text-sm text-slate-600">
          {authStatus.authenticated
            ? `Vous êtes connecté en tant qu’utilisateur autorisé (${authStatus.email}). Seul l’administrateur peut inviter ou révoquer des comptes.`
            : 'Connectez-vous avec le compte administrateur pour gérer les utilisateurs autorisés et les invitations 2FA.'}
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
          Espace administrateur privé · 1 administrateur · {memberEntries.length} utilisateur(s) autorisé(s) ({active2faMembers} avec 2FA TOTP actif)
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
          Accès autorisés &amp; double authentification 2FA (TOTP)
        </h1>
        <p className="mt-1.5 max-w-3xl text-sm text-slate-600">
          L’administrateur ne génère plus de mot de passe pour les collaborateurs. Invitez une adresse e-mail ci-dessous :
          l’utilisateur choisit son propre mot de passe personnel (renouvelé obligatoirement tous les 30 jours, sans réutilisation
          des 5 derniers) et enrôle son application 2FA (Google/Microsoft Authenticator, Authy, 1Password).
        </p>
      </div>

      {/* Invite User for 2FA Enrollment */}
      <form
        onSubmit={handleInviteSubmit}
        className="rounded-xl border border-slate-200 bg-white p-5"
      >
        <h2 className="text-sm font-semibold text-slate-900">
          Autoriser un nouvel utilisateur (enrôlement 2FA autonome)
        </h2>
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-12">
          <div className="md:col-span-8">
            <label htmlFor="wl-email" className="block text-xs font-medium text-slate-700">
              Adresse e-mail professionnelle à autoriser
            </label>
            <input
              id="wl-email"
              type="email"
              required
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="collaborateur@entreprise.fr"
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          <div className="flex items-end md:col-span-4">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap"
            >
              <UserPlus className="h-4 w-4" />
              {submitting ? 'Création...' : 'Créer une invitation 2FA'}
            </button>
          </div>
        </div>
      </form>

      {/* One-time Invite Link & Code Banner */}
      {inviteNotice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5 min-w-0 flex-1">
              <div className="text-xs font-semibold text-emerald-900">
                {inviteNotice.isReset
                  ? `Réinitialisation 2FA effectuée pour ${inviteNotice.email}`
                  : `Invitation 2FA prête pour ${inviteNotice.email}`}
              </div>
              <p className="text-xs text-emerald-800">
                Transmettez ce lien ou ce code d’activation à usage unique (valide 7 jours jusqu’au{' '}
                <span className="font-mono">{formatDateFr(inviteNotice.inviteExpiresAt)}</span>). Il ne sera plus affiché
                après fermeture de cet encart.
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="rounded-lg border border-emerald-200 bg-white px-3 py-1.5 font-mono text-sm font-semibold tracking-wider text-slate-900 select-all">
                  {inviteNotice.inviteCode}
                </span>
                <span className="truncate max-w-full rounded-lg border border-emerald-200/80 bg-white/80 px-2.5 py-1.5 font-mono text-[11px] text-slate-600 select-all">
                  {buildActivationLink(inviteNotice.email, inviteNotice.inviteCode)}
                </span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleCopyInviteLink}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-medium text-emerald-900 hover:bg-emerald-100"
              >
                {copiedMode === 'link' ? <Check className="h-3.5 w-3.5" /> : <Link2 className="h-3.5 w-3.5" />}
                {copiedMode === 'link' ? 'Lien copié' : 'Copier le lien'}
              </button>
              <button
                type="button"
                onClick={handleCopyInviteFull}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-medium text-emerald-900 hover:bg-emerald-100"
              >
                {copiedMode === 'full' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedMode === 'full' ? 'Message copié' : 'Copier l’invitation'}
              </button>
              <button
                type="button"
                onClick={() => setInviteNotice(null)}
                className="text-xs font-medium text-emerald-800 hover:text-emerald-950"
              >
                Masquer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Admin 2FA Setup Panel */}
      {admin2faSetup && (
        <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Activer la 2FA TOTP sur votre compte administrateur ({admin2faSetup.email})
              </h2>
              <p className="mt-1 text-xs text-slate-600">
                Scannez ce QR code généré localement puis saisissez le code à 6 chiffres pour confirmer l’activation.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setAdmin2faSetup(null);
                setAdmin2faCode('');
              }}
              className="text-xs font-medium text-slate-500 hover:text-slate-800"
            >
              Annuler
            </button>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-5 md:grid-cols-12 items-center">
            <div className="md:col-span-4 flex justify-center">
              <img
                src={admin2faSetup.qrCodeDataUrl}
                alt={`QR code 2FA administrateur ${admin2faSetup.email}`}
                className="h-44 w-44 rounded-lg border border-slate-200 bg-white p-2"
              />
            </div>
            <form onSubmit={handleConfirmAdmin2faSubmit} className="md:col-span-8 space-y-3">
              <div>
                <div className="text-xs font-medium text-slate-700">Clé manuelle (Base32)</div>
                <div className="mt-1 flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
                  <code className="truncate font-mono text-xs text-slate-800">
                    {admin2faSetup.manualSecret}
                  </code>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(admin2faSetup.manualSecret.replace(/\s+/g, ''));
                      setCopiedAdminSecret(true);
                      window.setTimeout(() => setCopiedAdminSecret(false), 1800);
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50"
                  >
                    {copiedAdminSecret ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedAdminSecret ? 'Copié' : 'Copier'}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-end gap-3">
                <div className="flex-1 min-w-[180px]">
                  <label htmlFor="admin-totp-code" className="block text-xs font-medium text-slate-700">
                    Code 2FA à 6 chiffres
                  </label>
                  <input
                    id="admin-totp-code"
                    type="text"
                    required
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={admin2faCode}
                    onChange={(e) => setAdmin2faCode(e.target.value)}
                    placeholder="123456"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm tracking-widest text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  <ShieldCheck className="h-4 w-4" />
                  {submitting ? 'Validation...' : 'Confirmer et activer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin One-Time Recovery Codes Banner */}
      {admin2faRecoveryCodes && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-2">
              <div className="text-xs font-semibold text-amber-900">
                2FA administrateur activée — Enregistrez vos 6 codes de récupération
              </div>
              <p className="text-xs text-amber-800">
                Chaque code est utilisable une seule fois si vous perdez votre téléphone. Ils ne seront plus affichés.
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono text-xs font-semibold text-slate-900 pt-1">
                {admin2faRecoveryCodes.map((code) => (
                  <div key={code} className="rounded-md border border-amber-200 bg-white px-3 py-1.5 text-center">
                    {code}
                  </div>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(admin2faRecoveryCodes.join('\n'));
                  setCopiedAdminRecovery(true);
                  window.setTimeout(() => setCopiedAdminRecovery(false), 1800);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
              >
                {copiedAdminRecovery ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedAdminRecovery ? 'Copié' : 'Copier'}
              </button>
              <button
                type="button"
                onClick={() => setAdmin2faRecoveryCodes(null)}
                className="text-xs font-medium text-amber-900 hover:underline"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Admin Disable 2FA Panel */}
      {disablingAdmin2fa && (
        <form
          onSubmit={handleDisableAdmin2faSubmit}
          className="rounded-xl border border-red-200 bg-red-50/50 p-5 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-red-900">
              Désactiver la 2FA sur le compte administrateur
            </h2>
            <button
              type="button"
              onClick={() => setDisablingAdmin2fa(false)}
              className="text-xs text-slate-600 hover:text-slate-900"
            >
              Annuler
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-12 items-end">
            <div className="md:col-span-4">
              <label className="block text-xs font-medium text-slate-700">Mot de passe administrateur</label>
              <input
                type="password"
                required
                value={disablePassword}
                onChange={(e) => setDisablePassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              />
            </div>
            <div className="md:col-span-4">
              <label className="block text-xs font-medium text-slate-700">
                {disableUseRecovery ? 'Code de récupération' : 'Code 2FA actuel (6 chiffres)'}
              </label>
              <input
                type="text"
                required
                value={disableCode}
                onChange={(e) => setDisableCode(e.target.value)}
                placeholder={disableUseRecovery ? 'ABCD-EFGH' : '123456'}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
              />
            </div>
            <div className="md:col-span-4 flex items-center gap-2">
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-60"
              >
                Confirmer désactivation
              </button>
              <button
                type="button"
                onClick={() => {
                  setDisableUseRecovery((v) => !v);
                  setDisableCode('');
                }}
                className="text-xs font-medium text-red-800 hover:underline"
              >
                {disableUseRecovery ? 'Code TOTP' : 'Code secours'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Accounts Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="px-4 py-3">Adresse e-mail</th>
                <th className="px-4 py-3">Rôle</th>
                <th className="px-4 py-3">Statut 2FA (TOTP)</th>
                <th className="px-4 py-3">Rotation mot de passe (30j)</th>
                <th className="px-4 py-3 text-right">Dernière connexion</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {entries.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-xs text-slate-500">
                    Aucun compte enregistré.
                  </td>
                </tr>
              ) : (
                entries.map((entry) => {
                  const isEntryAdmin = entry.role === 'admin';
                  const isConfirmingReset = confirmResetEmail === entry.email;
                  const isConfirmingForceRotate = confirmForceRotateEmail === entry.email;
                  const isConfirmingRemove = confirmRemoveEmail === entry.email;

                  return (
                    <tr
                      key={entry.email}
                      className={isEntryAdmin ? 'bg-blue-50/40 hover:bg-blue-50/70' : 'hover:bg-slate-50/80'}
                    >
                      <td className="px-4 py-3.5 font-mono text-xs font-medium text-slate-900">
                        <div className="flex items-center gap-2">
                          {isEntryAdmin ? (
                            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-blue-700" />
                          ) : (
                            <Smartphone className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          )}
                          <span>{entry.email}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-xs text-slate-600">
                        {isEntryAdmin ? (
                          <span className="font-semibold text-blue-800">Administrateur (.env / SQLite3)</span>
                        ) : (
                          'Utilisateur autorisé'
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-xs">
                        {entry.totpEnabled && entry.accountStatus === 'active' ? (
                          <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
                            <ShieldCheck className="h-3.5 w-3.5" />
                            2FA TOTP actif
                            <span className="font-normal text-slate-400">
                              ({entry.recoveryCodesRemaining} secours)
                            </span>
                          </span>
                        ) : isEntryAdmin ? (
                          <span className="inline-flex items-center gap-1.5 font-medium text-blue-700">
                            <KeyRound className="h-3.5 w-3.5" />
                            2FA optionnelle (recommandée)
                          </span>
                        ) : entry.inviteExpired ? (
                          <span className="inline-flex items-center gap-1.5 font-medium text-red-700">
                            <Clock className="h-3.5 w-3.5" />
                            Invitation expirée
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 font-medium text-amber-700">
                            <Clock className="h-3.5 w-3.5" />
                            En attente d’activation 2FA
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-xs tabular-nums whitespace-nowrap">
                        {entry.accountStatus === 'pending_enrollment' ? (
                          <span className="text-slate-400">Après activation</span>
                        ) : entry.passwordExpired ? (
                          <span className="font-semibold text-red-700">Rotation requise</span>
                        ) : (
                          <span
                            className={
                              entry.daysUntilPasswordRotation !== null && entry.daysUntilPasswordRotation <= 5
                                ? 'font-semibold text-amber-700'
                                : 'text-slate-600'
                            }
                          >
                            J-{entry.daysUntilPasswordRotation ?? entry.passwordRotationDays}{' '}
                            <span className="font-mono text-[11px] text-slate-400">
                              ({formatDateFr(entry.passwordExpiresAt)})
                            </span>
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                        {entry.lastLoginAt
                          ? `${formatDateFr(entry.lastLoginAt)} (${entry.loginCount})`
                          : entry.accountStatus === 'pending_enrollment' && entry.inviteExpiresAt
                            ? `Expire ${formatDateFr(entry.inviteExpiresAt)}`
                            : 'Jamais'}
                      </td>
                      <td className="px-4 py-3.5 text-right whitespace-nowrap">
                        {isEntryAdmin ? (
                          editingAdmin ? (
                            <form
                              onSubmit={handleSaveAdmin}
                              className="inline-flex flex-wrap items-center justify-end gap-1.5"
                            >
                              <input
                                type="email"
                                required
                                value={adminEmailInput}
                                onChange={(e) => setAdminEmailInput(e.target.value)}
                                placeholder="admin_email"
                                className="w-44 rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                              />
                              <div className="relative">
                                <input
                                  type={showAdminPassword ? 'text' : 'password'}
                                  minLength={8}
                                  value={adminPasswordInput}
                                  onChange={(e) => setAdminPasswordInput(e.target.value)}
                                  placeholder="Nouveau mot de passe"
                                  className="w-44 rounded-md border border-slate-300 bg-white py-1 pl-2 pr-7 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowAdminPassword((v) => !v)}
                                  aria-label={showAdminPassword ? 'Masquer' : 'Afficher'}
                                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                                >
                                  {showAdminPassword ? (
                                    <EyeOff className="h-3.5 w-3.5" />
                                  ) : (
                                    <Eye className="h-3.5 w-3.5" />
                                  )}
                                </button>
                              </div>
                              <button
                                type="submit"
                                disabled={submitting}
                                className="rounded-lg bg-blue-700 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                              >
                                Enregistrer
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingAdmin(false);
                                  setAdminPasswordInput('');
                                  setShowAdminPassword(false);
                                }}
                                className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-100"
                              >
                                Annuler
                              </button>
                            </form>
                          ) : (
                            <div className="inline-flex items-center justify-end gap-2">
                              {entry.totpEnabled ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDisablingAdmin2fa(true);
                                    setAdmin2faSetup(null);
                                  }}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-white px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-50"
                                >
                                  <ShieldOff className="h-3.5 w-3.5" />
                                  Désactiver 2FA
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={submitting}
                                  onClick={handleBeginAdmin2fa}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                                >
                                  <Smartphone className="h-3.5 w-3.5" />
                                  Activer 2FA
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingAdmin(true);
                                  setAdminEmailInput(entry.email);
                                  setAdminPasswordInput('');
                                  setShowAdminPassword(false);
                                }}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-50"
                              >
                                <KeyRound className="h-3.5 w-3.5" />
                                Modifier admin
                              </button>
                            </div>
                          )
                        ) : isConfirmingForceRotate ? (
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={async () => {
                                setSubmitting(true);
                                try {
                                  await onForcePasswordRotation(entry.email);
                                  setConfirmForceRotateEmail(null);
                                } finally {
                                  setSubmitting(false);
                                }
                              }}
                              className="rounded-lg bg-amber-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-60"
                            >
                              Confirmer rotation
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmForceRotateEmail(null)}
                              className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs text-slate-600 hover:bg-slate-100"
                            >
                              Annuler
                            </button>
                          </div>
                        ) : isConfirmingReset ? (
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => handleReset2faConfirm(entry.email)}
                              className="rounded-lg bg-blue-700 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                            >
                              Confirmer réinitialisation 2FA
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmResetEmail(null)}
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
                            {entry.accountStatus === 'active' && (
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmForceRotateEmail(entry.email);
                                  setConfirmResetEmail(null);
                                  setConfirmRemoveEmail(null);
                                }}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-white px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-50"
                              >
                                <KeyRound className="h-3.5 w-3.5" />
                                Forcer rotation
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmResetEmail(entry.email);
                                setConfirmForceRotateEmail(null);
                                setConfirmRemoveEmail(null);
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                              {entry.accountStatus === 'pending_enrollment'
                                ? 'Nouveau lien 2FA'
                                : 'Réinitialiser 2FA'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmRemoveEmail(entry.email);
                                setConfirmResetEmail(null);
                                setConfirmForceRotateEmail(null);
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
