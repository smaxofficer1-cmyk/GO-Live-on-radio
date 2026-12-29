import React from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Mic,
  Radio,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';

interface MicAccessGateModalProps {
  requesting: boolean;
  errorMessage?: string | null;
  steps?: string[];
  inIframe?: boolean;
  isStandalonePwa?: boolean;
  onAllowMicrophone: () => void;
  onSkipToStudio: () => void;
}

export const MicAccessGateModal: React.FC<MicAccessGateModalProps> = ({
  requesting,
  errorMessage,
  steps,
  inIframe,
  isStandalonePwa,
  onAllowMicrophone,
  onSkipToStudio,
}) => {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="mic-gate-title"
      className="fixed inset-0 z-50 bg-[#06090c]/92 backdrop-blur-md flex items-center justify-center p-4"
    >
      <div className="w-full max-w-md rounded-3xl bg-[#12161a] border border-cyan-400/35 p-6 shadow-2xl space-y-5">
        <div className="flex items-center gap-3.5">
          <div className="h-12 w-12 rounded-2xl bg-gradient-to-br from-cyan-400 to-teal-500 flex items-center justify-center text-slate-950 shrink-0">
            <Mic className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-bold tracking-wider uppercase text-cyan-300">
              <Radio className="h-3.5 w-3.5" aria-hidden="true" />
              <span>GO Live on radio · Studio Pre-Flight</span>
            </div>
            <h2 id="mic-gate-title" className="text-xl font-bold text-white mt-0.5">
              Allow Microphone Access
            </h2>
          </div>
        </div>

        <p className="text-sm text-slate-300 leading-relaxed">
          GO Live on radio requests access to your microphone and F998 USB/OTG sound card before entering the studio so voice-over auto-ducking, denoise, and live broadcast work right away.
        </p>

        {errorMessage && (
          <div
            role="status"
            className="rounded-2xl bg-amber-500/10 border border-amber-400/35 p-3.5 text-xs text-amber-200 space-y-2"
          >
            <div className="flex items-start gap-2 font-semibold">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
            {steps && steps.length > 0 && (
              <ol className="list-decimal list-inside space-y-1 text-[11px] text-amber-100/90">
                {steps.map((s, idx) => (
                  <li key={idx}>{s}</li>
                ))}
              </ol>
            )}
            {(inIframe || isStandalonePwa) && typeof window !== 'undefined' && (
              <a
                href={window.location.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-400 text-slate-950 font-bold hover:bg-amber-300"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Open App in Browser Tab</span>
              </a>
            )}
          </div>
        )}

        <div className="space-y-2.5 pt-1">
          <button
            type="button"
            disabled={requesting}
            onClick={onAllowMicrophone}
            className="w-full min-h-[50px] px-4 rounded-2xl bg-cyan-400 hover:bg-cyan-300 disabled:opacity-70 text-slate-950 font-bold text-sm flex items-center justify-center gap-2 transition-colors"
          >
            {requesting ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Requesting Microphone Permission...</span>
              </>
            ) : (
              <>
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                <span>
                  {errorMessage ? 'Retry Microphone Access & Open Studio' : 'Allow Microphone & Open Studio'}
                </span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onSkipToStudio}
            className="w-full min-h-[42px] px-4 rounded-xl bg-[#181e24] hover:bg-[#1f272f] border border-white/10 text-xs font-semibold text-slate-300 hover:text-white transition-colors"
          >
            Continue to Studio Without Mic (Music Mode)
          </button>
        </div>
      </div>
    </div>
  );
};
