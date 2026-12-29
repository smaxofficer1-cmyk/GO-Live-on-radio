import React from 'react';
import { Lock, Power, Unlock } from 'lucide-react';

interface RotaryKnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  accentColor?: string;
  enabled?: boolean;
  onToggleEnabled?: () => void;
  locked?: boolean;
  onToggleLock?: () => void;
  onChange: (next: number) => void;
  compact?: boolean;
}

export const RotaryKnob: React.FC<RotaryKnobProps> = ({
  label,
  value,
  min,
  max,
  step = 1,
  unit = '%',
  enabled = true,
  onToggleEnabled,
  locked = false,
  onToggleLock,
  onChange,
  compact = false,
}) => {
  const ratio = Math.max(0, Math.min(1, (value - min) / (max - min || 1)));
  // Sweep from -135deg to +135deg
  const angleDeg = -135 + ratio * 270;
  const radius = 34;
  const circumference = 2 * Math.PI * radius;
  const arcFraction = 0.75; // 270 deg
  const dashLength = circumference * arcFraction;
  const activeLength = dashLength * ratio;

  const formatted =
    step < 1 ? `${value.toFixed(1)}${unit}` : `${Math.round(value)}${unit}`;

  return (
    <div className="flex flex-col items-center gap-2.5">
      <span
        className={`text-sm font-semibold ${
          enabled ? 'text-cyan-400' : 'text-slate-300'
        }`}
      >
        {label}
      </span>

      <div className="relative h-20 w-20 flex items-center justify-center">
        <svg className="h-20 w-20 -rotate-[225deg]" viewBox="0 0 84 84" aria-hidden="true">
          <circle
            cx="42"
            cy="42"
            r={radius}
            fill="none"
            stroke="#1e262e"
            strokeWidth="5"
            strokeDasharray={`${dashLength} ${circumference}`}
            strokeLinecap="round"
          />
          <circle
            cx="42"
            cy="42"
            r={radius}
            fill="none"
            stroke={enabled ? '#00E5FF' : '#3a4654'}
            strokeWidth="5"
            strokeDasharray={`${activeLength} ${circumference}`}
            strokeLinecap="round"
          />
        </svg>

        {/* Tactile hardware dial cap */}
        <div
          className="absolute h-14 w-14 rounded-full bg-gradient-to-b from-[#232930] to-[#12161a] border border-white/10 shadow-inner flex items-center justify-center pointer-events-none"
          style={{ transform: `rotate(${angleDeg}deg)` }}
        >
          <span
            className={`absolute top-1.5 h-2.5 w-1 rounded-full ${
              enabled ? 'bg-cyan-400' : 'bg-slate-400'
            }`}
          />
        </div>

        {/* Accessible range input layered transparently over knob */}
        <input
          type="range"
          aria-label={label}
          min={min}
          max={max}
          step={step}
          disabled={locked}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="absolute inset-0 h-full w-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
        />
      </div>

      <span className="font-mono tabular-nums text-sm font-semibold text-white">
        {formatted}
      </span>

      {!compact && (onToggleLock || onToggleEnabled) && (
        <div className="flex items-center gap-2 pt-1">
          {onToggleLock && (
            <button
              type="button"
              onClick={onToggleLock}
              aria-label={locked ? `Unlock ${label}` : `Lock ${label}`}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs border transition-colors whitespace-nowrap ${
                locked
                  ? 'border-amber-400/40 bg-amber-500/15 text-amber-300'
                  : 'border-white/10 bg-[#171c22] text-slate-400 hover:text-white'
              }`}
            >
              {locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
              <span>{locked ? 'Locked' : 'Lock'}</span>
            </button>
          )}
          {onToggleEnabled && (
            <button
              type="button"
              onClick={onToggleEnabled}
              aria-label={`Toggle ${label}`}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium border transition-colors whitespace-nowrap ${
                enabled
                  ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-300'
                  : 'border-white/10 bg-[#171c22] text-slate-400 hover:text-white'
              }`}
            >
              <Power className="h-3 w-3" />
              <span>{enabled ? 'ON' : 'OFF'}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
