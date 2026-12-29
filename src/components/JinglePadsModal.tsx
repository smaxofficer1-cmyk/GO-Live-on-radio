import React, { useRef, useState } from 'react';
import { Square, Trash2, Upload, Volume2, X } from 'lucide-react';
import type { JinglePadItem } from '../types/studio';
import { studioAudio } from '../utils/audioEngine';
import { saveTrackAudioBlob } from '../utils/audioStorage';

export const DEFAULT_JINGLE_PADS: JinglePadItem[] = [
  { id: 'jingle-1', label: 'Airhorn', gradient: 'from-amber-400/80 to-amber-700/70' },
  { id: 'jingle-2', label: 'Cheer', gradient: 'from-purple-400/80 to-purple-800/70' },
  { id: 'jingle-3', label: 'Drums', gradient: 'from-pink-400/80 to-rose-800/70' },
  { id: 'jingle-4', label: 'Station ID' },
  { id: 'jingle-5', label: 'Applause' },
  { id: 'jingle-6', label: 'Intro Sting' },
  { id: 'jingle-7', label: 'News Hit' },
  { id: 'jingle-8', label: 'DJ Drop' },
  { id: 'jingle-9', label: 'Afro Bell' },
  { id: 'jingle-10', label: 'Swoosh' },
  { id: 'jingle-11', label: 'Outro' },
  { id: 'jingle-12', label: 'Horn FX' },
];

interface JinglePadsModalProps {
  open: boolean;
  jingleVolume: number;
  jingles?: JinglePadItem[];
  onUpdateJingles: (updater: (prev: JinglePadItem[]) => JinglePadItem[]) => void;
  onClose: () => void;
}

