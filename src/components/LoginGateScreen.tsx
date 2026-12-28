import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  ShieldCheck,
  Smartphone,
  UserPlus,
} from 'lucide-react';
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

type GateStep =
  | 'login'
  | 'verify_2fa'
  | 'rotate_password'
  | 'enroll_start'
  | 'enroll_qr'
  | 'recovery_codes';

interface PendingAuthPayload {
  token: string;
  email: string;
  role: UserRole;
  passwordExpiresAt: string | null;
  session: SessionInfo | null;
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
  const [step, setStep] = useState<GateStep>('login');

  // Step 1: Login / First-run setup
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Step 2: 2FA Verification challenge
  const [challengeToken, setChallengeToken] = useState('');
  const [challengeEmail, setChallengeEmail] = useState('');
  const [recoveryRemaining, setRecoveryRemaining] = useState(0);
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [totpCode, setTotpCode] = useState('');

  // Step 2b: Monthly Password Rotation challenge
  const [rotationToken, setRotationToken] = useState('');
  const [rotationEmail, setRotationEmail] = useState('');
  const [rotationDays, setRotationDays] = useState(30);
  const [newRotatedPassword, setNewRotatedPassword] = useState('');
  const [confirmRotatedPassword, setConfirmRotatedPassword] = useState('');
  const [showRotatedPassword, setShowRotatedPassword] = useState(false);

  // Step 3: Self-service 2FA Enrollment (via admin invite code)
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [personalPassword, setPersonalPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showEnrollPassword, setShowEnrollPassword] = useState(false);

  // Step 4: QR Code scan & TOTP confirmation
  const [enrollmentToken, setEnrollmentToken] = useState('');
  const [enrollQrUrl, setEnrollQrUrl] = useState('');
  const [enrollManualSecret, setEnrollManualSecret] = useState('');
  const [enrollTargetEmail, setEnrollTargetEmail] = useState('');
  const [enrollConfirmCode, setEnrollConfirmCode] = useState('');
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Step 5: One-time recovery codes
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [copiedRecovery, setCopiedRecovery] = useState(false);
  const [pendingAuth, setPendingAuth] = useState<PendingAuthPayload | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const isFirstRun = !authStatus.configured;

