import React, { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Laptop,
  Monitor,
  Smartphone,
  WifiOff,
  X,
} from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'header' | 'card';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'header',
}) => {
  const { isInstallable, isInstalled, isIOS, platform, install } =
    usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const handleInstallAction = async () => {
    if (isInstallable) {
      const ok = await install();
      if (ok) return;
    }
    setShowGuide(true);
  };

  const handleCopyAppUrl = () => {
    if (typeof window === 'undefined') return;
    navigator.clipboard?.writeText(window.location.origin).catch(() => {});
    setCopiedUrl(true);
    window.setTimeout(() => setCopiedUrl(false), 1800);
  };

  const guideModal = showGuide && (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="pwa-install-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
    >
      <div className="w-full max-w-lg rounded-2xl bg-[#12161a] border border-white/15 p-5 sm:p-6 shadow-2xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3
              id="pwa-install-title"
              className="text-lg font-bold text-white"
            >
              Install GO Live on radio App
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Run as a standalone app on Windows, Desktop, Android, and iOS — works offline with continuous Audio Engine.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowGuide(false)}
            aria-label="Close install instructions"
            className="h-9 w-9 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 flex items-center justify-center shrink-0"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-3 text-xs">
          <div
            className={`rounded-xl border p-3.5 ${
              platform === 'windows' || platform === 'desktop' || platform === 'mac'
                ? 'border-cyan-400/40 bg-cyan-500/10'
                : 'border-white/10 bg-[#0b0e12]'
            }`}
          >
            <div className="flex items-center gap-2 font-bold text-white mb-1">
              <Monitor className="h-4 w-4 text-cyan-400" aria-hidden="true" />
              <span>Windows PC &amp; Desktop Browsers (Chrome / Edge)</span>
            </div>
            <p className="text-slate-300 leading-relaxed">
              Click the <strong>Install icon</strong> in the browser address bar (or browser menu{' '}
              <span className="text-cyan-300">Apps &rarr; Install GO Live on radio</span>) to launch it in its own Windows/Desktop app window with Start Menu &amp; taskbar pinning.
            </p>
          </div>

          <div
            className={`rounded-xl border p-3.5 ${
              platform === 'android'
                ? 'border-cyan-400/40 bg-cyan-500/10'
                : 'border-white/10 bg-[#0b0e12]'
            }`}
          >
            <div className="flex items-center gap-2 font-bold text-white mb-1">
              <Smartphone className="h-4 w-4 text-cyan-400" aria-hidden="true" />
              <span>Android Phone &amp; Tablet (Chrome / Edge)</span>
            </div>
            <p className="text-slate-300 leading-relaxed">
              Open Chrome menu (<span className="text-cyan-300">&#8942;</span>) &rarr; tap{' '}
              <strong>Install app</strong> or <strong>Add to Home screen</strong> to install it natively alongside your Android apps.
            </p>
          </div>

          <div
            className={`rounded-xl border p-3.5 ${
              isIOS
                ? 'border-cyan-400/40 bg-cyan-500/10'
                : 'border-white/10 bg-[#0b0e12]'
            }`}
          >
            <div className="flex items-center gap-2 font-bold text-white mb-1">
              <Laptop className="h-4 w-4 text-cyan-400" aria-hidden="true" />
              <span>iPhone &amp; iPad (Safari)</span>
            </div>
            <p className="text-slate-300 leading-relaxed">
              Tap the <strong>Share</strong> button in Safari toolbar, scroll down, and tap{' '}
              <strong>Add to Home Screen</strong>.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
          <button
            type="button"
            onClick={handleCopyAppUrl}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200"
          >
            {copiedUrl ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
            )}
            <span>{copiedUrl ? 'App URL Copied' : 'Copy Studio URL for Mobile/PC'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowGuide(false)}
            className="px-4 py-2 rounded-xl bg-cyan-400 text-slate-950 text-xs font-bold hover:bg-cyan-300"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );

  if (variant === 'card') {
    return (
      <>
        <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-white">
                Desktop, Windows &amp; Android App
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                {isInstalled
                  ? 'Running in installed Standalone Studio mode with offline cache enabled.'
                  : 'Install GO Live on radio directly onto Windows, macOS, Android, or any desktop browser.'}
              </p>
            </div>
            <span
              className={`px-2.5 py-1 rounded-full text-[11px] font-bold uppercase shrink-0 ${
                isInstalled
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                  : 'bg-cyan-500/15 text-cyan-300 border border-cyan-400/30'
              }`}
            >
              {isInstalled ? 'Installed' : 'PWA Ready'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {!isInstalled && (
              <button
                type="button"
                onClick={handleInstallAction}
                className="min-h-[44px] inline-flex items-center gap-2 px-4 rounded-xl bg-cyan-400 text-slate-950 text-xs font-bold hover:bg-cyan-300 transition-colors"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>
                  {isInstallable
                    ? 'Install Studio App'
                    : isIOS
                      ? 'Install on iPhone / iPad'
                      : 'Install on Windows / Android / PC'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={handleCopyAppUrl}
              className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 rounded-xl bg-[#0b0e12] border border-white/10 text-xs font-semibold text-slate-200 hover:border-cyan-400/40"
            >
              {copiedUrl ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
              )}
              <span>{copiedUrl ? 'Copied Link' : 'Copy Browser Link'}</span>
            </button>
          </div>
        </section>
        {guideModal}
      </>
    );
  }

  // Header button: suppress cleanly when already running in standalone app mode
  if (isInstalled) {
    return null;
  }

  return (
    <>
      <button
        type="button"
        onClick={handleInstallAction}
        aria-label="Install GO Live on radio app for Windows, Android, or Desktop"
        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full border border-white/15 bg-[#12161a]/95 hover:border-cyan-400/50 text-xs font-bold text-slate-100 whitespace-nowrap transition-colors"
      >
        <Download className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
        <span className="hidden sm:inline">
          {isInstallable ? 'Install App' : isIOS ? 'Add App' : 'Get App'}
        </span>
      </button>
      {guideModal}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-20 left-4 z-50 flex items-center gap-2 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-bold text-slate-950 shadow-lg"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>Offline Mode — Local tracks &amp; studio cache active</span>
    </div>
  );
};
