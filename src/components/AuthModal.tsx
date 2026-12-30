import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  Lock,
  Mail,
  Phone,
  Radio,
  Smartphone,
  User,
  WifiOff,
  X,
} from 'lucide-react';
import type { UserAccount } from '../types/studio';
import {
  activateOfflineStudioAccount,
  getSavedCreatorProfiles,
  loadSavedCreatorProfilesAsync,
  loginWithGoogleAccount,
  loginWithPhoneOrEmail,
  removeSavedCreatorProfile,
  signUpWithPhoneAndEmail,
  type SavedCreatorProfile,
} from '../utils/authClient';
import {
  getEffectiveBackendDisplayOrigin,
  isNativeCapacitorRuntime,
  setCustomBackendOrigin,
  testBackendHealth,
} from '../utils/apiOrigin';
import { useOnlineStatus } from '../hooks/usePWAInstall';

interface AuthModalProps {
  initialMode?: 'login' | 'signup';
  blockingGate?: boolean;
  guestCreatedStationIds?: string[];
  onClose: () => void;
  onAuthenticated: (result: {
    user: UserAccount;
    stationsCreatedCount: number;
    cloudSynced?: boolean;
  }) => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  initialMode,
  blockingGate = false,
  guestCreatedStationIds = [],
  onClose,
  onAuthenticated,
}) => {
  const [savedAccounts, setSavedAccounts] = useState<SavedCreatorProfile[]>(() =>
    getSavedCreatorProfiles()
  );
  const resolvedInitialMode: 'login' | 'signup' =
    initialMode || (savedAccounts.length > 0 ? 'login' : 'signup');

  const [mode, setMode] = useState<'login' | 'signup'>(resolvedInitialMode);
  const userSelectedModeRef = useRef(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [loginIdentifier, setLoginIdentifier] = useState(
    () => (resolvedInitialMode === 'login' && savedAccounts[0]?.email) || ''
  );
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const isOnline = useOnlineStatus();
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showServerPanel, setShowServerPanel] = useState(() => isNativeCapacitorRuntime());
  const [serverDraft, setServerDraft] = useState(() => getEffectiveBackendDisplayOrigin());
  const [serverTestMsg, setServerTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [testingServer, setTestingServer] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void loadSavedCreatorProfilesAsync().then((profiles) => {
      if (cancelled || profiles.length === 0) return;
      setSavedAccounts(profiles);
      setLoginIdentifier((prev) => prev || profiles[0]?.email || '');
      if (!initialMode && !userSelectedModeRef.current) {
        setMode('login');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [initialMode]);

  const handleSelectSavedAccount = (profile: SavedCreatorProfile, prefer: 'email' | 'phone' = 'email') => {
    setMode('login');
    setLoginIdentifier(prefer === 'phone' ? profile.phone : profile.email);
    setError(null);
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setGoogleSubmitting(true);
    try {
      const res = await loginWithGoogleAccount({
        claimStationIds: guestCreatedStationIds,
      });
      onAuthenticated(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google / Gmail Sign-In failed.');
    } finally {
      setGoogleSubmitting(false);
    }
  };

  const handleSaveAndTestServer = async () => {
    setTestingServer(true);
    setServerTestMsg(null);
    try {
      const saved = setCustomBackendOrigin(serverDraft);
      const target = saved || getEffectiveBackendDisplayOrigin();
      setServerDraft(target);
      const health = await testBackendHealth(target);
      setServerTestMsg({ ok: health.ok, text: health.message });
      if (health.ok) {
        setError(null);
      }
    } finally {
      setTestingServer(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === 'signup') {
        const res = await signUpWithPhoneAndEmail({
          name: name.trim(),
          email: email.trim(),
          phone: phone.trim(),
          password,
          claimStationIds: guestCreatedStationIds,
        });
        onAuthenticated(res);
      } else {
        const res = await loginWithPhoneOrEmail({
          identifier: loginIdentifier.trim(),
          password,
          claimStationIds: guestCreatedStationIds,
        });
        onAuthenticated(res);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication failed.';
      setError(msg);
      if (/could not reach|published server url|standalone android apk/i.test(msg)) {
        setShowServerPanel(true);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid={blockingGate ? 'auth-gate-dialog' : 'auth-modal-dialog'}
      className={`fixed inset-0 z-50 flex items-center justify-center p-4 ${
        blockingGate ? 'bg-[#06090c]' : 'bg-black/75 backdrop-blur-sm'
      }`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="w-full max-w-md rounded-3xl bg-[#12161d] border border-white/15 p-6 space-y-4 shadow-2xl max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-orange-500 to-amber-500 flex items-center justify-center shrink-0">
              <Radio className="h-4 w-4 text-white" aria-hidden="true" />
            </div>
            <div>
              {blockingGate && (
                <div className="text-[10px] font-bold uppercase tracking-wider text-orange-400">
                  GO Live on radio · Creator Access
                </div>
              )}
              <h2 id="auth-modal-title" className="text-lg font-bold text-white">
                {mode === 'signup'
                  ? blockingGate
                    ? 'Sign Up to Open Studio'
                    : 'Create Creator Account'
                  : 'Log In to Studio'}
              </h2>
              <p className="text-xs text-slate-400">
                Sign in with Google / Gmail, Phone Number, or Email
              </p>
            </div>
          </div>
          {!blockingGate && (
            <button
              type="button"
              aria-label="Close account modal"
              onClick={onClose}
              className="text-slate-400 hover:text-white p-1"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        {/* Google / Gmail One-Tap Sign-In */}
        <button
          type="button"
          data-testid="auth-google-btn"
          disabled={googleSubmitting || submitting}
          onClick={() => void handleGoogleSignIn()}
          className="w-full min-h-[44px] px-4 rounded-xl bg-white hover:bg-slate-100 disabled:opacity-60 text-slate-900 text-xs font-bold inline-flex items-center justify-center gap-2.5 transition-colors shadow-sm"
        >
          <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="#4285F4"
              d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
            />
            <path
              fill="#34A853"
              d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
            />
            <path
              fill="#FBBC05"
              d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
            />
            <path
              fill="#EA4335"
              d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
            />
          </svg>
          <span>
            {googleSubmitting ? 'Connecting Google Account...' : 'Continue with Google / Gmail'}
          </span>
        </button>

        <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-slate-500">
          <span className="h-px flex-1 bg-white/10" />
          <span>or use phone &amp; email</span>
          <span className="h-px flex-1 bg-white/10" />
        </div>

        {/* Mode Switch */}
        <div className="grid grid-cols-2 p-1 rounded-xl bg-[#0a0e13] border border-white/10">
          <button
            type="button"
            data-testid="auth-tab-signup"
            onClick={() => {
              userSelectedModeRef.current = true;
              setMode('signup');
              setError(null);
            }}
            className={`min-h-[38px] rounded-lg text-xs font-bold transition-colors ${
              mode === 'signup'
                ? 'bg-[#FF6B1A] text-white'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Sign Up
          </button>
          <button
            type="button"
            data-testid="auth-tab-login"
            onClick={() => {
              userSelectedModeRef.current = true;
              setMode('login');
              setError(null);
              if (!loginIdentifier && savedAccounts[0]?.email) {
                setLoginIdentifier(savedAccounts[0].email);
              }
            }}
            className={`min-h-[38px] rounded-lg text-xs font-bold transition-colors ${
              mode === 'login'
                ? 'bg-cyan-400 text-slate-950'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Log In
          </button>
        </div>

        {/* Remembered Creator Profiles on this Device */}
        {mode === 'login' && savedAccounts.length > 0 && (
          <div data-testid="saved-accounts-section" className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Saved Accounts on This Device
            </div>
            <div className="space-y-1.5">
              {savedAccounts.map((acc) => {
                const isSelected =
                  loginIdentifier.trim().toLowerCase() === acc.email.toLowerCase() ||
                  (acc.phone && loginIdentifier.trim() === acc.phone);
                return (
                  <div
                    key={acc.id}
                    className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                      isSelected
                        ? 'bg-cyan-400/10 border-cyan-400/40'
                        : 'bg-[#0b0f14] border-white/10 hover:border-white/25'
                    }`}
                  >
                    <button
                      type="button"
                      data-testid={`saved-account-chip-${acc.id}`}
                      onClick={() => handleSelectSavedAccount(acc, 'email')}
                      className="flex-1 min-w-0 text-left"
                    >
                      <div className="text-xs font-bold text-white truncate">{acc.name}</div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {acc.email}
                        {acc.phone ? ` · ${acc.phone}` : ''}
                      </div>
                    </button>
                    <div className="flex items-center gap-1 shrink-0">
                      {acc.phone && (
                        <button
                          type="button"
                          onClick={() => handleSelectSavedAccount(acc, 'phone')}
                          className="px-2 py-1 rounded-md bg-[#18202a] text-[10px] font-semibold text-cyan-300 hover:text-white"
                        >
                          Phone
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`Forget saved account ${acc.name}`}
                        onClick={() => {
                          const remaining = removeSavedCreatorProfile(acc.id);
                          setSavedAccounts(remaining);
                          if (isSelected) {
                            setLoginIdentifier(remaining[0]?.email || '');
                          }
                        }}
                        className="p-1 text-slate-500 hover:text-red-300"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {mode === 'signup' ? (
            <>
              <div>
                <label htmlFor="auth-name" className="block text-xs font-semibold text-slate-300 mb-1">
                  Display Name
                </label>
                <div className="flex items-center gap-2.5 rounded-xl bg-[#0b0f14] border border-white/10 px-3.5 py-2.5">
                  <User className="h-4 w-4 text-slate-400 shrink-0" aria-hidden="true" />
                  <input
                    id="auth-name"
                    type="text"
                    autoComplete="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Your name"
                    className="w-full bg-transparent text-sm text-white focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="auth-email" className="block text-xs font-semibold text-slate-300 mb-1">
                  Email / Gmail Address *
                </label>
                <div className="flex items-center gap-2.5 rounded-xl bg-[#0b0f14] border border-white/10 px-3.5 py-2.5">
                  <Mail className="h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
                  <input
                    id="auth-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@gmail.com"
                    className="w-full bg-transparent text-sm text-white focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="auth-phone" className="block text-xs font-semibold text-slate-300 mb-1">
                  Phone Number *
                </label>
                <div className="flex items-center gap-2.5 rounded-xl bg-[#0b0f14] border border-white/10 px-3.5 py-2.5">
                  <Phone className="h-4 w-4 text-orange-400 shrink-0" aria-hidden="true" />
                  <input
                    id="auth-phone"
                    type="tel"
                    autoComplete="tel"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+1 555 010 1234"
                    className="w-full bg-transparent text-sm text-white focus:outline-none"
                  />
                </div>
              </div>
            </>
          ) : (
            <div>
              <label htmlFor="auth-identifier" className="block text-xs font-semibold text-slate-300 mb-1">
                Phone Number or Email Address *
              </label>
              <div className="flex items-center gap-2.5 rounded-xl bg-[#0b0f14] border border-white/10 px-3.5 py-2.5">
                <Phone className="h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
                <input
                  id="auth-identifier"
                  type="text"
                  autoComplete="username"
                  required
                  value={loginIdentifier}
                  onChange={(e) => setLoginIdentifier(e.target.value)}
                  placeholder="+1 555 010 1234 or you@gmail.com"
                  className="w-full bg-transparent text-sm text-white focus:outline-none"
                />
              </div>
            </div>
          )}

          <div>
            <label htmlFor="auth-password" className="block text-xs font-semibold text-slate-300 mb-1">
              Password *
            </label>
            <div className="flex items-center gap-2.5 rounded-xl bg-[#0b0f14] border border-white/10 px-3.5 py-2.5">
              <Lock className="h-4 w-4 text-slate-400 shrink-0" aria-hidden="true" />
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 6 characters"
                className="w-full bg-transparent text-sm text-white focus:outline-none"
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((v) => !v)}
                className="text-slate-400 hover:text-white shrink-0"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              data-testid="auth-error-banner"
              className="rounded-xl bg-red-500/15 border border-red-400/40 px-3.5 py-2.5 text-xs text-red-200 space-y-1.5"
            >
              <p>{error}</p>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            {!blockingGate && (
              <button
                type="button"
                onClick={onClose}
                className="min-h-[42px] px-4 rounded-xl bg-[#18202a] text-slate-300 text-xs font-bold"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              data-testid="auth-submit-btn"
              disabled={submitting || googleSubmitting}
              className={`${blockingGate ? 'w-full' : ''} min-h-[42px] px-5 rounded-xl text-xs font-bold disabled:opacity-60 ${
                mode === 'signup'
                  ? 'bg-[#FF6B1A] hover:bg-[#ff7d38] text-white'
                  : 'bg-cyan-400 hover:bg-cyan-300 text-slate-950'
              }`}
            >
              {submitting
                ? 'Please wait...'
                : mode === 'signup'
                  ? blockingGate
                    ? 'Sign Up & Open Studio'
                    : 'Create Account'
                  : blockingGate
                    ? 'Log In & Open Studio'
                    : 'Log In'}
            </button>
          </div>
        </form>

        {/* APK / Custom Published Backend Server URL */}
        <div className="pt-1">
          <button
            type="button"
            data-testid="auth-server-toggle"
            onClick={() => setShowServerPanel((v) => !v)}
            className="text-[11px] font-semibold text-cyan-300 hover:text-cyan-200 inline-flex items-center gap-1.5"
          >
            <Globe className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {showServerPanel ? 'Hide Studio Server URL' : 'APK / Custom Studio Server URL'}
            </span>
          </button>

          {showServerPanel && (
            <div className="mt-2 rounded-xl bg-[#0b0f14] border border-white/10 p-3 space-y-2">
              <label htmlFor="auth-backend-url" className="block text-[11px] font-semibold text-slate-300">
                Studio Backend Server URL (for installed Android APK)
              </label>
              <div className="flex gap-1.5">
                <input
                  id="auth-backend-url"
                  data-testid="auth-backend-url-input"
                  type="url"
                  value={serverDraft}
                  onChange={(e) => setServerDraft(e.target.value)}
                  placeholder="https://go-live-on-radio.onrender.com"
                  className="flex-1 min-w-0 rounded-lg bg-[#12161d] border border-white/10 px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-cyan-400/50"
                />
                <button
                  type="button"
                  data-testid="auth-backend-test-btn"
                  disabled={testingServer}
                  onClick={() => void handleSaveAndTestServer()}
                  className="px-3 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:opacity-60 text-slate-950 text-[11px] font-bold whitespace-nowrap"
                >
                  {testingServer ? 'Testing...' : 'Save & Test'}
                </button>
              </div>
              {serverTestMsg && (
                <p
                  data-testid="auth-backend-test-status"
                  className={`text-[11px] flex items-start gap-1.5 ${
                    serverTestMsg.ok ? 'text-emerald-300' : 'text-amber-300'
                  }`}
                >
                  {serverTestMsg.ok && (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                  )}
                  <span>{serverTestMsg.text}</span>
                </p>
              )}
            </div>
          )}
        </div>

        <div className="pt-3 border-t border-white/10 space-y-2">
          <button
            type="button"
            data-testid="auth-offline-studio-btn"
            onClick={() => {
              const res = activateOfflineStudioAccount();
              onAuthenticated(res);
            }}
            className="w-full min-h-[44px] px-4 rounded-xl bg-[#0b0f14] hover:border-cyan-400/50 border border-white/15 text-xs font-bold text-slate-100 inline-flex items-center justify-center gap-2 transition-colors"
          >
            {isOnline ? (
              <Smartphone className="h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
            ) : (
              <WifiOff className="h-4 w-4 text-amber-400 shrink-0" aria-hidden="true" />
            )}
            <span>
              {isOnline
                ? 'Continue in Offline Android Studio'
                : 'Offline Mode Detected — Open Local Android Studio'}
            </span>
          </button>
          <p className="text-[11px] text-slate-400 text-center">
            Runs 50% offline on this device (Dual-Deck, EQ Mixer, Recorded Clips &amp; Saved Stations). Sign in anytime for online live radio streaming.
          </p>
        </div>
      </div>
    </div>
  );
};