  // Detect invitation link ?activate=XXXX-XXXX-XXXX&email=user@domain.fr
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const activateParam = params.get('activate')?.trim();
      const emailParam = params.get('email')?.trim();
      if (activateParam) {
        setInviteCode(activateParam);
        if (emailParam) {
          setInviteEmail(emailParam);
        }
        setStep('enroll_start');
        window.history.replaceState({}, '', window.location.pathname);
      }
    } catch {
      // Ignore malformed query string
    }
  }, []);

  const handleLoginSubmit = async (e: React.FormEvent) => {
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

      if (data.requiresTwoFactor && data.challengeToken) {
        setChallengeToken(data.challengeToken);
        setChallengeEmail(data.email || email);
        setRecoveryRemaining(Number(data.recoveryCodesRemaining || 0));
        setTotpCode('');
        setUseRecoveryCode(false);
        setPassword('');
        setShowPassword(false);
        setStep('verify_2fa');
        return;
      }

      if (data.requiresTwoFactorSetup && data.enrollmentToken) {
        setEnrollmentToken(data.enrollmentToken);
        setEnrollQrUrl(data.qrCodeDataUrl || '');
        setEnrollManualSecret(data.manualSecret || '');
        setEnrollTargetEmail(data.email || email);
        setEnrollConfirmCode('');
        setPassword('');
        setShowPassword(false);
        setStep('enroll_qr');
        return;
      }

      if (data.requiresPasswordRotation && data.rotationToken) {
        setRotationToken(data.rotationToken);
        setRotationEmail(data.email || email);
        setRotationDays(Number(data.rotationDays || 30));
        setNewRotatedPassword('');
        setConfirmRotatedPassword('');
        setShowRotatedPassword(false);
        setPassword('');
        setShowPassword(false);
        setStep('rotate_password');
        return;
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

  const handleVerify2faSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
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
        setRotationEmail(data.email || challengeEmail);
        setRotationDays(Number(data.rotationDays || 30));
        setNewRotatedPassword('');
        setConfirmRotatedPassword('');
        setShowRotatedPassword(false);
        setTotpCode('');
        setChallengeToken('');
        setStep('rotate_password');
        return;
      }
      onAuthenticated(
        data.token,
        data.email,
        data.role,
        data.passwordExpiresAt ?? null,
        data.session ?? null
      );
      setTotpCode('');
      setChallengeToken('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Vérification 2FA échouée.');
    } finally {
      setLoading(false);
    }
  };

  const handleRotatePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (newRotatedPassword.length < 8 || !/[A-Za-z]/.test(newRotatedPassword) || !/[0-9]/.test(newRotatedPassword)) {
      setError('Le nouveau mot de passe doit contenir au moins 8 caractères, dont une lettre et un chiffre.');
      return;
    }
    if (newRotatedPassword !== confirmRotatedPassword) {
      setError('La confirmation du mot de passe ne correspond pas.');
      return;
    }
    setLoading(true);
    try {
      const res = await tracedFetch('/api/auth/password/rotate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rotationToken,
          newPassword: newRotatedPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Rotation du mot de passe refusée.');
      }
      setRotationToken('');
      setNewRotatedPassword('');
      setConfirmRotatedPassword('');
      setShowRotatedPassword(false);
      onAuthenticated(
        data.token,
        data.email,
        data.role,
        data.passwordExpiresAt ?? null,
        data.session ?? null
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible de renouveler le mot de passe.');
    } finally {
      setLoading(false);
    }
  };

  const handleEnrollStartSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (personalPassword.length < 8 || !/[A-Za-z]/.test(personalPassword) || !/[0-9]/.test(personalPassword)) {
      setError('Votre mot de passe personnel doit contenir au moins 8 caractères, dont une lettre et un chiffre.');
      return;
    }
    if (personalPassword !== confirmPassword) {
      setError('La confirmation du mot de passe ne correspond pas.');
      return;
    }
    setLoading(true);
    try {
      const res = await tracedFetch('/api/auth/enroll/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: inviteEmail,
          inviteCode,
          password: personalPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Activation impossible.');
      }
      setEnrollmentToken(data.enrollmentToken);
      setEnrollQrUrl(data.qrCodeDataUrl);
      setEnrollManualSecret(data.manualSecret);
      setEnrollTargetEmail(data.email);
      setEnrollConfirmCode('');
      setPersonalPassword('');
      setConfirmPassword('');
      setShowEnrollPassword(false);
      setStep('enroll_qr');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur d’activation 2FA.');
    } finally {
      setLoading(false);
    }
  };

  const handleEnrollConfirmSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await tracedFetch('/api/auth/enroll/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enrollmentToken,
          code: enrollConfirmCode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Confirmation 2FA refusée.');
      }
      const authPayload: PendingAuthPayload = {
        token: data.token,
        email: data.email,
        role: data.role,
        passwordExpiresAt: data.passwordExpiresAt ?? null,
        session: data.session ?? null,
      };
      if (Array.isArray(data.recoveryCodes) && data.recoveryCodes.length > 0) {
        setRecoveryCodes(data.recoveryCodes);
        setPendingAuth(authPayload);
        setStep('recovery_codes');
      } else {
        onAuthenticated(
          authPayload.token,
          authPayload.email,
          authPayload.role,
          authPayload.passwordExpiresAt,
          authPayload.session
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Code 2FA invalide.');
    } finally {
      setLoading(false);
    }
  };

  const copyManualSecret = async () => {
    try {
      await navigator.clipboard.writeText(enrollManualSecret.replace(/\s+/g, ''));
      setCopiedSecret(true);
      window.setTimeout(() => setCopiedSecret(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const copyRecoveryCodes = async () => {
    try {
      const text = [
        `Codes de récupération 2FA — modelisation-app (${enrollTargetEmail})`,
        ...recoveryCodes,
      ].join('\n');
      await navigator.clipboard.writeText(text);
      setCopiedRecovery(true);
      window.setTimeout(() => setCopiedRecovery(false), 2200);
    } catch {
      // Ignore clipboard failure
    }
  };

  const completeRecoveryStep = () => {
    if (!pendingAuth) return;
    onAuthenticated(
      pendingAuth.token,
      pendingAuth.email,
      pendingAuth.role,
      pendingAuth.passwordExpiresAt,
      pendingAuth.session
    );
  };

  const switchMainTab = (next: 'login' | 'enroll_start') => {
    setError('');
    setStep(next);
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 py-10 text-slate-900">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-xs">
        <VisualParadigmLogo />

        {!checkingAuth && !isFirstRun && (step === 'login' || step === 'enroll_start') && (
          <div className="mt-6 grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-50 p-1 text-xs font-medium">
            <button
              type="button"
              onClick={() => switchMainTab('login')}
              className={`rounded-md px-3 py-2 transition-colors ${
                step === 'login'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Connexion
            </button>
            <button
              type="button"
              onClick={() => switchMainTab('enroll_start')}
              className={`rounded-md px-3 py-2 transition-colors ${
                step === 'enroll_start'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Activer mon compte 2FA
            </button>
          </div>
        )}

        <div className="mt-5 border-t border-slate-100 pt-5 text-center">
          <h1 className="text-lg font-semibold tracking-tight text-slate-900">
            {checkingAuth
              ? 'Vérification de l’accès...'
              : isFirstRun
                ? 'Initialiser le compte administrateur'
                : step === 'verify_2fa'
                  ? 'Double authentification (2FA)'
                  : step === 'rotate_password'
                    ? 'Rotation mensuelle du mot de passe'
                    : step === 'enroll_start'
                      ? 'Activation de votre compte 2FA'
                      : step === 'enroll_qr'
                        ? 'Configurer votre application 2FA'
                        : step === 'recovery_codes'
                          ? 'Enregistrez vos codes de secours'
                          : 'Connexion sécurisée'}
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
            {checkingAuth
              ? 'Chargement de l’espace de modélisation.'
              : isFirstRun
                ? 'Le compte administrateur sera enregistré dans SQLite3 dès cette première connexion.'
                : step === 'verify_2fa'
                  ? `Saisissez le code généré par votre application d’authentification pour ${challengeEmail}.`
                  : step === 'rotate_password'
                    ? `Votre mot de passe pour ${rotationEmail} a atteint la période de rotation de ${rotationDays} jours. Choisissez un nouveau mot de passe personnel (différent des 5 derniers).`
                    : step === 'enroll_start'
                      ? 'Utilisez le code d’invitation remis par l’administrateur et choisissez votre mot de passe personnel.'
                      : step === 'enroll_qr'
                        ? 'Scannez le QR code avec Google Authenticator, Microsoft Authenticator, Authy ou 1Password.'
                        : step === 'recovery_codes'
                          ? 'Conservez ces 6 codes à usage unique en lieu sûr. Ils permettent de vous connecter si vous changez de téléphone.'
                          : 'Identifiez-vous avec votre adresse e-mail et votre mot de passe (vérification 2FA TOTP et rotation mensuelle).'}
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

            {/* STEP 1: Standard Login / Admin First-Run */}
            {step === 'login' && (
              <form onSubmit={handleLoginSubmit} className="mt-5 space-y-4">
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
                    ? 'Vérification en cours...'
                    : isFirstRun
                      ? 'Activer le compte administrateur'
                      : 'Continuer'}
                </button>
              </form>
            )}

            {/* STEP 2: 2FA Verification */}
            {step === 'verify_2fa' && (
              <form onSubmit={handleVerify2faSubmit} className="mt-5 space-y-4">
                <div>
                  <label htmlFor="gate-totp" className="block text-xs font-medium text-slate-700">
                    {useRecoveryCode ? 'Code de récupération (ex: ABCD-EFGH)' : 'Code à 6 chiffres (TOTP)'}
                  </label>
                  <input
                    id="gate-totp"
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
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
                >
                  <Smartphone className="h-4 w-4" />
                  {loading ? 'Validation 2FA...' : 'Valider la connexion 2FA'}
                </button>

                <div className="flex items-center justify-between pt-1 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setError('');
                      setChallengeToken('');
                      setTotpCode('');
                      setStep('login');
                    }}
                    className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Changer de compte
                  </button>
                  {recoveryRemaining > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        setTotpCode('');
                        setUseRecoveryCode((prev) => !prev);
                      }}
                      className="font-medium text-blue-700 hover:underline"
                    >
                      {useRecoveryCode ? 'Utiliser l’application 2FA' : 'Utiliser un code de secours'}
                    </button>
                  )}
                </div>
              </form>
            )}

            {/* STEP 2b: Mandatory Monthly Password Rotation */}
            {step === 'rotate_password' && (
              <form onSubmit={handleRotatePasswordSubmit} className="mt-5 space-y-4">
                <div>
                  <label htmlFor="rotate-new-password" className="block text-xs font-medium text-slate-700">
                    Nouveau mot de passe (8 car. min., lettre + chiffre)
                  </label>
                  <div className="relative mt-1.5">
                    <input
                      id="rotate-new-password"
                      type={showRotatedPassword ? 'text' : 'password'}
                      required
                      autoFocus
                      minLength={8}
                      autoComplete="new-password"
                      value={newRotatedPassword}
                      onChange={(e) => setNewRotatedPassword(e.target.value)}
                      placeholder="Nouveau mot de passe sécurisé"
                      className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-3.5 pr-11 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowRotatedPassword((prev) => !prev)}
                      aria-label={showRotatedPassword ? 'Masquer' : 'Afficher'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                    >
                      {showRotatedPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="rotate-confirm-password" className="block text-xs font-medium text-slate-700">
                    Confirmer le nouveau mot de passe
                  </label>
                  <input
                    id="rotate-confirm-password"
                    type={showRotatedPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={confirmRotatedPassword}
                    onChange={(e) => setConfirmRotatedPassword(e.target.value)}
                    placeholder="Retapez votre nouveau mot de passe"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
                >
                  <KeyRound className="h-4 w-4" />
                  {loading ? 'Enregistrement...' : 'Renouveler et ouvrir ma session'}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setRotationToken('');
                    setStep('login');
                  }}
                  className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Retour à la connexion
                </button>
              </form>
            )}

            {/* STEP 3: Member Self-Service Activation with Invite Code */}
            {step === 'enroll_start' && (
              <form onSubmit={handleEnrollStartSubmit} className="mt-5 space-y-3.5">
                <div>
                  <label htmlFor="enroll-email" className="block text-xs font-medium text-slate-700">
                    Adresse e-mail autorisée
                  </label>
                  <input
                    id="enroll-email"
                    type="email"
                    required
                    autoComplete="username"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="collaborateur@entreprise.fr"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                  />
                </div>

                <div>
                  <label htmlFor="enroll-invite" className="block text-xs font-medium text-slate-700">
                    Code d’invitation administrateur
                  </label>
                  <input
                    id="enroll-invite"
                    type="text"
                    required
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                    placeholder="XXXX-XXXX-XXXX"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm tracking-wider text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                  />
                </div>

                <div>
                  <label htmlFor="enroll-password" className="block text-xs font-medium text-slate-700">
                    Votre mot de passe personnel (8 caractères min.)
                  </label>
                  <div className="relative mt-1">
                    <input
                      id="enroll-password"
                      type={showEnrollPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={personalPassword}
                      onChange={(e) => setPersonalPassword(e.target.value)}
                      placeholder="Choisissez un mot de passe robuste"
                      className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-3.5 pr-11 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowEnrollPassword((prev) => !prev)}
                      aria-label={showEnrollPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                    >
                      {showEnrollPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="enroll-confirm" className="block text-xs font-medium text-slate-700">
                    Confirmer votre mot de passe
                  </label>
                  <input
                    id="enroll-confirm"
                    type={showEnrollPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Retapez votre mot de passe"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
                >
                  <UserPlus className="h-4 w-4" />
                  {loading ? 'Préparation du QR code...' : 'Continuer vers le QR code 2FA'}
                </button>
              </form>
            )}

            {/* STEP 4: QR Code & 6-digit confirmation */}
            {step === 'enroll_qr' && (
              <form onSubmit={handleEnrollConfirmSubmit} className="mt-5 space-y-4">
                <div className="flex flex-col items-center rounded-xl border border-slate-200 bg-slate-50 p-4">
                  {enrollQrUrl && (
                    <img
                      src={enrollQrUrl}
                      alt={`QR code 2FA pour ${enrollTargetEmail}`}
                      className="h-44 w-44 rounded-lg border border-slate-200 bg-white p-2"
                    />
                  )}
                  <div className="mt-3 w-full">
                    <div className="text-center text-[11px] font-medium text-slate-500">
                      Clé manuelle (si vous ne pouvez pas scanner)
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5">
                      <code className="truncate font-mono text-xs text-slate-800">
                        {enrollManualSecret}
                      </code>
                      <button
                        type="button"
                        onClick={copyManualSecret}
                        className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-50"
                      >
                        {copiedSecret ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        {copiedSecret ? 'Copié' : 'Copier'}
                      </button>
                    </div>
                  </div>
                </div>

                <div>
                  <label htmlFor="enroll-totp-confirm" className="block text-xs font-medium text-slate-700">
                    Code à 6 chiffres affiché dans votre application
                  </label>
                  <input
                    id="enroll-totp-confirm"
                    type="text"
                    required
                    autoFocus
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={enrollConfirmCode}
                    onChange={(e) => setEnrollConfirmCode(e.target.value)}
                    placeholder="123456"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-center font-mono text-lg tracking-widest text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
                >
                  <ShieldCheck className="h-4 w-4" />
                  {loading ? 'Activation 2FA...' : 'Confirmer et activer ma 2FA'}
                </button>
              </form>
            )}

            {/* STEP 5: One-time Recovery Codes */}
            {step === 'recovery_codes' && (
              <div className="mt-5 space-y-4">
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4">
                  <div className="grid grid-cols-2 gap-2 font-mono text-xs font-semibold text-slate-900">
                    {recoveryCodes.map((code) => (
                      <div
                        key={code}
                        className="rounded-md border border-amber-200 bg-white px-3 py-1.5 text-center"
                      >
                        {code}
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={copyRecoveryCodes}
                    className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-50"
                  >
                    {copiedRecovery ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedRecovery ? 'Codes copiés dans le presse-papiers' : 'Copier tous les codes de secours'}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={completeRecoveryStep}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-slate-800"
                >
                  <ShieldCheck className="h-4 w-4" />
                  J’ai enregistré mes codes — Ouvrir l’espace
                </button>
              </div>
            )}

            <p className="mt-6 border-t border-slate-100 pt-4 text-center text-[11px] leading-relaxed text-slate-500">
              Administrateur : import, édition &amp; gestion · Utilisateurs autorisés (2FA TOTP) : consultation &amp; commentaires
            </p>
          </>
        )}
      </div>
    </div>
  );
}
