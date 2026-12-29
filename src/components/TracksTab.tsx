import React, { useState } from 'react';
import {
  Calendar,
  Check,
  Copy,
  Download,
  FolderOpen,
  ListMusic,
  ListPlus,
  Music,
  Pause,
  Play,
  Rss,
  Search,
  Server,
  Shuffle,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  AutomationEngine,
  AzuraCastConfig,
  Playlist,
  PodcastEpisode,
  ScheduledShow,
  StationProfile,
  TrackItem,
} from '../types/studio';
import { normalizeAudioFileBlob, saveTrackAudioBlob } from '../utils/audioStorage';
import {
  buildAutoDjM3uPlaylist,
  findActiveScheduledShow,
  formatDuration,
  getLoadedJingles,
  hasScheduleConflict,
} from '../utils/studioLogic';
import { buildApiUrl, parseJsonResponseSafe } from '../utils/apiOrigin';
import { LiquidsoapAutomationCard } from './LiquidsoapAutomationCard';

export type TracksSubTab = 'music' | 'recordings' | 'playlists';

interface TracksTabProps {
  station: StationProfile;
  subTab: TracksSubTab;
  deckPlaying: boolean;
  onSubTabChange: (tab: TracksSubTab) => void;
  onPlayTrackIndex: (index: number) => void;
  onAddTracksAndPlay: (addedTracks: TrackItem[], autoPlayFirst?: boolean) => void;
  onDeleteTrack: (trackId: string) => void;
  onClearAllTracks: () => void;
  onToggleDeckPlay: () => void;
  onUpdateStation: (updater: (prev: StationProfile) => StationProfile) => void;
  onNavigateBroadcast: () => void;
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const TracksTab: React.FC<TracksTabProps> = ({
  station,
  subTab,
  deckPlaying,
  onSubTabChange,
  onPlayTrackIndex,
  onAddTracksAndPlay,
  onDeleteTrack,
  onClearAllTracks,
  onToggleDeckPlay,
  onUpdateStation,
  onNavigateBroadcast,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [dragOverUpload, setDragOverUpload] = useState(false);

  // Track metadata overrides when uploading audio to a category
  const [newTitle, setNewTitle] = useState('');
  const [newArtist, setNewArtist] = useState('');
  const [newPlaylistId, setNewPlaylistId] = useState(station.playlists[0]?.id || '');

  // New Category Playlist form + M3U preview
  const [newPlName, setNewPlName] = useState('');
  const [newPlType, setNewPlType] = useState<Playlist['type']>('Overnight AutoDJ');
  const [m3uPreview, setM3uPreview] = useState<{ name: string; content: string } | null>(null);
  const [copiedM3u, setCopiedM3u] = useState(false);

  // Advance & Recurring Schedule form
  const [schedMode, setSchedMode] = useState<'recurring' | 'advance-date'>('recurring');
  const [schedTitle, setSchedTitle] = useState('');
  const [schedHost, setSchedHost] = useState('');
  const [schedDate, setSchedDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [schedStart, setSchedStart] = useState('22:00');
  const [schedEnd, setSchedEnd] = useState('05:00');
  const [schedDays, setSchedDays] = useState<string[]>([...DAYS]);
  const [schedPlaylistId, setSchedPlaylistId] = useState(station.playlists[0]?.id || '');
  const [schedError, setSchedError] = useState<string | null>(null);

  // Recordings / Podcasting & RSS state
  const [selectedEpId, setSelectedEpId] = useState(station.episodes[0]?.id || '');
  const [rssUrl, setRssUrl] = useState('');
  const [rssLoading, setRssLoading] = useState(false);
  const [rssStatus, setRssStatus] = useState<string | null>(null);

  const filteredTracks = station.tracks.filter((tr) => {
    const matchesCat = categoryFilter === 'all' || tr.playlistId === categoryFilter;
    const q = searchQuery.trim().toLowerCase();
    const matchesQ =
      !q ||
      tr.title.toLowerCase().includes(q) ||
      tr.artist.toLowerCase().includes(q) ||
      tr.genre.toLowerCase().includes(q);
    return matchesCat && matchesQ;
  });

  const selectedEpisode =
    station.episodes.find((ep) => ep.id === selectedEpId) || station.episodes[0] || null;
  const resolvedNewPlaylistId = station.playlists.some((p) => p.id === newPlaylistId)
    ? newPlaylistId
    : station.playlists[0]?.id || '';
  const resolvedSchedPlaylistId = station.playlists.some((p) => p.id === schedPlaylistId)
    ? schedPlaylistId
    : station.playlists[0]?.id || '';

  const now = new Date();
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const currentDay = dayNames[now.getDay()];
  const currentDateISO = now.toISOString().slice(0, 10);
  const currentHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(
    now.getMinutes()
  ).padStart(2, '0')}`;
  const activeSlot = findActiveScheduledShow(
    station.schedule,
    currentDay,
    currentHHMM,
    currentDateISO
  );

  const azuraCast: AzuraCastConfig = station.azuraCast || {
    baseUrl: '',
    stationShortcode: station.id.replace(/-/g, '_'),
    jingleEveryNTracks: 4,
    replayGain: true,
    autoSeamlessFallback: true,
  };
  const loadedJinglesCount = getLoadedJingles(station.jingles).length;

  const updateAzuraCast = (patch: Partial<AzuraCastConfig>) => {
    onUpdateStation((prev) => ({
      ...prev,
      azuraCast: {
        ...(prev.azuraCast || azuraCast),
        ...patch,
      },
    }));
  };

  const ingestAudioFiles = (
    files: FileList | null,
    overrides?: { playlistId?: string; title?: string; artist?: string }
  ) => {
    if (!files || files.length === 0) return;
    const targetPl =
      overrides?.playlistId ||
      (categoryFilter !== 'all' ? categoryFilter : station.playlists[0]?.id || '');
    const added: TrackItem[] = Array.from(files).map((file, idx) => {
      const id = `tr-${Date.now()}-${idx}`;
      const normalizedBlob = normalizeAudioFileBlob(file);
      const objectUrl = URL.createObjectURL(normalizedBlob);
      saveTrackAudioBlob(id, normalizedBlob).catch(() => {});

      // Probe audio duration asynchronously if playable in browser
      const probe = new Audio();
      probe.preload = 'metadata';
      probe.src = objectUrl;
      probe.onloadedmetadata = () => {
        if (Number.isFinite(probe.duration) && probe.duration > 0) {
          const detectedSec = Math.max(1, Math.round(probe.duration));
          onUpdateStation((prev) => ({
            ...prev,
            tracks: prev.tracks.map((tr) =>
              tr.id === id ? { ...tr, durationSec: detectedSec } : tr
            ),
          }));
        }
      };

      const fileTitle = file.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ');
      const title =
        files.length === 1 && overrides?.title?.trim()
          ? overrides.title.trim()
          : fileTitle;
      const artist = overrides?.artist?.trim() || 'Uploaded Audio';

      return {
        id,
        title,
        artist,
        album: 'AutoDJ Crate',
        durationSec: 204,
        bpm: 108,
        genre: 'Broadcast Audio',
        playlistId: targetPl,
        plays: 0,
        audioUrl: objectUrl,
      };
    });
    onAddTracksAndPlay(added, true);
  };

  const handleUploadAudio = (e: React.ChangeEvent<HTMLInputElement>) => {
    ingestAudioFiles(e.target.files);
    e.target.value = '';
  };

  const handleUploadWithMetadata = (e: React.ChangeEvent<HTMLInputElement>) => {
    ingestAudioFiles(e.target.files, {
      playlistId: resolvedNewPlaylistId,
      title: newTitle,
      artist: newArtist,
    });
    setNewTitle('');
    setNewArtist('');
    e.target.value = '';
  };

  const handleCreatePlaylist = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlName.trim()) return;
    const pl: Playlist = {
      id: `pl-${Date.now()}`,
      name: newPlName.trim(),
      type: newPlType,
      weight: 4,
      shuffle: true,
      crossfadeSec: 4,
    };
    onUpdateStation((prev) => ({ ...prev, playlists: [...prev.playlists, pl] }));
    setNewPlName('');
  };

  const handleAddSchedule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedTitle.trim()) {
      setSchedError('Enter a show name.');
      return;
    }
    if (schedMode === 'recurring' && schedDays.length === 0) {
      setSchedError('Select at least one recurring day.');
      return;
    }
    if (schedMode === 'advance-date' && !schedDate) {
      setSchedError('Pick an advance broadcast date.');
      return;
    }

    const candidateDays =
      schedMode === 'advance-date'
        ? [
            dayNames[
              new Date(`${schedDate}T12:00:00Z`).getUTCDay()
            ] || 'Sun',
          ]
        : schedDays;

    if (
      hasScheduleConflict(station.schedule, {
        days: candidateDays,
        scheduledDate: schedMode === 'advance-date' ? schedDate : undefined,
        startTime: schedStart,
        endTime: schedEnd,
      })
    ) {
      setSchedError('Overlaps an existing show block on that day or date.');
      return;
    }
    setSchedError(null);
    const block: ScheduledShow = {
      id: `sch-${Date.now()}`,
      title: schedTitle.trim(),
      host:
        schedHost.trim() ||
        (schedMode === 'advance-date' ? 'Guest DJ' : 'AutoDJ'),
      days: candidateDays,
      scheduledDate: schedMode === 'advance-date' ? schedDate : undefined,
      startTime: schedStart,
      endTime: schedEnd,
      playlistId: resolvedSchedPlaylistId,
      autoDjFallback: true,
      recordBroadcast: schedMode === 'advance-date',
    };
    onUpdateStation((prev) => ({ ...prev, schedule: [...prev.schedule, block] }));
    setSchedTitle('');
    setSchedHost('');
  };

  const handleRssImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rssUrl.trim()) return;
    setRssLoading(true);
    setRssStatus(null);
    try {
      const resp = await fetch(buildApiUrl('/api/rss/import'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ feedUrl: rssUrl.trim() }),
      });
      const data = await parseJsonResponseSafe<{
        episodes?: Array<{
          title: string;
          description: string;
          publishedAt: string;
          audioUrl?: string;
          durationSec: number;
        }>;
        error?: string;
      }>(resp);
      if (!resp.ok) throw new Error(data.error || 'RSS import failed.');
      const imported: PodcastEpisode[] = (data.episodes || []).map(
        (
          item: {
            title: string;
            description: string;
            publishedAt: string;
            audioUrl?: string;
            durationSec: number;
          },
          i: number
        ) => ({
          id: `ep-rss-${Date.now()}-${i}`,
          title: item.title,
          showName: 'RSS Feed',
          publishedAt: item.publishedAt,
          durationSec: item.durationSec,
          source: 'RSS Import',
          audioUrl: item.audioUrl,
          description: item.description,
          transcriptExcerpt: item.description,
          tags: ['RSS Import'],
          chapters: [{ timestamp: '00:00', label: 'Start' }],
          clips: [],
          adBreaks: [],
          downloads: 0,
          status: 'Published',
        })
      );
      onUpdateStation((prev) => ({
        ...prev,
        episodes: [...imported, ...prev.episodes],
      }));
      if (imported[0]) setSelectedEpId(imported[0].id);
      setRssStatus(`Imported ${imported.length} episode(s).`);
      setRssUrl('');
    } catch (err) {
      setRssStatus(err instanceof Error ? err.message : 'Unable to import RSS.');
    } finally {
      setRssLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top 3-Tab Sub-Navigation (Screenshot 11) */}
      <div className="grid grid-cols-3 border-b border-white/[0.1]">
        {[
          { id: 'music' as const, label: 'Music' },
          { id: 'recordings' as const, label: 'Recordings' },
          { id: 'playlists' as const, label: 'Playlists' },
        ].map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSubTabChange(tab.id)}
              className={`min-h-[48px] text-sm font-bold border-b-2 transition-colors whitespace-nowrap ${
                active
                  ? 'border-cyan-400 text-cyan-400'
                  : 'border-transparent text-slate-400 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* MUSIC SUB-TAB (Screenshot 11) */}
      {subTab === 'music' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Folder / Drag-and-Drop Audio Upload Card */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverUpload(true);
              }}
              onDragLeave={() => setDragOverUpload(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverUpload(false);
                ingestAudioFiles(e.dataTransfer.files);
              }}
              className={`lg:col-span-5 rounded-2xl border p-4 flex items-center justify-between gap-3 transition-colors ${
                dragOverUpload
                  ? 'bg-[#102c32] border-cyan-400'
                  : 'bg-[#12161a] border-white/[0.08]'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <FolderOpen className="h-5 w-5 text-cyan-400 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white truncate">
                    AutoDJ Audio Library · Unlimited
                  </div>
                  <div className="text-xs text-slate-400 truncate">
                    Songs uploaded here stay in your Hosted Station 24/7 AutoDJ database
                  </div>
                </div>
              </div>
              <label className="min-h-[44px] px-4 rounded-xl bg-[#113d42] hover:bg-[#164d53] border border-cyan-400/30 text-cyan-300 text-xs font-bold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0">
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Upload Tracks</span>
                <input
                  type="file"
                  accept="audio/*"
                  multiple
                  onChange={handleUploadAudio}
                  className="sr-only"
                />
              </label>
            </div>

            {/* Search & Category Filter */}
            <div className="lg:col-span-7 rounded-2xl bg-[#12161a] border border-white/[0.08] p-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <div className="relative flex-1">
                <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-3.5" aria-hidden="true" />
                <input
                  type="search"
                  aria-label="Search music library"
                  placeholder="Search tracks, artists, or genres..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl bg-[#0b0e12] border border-white/[0.1] pl-10 pr-4 text-sm text-white"
                />
              </div>
              <select
                aria-label="Filter by category playlist"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="min-h-[44px] rounded-xl bg-[#0b0e12] border border-white/[0.1] px-3.5 text-sm text-white"
              >
                <option value="all">All Categories ({station.tracks.length})</option>
                {station.playlists.map((pl) => (
                  <option key={pl.id} value={pl.id}>
                    {pl.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Upload Audio Track to Selected Category Playlist */}
          <div className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-4 grid grid-cols-1 sm:grid-cols-4 gap-2.5">
            <input
              type="text"
              placeholder="Track title (optional)"
              aria-label="Track title"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              className="rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs text-white"
            />
            <input
              type="text"
              placeholder="Artist name (optional)"
              aria-label="Artist name"
              value={newArtist}
              onChange={(e) => setNewArtist(e.target.value)}
              className="rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs text-white"
            />
            <select
              aria-label="Assign track to category playlist"
              value={resolvedNewPlaylistId}
              onChange={(e) => setNewPlaylistId(e.target.value)}
              className="rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs text-white"
            >
              {station.playlists.map((pl) => (
                <option key={pl.id} value={pl.id}>
                  {pl.name}
                </option>
              ))}
            </select>
            <label className="min-h-[40px] rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer">
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Upload Audio to Playlist</span>
              <input
                type="file"
                accept="audio/*"
                multiple
                onChange={handleUploadWithMetadata}
                className="sr-only"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5 px-1">
            <div className="flex items-center gap-3">
              <span className="text-sm font-semibold text-slate-300">All Music</span>
              <span className="font-mono tabular-nums text-xs font-bold text-cyan-400">
                {filteredTracks.length} items
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="tracks-shuffle-btn"
                aria-pressed={Boolean(station.shuffleAudio)}
                onClick={() =>
                  onUpdateStation((prev) => ({
                    ...prev,
                    shuffleAudio: !prev.shuffleAudio,
                  }))
                }
                className={`min-h-[36px] px-3 rounded-xl border text-xs font-bold inline-flex items-center gap-2 transition-colors ${
                  station.shuffleAudio
                    ? 'border-sky-400/55 bg-sky-500/15 text-sky-200'
                    : 'border-white/10 bg-[#12161a] hover:border-white/25 text-slate-300'
                }`}
              >
                <span
                  className={`h-4 w-4 rounded flex items-center justify-center shrink-0 ${
                    station.shuffleAudio
                      ? 'bg-[#38A9DB] text-white'
                      : 'border border-slate-500 bg-[#0b0e12]'
                  }`}
                  aria-hidden="true"
                >
                  {station.shuffleAudio && <Check className="h-3 w-3 stroke-[3]" />}
                </span>
                <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Shuffle Audio</span>
              </button>

              <button
                type="button"
                data-testid="tracks-auto-jingles-btn"
                aria-pressed={Boolean(station.autoJinglesAfterThreeSongs)}
                onClick={() =>
                  onUpdateStation((prev) => ({
                    ...prev,
                    autoJinglesAfterThreeSongs: !prev.autoJinglesAfterThreeSongs,
                  }))
                }
                className={`min-h-[36px] px-3 rounded-xl border text-xs font-bold inline-flex items-center gap-2 transition-colors ${
                  station.autoJinglesAfterThreeSongs
                    ? 'border-amber-400/55 bg-amber-500/15 text-amber-200'
                    : 'border-white/10 bg-[#12161a] hover:border-white/25 text-slate-300'
                }`}
              >
                <span
                  className={`h-4 w-4 rounded flex items-center justify-center shrink-0 ${
                    station.autoJinglesAfterThreeSongs
                      ? 'bg-amber-400 text-slate-950'
                      : 'border border-slate-500 bg-[#0b0e12]'
                  }`}
                  aria-hidden="true"
                >
                  {station.autoJinglesAfterThreeSongs && <Check className="h-3 w-3 stroke-[3]" />}
                </span>
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  Auto Jingles After 3 Songs ({loadedJinglesCount} loaded)
                </span>
              </button>

              {station.tracks.length > 0 && (
                <button
                  type="button"
                  onClick={onClearAllTracks}
                  className="min-h-[36px] px-3 rounded-xl bg-red-500/15 hover:bg-red-500/25 border border-red-400/30 text-red-300 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Remove All Songs</span>
                </button>
              )}
            </div>
          </div>

          {filteredTracks.length === 0 ? (
            <div className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-8 text-center space-y-2">
              <Music className="h-8 w-8 text-cyan-400/70 mx-auto" aria-hidden="true" />
              <div className="text-sm font-bold text-white">No songs in your library</div>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Tap <strong>Upload Tracks</strong> above to add any MP3, WAV, M4A, or AAC song from your device — it will load onto the deck and start playing immediately.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {filteredTracks.map((tr) => {
                const globalIdx = station.tracks.findIndex((t) => t.id === tr.id);
                const isCurrent = globalIdx === station.currentTrackIndex;
                const plName =
                  station.playlists.find((p) => p.id === tr.playlistId)?.name || 'Rotation';
                return (
                  <div
                    key={tr.id}
                    className={`rounded-2xl border p-3.5 flex items-center justify-between gap-3 ${
                      isCurrent
                        ? 'bg-[#132227] border-cyan-400/45'
                        : 'bg-[#12161a] border-white/[0.08]'
                    }`}
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="h-12 w-12 rounded-xl bg-[#1d242c] flex items-center justify-center shrink-0">
                        <Music className="h-5 w-5 text-cyan-400" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-white truncate">{tr.title}</div>
                        <div className="text-xs text-slate-400 truncate mt-0.5">
                          {tr.artist} · {plName} ·{' '}
                          <span className="font-mono tabular-nums">
                            {formatDuration(tr.durationSec)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          if (isCurrent && deckPlaying) {
                            onToggleDeckPlay();
                          } else {
                            onPlayTrackIndex(Math.max(0, globalIdx));
                          }
                        }}
                        aria-label={isCurrent && deckPlaying ? `Pause ${tr.title}` : `Play ${tr.title}`}
                        className={`min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl transition-colors ${
                          isCurrent && deckPlaying
                            ? 'bg-cyan-400 text-slate-950'
                            : 'bg-[#1b222a] hover:bg-cyan-500/20 text-cyan-300'
                        }`}
                      >
                        {isCurrent && deckPlaying ? (
                          <Pause className="h-4 w-4 fill-current" />
                        ) : (
                          <Play className="h-4 w-4 fill-current" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateStation((prev) => ({
                            ...prev,
                            upNextIds: prev.upNextIds.includes(tr.id)
                              ? prev.upNextIds
                              : [...prev.upNextIds, tr.id],
                          }))
                        }
                        aria-label={`Queue ${tr.title}`}
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-[#1b222a] hover:bg-purple-500/20 text-purple-300"
                      >
                        <ListPlus className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteTrack(tr.id)}
                        aria-label={`Delete ${tr.title}`}
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-[#1b222a] hover:bg-red-500/20 text-slate-400 hover:text-red-300"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* RECORDINGS & AI PODCAST STUDIO SUB-TAB */}
      {subTab === 'recordings' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-5 space-y-4">
            <form
              onSubmit={handleRssImport}
              className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-bold text-white">
                  <Rss className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                  <span>Podcast RSS Import</span>
                </div>
                <span className="text-[11px] font-mono text-slate-400 truncate max-w-[160px]">
                  {station.rssFeedUrl}
                </span>
              </div>
              <div className="flex gap-2">
                <input
                  type="url"
                  placeholder="https://example.com/feed.xml"
                  aria-label="External RSS feed URL"
                  value={rssUrl}
                  onChange={(e) => setRssUrl(e.target.value)}
                  className="flex-1 rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs font-mono text-white"
                />
                <button
                  type="submit"
                  disabled={rssLoading}
                  className="px-3.5 py-2 rounded-xl bg-[#113d42] border border-cyan-400/30 text-cyan-300 text-xs font-bold whitespace-nowrap"
                >
                  {rssLoading ? 'Importing...' : 'Import'}
                </button>
              </div>
              {rssStatus && <p className="text-xs text-cyan-300">{rssStatus}</p>}
            </form>

            <div className="space-y-2.5">
              {station.episodes.map((ep) => (
                <div
                  key={ep.id}
                  className={`rounded-2xl border p-4 flex items-start justify-between gap-3 ${
                    selectedEpisode?.id === ep.id
                      ? 'bg-[#132227] border-cyan-400/45'
                      : 'bg-[#12161a] border-white/[0.08]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedEpId(ep.id)}
                    className="text-left flex-1 min-w-0"
                  >
                    <div className="text-sm font-bold text-white line-clamp-2">{ep.title}</div>
                    <div className="text-xs text-slate-400 mt-1">
                      {ep.showName} · {ep.source} ·{' '}
                      <span className="font-mono tabular-nums">
                        {formatDuration(ep.durationSec)}
                      </span>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateStation((prev) => ({
                        ...prev,
                        episodes: prev.episodes.filter((item) => item.id !== ep.id),
                      }))
                    }
                    aria-label={`Delete episode ${ep.title}`}
                    className="p-2 text-slate-400 hover:text-red-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-7 rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
            {!selectedEpisode ? (
              <p className="text-sm text-slate-400 py-8 text-center">
                Tap "Start Recording" on Broadcast or import an RSS feed to manage episodes.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-white/[0.08]">
                  <div>
                    <div className="text-xs text-slate-400">
                      {selectedEpisode.showName} · {selectedEpisode.publishedAt}
                    </div>
                    <h3 className="text-base font-bold text-white mt-0.5">
                      {selectedEpisode.title}
                    </h3>
                  </div>
                </div>

                {selectedEpisode.audioUrl && (
                  <audio controls src={selectedEpisode.audioUrl} className="w-full h-9" />
                )}

                <div className="space-y-3">
                  <div>
                    <label
                      htmlFor="ep-notes-editor"
                      className="block text-xs font-semibold text-slate-300 mb-1"
                    >
                      Show Notes
                    </label>
                    <textarea
                      id="ep-notes-editor"
                      rows={3}
                      value={selectedEpisode.description}
                      onChange={(e) =>
                        onUpdateStation((prev) => ({
                          ...prev,
                          episodes: prev.episodes.map((ep) =>
                            ep.id === selectedEpisode.id
                              ? { ...ep, description: e.target.value }
                              : ep
                          ),
                        }))
                      }
                      className="w-full rounded-xl bg-[#0b0e12] border border-white/10 p-3 text-xs text-white"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="ep-transcript-editor"
                      className="block text-xs font-semibold text-slate-300 mb-1"
                    >
                      Transcript / Interview Notes
                    </label>
                    <textarea
                      id="ep-transcript-editor"
                      rows={3}
                      value={selectedEpisode.transcriptExcerpt}
                      onChange={(e) =>
                        onUpdateStation((prev) => ({
                          ...prev,
                          episodes: prev.episodes.map((ep) =>
                            ep.id === selectedEpisode.id
                              ? { ...ep, transcriptExcerpt: e.target.value }
                              : ep
                          ),
                        }))
                      }
                      className="w-full rounded-xl bg-[#0b0e12] border border-white/10 p-3 text-xs text-white"
                    />
                  </div>
                </div>

                {selectedEpisode.clips.length > 0 && (
                  <div className="space-y-2 pt-2 border-t border-white/[0.08]">
                    <div className="text-xs font-semibold text-cyan-400">
                      Interview Clip Segments ({selectedEpisode.clips.length})
                    </div>
                    {selectedEpisode.clips.map((c) => (
                      <div
                        key={c.id}
                        className="p-3 rounded-xl bg-[#0b0e12] border border-white/[0.08] space-y-1"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-bold text-white">{c.title}</span>
                          <span className="font-mono text-cyan-400">
                            {c.startTime}–{c.endTime}
                          </span>
                        </div>
                        <p className="text-xs text-slate-300 italic">"{c.hookQuote}"</p>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* PLAYLISTS, AZURACAST AUTOMATION & ADVANCE SHOW SCHEDULER SUB-TAB */}
      {subTab === 'playlists' && (
        <div className="space-y-5">
          {/* AzuraCast & AutoDJ 24/7 Engine Control Strip */}
          <section className="rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Server className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                <div>
                  <h3 className="text-base font-bold text-white">
                    AutoDJ & AzuraCast Automation
                  </h3>
                  <p className="text-xs text-slate-400">
                    Keep streams running continuously 24/7 when no live DJ or host is connected
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  aria-pressed={Boolean(station.shuffleAudio)}
                  onClick={() =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      shuffleAudio: !prev.shuffleAudio,
                    }))
                  }
                  className={`min-h-[40px] px-3 rounded-xl border text-xs font-bold inline-flex items-center gap-2 transition-colors ${
                    station.shuffleAudio
                      ? 'border-sky-400/55 bg-sky-500/15 text-sky-200'
                      : 'border-white/10 bg-[#0b0e12] text-slate-300'
                  }`}
                >
                  <span
                    className={`h-4 w-4 rounded flex items-center justify-center shrink-0 ${
                      station.shuffleAudio
                        ? 'bg-[#38A9DB] text-white'
                        : 'border border-slate-500 bg-[#0b0e12]'
                    }`}
                    aria-hidden="true"
                  >
                    {station.shuffleAudio && <Check className="h-3 w-3 stroke-[3]" />}
                  </span>
                  <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Shuffle Audio</span>
                </button>

                <button
                  type="button"
                  aria-pressed={Boolean(station.autoJinglesAfterThreeSongs)}
                  onClick={() =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      autoJinglesAfterThreeSongs: !prev.autoJinglesAfterThreeSongs,
                    }))
                  }
                  className={`min-h-[40px] px-3 rounded-xl border text-xs font-bold inline-flex items-center gap-2 transition-colors ${
                    station.autoJinglesAfterThreeSongs
                      ? 'border-amber-400/55 bg-amber-500/15 text-amber-200'
                      : 'border-white/10 bg-[#0b0e12] text-slate-300'
                  }`}
                >
                  <span
                    className={`h-4 w-4 rounded flex items-center justify-center shrink-0 ${
                      station.autoJinglesAfterThreeSongs
                        ? 'bg-amber-400 text-slate-950'
                        : 'border border-slate-500 bg-[#0b0e12]'
                    }`}
                    aria-hidden="true"
                  >
                    {station.autoJinglesAfterThreeSongs && (
                      <Check className="h-3 w-3 stroke-[3]" />
                    )}
                  </span>
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Auto Jingles After 3 Songs</span>
                </button>

                <select
                  aria-label="Automation engine"
                  value={station.automationEngine}
                  onChange={(e) =>
                    onUpdateStation((prev) => ({
                      ...prev,
                      automationEngine: e.target.value as AutomationEngine,
                    }))
                  }
                  className="min-h-[40px] rounded-xl bg-[#0b0e12] border border-white/10 px-3 text-xs font-semibold text-cyan-300"
                >
                  <option value="AzuraCast Bridge">AzuraCast Bridge (Liquidsoap)</option>
                  <option value="AutoDJ Native">AutoDJ Native</option>
                  <option value="Zeno Automation (ZAS)">Zeno Automation (ZAS)</option>
                </select>

                <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-[#0b0e12] border border-white/10 text-xs font-semibold text-cyan-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={station.autoDjEnabled}
                    onChange={(e) =>
                      onUpdateStation((prev) => ({ ...prev, autoDjEnabled: e.target.checked }))
                    }
                    className="h-4 w-4 accent-cyan-400"
                  />
                  <span>Keep 24/7 Stream Active Off-Air</span>
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label htmlFor="az-url" className="block text-[11px] text-slate-400 mb-1">
                  AzuraCast / AutoDJ Node URL
                </label>
                <input
                  id="az-url"
                  type="url"
                  placeholder="https://your-azuracast-server"
                  value={azuraCast.baseUrl}
                  onChange={(e) => updateAzuraCast({ baseUrl: e.target.value })}
                  className="w-full rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor="az-code" className="block text-[11px] text-slate-400 mb-1">
                  Station Shortcode
                </label>
                <input
                  id="az-code"
                  type="text"
                  value={azuraCast.stationShortcode}
                  onChange={(e) => updateAzuraCast({ stationShortcode: e.target.value })}
                  className="w-full rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor="az-jingle" className="block text-[11px] text-slate-400 mb-1">
                  Station ID / Jingle Interval
                </label>
                <select
                  id="az-jingle"
                  value={azuraCast.jingleEveryNTracks}
                  onChange={(e) =>
                    updateAzuraCast({ jingleEveryNTracks: Number(e.target.value) })
                  }
                  className="w-full rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs font-mono text-white"
                >
                  <option value={2}>Every 2 tracks</option>
                  <option value={3}>Every 3 tracks</option>
                  <option value={4}>Every 4 tracks</option>
                  <option value={6}>Every 6 tracks</option>
                </select>
              </div>
              <div className="flex items-end gap-2">
                <label className="flex-1 flex items-center justify-between px-3 py-2 rounded-xl bg-[#0b0e12] border border-white/10 text-xs text-slate-200 cursor-pointer">
                  <span>ReplayGain</span>
                  <input
                    type="checkbox"
                    checked={azuraCast.replayGain}
                    onChange={(e) => updateAzuraCast({ replayGain: e.target.checked })}
                    className="h-4 w-4 accent-cyan-400"
                  />
                </label>
                <label className="flex-1 flex items-center justify-between px-3 py-2 rounded-xl bg-[#0b0e12] border border-white/10 text-xs text-slate-200 cursor-pointer">
                  <span>Auto Crossfade</span>
                  <input
                    type="checkbox"
                    checked={azuraCast.autoSeamlessFallback}
                    onChange={(e) =>
                      updateAzuraCast({ autoSeamlessFallback: e.target.checked })
                    }
                    className="h-4 w-4 accent-cyan-400"
                  />
                </label>
              </div>
            </div>
          </section>

          <LiquidsoapAutomationCard
            variant="studio"
            testIdPrefix="tracks-liquidsoap"
            stationName={station.name}
            genre={station.category || 'Music'}
            shuffleAudio={Boolean(station.shuffleAudio)}
            host={station.encoder.serverAddress}
            port={station.encoder.port}
            mountPoint={station.encoder.mountPoint}
            username={station.encoder.username}
            password={station.encoder.password}
            bitrateKbps={station.encoder.bitrateKbps}
            sampleRate={station.encoder.sampleRate}
            onToggleShuffleAudio={() =>
              onUpdateStation((prev) => ({
                ...prev,
                shuffleAudio: !prev.shuffleAudio,
              }))
            }
          />

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Category Playlists Builder */}
            <div className="lg:col-span-5 rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ListMusic className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                  <h3 className="text-base font-bold text-white">Rotation Playlists</h3>
                </div>
                <span className="font-mono text-xs text-cyan-400">
                  {station.playlists.length} playlists
                </span>
              </div>

              <div className="space-y-2.5">
                {station.playlists.map((pl) => {
                  const count = station.tracks.filter((t) => t.playlistId === pl.id).length;
                  return (
                    <div
                      key={pl.id}
                      className="p-3.5 rounded-xl bg-[#0b0e12] border border-white/[0.07] space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-white truncate">{pl.name}</div>
                          <div className="text-xs text-slate-400">
                            {pl.type} · <span className="font-mono text-cyan-400">{count} tracks</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setM3uPreview({
                              name: pl.name,
                              content: buildAutoDjM3uPlaylist(
                                station.name,
                                pl,
                                station.tracks
                              ),
                            })
                          }
                          aria-label={`Export M3U for ${pl.name}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#171c22] border border-white/10 text-[11px] font-semibold text-cyan-300 hover:border-cyan-400/40 whitespace-nowrap"
                        >
                          <Download className="h-3 w-3" aria-hidden="true" />
                          <span>.M3U</span>
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.06] text-[11px]">
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateStation((prev) => ({
                              ...prev,
                              playlists: prev.playlists.map((item) =>
                                item.id === pl.id
                                  ? { ...item, shuffle: !item.shuffle }
                                  : item
                              ),
                            }))
                          }
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded border ${
                            pl.shuffle
                              ? 'border-cyan-400/40 bg-cyan-500/15 text-cyan-300'
                              : 'border-white/10 text-slate-400'
                          }`}
                        >
                          <Shuffle className="h-3 w-3" aria-hidden="true" />
                          <span>{pl.shuffle ? 'Shuffle' : 'In Order'}</span>
                        </button>

                        <div className="flex items-center gap-2 text-slate-300 font-mono">
                          <label className="inline-flex items-center gap-1">
                            <span>Wt:</span>
                            <select
                              aria-label={`Weight for ${pl.name}`}
                              value={pl.weight}
                              onChange={(e) =>
                                onUpdateStation((prev) => ({
                                  ...prev,
                                  playlists: prev.playlists.map((item) =>
                                    item.id === pl.id
                                      ? { ...item, weight: Number(e.target.value) }
                                      : item
                                  ),
                                }))
                              }
                              className="rounded bg-[#12161a] border border-white/10 px-1.5 py-0.5 text-[11px] text-white"
                            >
                              {[1, 2, 3, 4, 5].map((w) => (
                                <option key={w} value={w}>
                                  {w}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="inline-flex items-center gap-1">
                            <span>Fade:</span>
                            <select
                              aria-label={`Crossfade for ${pl.name}`}
                              value={pl.crossfadeSec}
                              onChange={(e) =>
                                onUpdateStation((prev) => ({
                                  ...prev,
                                  playlists: prev.playlists.map((item) =>
                                    item.id === pl.id
                                      ? { ...item, crossfadeSec: Number(e.target.value) }
                                      : item
                                  ),
                                }))
                              }
                              className="rounded bg-[#12161a] border border-white/10 px-1.5 py-0.5 text-[11px] text-white"
                            >
                              {[0, 2, 4, 6, 8].map((s) => (
                                <option key={s} value={s}>
                                  {s}s
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {m3uPreview && (
                <div className="rounded-xl bg-[#0b0e12] border border-cyan-400/35 p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-cyan-300">
                      AzuraCast Liquidsoap M3U ({m3uPreview.name})
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(m3uPreview.content).catch(() => {});
                          setCopiedM3u(true);
                          window.setTimeout(() => setCopiedM3u(false), 1500);
                        }}
                        className="inline-flex items-center gap-1 text-cyan-300 hover:text-white"
                      >
                        {copiedM3u ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        <span>{copiedM3u ? 'Copied' : 'Copy'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setM3uPreview(null)}
                        className="text-slate-400 hover:text-white"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                  <pre className="text-[11px] font-mono text-slate-300 overflow-x-auto whitespace-pre-wrap">
                    {m3uPreview.content}
                  </pre>
                </div>
              )}

              <form onSubmit={handleCreatePlaylist} className="space-y-2.5 pt-3 border-t border-white/[0.08]">
                <input
                  type="text"
                  placeholder="New playlist name"
                  aria-label="New playlist name"
                  value={newPlName}
                  onChange={(e) => setNewPlName(e.target.value)}
                  className="w-full rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs text-white"
                />
                <div className="flex gap-2">
                  <select
                    aria-label="Category type"
                    value={newPlType}
                    onChange={(e) => setNewPlType(e.target.value as Playlist['type'])}
                    className="flex-1 rounded-xl bg-[#0b0e12] border border-white/10 px-3 py-2 text-xs text-white"
                  >
                    <option value="General Rotation">General Rotation</option>
                    <option value="Overnight AutoDJ">Overnight AutoDJ</option>
                    <option value="Weekend Mix">Weekend Mix</option>
                    <option value="Station IDs & Jingles">Station IDs & Jingles</option>
                  </select>
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs whitespace-nowrap"
                  >
                    Create
                  </button>
                </div>
              </form>
            </div>

            {/* Advance Show & Recurring Daily Failover Scheduler */}
            <div className="lg:col-span-7 rounded-2xl bg-[#12161a] border border-white/[0.08] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Calendar className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                  <div>
                    <h3 className="text-base font-bold text-white">
                      Advance Show & Recurring AutoDJ Schedule
                    </h3>
                    <p className="text-xs text-slate-400">
                      Book shows in advance or schedule daily AutoDJ blocks ({station.timezone})
                    </p>
                  </div>
                </div>
              </div>

              {activeSlot && (
                <div className="rounded-xl bg-[#10262b] border border-cyan-400/30 p-3 text-xs text-cyan-200">
                  Active Scheduled Block ({currentDay} {currentHHMM}):{' '}
                  <strong>{activeSlot.title}</strong> ({activeSlot.host})
                </div>
              )}

              <form onSubmit={handleAddSchedule} className="space-y-3 p-4 rounded-xl bg-[#0b0e12] border border-white/[0.06]">
                <div className="inline-flex p-1 rounded-xl bg-[#12161a] border border-white/10">
                  <button
                    type="button"
                    onClick={() => setSchedMode('recurring')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                      schedMode === 'recurring'
                        ? 'bg-cyan-400 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Recurring Weekly
                  </button>
                  <button
                    type="button"
                    onClick={() => setSchedMode('advance-date')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                      schedMode === 'advance-date'
                        ? 'bg-cyan-400 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Book Date in Advance
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <input
                    type="text"
                    placeholder="Show or block title"
                    aria-label="Schedule block title"
                    value={schedTitle}
                    onChange={(e) => setSchedTitle(e.target.value)}
                    className="rounded-xl bg-[#12161a] border border-white/10 px-3 py-2 text-xs text-white"
                  />
                  <input
                    type="text"
                    placeholder="DJ / Host (optional)"
                    aria-label="Host or DJ name"
                    value={schedHost}
                    onChange={(e) => setSchedHost(e.target.value)}
                    className="rounded-xl bg-[#12161a] border border-white/10 px-3 py-2 text-xs text-white"
                  />
                  <select
                    aria-label="Category playlist for schedule"
                    value={resolvedSchedPlaylistId}
                    onChange={(e) => setSchedPlaylistId(e.target.value)}
                    className="rounded-xl bg-[#12161a] border border-white/10 px-3 py-2 text-xs text-white"
                  >
                    {station.playlists.map((pl) => (
                      <option key={pl.id} value={pl.id}>
                        {pl.name}
                      </option>
                    ))}
                  </select>
                </div>

                {schedMode === 'recurring' ? (
                  <div className="flex flex-wrap gap-1.5">
                    {DAYS.map((d) => {
                      const selected = schedDays.includes(d);
                      return (
                        <button
                          key={d}
                          type="button"
                          onClick={() =>
                            setSchedDays((prev) =>
                              prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]
                            )
                          }
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border ${
                            selected
                              ? 'bg-cyan-400 text-slate-950 border-cyan-300'
                              : 'bg-[#12161a] text-slate-400 border-white/10'
                          }`}
                        >
                          {d}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div>
                    <label htmlFor="sched-date" className="block text-[11px] text-slate-400 mb-1">
                      Scheduled Broadcast Date
                    </label>
                    <input
                      id="sched-date"
                      type="date"
                      value={schedDate}
                      onChange={(e) => setSchedDate(e.target.value)}
                      className="rounded-xl bg-[#12161a] border border-white/10 px-3 py-2 text-xs font-mono text-white"
                    />
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2.5 items-end">
                  <div>
                    <label htmlFor="sched-start" className="block text-[11px] text-slate-400 mb-1">
                      Start (Local)
                    </label>
                    <input
                      id="sched-start"
                      type="time"
                      value={schedStart}
                      onChange={(e) => setSchedStart(e.target.value)}
                      className="w-full rounded-xl bg-[#12161a] border border-white/10 px-2.5 py-2 text-xs font-mono text-white"
                    />
                  </div>
                  <div>
                    <label htmlFor="sched-end" className="block text-[11px] text-slate-400 mb-1">
                      End (Local)
                    </label>
                    <input
                      id="sched-end"
                      type="time"
                      value={schedEnd}
                      onChange={(e) => setSchedEnd(e.target.value)}
                      className="w-full rounded-xl bg-[#12161a] border border-white/10 px-2.5 py-2 text-xs font-mono text-white"
                    />
                  </div>
                  <button
                    type="submit"
                    className="min-h-[38px] rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs"
                  >
                    Add Schedule
                  </button>
                </div>
                {schedError && (
                  <p role="alert" className="text-xs text-red-400">
                    {schedError}
                  </p>
                )}
              </form>

              <div className="space-y-2">
                {station.schedule.map((item) => {
                  const plName =
                    station.playlists.find((p) => p.id === item.playlistId)?.name || 'Rotation';
                  return (
                    <div
                      key={item.id}
                      className="p-3.5 rounded-xl bg-[#0b0e12] border border-white/[0.07] flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-white">{item.title}</span>
                          {item.scheduledDate ? (
                            <span className="px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/30 text-[10px] font-mono font-bold text-cyan-300">
                              {item.scheduledDate}
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded bg-[#171c22] text-[10px] font-semibold text-slate-400">
                              Recurring
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-400 mt-0.5">
                          {item.host} · {item.days.join(', ')} ·{' '}
                          <span className="font-mono tabular-nums text-cyan-300">
                            {item.startTime}–{item.endTime}
                          </span>{' '}
                          · {plName}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateStation((prev) => ({
                            ...prev,
                            schedule: prev.schedule.filter((s) => s.id !== item.id),
                          }))
                        }
                        aria-label={`Remove schedule ${item.title}`}
                        className="p-2 text-slate-400 hover:text-red-400 shrink-0"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
