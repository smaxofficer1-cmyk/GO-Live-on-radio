import React, { useState } from 'react';
import { Check, Copy, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import type { AdCampaign, StationProfile } from '../types/studio';
import { buildApiUrl, parseJsonResponseSafe } from '../utils/apiOrigin';
import {
  calculateCampaignRevenue,
  calculateTotalAdMetrics,
  validateAdsTxtContent,
} from '../utils/studioLogic';

interface MonetizationViewProps {
  station: StationProfile;
  onUpdateStation: (updater: (prev: StationProfile) => StationProfile) => void;
}

export const MonetizationView: React.FC<MonetizationViewProps> = ({
  station,
  onUpdateStation,
}) => {
  const [verifyMessage, setVerifyMessage] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [copiedAdsTxt, setCopiedAdsTxt] = useState(false);

  // Self-serve ad campaign form
  const [campName, setCampName] = useState('');
  const [advertiser, setAdvertiser] = useState('');
  const [regions, setRegions] = useState('');
  const [placement, setPlacement] = useState<AdCampaign['placement']>('Mid-Roll');
  const [cpmUsd, setCpmUsd] = useState('15');
  const [budgetUsd, setBudgetUsd] = useState('1000');
  const [spotDurationSec, setSpotDurationSec] = useState<15 | 30 | 60>(30);

  const metrics = calculateTotalAdMetrics(station.campaigns);
  const adsTxtCheck = validateAdsTxtContent(station.adConfig.adsTxtEntries);

  const handleVerifyAdsTxt = async () => {
    setVerifying(true);
    setVerifyMessage(null);
    try {
      const resp = await fetch(buildApiUrl('/api/ads-txt/verify'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: station.adConfig.adsTxtDomain,
          entries: station.adConfig.adsTxtEntries,
        }),
      });
      const data = await parseJsonResponseSafe<{
        verified?: boolean;
        message?: string;
        error?: string;
      }>(resp);
      setVerifyMessage(data.message || data.error || 'Verification complete.');
      onUpdateStation((prev) => ({
        ...prev,
        adConfig: {
          ...prev.adConfig,
          adsTxtVerified: Boolean(data.verified),
          adsTxtLastChecked: new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          }),
        },
      }));
    } catch {
      setVerifyMessage('Unable to reach verification endpoint.');
    } finally {
      setVerifying(false);
    }
  };

  const handleCreateCampaign = (e: React.FormEvent) => {
    e.preventDefault();
    if (!campName.trim() || !advertiser.trim()) return;
    const newCamp: AdCampaign = {
      id: `camp-${Date.now()}`,
      name: campName.trim(),
      advertiser: advertiser.trim(),
      targetRegions: regions
        .split(',')
        .map((r) => r.trim().toUpperCase())
        .filter(Boolean),
      placement,
      cpmUsd: Math.max(1, Number(cpmUsd) || 12),
      budgetUsd: Math.max(50, Number(budgetUsd) || 500),
      impressions: 0,
      spotDurationSec,
      status: 'Active',
    };
    onUpdateStation((prev) => ({
      ...prev,
      campaigns: [newCamp, ...prev.campaigns],
    }));
    setCampName('');
    setAdvertiser('');
  };

  return (
    <div className="space-y-6">
      {/* Revenue Summary Row */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          {
            label: 'Estimated Ad Revenue',
            value: `$${metrics.totalRevenueUsd.toLocaleString(undefined, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}`,
            detail: `${metrics.activeCount} active campaign(s)`,
          },
          {
            label: 'Served Audio Impressions',
            value: metrics.totalImpressions.toLocaleString(),
            detail: 'Pre-roll & mid-roll combined',
          },
          {
            label: 'Blended Station eCPM',
            value: `$${metrics.blendedCpm.toFixed(2)}`,
            detail: 'Per 1,000 ad plays',
          },
          {
            label: 'ads.txt Verification',
            value: station.adConfig.adsTxtVerified ? 'Verified' : 'Needs Review',
            detail: `${adsTxtCheck.validLines} authorized seller line(s)`,
          },
        ].map((stat) => (
          <div
            key={stat.label}
            className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-1.5"
          >
            <div className="text-xs text-slate-400">{stat.label}</div>
            <div className="text-2xl font-semibold font-mono tabular-nums text-white">
              {stat.value}
            </div>
            <div className="text-xs text-slate-400">{stat.detail}</div>
          </div>
        ))}
      </section>

      {/* Audio Ad Insertion & ads.txt Verification */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Audio Ad Insertion Rules */}
        <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-6 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-white">Dynamic Audio Ad Insertion</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Inject targeted audio spots on listener connect and mid-show cue triggers
            </p>
          </div>

          <div className="space-y-3">
            <label className="flex items-start justify-between gap-4 p-3.5 rounded-md bg-[#0b0f13] border border-white/[0.08] cursor-pointer">
              <div>
                <div className="text-sm font-medium text-white">Pre-Roll on Stream Connect</div>
                <div className="text-xs text-slate-400 mt-0.5">
                  Play a 15s–30s sponsor spot immediately before live stream or podcast playback starts
                </div>
              </div>
              <input
                type="checkbox"
                checked={station.adConfig.preRollEnabled}
                onChange={(e) =>
                  onUpdateStation((prev) => ({
                    ...prev,
                    adConfig: { ...prev.adConfig, preRollEnabled: e.target.checked },
                  }))
                }
                className="mt-1 h-4 w-4 accent-cyan-400"
              />
            </label>

            <label className="flex items-start justify-between gap-4 p-3.5 rounded-md bg-[#0b0f13] border border-white/[0.08] cursor-pointer">
              <div>
                <div className="text-sm font-medium text-white">Automated Mid-Roll Breaks</div>
                <div className="text-xs text-slate-400 mt-0.5">
                  Trigger scheduled mid-roll ad pods in live streams and on-demand podcasts
                </div>
              </div>
              <input
                type="checkbox"
                checked={station.adConfig.midRollEnabled}
                onChange={(e) =>
                  onUpdateStation((prev) => ({
                    ...prev,
                    adConfig: { ...prev.adConfig, midRollEnabled: e.target.checked },
                  }))
                }
                className="mt-1 h-4 w-4 accent-cyan-400"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label htmlFor="midroll-interval" className="block text-xs font-medium text-slate-300 mb-1">
                  Mid-Roll Interval (minutes)
                </label>
                <input
                  id="midroll-interval"
                  type="number"
                  min={5}
                  max={60}
                  value={station.adConfig.midRollIntervalMin}
                  onChange={(e) =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      adConfig: {
                        ...prev.adConfig,
                        midRollIntervalMin: Number(e.target.value) || 20,
                      },
                    }))
                  }
                  className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-3 py-2 text-xs font-mono tabular-nums text-white"
                />
              </div>

              <div>
                <label htmlFor="filler-slate" className="block text-xs font-medium text-slate-300 mb-1">
                  Unfilled Inventory Fallback Slate
                </label>
                <input
                  id="filler-slate"
                  type="text"
                  value={station.adConfig.fillerSlateName}
                  onChange={(e) =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      adConfig: { ...prev.adConfig, fillerSlateName: e.target.value },
                    }))
                  }
                  className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-3 py-2 text-xs text-white"
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-slate-300 pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={station.adConfig.scte35Markers}
                onChange={(e) =>
                  onUpdateStation((prev) => ({
                    ...prev,
                    adConfig: { ...prev.adConfig, scte35Markers: e.target.checked },
                  }))
                }
                className="h-4 w-4 accent-cyan-400"
              />
              <span>Emit SCTE-35 / ID3 AD_BREAK cue tags for programmatic demand partners</span>
            </label>
          </div>
        </section>

        {/* ads.txt Verification */}
        <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-6 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-white">ads.txt Verification</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Declare authorized digital sellers for programmatic audio demand
              </p>
            </div>
            <span
              className={`text-xs font-medium ${
                station.adConfig.adsTxtVerified ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              {station.adConfig.adsTxtVerified ? 'Verified Active' : 'Pending Verification'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div className="sm:col-span-2">
              <label htmlFor="adstxt-domain" className="block text-xs font-medium text-slate-300 mb-1">
                Station Publisher Domain
              </label>
              <input
                id="adstxt-domain"
                type="text"
                value={station.adConfig.adsTxtDomain}
                onChange={(e) =>
                  onUpdateStation((prev) => ({
                    ...prev,
                    adConfig: { ...prev.adConfig, adsTxtDomain: e.target.value },
                  }))
                }
                className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-3 py-2 text-xs font-mono text-white"
              />
            </div>

            <button
              type="button"
              onClick={handleVerifyAdsTxt}
              disabled={verifying}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-md text-xs font-semibold bg-[#2de2c6] hover:bg-[#49ebd1] text-[#051a17] disabled:opacity-50 whitespace-nowrap"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{verifying ? 'Checking...' : 'Verify ads.txt'}</span>
            </button>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="adstxt-entries" className="text-xs font-medium text-slate-300">
                Authorized Seller Records
              </label>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(station.adConfig.adsTxtEntries).catch(() => {});
                  setCopiedAdsTxt(true);
                  window.setTimeout(() => setCopiedAdsTxt(false), 1500);
                }}
                className="inline-flex items-center gap-1 text-xs text-slate-300 hover:text-white"
              >
                {copiedAdsTxt ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                <span>{copiedAdsTxt ? 'Copied' : 'Copy lines'}</span>
              </button>
            </div>
            <textarea
              id="adstxt-entries"
              rows={4}
              value={station.adConfig.adsTxtEntries}
              onChange={(e) =>
                onUpdateStation((prev) => ({
                  ...prev,
                  adConfig: {
                    ...prev.adConfig,
                    adsTxtEntries: e.target.value,
                    adsTxtVerified: false,
                  },
                }))
              }
              className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-3 py-2 text-xs font-mono text-slate-200"
            />
          </div>

          {adsTxtCheck.errors.length > 0 && (
            <p className="text-xs text-red-400">{adsTxtCheck.errors[0]}</p>
          )}
          {verifyMessage && (
            <p className="text-xs text-emerald-400">{verifyMessage}</p>
          )}
        </section>
      </div>

      {/* Self-Serve Ad Campaigns */}
      <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-6 space-y-5">
        <div>
          <h3 className="text-base font-semibold text-white">Self-Serve Ad Campaign Manager</h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Launch direct-sold or diaspora-targeted audio campaigns with real-time CPM and pacing reports
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form onSubmit={handleCreateCampaign} className="space-y-3">
            <div>
              <label htmlFor="camp-name" className="block text-xs font-medium text-slate-300 mb-1">
                Campaign Name
              </label>
              <input
                id="camp-name"
                type="text"
                placeholder="Campaign name"
                value={campName}
                onChange={(e) => setCampName(e.target.value)}
                className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-3 py-2 text-xs text-white"
              />
            </div>

            <div>
              <label htmlFor="camp-advertiser" className="block text-xs font-medium text-slate-300 mb-1">
                Advertiser / Sponsor
              </label>
              <input
                id="camp-advertiser"
                type="text"
                placeholder="Advertiser or sponsor name"
                value={advertiser}
                onChange={(e) => setAdvertiser(e.target.value)}
                className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-3 py-2 text-xs text-white"
              />
            </div>

            <div>
              <label htmlFor="camp-regions" className="block text-xs font-medium text-slate-300 mb-1">
                Geo-Target Regions (ISO codes)
              </label>
              <input
                id="camp-regions"
                type="text"
                placeholder="US, GB, CA"
                value={regions}
                onChange={(e) => setRegions(e.target.value)}
                className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-3 py-2 text-xs font-mono text-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="camp-placement" className="block text-xs font-medium text-slate-300 mb-1">
                  Placement
                </label>
                <select
                  id="camp-placement"
                  value={placement}
                  onChange={(e) => setPlacement(e.target.value as AdCampaign['placement'])}
                  className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-2.5 py-2 text-xs text-white"
                >
                  <option value="Pre-Roll">Pre-Roll</option>
                  <option value="Mid-Roll">Mid-Roll</option>
                  <option value="Companion Banner + Audio">Companion + Audio</option>
                </select>
              </div>
              <div>
                <label htmlFor="camp-duration" className="block text-xs font-medium text-slate-300 mb-1">
                  Spot Length
                </label>
                <select
                  id="camp-duration"
                  value={spotDurationSec}
                  onChange={(e) =>
                    setSpotDurationSec(Number(e.target.value) as 15 | 30 | 60)
                  }
                  className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-2.5 py-2 text-xs font-mono text-white"
                >
                  <option value={15}>15s Spot</option>
                  <option value={30}>30s Spot</option>
                  <option value={60}>60s Spot</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="camp-cpm" className="block text-xs font-medium text-slate-300 mb-1">
                  CPM Rate (USD)
                </label>
                <input
                  id="camp-cpm"
                  type="number"
                  step="0.5"
                  value={cpmUsd}
                  onChange={(e) => setCpmUsd(e.target.value)}
                  className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-3 py-2 text-xs font-mono tabular-nums text-white"
                />
              </div>
              <div>
                <label htmlFor="camp-budget" className="block text-xs font-medium text-slate-300 mb-1">
                  Budget Cap (USD)
                </label>
                <input
                  id="camp-budget"
                  type="number"
                  step="50"
                  value={budgetUsd}
                  onChange={(e) => setBudgetUsd(e.target.value)}
                  className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-3 py-2 text-xs font-mono tabular-nums text-white"
                />
              </div>
            </div>

            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold bg-[#2de2c6] hover:bg-[#49ebd1] text-[#051a17]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Launch Ad Campaign</span>
            </button>
          </form>

          <div className="lg:col-span-2 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.08] text-slate-400">
                  <th className="py-2 pr-3 font-medium">Campaign & Advertiser</th>
                  <th className="py-2 pr-3 font-medium">Targeting</th>
                  <th className="py-2 pr-3 font-medium text-right">CPM</th>
                  <th className="py-2 pr-3 font-medium text-right">Impressions</th>
                  <th className="py-2 pr-3 font-medium text-right">Earned</th>
                  <th className="py-2 text-right font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {station.campaigns.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-slate-400">
                      No ad campaigns configured yet.
                    </td>
                  </tr>
                ) : (
                  station.campaigns.map((camp) => {
                  const earned = calculateCampaignRevenue(camp);
                  return (
                    <tr key={camp.id} className="hover:bg-white/[0.02]">
                      <td className="py-3 pr-3">
                        <div className="font-medium text-white">{camp.name}</div>
                        <div className="text-slate-400">
                          {camp.advertiser} · {camp.placement} ({camp.spotDurationSec}s)
                        </div>
                      </td>
                      <td className="py-3 pr-3 font-mono text-slate-300">
                        {camp.targetRegions.join(', ')}
                      </td>
                      <td className="py-3 pr-3 text-right font-mono tabular-nums text-slate-300">
                        ${camp.cpmUsd.toFixed(2)}
                      </td>
                      <td className="py-3 pr-3 text-right font-mono tabular-nums text-slate-200">
                        {camp.impressions.toLocaleString()}
                      </td>
                      <td className="py-3 pr-3 text-right font-mono tabular-nums text-emerald-400">
                        ${earned.toFixed(2)}
                      </td>
                      <td className="py-3 text-right space-x-2">
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateStation((prev) => ({
                              ...prev,
                              campaigns: prev.campaigns.map((c) =>
                                c.id === camp.id
                                  ? { ...c, status: c.status === 'Active' ? 'Paused' : 'Active' }
                                  : c
                              ),
                            }))
                          }
                          className={`px-2 py-1 rounded text-xs font-medium ${
                            camp.status === 'Active'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-[#1E2530] text-slate-300'
                          }`}
                        >
                          {camp.status}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateStation((prev) => ({
                              ...prev,
                              campaigns: prev.campaigns.filter((c) => c.id !== camp.id),
                            }))
                          }
                          aria-label={`Delete campaign ${camp.name}`}
                          className="p-1 text-slate-400 hover:text-red-400"
                        >
                          <Trash2 className="h-3.5 w-3.5 inline" />
                        </button>
                      </td>
                    </tr>
                  );
                }))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
};
