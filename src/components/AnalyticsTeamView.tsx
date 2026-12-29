import React, { useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Play,
  Square,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type { StationProfile, TeamMember, TeamRole } from '../types/studio';
import {
  buildWidgetEmbedCode,
  getRoleCapabilities,
  summarizeTotalListeners,
} from '../utils/studioLogic';

interface AnalyticsTeamViewProps {
  station: StationProfile;
  deckPlaying?: boolean;
  onToggleDeckPlay?: () => void;
  onUpdateStation: (updater: (prev: StationProfile) => StationProfile) => void;
}

export const AnalyticsTeamView: React.FC<AnalyticsTeamViewProps> = ({
  station,
  deckPlaying = false,
  onToggleDeckPlay,
  onUpdateStation,
}) => {
  const [range, setRange] = useState<'24h' | '7d'>('24h');
  const [embedFormat, setEmbedFormat] = useState<'iframe' | 'script'>('iframe');
  const [copiedEmbed, setCopiedEmbed] = useState(false);

  // Team invite form
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<TeamRole>('Show Producer');

  const points = range === '24h' ? station.analytics24h : station.analytics7d;
  const maxListeners = Math.max(100, ...points.map((p) => p.peak));
  const totalConcurrent = summarizeTotalListeners(station.relays);
  const avgSessionMin = Math.round(
    points.reduce((sum, p) => sum + p.avgMinutes, 0) / Math.max(1, points.length)
  );
  const totalPodcastDownloads = station.episodes.reduce((s, e) => s + e.downloads, 0);

  const embedCode = buildWidgetEmbedCode(station, station.widget);
  const activeSnippet =
    embedFormat === 'iframe' ? embedCode.iframeHtml : embedCode.scriptHtml;

  const currentTrack =
    station.tracks[station.currentTrackIndex % Math.max(1, station.tracks.length)];

  const handleInviteMember = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteName.trim() || !inviteEmail.trim()) return;
    const member: TeamMember = {
      id: `tm-${Date.now()}`,
      name: inviteName.trim(),
      email: inviteEmail.trim(),
      role: inviteRole,
      status: 'Invited',
      lastActive: 'Invite sent just now',
    };
    onUpdateStation((prev) => ({
      ...prev,
      team: [...prev.team, member],
    }));
    setInviteName('');
    setInviteEmail('');
  };

  return (
    <div className="space-y-6">
      {/* Audience Traffic Summary */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          {
            label: 'Concurrent Live Listeners',
            value: totalConcurrent.toLocaleString(),
            detail: `${station.relays.filter((r) => r.enabled).length} active edge relays`,
          },
          {
            label: 'Peak Concurrent Window',
            value: Math.max(...points.map((p) => p.peak)).toLocaleString(),
            detail: range === '24h' ? 'Past 24 hours' : 'Past 7 days',
          },
          {
            label: 'Avg. Listening Session',
            value: `${avgSessionMin} min`,
            detail: 'Across web, mobile & smart speakers',
          },
          {
            label: 'Podcast Episode Reach',
            value: totalPodcastDownloads.toLocaleString(),
            detail: `${station.episodes.length} on-demand episodes`,
          },
        ].map((item) => (
          <div
            key={item.label}
            className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-1.5"
          >
            <div className="text-xs text-slate-400">{item.label}</div>
            <div className="text-2xl font-semibold font-mono tabular-nums text-white">
              {item.value}
            </div>
            <div className="text-xs text-slate-400">{item.detail}</div>
          </div>
        ))}
      </section>

      {/* Listener Traffic Chart & Top Markets */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <section className="xl:col-span-2 rounded-2xl bg-[#12161a] border border-white/[0.08] p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-white">Listener Traffic & Peak Reach</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Live tune-in sessions and peak concurrent listeners over time
              </p>
            </div>
            <div className="inline-flex items-center gap-1 p-1 rounded-md bg-[#0b0f13] border border-white/[0.08] shrink-0">
              <button
                type="button"
                onClick={() => setRange('24h')}
                className={`px-3 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  range === '24h' ? 'bg-[#212834] text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                24 Hours
              </button>
              <button
                type="button"
                onClick={() => setRange('7d')}
                className={`px-3 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  range === '7d' ? 'bg-[#212834] text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                7 Days
              </button>
            </div>
          </div>

          {/* Clean responsive bar chart */}
          <div className="space-y-3">
            <div
              className={`grid ${
                points.length === 6 ? 'grid-cols-6' : 'grid-cols-7'
              } gap-3 items-end h-48 pt-4 px-3 rounded-md bg-[#0E1116] border border-white/[0.06]`}
            >
              {points.map((pt) => {
                const heightPct =
                  pt.listeners > 0
                    ? Math.max(8, Math.round((pt.listeners / maxListeners) * 100))
                    : 0;
                return (
                  <div key={pt.label} className="flex flex-col items-center justify-end h-full gap-2 pb-2">
                    <span className="font-mono tabular-nums text-[11px] text-slate-400">
                      {pt.listeners >= 1000
                        ? `${(pt.listeners / 1000).toFixed(1)}k`
                        : pt.listeners}
                    </span>
                    <div className="w-full max-w-[44px] flex-1 flex items-end">
                      <div
                        className="w-full rounded-t-sm bg-[#2de2c6]/80 hover:bg-[#2de2c6] transition-colors"
                        style={{ height: `${heightPct}%` }}
                        title={`${pt.label}: ${pt.listeners.toLocaleString()} listeners (Peak ${pt.peak.toLocaleString()})`}
                      />
                    </div>
                    <span className="text-[11px] font-mono text-slate-300">{pt.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Regional Reach Breakdown */}
        <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-6 space-y-4">
          <div>
            <h3 className="text-base font-semibold text-white">Top Listening Cities</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Real-time geographic breakdown across local & diaspora markets
            </p>
          </div>

          <div className="space-y-3.5">
            {station.cityReach.length === 0 ? (
              <p className="text-xs text-slate-400 py-4">
                No listener city data recorded yet. Share your stream URL or Listener Link to track listener reach.
              </p>
            ) : (
              station.cityReach.map((city) => (
                <div key={city.city} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-200 font-medium">
                      {city.city} · <span className="font-mono text-slate-400">{city.countryCode}</span>
                    </span>
                    <span className="font-mono tabular-nums text-slate-300">
                      {city.listeners.toLocaleString()} ({city.sharePercent}%)
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-sm bg-[#0E1116] overflow-hidden">
                    <div
                      className="h-full bg-[#2de2c6]"
                      style={{ width: `${city.sharePercent}%` }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Embeddable Player Widget Builder */}
      <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-6 space-y-5">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Code2 className="h-4 w-4 text-cyan-400" aria-hidden="true" />
            <div>
              <h3 className="text-base font-semibold text-white">Embeddable Web Player Widget</h3>
              <p className="text-xs text-slate-400">
                Customize and embed a live radio player on WordPress, Webflow, or your station website
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="widget-title" className="block text-xs font-medium text-slate-300 mb-1">
                  Player Title
                </label>
                <input
                  id="widget-title"
                  type="text"
                  value={station.widget.customTitle}
                  onChange={(e) =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      widget: { ...prev.widget, customTitle: e.target.value },
                    }))
                  }
                  className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-3 py-2 text-xs text-white"
                />
              </div>

              <div>
                <label htmlFor="widget-layout" className="block text-xs font-medium text-slate-300 mb-1">
                  Widget Layout
                </label>
                <select
                  id="widget-layout"
                  value={station.widget.layout}
                  onChange={(e) =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      widget: {
                        ...prev.widget,
                        layout: e.target.value as 'compact-bar' | 'studio-card',
                      },
                    }))
                  }
                  className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-3 py-2 text-xs text-white"
                >
                  <option value="studio-card">Studio Card (220px)</option>
                  <option value="compact-bar">Compact Sticky Bar (88px)</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
              <div className="inline-flex items-center gap-1 p-1 rounded-md bg-[#0b0f13] border border-white/[0.08]">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      widget: { ...prev.widget, theme: 'dark' },
                    }))
                  }
                  className={`px-2.5 py-1 rounded ${
                    station.widget.theme === 'dark' ? 'bg-[#212834] text-white' : 'text-slate-400'
                  }`}
                >
                  Dark Theme
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      widget: { ...prev.widget, theme: 'light' },
                    }))
                  }
                  className={`px-2.5 py-1 rounded ${
                    station.widget.theme === 'light' ? 'bg-[#212834] text-white' : 'text-slate-400'
                  }`}
                >
                  Light Theme
                </button>
              </div>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={station.widget.showNowPlaying}
                  onChange={(e) =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      widget: { ...prev.widget, showNowPlaying: e.target.checked },
                    }))
                  }
                  className="h-4 w-4 accent-cyan-400"
                />
                <span>Show Track Metadata</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={station.widget.showRequestButton}
                  onChange={(e) =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      widget: { ...prev.widget, showRequestButton: e.target.checked },
                    }))
                  }
                  className="h-4 w-4 accent-cyan-400"
                />
                <span>Song Request Button</span>
              </label>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="inline-flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setEmbedFormat('iframe')}
                    className={`font-medium ${
                      embedFormat === 'iframe' ? 'text-cyan-400' : 'text-slate-400'
                    }`}
                  >
                    iFrame Embed
                  </button>
                  <span className="text-slate-600">·</span>
                  <button
                    type="button"
                    onClick={() => setEmbedFormat('script')}
                    className={`font-medium ${
                      embedFormat === 'script' ? 'text-cyan-400' : 'text-slate-400'
                    }`}
                  >
                    JS Widget Tag
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(activeSnippet).catch(() => {});
                    setCopiedEmbed(true);
                    window.setTimeout(() => setCopiedEmbed(false), 1600);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium bg-[#1E2530] border border-white/[0.1] text-slate-200 hover:bg-[#273040]"
                >
                  {copiedEmbed ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copiedEmbed ? 'Copied Snippet' : 'Copy Embed Code'}</span>
                </button>
              </div>
              <pre className="p-3 rounded-md bg-[#0b0f13] border border-white/[0.08] text-[11px] font-mono text-slate-300 overflow-x-auto whitespace-pre-wrap break-all">
                {activeSnippet}
              </pre>
            </div>
          </div>

          {/* Live Widget Preview */}
          <div className="space-y-2">
            <span className="text-xs font-medium text-slate-400">Live Website Widget Preview</span>
            <div
              className={`rounded-lg border p-5 transition-colors ${
                station.widget.theme === 'dark'
                  ? 'bg-[#0B0E14] border-white/[0.12] text-white'
                  : 'bg-[#F8FAFC] border-slate-200 text-slate-900'
              }`}
            >
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <button
                    type="button"
                    disabled={!currentTrack || !onToggleDeckPlay}
                    onClick={() => onToggleDeckPlay?.()}
                    aria-label={deckPlaying ? 'Stop preview player' : 'Play preview player'}
                    className="h-11 w-11 rounded-md bg-[#2de2c6] hover:bg-[#49ebd1] disabled:opacity-45 text-[#051a17] flex items-center justify-center shrink-0"
                  >
                    {deckPlaying ? (
                      <Square className="h-4 w-4" />
                    ) : (
                      <Play className="h-4 w-4 ml-0.5" />
                    )}
                  </button>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">
                      {station.widget.customTitle || station.name}
                    </div>
                    {station.widget.showNowPlaying && (
                      <div
                        className={`text-xs truncate mt-0.5 ${
                          station.widget.theme === 'dark' ? 'text-slate-400' : 'text-slate-600'
                        }`}
                      >
                        {currentTrack
                          ? `${deckPlaying ? 'Now Playing: ' : 'Queued: '}${currentTrack.title} — ${currentTrack.artist}`
                          : station.tagline || 'Upload a track to preview audio'}
                      </div>
                    )}
                  </div>
                </div>

                {station.widget.showRequestButton && (
                  <span
                    className={`px-3 py-1.5 rounded-md text-xs font-medium border whitespace-nowrap shrink-0 ${
                      station.widget.theme === 'dark'
                        ? 'border-white/[0.14] text-slate-200'
                        : 'border-slate-300 text-slate-700'
                    }`}
                  >
                    Request Song
                  </span>
                )}
              </div>

              {station.widget.layout === 'studio-card' && (
                <div
                  className={`mt-4 pt-3 border-t flex items-center justify-between text-xs ${
                    station.widget.theme === 'dark'
                      ? 'border-white/[0.08] text-slate-400'
                      : 'border-slate-200 text-slate-600'
                  }`}
                >
                  <span className="font-mono tabular-nums">
                    {station.encoder.codec} {station.encoder.bitrateKbps} kbps
                  </span>
                  <span>{totalConcurrent.toLocaleString()} tuned in</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Team Access & Role Management */}
      <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-6 space-y-5">
        <div>
          <h3 className="text-base font-semibold text-white">Team Access & Studio Roles</h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Invite DJs, producers, and ad managers with scoped station permissions
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form onSubmit={handleInviteMember} className="space-y-3">
            <div>
              <label htmlFor="invite-name" className="block text-xs font-medium text-slate-300 mb-1">
                Team Member Name
              </label>
              <input
                id="invite-name"
                type="text"
                placeholder="Full name"
                value={inviteName}
                onChange={(e) => setInviteName(e.target.value)}
                className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-3 py-2 text-xs text-white"
              />
            </div>

            <div>
              <label htmlFor="invite-email" className="block text-xs font-medium text-slate-300 mb-1">
                Email Address
              </label>
              <input
                id="invite-email"
                type="email"
                placeholder="member@yourstation.com"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-3 py-2 text-xs text-white"
              />
            </div>

            <div>
              <label htmlFor="invite-role" className="block text-xs font-medium text-slate-300 mb-1">
                Studio Role
              </label>
              <select
                id="invite-role"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as TeamRole)}
                className="w-full rounded-md bg-[#0b0f13] border border-white/[0.1] px-3 py-2 text-xs text-white"
              >
                <option value="Station Admin">Station Admin</option>
                <option value="Show Producer">Show Producer</option>
                <option value="Live DJ / Host">Live DJ / Host</option>
                <option value="Ad Manager">Ad Manager</option>
              </select>
              <p className="text-[11px] text-slate-400 mt-1.5">
                Permissions: {getRoleCapabilities(inviteRole).join(' · ')}
              </p>
            </div>

            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold bg-[#2de2c6] hover:bg-[#49ebd1] text-[#051a17]"
            >
              <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Send Team Invite</span>
            </button>
          </form>

          <div className="lg:col-span-2 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.08] text-slate-400">
                  <th className="py-2 pr-3 font-medium">Member</th>
                  <th className="py-2 pr-3 font-medium">Role</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 pr-3 font-medium">Activity</th>
                  <th className="py-2 text-right font-medium">Remove</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {station.team.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-400">
                      No team members invited yet.
                    </td>
                  </tr>
                ) : (
                  station.team.map((member) => (
                    <tr key={member.id} className="hover:bg-white/[0.02]">
                      <td className="py-3 pr-3">
                        <div className="font-medium text-white">{member.name}</div>
                        <div className="text-slate-400 font-mono text-[11px]">{member.email}</div>
                      </td>
                      <td className="py-3 pr-3">
                        <select
                          aria-label={`Role for ${member.name}`}
                          value={member.role}
                          onChange={(e) =>
                            onUpdateStation((prev) => ({
                              ...prev,
                              team: prev.team.map((m) =>
                                m.id === member.id
                                  ? { ...m, role: e.target.value as TeamRole }
                                  : m
                              ),
                            }))
                          }
                          className="rounded bg-[#0b0f13] border border-white/[0.1] px-2 py-1 text-xs text-slate-200"
                        >
                          <option value="Station Admin">Station Admin</option>
                          <option value="Show Producer">Show Producer</option>
                          <option value="Live DJ / Host">Live DJ / Host</option>
                          <option value="Ad Manager">Ad Manager</option>
                        </select>
                      </td>
                      <td className="py-3 pr-3">
                        <span
                          className={
                            member.status === 'Active' ? 'text-emerald-400' : 'text-amber-400'
                          }
                        >
                          {member.status}
                        </span>
                      </td>
                      <td className="py-3 pr-3 text-slate-400">{member.lastActive}</td>
                      <td className="py-3 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateStation((prev) => ({
                              ...prev,
                              team: prev.team.filter((m) => m.id !== member.id),
                            }))
                          }
                          aria-label={`Remove ${member.name} from team`}
                          className="p-1.5 text-slate-400 hover:text-red-400 rounded"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
};