export const JinglePadsModal: React.FC<JinglePadsModalProps> = ({
  open,
  jingleVolume,
  jingles,
  onUpdateJingles,
  onClose,
}) => {
  const [lastTriggeredId, setLastTriggeredId] = useState<string | null>(null);
  const [replaceTargetId, setReplaceTargetId] = useState<string | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);

  const addJingleInputRef = useRef<HTMLInputElement | null>(null);
  const replacePadInputRef = useRef<HTMLInputElement | null>(null);

  if (!open) return null;

  const pads = jingles && jingles.length > 0 ? jingles : DEFAULT_JINGLE_PADS;

  const triggerPad = async (pad: JinglePadItem, idx: number) => {
    setLastTriggeredId(pad.id);
    await studioAudio.playJinglePad(idx, jingleVolume, pad.audioUrl, () => {
      setLastTriggeredId((cur) => (cur === pad.id ? null : cur));
    });
    if (!pad.audioUrl) {
      window.setTimeout(() => {
        setLastTriggeredId((cur) => (cur === pad.id ? null : cur));
      }, 650);
    }
  };

  const handleUploadNewJingles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const added: JinglePadItem[] = Array.from(files).map((file, idx) => {
      const id = `jingle-custom-${Date.now()}-${idx}`;
      const objectUrl = URL.createObjectURL(file);
      saveTrackAudioBlob(id, file).catch(() => {});
      const cleanLabel = file.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ');
      return {
        id,
        label: cleanLabel.slice(0, 26) || `Custom Jingle ${idx + 1}`,
        audioUrl: objectUrl,
        isCustom: true,
        gradient: 'from-cyan-500/45 to-teal-900/60',
      };
    });

    onUpdateJingles((prev) => {
      const base = prev && prev.length > 0 ? prev : DEFAULT_JINGLE_PADS;
      return [...added, ...base];
    });
    setUploadNotice(`Added ${added.length} custom jingle${added.length > 1 ? 's' : ''} to your board.`);
    e.target.value = '';
  };

  const handleReplacePadAudio = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = replaceTargetId;
    if (!file || !targetId) return;

    const objectUrl = URL.createObjectURL(file);
    saveTrackAudioBlob(targetId, file).catch(() => {});
    const cleanLabel = file.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ');

    onUpdateJingles((prev) => {
      const base = prev && prev.length > 0 ? prev : DEFAULT_JINGLE_PADS;
      return base.map((p) =>
        p.id === targetId
          ? {
              ...p,
              label: p.isCustom ? cleanLabel.slice(0, 26) : `${p.label}`,
              audioUrl: objectUrl,
              isCustom: true,
            }
          : p
      );
    });
    setUploadNotice(`Loaded "${cleanLabel}" onto pad.`);
    setReplaceTargetId(null);
    e.target.value = '';
  };

  const handleRemovePad = (padId: string) => {
    onUpdateJingles((prev) =>
      (prev && prev.length > 0 ? prev : DEFAULT_JINGLE_PADS).filter((p) => p.id !== padId)
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="jingle-pads-title"
    >
      <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-[#12161a] border border-white/10 p-5 sm:p-6 space-y-4 shadow-2xl">
        <div className="w-10 h-1 bg-slate-600 rounded-full mx-auto sm:hidden" aria-hidden="true" />

        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 id="jingle-pads-title" className="text-lg font-bold tracking-wide text-cyan-400">
              JINGLE PADS
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Tap any pad to play FX or upload your own MP3/WAV/M4A jingles ({jingleVolume}% output)
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              studioAudio.stopJingle();
              onClose();
            }}
            aria-label="Close Jingle Pads"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-[#1b2128] text-slate-300 hover:text-white shrink-0"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Upload Own Jingles Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[#0d1217] border border-white/[0.08] p-3">
          <input
            ref={addJingleInputRef}
            type="file"
            accept="audio/*"
            multiple
            onChange={handleUploadNewJingles}
            className="hidden"
            aria-label="Upload custom jingle audio files"
          />
          <input
            ref={replacePadInputRef}
            type="file"
            accept="audio/*"
            onChange={handleReplacePadAudio}
            className="hidden"
            aria-label="Assign custom audio file to pad"
          />

          <button
            type="button"
            onClick={() => addJingleInputRef.current?.click()}
            className="min-h-[40px] px-3.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold inline-flex items-center gap-2 transition-colors"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Upload Own Jingles</span>
          </button>

          <button
            type="button"
            onClick={() => {
              studioAudio.stopJingle();
              setLastTriggeredId(null);
            }}
            className="min-h-[40px] px-3 rounded-xl bg-[#1b2128] hover:bg-[#232b34] border border-white/10 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5"
          >
            <Square className="h-3 w-3 fill-current" aria-hidden="true" />
            <span>Stop Jingle</span>
          </button>
        </div>

        {uploadNotice && (
          <div role="status" className="rounded-xl bg-emerald-500/15 border border-emerald-400/35 px-3 py-2 text-xs text-emerald-200">
            {uploadNotice}
          </div>
        )}

        <div className="grid grid-cols-3 gap-2.5">
          {pads.map((pad, idx) => {
            const active = lastTriggeredId === pad.id;
            return (
              <div
                key={pad.id}
                className={`relative rounded-xl border transition-transform ${
                  pad.gradient
                    ? `bg-gradient-to-b ${pad.gradient} border-white/25 text-white`
                    : 'bg-[#1a1f25] border-white/10 text-slate-200 hover:border-cyan-400/40'
                } ${active ? 'ring-2 ring-cyan-300 scale-[0.97]' : ''}`}
              >
                <button
                  type="button"
                  onClick={() => triggerPad(pad, idx)}
                  aria-label={`Trigger jingle pad ${pad.label}`}
                  className="w-full min-h-[86px] p-2.5 pt-5 flex flex-col items-center justify-center gap-1 text-center"
                >
                  <span className="font-mono text-[10px] font-bold opacity-75">
                    {pad.audioUrl ? 'AUDIO' : idx + 1}
                  </span>
                  <span className="text-xs font-semibold leading-tight line-clamp-2 break-words">
                    {pad.label}
                  </span>
                  {active && <Volume2 className="h-3.5 w-3.5 text-cyan-200" aria-hidden="true" />}
                </button>

                {/* Assign Audio to Pad button */}
                <button
                  type="button"
                  title={`Upload custom audio to ${pad.label}`}
                  aria-label={`Assign audio file to ${pad.label}`}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    setReplaceTargetId(pad.id);
                    replacePadInputRef.current?.click();
                  }}
                  className="absolute top-1.5 left-1.5 h-6 w-6 rounded-md bg-black/35 hover:bg-black/60 text-slate-200 flex items-center justify-center"
                >
                  <Upload className="h-3 w-3" aria-hidden="true" />
                </button>

                {/* Delete custom pad button */}
                {pad.isCustom && pad.id.startsWith('jingle-custom-') && (
                  <button
                    type="button"
                    title={`Delete ${pad.label}`}
                    aria-label={`Remove jingle ${pad.label}`}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      handleRemovePad(pad.id);
                    }}
                    className="absolute top-1.5 right-1.5 h-6 w-6 rounded-md bg-black/35 hover:bg-red-500/80 text-slate-200 flex items-center justify-center"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
