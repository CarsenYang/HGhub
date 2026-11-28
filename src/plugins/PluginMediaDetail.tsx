import { useEffect, useMemo, useRef, useState } from "react";
import { useHost, libraryKey, type LocalProgress } from "./HostContext";
import { pluginCommand, pluginError, releaseMedia, onPluginAuthSuccess, onPluginAuthFailure, type InstalledPlugin, type PreparedMedia, type PlaybackChoices } from "./client";
import { NextEpisode } from './nextEpisode';
import { playbackTiming } from './playbackTiming';
import { initialPlaybackSelection, rememberPlaybackSelection, type PlaybackSelection } from "./playbackSelection";
import { usePluginRequests } from "./usePluginRequests";
import PluginPlayer from "./PluginPlayer";
import type { FeedPresentation } from "../components/Feed";
import { useAssetUrls } from "./MediaCards";
import type { Episode, MediaDetail, MediaItem, Page } from "./protocol";
import { readMediaItem, readMediaItemByTitle } from "./mediaMetadataCache";
import { Notice } from "./BrowsePages";
import CommentsPanel from "./CommentsPanel";
import MediaInteractions from "./MediaInteractions";
import { pluginProgressReporter } from "./progressReporter";
import SourceSwitcher from "./SourceSwitcher";
import DownloadPicker from "./DownloadPicker";
import { fetchAssetDataUrl } from "./MediaCards";
import type { SourceStart } from "./sourceMatching";
import ResolverChooser from "./ResolverChooser";
import { useStore } from "../store";
import { registerBackHandler } from "../back";
import { setMobileOrientation } from "../orientation";
import { isMobile } from "../environment";
import MediaDetailSheet from "./MediaDetailSheet";
import { peekMetadata, storeMetadata } from './metadataCache';

/** Only explicit season/episode identities can suggest alignment. Never infer from index. */
export function alignedEpisode(previous: Episode, episodes: Episode[]) {
  if (previous.episodeNumber === undefined) return undefined;
  const matches = episodes.filter(e => e.episodeNumber === previous.episodeNumber && e.season === previous.season);
  return matches.length === 1 ? matches[0] : undefined;
}
export default function PluginMediaDetail({ plugin, mediaId, onBack, manage, active = true, start, onSwitch, presentation = {}, entryEpisodeId, entryItem }: {
  plugin: InstalledPlugin; mediaId: string; onBack?: () => void; manage: () => void; active?: boolean; presentation?: FeedPresentation; entryEpisodeId?: string; entryItem?: MediaItem;
  start?: SourceStart; onSwitch: (pluginId: string, mediaId: string, start?: SourceStart) => void;
}) {
  const app = useStore();
  const viewActive = useRef(active); viewActive.current = active;
  const host = useHost(), request = usePluginRequests(), metadataRequest = usePluginRequests();
  const [detail, setDetail] = useState<MediaDetail | null>(() => peekMetadata<MediaDetail>(plugin, 'media.getDetail', { id: mediaId }) || null), [error, setError] = useState("");
  const homePreview = presentation.mode === "preview";
  const [playIntent, setPlayIntent] = useState(0);
  const [fullPlayback, setFullPlayback] = useState(!!start);
  const [detailOpen, setDetailOpen] = useState(!homePreview && !start);
  const [detailRound, setDetailRound] = useState(0);
  const [needsDetail, setNeedsDetail] = useState(!entryEpisodeId || !homePreview);
  const [episodePage, setEpisodePage] = useState(0);
  const playbackRequested = homePreview || fullPlayback;
  const leavePlayback = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    if (isMobile) void setMobileOrientation(false).catch(() => {});
    setDetailOpen(false); setFullPlayback(false); app.setFs(false); app.setClean(false); app.setTheater(false);
    if (!homePreview) onBack?.();
  };
  const leaveRef = useRef(leavePlayback); leaveRef.current = leavePlayback;
  useEffect(() => { if (!fullPlayback || !active) return; app.setWatching(true); return () => app.setWatching(false); }, [fullPlayback, active]);
  useEffect(() => { if (!fullPlayback || !active) return; return registerBackHandler(() => {
    if (document.querySelector(".desktop-dock-panel.is-open")) return false;
    leaveRef.current(); return true;
  }); }, [fullPlayback, active]);
  const openDetail = () => { setNeedsDetail(true); setDetailOpen(true); };
  const [playlist, setPlaylist] = useState(""), [episode, setEpisode] = useState<Episode | null>(null);
  const [media, setMedia] = useState<PreparedMedia | null>(null), [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<PreparedMedia["choices"] | null>(null);
  const [switching, setSwitching] = useState(false), startedFromSource = useRef(false);
  const [downloadBusy, setDownloadBusy] = useState(false), [downloadNotice, setDownloadNotice] = useState("");
  const [downloadPickerOpen, setDownloadPickerOpen] = useState(false);
  const selection = useRef(initialPlaybackSelection(plugin.meta.id, host.prefs.autoHighestQuality));
  const attempted = useRef(new Set<string>());
  const sequence = useRef(0), position = useRef(0), refreshed = useRef(false), current = useRef<{ ep: Episode; playlistId?: string } | null>(null);
  const detailRef = useRef<MediaItem | null>(detail || entryItem || null), latestHost = useRef(host); detailRef.current = detail || entryItem || null; latestHost.current = host;
  const session = useRef<PreparedMedia | null>(null), lastSave = useRef(0);
  const resumePlay = useRef<() => void>(() => {});
  const failedWhileHidden = useRef(false);
  const transitioning = useRef(false), bufferAhead = useRef(0), playing = useRef(false);
  const durationRef = useRef(0), pagePending = useRef('');
  const prefetch = useMemo(() => new NextEpisode({
    prepare: (params, requestId) => pluginCommand<PreparedMedia>('media.prepare', { ...params, requestId }, { notifyAuth: false }),
    cancel: requestId => { void pluginCommand('cancel', { requestId }).catch(() => {}); },
    release: releaseMedia,
    warm: async (media, params, signal) => {
      if (!viewActive.current || !playing.current || document.hidden || signal.aborted) return false;
      const args = params.args as { playlistId?: string; episodeId: string };
      const saved = await pluginCommand<LocalProgress | null>('library.progress.get', { pluginId: plugin.meta.id, mediaId, playlistId: args.playlistId, episodeId: args.episodeId });
      if (!viewActive.current || !playing.current || document.hidden || signal.aborted) return false;
      const result = await pluginCommand<{ bytes: number }>('media.preload', { sessionId: media.sessionId, positionSec: saved?.positionSec || 0 });
      return result.bytes > 0;
    },
    stopWarm: sessionId => { void pluginCommand('media.preload.cancel', { sessionId }).catch(() => {}); },
    activate: sessionId => pluginCommand('media.activity', { sessionId, playing: true }),
  }), [plugin.meta.id, plugin.revision, mediaId]);
  const environmentKey = JSON.stringify(host.plugins.map(p => [p.meta.id, p.revision, p.enabled, p.endpoint?.url]));
  const preparationKey = (ep: Episode, listId: string | undefined, chosen: PlaybackSelection) => JSON.stringify([environmentKey, mediaId, listId, ep.id, chosen]);
  useEffect(() => {
    const clear = () => prefetch.clear();
    const hidden = () => { if (document.hidden) clear(); };
    const success = onPluginAuthSuccess(clear), failure = onPluginAuthFailure(clear);
    window.addEventListener('hpp.changed', clear); document.addEventListener('visibilitychange', hidden);
    return () => { clear(); success(); failure(); window.removeEventListener('hpp.changed', clear); document.removeEventListener('visibilitychange', hidden); };
  }, [prefetch, environmentKey]);
  useEffect(() => { if (!active || !fullPlayback || detailOpen) prefetch.clear(); }, [active, fullPlayback, detailOpen, prefetch]);
  const entry = host.library.find(e => libraryKey(e.pluginId, e.mediaId) === libraryKey(plugin.meta.id, mediaId));
  const entryRef = useRef(entry); entryRef.current = entry;
  /* 进度键包含 playlistId：保存与读取的列表 id 不一致时按无 playlistId 再查，最后退回片库条目上的 lastProgress。 */
  const readProgress = async (episodeId: string, listId?: string): Promise<LocalProgress | null> => {
    const base: Record<string, unknown> = { pluginId: plugin.meta.id, mediaId, episodeId };
    if (listId) base.playlistId = listId;
    let saved = await request<LocalProgress | null>('library.progress.get', base).catch(() => null);
    if (!saved && listId) saved = await request<LocalProgress | null>('library.progress.get', { pluginId: plugin.meta.id, mediaId, episodeId }).catch(() => null);
    if (!saved) {
      const last = entryRef.current?.lastProgress;
      if (last && last.episodeId === episodeId) saved = last;
    }
    return saved ?? null;
  };
  const canPlay = plugin.enabled && ["ready", "unloaded"].includes(plugin.status);
  const progress = useMemo(() => pluginProgressReporter(plugin.meta.id, mediaId, plugin.methods.includes("progress.report")), [plugin.meta.id, mediaId, plugin.revision]);
  useEffect(() => () => progress.pause(), [progress]);
  const save = async (ended = false) => {
    const c = current.current, d = detailRef.current, seconds = position.current;
    if (!c || !d) return;
    const duration = c.ep.durationSec ?? (durationRef.current > 0 ? durationRef.current : undefined);
    const completed = ended || (duration !== undefined && seconds >= duration - 2);
    /* 详情接口不一定回传封面：保留列表项或已有片库条目里的封面，否则历史记录没有海报 */
    const cached = readMediaItem(plugin.meta.id, mediaId);
    const item = {
      ...(entry?.item || {}),
      ...(entryItem || {}),
      ...(cached || {}),
      ...d,
      cover: d.cover || entryItem?.cover || cached?.cover || entry?.item.cover,
      backdrop: d.backdrop || entryItem?.backdrop || cached?.backdrop || entry?.item.backdrop,
    };
    await pluginCommand("library.put", { pluginId: plugin.meta.id, item });
    await pluginCommand("library.progress.set", { pluginId: plugin.meta.id, mediaId, playlistId: c.playlistId, episodeId: c.ep.id, positionSec: seconds, durationSec: duration, completed });
    await latestHost.current.refreshLibrary();
  };
  const saveRef = useRef(save); saveRef.current = save;
  useEffect(() => { if (detail) storeMetadata(plugin, 'media.getDetail', { id: mediaId }, detail); }, [detail]);
  useEffect(() => {
    if (!needsDetail) return;
    let live = true;
    void metadataRequest.read<MediaDetail>(plugin, 'media.getDetail', { id: mediaId }, detailRound > 0).then(d => {
      if (!live) return;
      setDetail(d);
      const liveList = d.playlists.find(p => p.episodes.some(ep => ep.id === current.current?.ep.id));
      const chosenList = liveList || d.playlists.find(p => p.id === entry?.lastProgress?.playlistId) || d.playlists[0];
      setPlaylist(chosenList?.id || "");
      if (liveList && current.current) {
        const liveEpisode = liveList.episodes.find(ep => ep.id === current.current!.ep.id)!;
        current.current = { ep: liveEpisode, playlistId: liveList.id }; setEpisode(liveEpisode);
      }
      if (entry?.tracking) void host.put(plugin.meta.id, d).catch(e => setError(pluginError(e)));
    }).catch(e => { if (live && e?.code !== 'CANCELLED') setError(pluginError(e)); });
    return () => { live = false; };
  }, [plugin.meta.id, plugin.revision, mediaId, metadataRequest, needsDetail, detailRound]);
  useEffect(() => () => { autoStarted.current=false; startedFromSource.current=false; sequence.current++; if (session.current) releaseMedia(session.current.sessionId); void saveRef.current().catch(() => {}); }, [plugin.meta.id, mediaId]);
  useEffect(() => {
    if (!active || !canPlay) {
      if (!session.current || !canPlay) { autoStarted.current = false; startedFromSource.current = false; }
      progress.pause();
      sequence.current++; request.cancelAll();
      transitioning.current = false;
      setBusy(false);
      if (!canPlay) { if (session.current) releaseMedia(session.current.sessionId); session.current = null; setMedia(null); }
      void saveRef.current().catch(e => setError(pluginError(e)));
    } else if (current.current && playbackRequested && (failedWhileHidden.current || !session.current || (session.current.playback.expiresAt && session.current.playback.expiresAt <= Date.now() + 5000))) {
      autoStarted.current = true;
      failedWhileHidden.current = false;
      void play(current.current.ep, 'refresh', current.current.playlistId);
    }
  }, [active, canPlay]);
  const play = async (ep: Episode, reason: "play" | "refresh" | "switch" | "fallback" = "play", listId: string | undefined = playlist || undefined, chosen = selection.current, proposedPosition?: number) => {
    if (!viewActive.current || !canPlay) return;
    const n = ++sequence.current;
    const started = performance.now();
    setBusy(true); setError(""); transitioning.current = reason !== 'refresh';
    if (reason !== 'refresh') { playing.current = false; progress.pause(); }
    if (reason !== "refresh") { void save().catch(() => {}); request.cancelAll(); }
    if (n !== sequence.current) return;
    setEpisode(ep);
    const previousSession = session.current;
    try {
      if (reason === "play") {
        setChoices(null);
        /* Keep the selected source/resolver stream across episodes. */
      }
      if (reason === "switch") refreshed.current = false;
      if (reason === "play" || reason === "switch") attempted.current.clear();
      selection.current = chosen;
      const { serverId, ...options } = chosen;
      const prepared = async () => {
        if (reason === 'play') {
          const cached = await prefetch.take(preparationKey(ep, listId, chosen));
          if (cached) { playbackTiming(cached.sessionId, 'prepared-hit', started); return cached; }
        } else prefetch.clear();
        if (n !== sequence.current) throw { code: 'CANCELLED' };
        return request<PreparedMedia>("media.prepare", { id: plugin.meta.id, ...options, args: { mediaId, episodeId: ep.id, playlistId: listId, serverId, reason: reason === "refresh" ? "refresh" : "play" } });
      };
      const [preparedResult, savedResult] = await Promise.allSettled([
        prepared(),
        reason === 'play' ? readProgress(ep.id, listId) : Promise.resolve(null),
      ]);
      if (preparedResult.status === 'rejected') throw preparedResult.reason;
      const r = preparedResult.value;
      if (savedResult.status === 'rejected') { releaseMedia(r.sessionId); throw savedResult.reason; }
      if (n !== sequence.current) { releaseMedia(r.sessionId); return; }
      if (reason === 'play') {
        const savedProgress = savedResult.value;
        const duration = savedProgress?.durationSec ?? ep.durationSec;
        /* Old builds did not persist completed/duration. Starting those at the end causes an endless next-episode loop after rewatch. */
        const legacyUnknown = savedProgress !== null && savedProgress !== undefined && savedProgress.completed === undefined && duration === undefined;
        const finished = savedProgress?.completed === true || legacyUnknown || (duration !== undefined && savedProgress !== null && savedProgress.positionSec >= duration - 2);
        position.current = finished ? 0 : savedProgress?.positionSec ?? proposedPosition ?? 0; refreshed.current = false;
        progress.select(ep.id, position.current);
        current.current = { ep, playlistId: listId };
      }
      selection.current = rememberPlaybackSelection(r, chosen);
      r.requestedAt = started;
      session.current = r; setMedia(r); setChoices(r.choices);
      bufferAhead.current = 0; durationRef.current = 0; playing.current = false;
      if (previousSession && previousSession.sessionId !== r.sessionId) releaseMedia(previousSession.sessionId);
      playbackTiming(r.sessionId, 'prepared', started);
      void save().catch(e => setError(pluginError(e)));
      return r.choices.resolverRoute;
    } catch (e) {
      if (n !== sequence.current) return; setEpisode(current.current?.ep || ep); setError(pluginError(e));
      const available = (e as { playbackChoices?: PreparedMedia["choices"] })?.playbackChoices;
      if (available) setChoices(available);
    } finally { if (n === sequence.current) { transitioning.current = false; setBusy(false); } }
  };
  resumePlay.current = () => {
    const currentEpisode = current.current;
    if (!fullPlayback || !active || !currentEpisode || busy) return;
    void play(currentEpisode.ep, "refresh", currentEpisode.playlistId);
  };
  useEffect(() => {
    if (!start || !detail || !active || !canPlay || startedFromSource.current) return;
    startedFromSource.current = true;
    let live = true;
    void (async () => {
      let list = detail.playlists.find(p => p.id === start.playlistId);
      const cursors = new Set<string>();
      while (list && !list.episodes.some(e => e.id === start.episodeId) && list.next && !cursors.has(list.next) && plugin.methods.includes("media.listEpisodes")) {
        cursors.add(list.next);
        const page = await metadataRequest.read<Page<Episode>>(plugin, 'media.listEpisodes', { mediaId, playlistId: list.id, cursor: list.next, limit: 100 });
        if (!live) return;
        const ids = new Set(list.episodes.map(e => e.id));
        list = { ...list, next: page.next, episodes: [...list.episodes, ...page.items.filter(e => { if (ids.has(e.id)) return false; ids.add(e.id); return true; })] };
      }
      if (!live) return;
      const ep = list?.episodes.find(e => e.id === start.episodeId);
      if (!list || !ep || ep.locked) { setError("候选分集已变化或不可播放，请重新选择分集。"); return; }
      const loadedList = list;
      setDetail(old => old && ({ ...old, playlists: old.playlists.map(p => p.id === loadedList.id ? loadedList : p) }));
      setPlaylist(list.id); void play(ep, "play", list.id, selection.current, start.positionSec);
    })().catch(e => { if (live) setError(pluginError(e)); });
    return () => { live = false; };
  }, [start, !!detail, active, canPlay]);
  useEffect(() => {
    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      if (!hiddenAt) return;
      const away = Date.now() - hiddenAt; hiddenAt = 0;
      const expires = session.current?.playback.expiresAt;
      if (away > 20_000 || (expires !== undefined && Date.now() > expires - 5_000)) resumePlay.current();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!playbackRequested || (!detail && !entryEpisodeId) || start || !active || !canPlay || autoStarted.current) return;
    autoStarted.current = true;
    if (homePreview && entryEpisodeId) { void play({ id: entryEpisodeId, index: 1 }, "play", undefined); return; }
    if (!detail) return;
    let live = true;
    void (async () => {
      const resume = entry?.lastProgress;
      let list = detail.playlists.find(p => p.id === resume?.playlistId) || detail.playlists[0];
      if (!list) { setError("暂无可播放分集"); return; }
      const wanted = entryEpisodeId || resume?.episodeId;
      const cursors = new Set<string>();
      while ((!list.episodes.length || (wanted && !list.episodes.some(e => e.id === wanted))) && list.next && !cursors.has(list.next) && plugin.methods.includes("media.listEpisodes")) {
        cursors.add(list.next);
        const page = await metadataRequest.read<Page<Episode>>(plugin, 'media.listEpisodes', {mediaId,playlistId:list.id,cursor:list.next,limit:100});
        if (!live) return;
        const known = new Set(list.episodes.map(e=>e.id));
        list={...list,next:page.next,episodes:[...list.episodes,...page.items.filter(e=>!known.has(e.id))]};
      }
      if (!live) return;
      const loaded = list;
      setDetail(old=>old && ({...old,playlists:old.playlists.map(p=>p.id===loaded.id?loaded:p)}));
      const first=list.episodes.find(e=>e.id===wanted) || list.episodes[0];
      setPlaylist(list.id);
      if (!first || first.locked) { setError(first?.lockReason || "请选择可播放的分集"); return; }
      void play(first,"play",list.id);
    })().catch(e=>{if(live)setError(pluginError(e));});
    return()=>{live=false;};
  }, [!!detail, start, active, canPlay, playbackRequested]);
  const selectPlayback = (update: Partial<PlaybackSelection>) => {
    const c = current.current; if (c) void play(c.ep, "switch", c.playlistId, { ...selection.current, ...update, autoQuality: false });
  };
  const failed = () => {
    if (busy) return;
    if (!active) { failedWhileHidden.current = true; return; }
    const c = current.current; if (!c) return;
    if (!refreshed.current) { refreshed.current = true; void play(c.ep, "refresh", c.playlistId); }
    else {
      const key = (s: PlaybackSelection) => JSON.stringify([s.serverId, s.streamIndex, s.resolverId, s.resolverStreamIndex]);
      attempted.current.add(key(selection.current));
      const alternatives: PlaybackSelection[] = [];
      if (choices?.resolver) for (const stream of choices.resolver.streams) alternatives.push({ ...selection.current, resolverStreamIndex: stream.index });
      if (choices) for (const stream of choices.source.streams) {
        if (stream.index !== selection.current.streamIndex) alternatives.push({ ...selection.current, streamIndex: stream.index, resolverStreamIndex: 0 });
      }
      const next = host.prefs.playbackFallback && alternatives.find(s => !attempted.current.has(key(s)));
      if (next) { attempted.current.add(key(next)); void play(c.ep, "fallback", c.playlistId, next); }
      else setError("播放失败，已尝试可用播放流，可手动切换线路或重试。");
    }
  };
  const currentList = detail?.playlists.find(p => p.id === playlist);
  const more = async () => {
    if (!currentList?.next) return; setBusy(true);
    try {
      const result = await metadataRequest.read<Page<Episode>>(plugin, 'media.listEpisodes', { mediaId, playlistId: playlist, cursor: currentList.next, limit: 100 });
      setDetail(d => d ? { ...d, playlists: d.playlists.map(p => p.id === playlist ? { ...p, episodes: [...p.episodes, ...result.items.filter(e => !p.episodes.some(old => old.id === e.id))], next: result.next } : p) } : d);
    } catch (e) { setError(pluginError(e)); } finally { setBusy(false); }
  };
  const chooseList = (id: string) => {
    setEpisodePage(0); setPlaylist(id); const old = current.current?.ep, list = detail?.playlists.find(p => p.id === id);
    const aligned = old && list && alignedEpisode(old, list.episodes);
    if (aligned) { setEpisode(aligned); setError("已按季集编号定位，请选择分集播放。"); }
    else { setEpisode(null); if (old) setError("无法唯一对齐季集编号，请重新选集。"); }
  };
  const resume = entry?.lastProgress;
  const cachedCover = readMediaItem(plugin.meta.id, mediaId) ?? readMediaItemByTitle(plugin.meta.id, detail?.title || entryItem?.title || "", detail?.year ?? entryItem?.year, detail?.type ?? entryItem?.type);
  const cover = detail?.cover || entryItem?.cover || cachedCover?.cover || cachedCover?.backdrop;
  const poster = useAssetUrls(plugin.meta.id, cover ? [cover] : [])[0];
  const previousEpisode = currentList?.episodes[(currentList?.episodes.findIndex(e=>e.id===episode?.id) ?? 0)-1];
  const nextEpisode = currentList?.episodes[(currentList?.episodes.findIndex(e=>e.id===episode?.id) ?? -1)+1];
  const prepareNext = () => {
    if (!active || document.hidden || !fullPlayback || detailOpen || busy || !playing.current || !currentList || !session.current || current.current?.playlistId !== currentList.id || current.current?.ep.id !== episode?.id || bufferAhead.current < Math.min(12, durationRef.current > 0 ? Math.max(2,durationRef.current-position.current-.2) : 12)) return;
    if (!nextEpisode && currentList.next && plugin.methods.includes('media.listEpisodes')) {
      const cursor = currentList.next, listId = currentList.id;
      if (pagePending.current === JSON.stringify([listId, cursor])) return;
      pagePending.current = JSON.stringify([listId, cursor]);
      void metadataRequest.read<Page<Episode>>(plugin, 'media.listEpisodes', { mediaId, playlistId: listId, cursor, limit: 100 }).then(page => {
        setDetail(d => d && ({ ...d, playlists: d.playlists.map(p => p.id !== listId || p.next !== cursor ? p : {
          ...p, next: page.next === cursor ? null : page.next,
          episodes: [...p.episodes, ...page.items.filter(e => !p.episodes.some(old => old.id === e.id))],
        }) }));
      }).catch(() => {});
      return;
    }
    if (!nextEpisode || nextEpisode.locked) return;
    const chosen = { ...selection.current, streamIndex: 0, resolverStreamIndex: 0 };
    const { serverId, ...options } = chosen;
    prefetch.offer(preparationKey(nextEpisode, currentList.id, chosen), { id: plugin.meta.id, ...options,
      args: { mediaId, episodeId: nextEpisode.id, playlistId: currentList.id, serverId, reason: 'preload' },
    }, durationRef.current > 0 && durationRef.current - position.current < 60);
  };
  const advancing = useRef(false);
  const advanceEpisode = async (direction: number) => {
    if (busy || advancing.current || !active || !episode || !currentList) return;
    advancing.current = true;
    try {
      let target = direction > 0 ? nextEpisode : previousEpisode;
      if (!target && direction > 0 && currentList.next && plugin.methods.includes('media.listEpisodes')) {
        setBusy(true);
        const result = await metadataRequest.read<Page<Episode>>(plugin, 'media.listEpisodes', { mediaId, playlistId: currentList.id, cursor: currentList.next, limit: 100 });
        const added = result.items.filter(e => !currentList.episodes.some(old => old.id === e.id));
        setDetail(d => d && ({ ...d, playlists: d.playlists.map(p => p.id === currentList.id ? { ...p, episodes: [...p.episodes, ...added], next: result.next === currentList.next ? null : result.next } : p) }));
        target = added[0];
      }
      if (!viewActive.current) return;
      if (target && !target.locked) await play(target);
      else if (target?.locked) setError(target.lockReason || '该分集暂不可播放');
    } catch (e) { if ((e as { code?: string }).code !== 'CANCELLED') setError(pluginError(e)); }
    finally { advancing.current = false; setBusy(false); }
  };
  const refresh = () => { const c=current.current; if(c){refreshed.current=false;attempted.current.clear();void play(c.ep,"refresh",c.playlistId);} };
  const beginEpisode = (ep: Episode) => {
    setPlayIntent(v=>v+1);
    setFullPlayback(true); setDetailOpen(false); autoStarted.current = true;
    if (current.current?.ep.id === ep.id && current.current.playlistId === (playlist || undefined) && media) return;
    void play(ep);
  };
  const beginPlayback = () => {
    setPlayIntent(v=>v+1);
    if (current.current && current.current.playlistId !== (playlist || undefined)) {
      const first = currentList?.episodes.find(ep=>!ep.locked);
      if (first) beginEpisode(first);
      else setError("请先加载并选择可播放分集。");
      return;
    }
    setFullPlayback(true); setDetailOpen(false);
    if (!media && !busy) {
      if (current.current) { autoStarted.current = true; void play(current.current.ep, "refresh", current.current.playlistId); }
      else { autoStarted.current = false; }
    }
  };
  const highlighted = episode?.id || resume?.episodeId;
  const pagedEpisodes = currentList?.episodes.slice(episodePage * 50, (episodePage + 1) * 50) || [];
  const episodesPanel = <div className="hg-episode-picker"><div className="hg-section-title"><h3>选集</h3><span>{detail?.episodeCount ? `共 ${detail.episodeCount} 集` : `${currentList?.episodes.length || 0} 集`}</span><button type="button" className="hpp-download-open" disabled={busy||downloadBusy||!currentList} onClick={()=>setDownloadPickerOpen(true)}>下载</button></div>
    {(detail?.playlists.length || 0) > 1 && <div className="hpp-playlists" aria-label="播放列表">{detail?.playlists.map(p=><button key={p.id} aria-pressed={p.id===playlist} className={p.id===playlist?"selected":""} disabled={busy} onClick={()=>chooseList(p.id)}>{p.label||p.id}</button>)}</div>}
    {(currentList?.episodes.length || 0) > 50 && <div className="hg-episode-ranges" aria-label="分集范围">{Array.from({length:Math.ceil((currentList?.episodes.length || 0)/50)},(_,i)=><button key={i} aria-pressed={episodePage===i} onClick={()=>setEpisodePage(i)}>{i*50+1}–{Math.min((i+1)*50,currentList!.episodes.length)}</button>)}</div>}
    {[...new Set(pagedEpisodes.map(e=>e.season))].map(season=><section key={season??"none"}>{season!==undefined&&<h4>{detail?.seasons?.find(s=>s.number===season)?.label||`第 ${season} 季`}</h4>}<div className="hpp-episodes">{pagedEpisodes.filter(e=>e.season===season).map(ep=><button key={ep.id} title={ep.lockReason||ep.title} className={highlighted===ep.id?"selected":""} aria-label={ep.label||`第 ${ep.index} 集`} aria-pressed={highlighted===ep.id} disabled={busy||ep.locked||!canPlay} onClick={()=>beginEpisode(ep)}><span>{ep.episodeNumber??ep.index}</span>{highlighted===ep.id&&<i aria-hidden="true">▮▮▮</i>}{ep.locked&&<small>不可用</small>}</button>)}</div></section>)}
    {!currentList?.episodes.length && <p className="hg-episode-empty">{detail ? "暂无分集，可尝试其他播放列表" : "正在读取分集…"}</p>}
    {currentList?.next && plugin.methods.includes("media.listEpisodes") && <button className="hg-load-episodes" disabled={busy} onClick={()=>void more()}>加载更多分集</button>}
    {downloadNotice && <p role="status" className="hpp-muted">{downloadNotice}</p>}</div>;
  const downloadEpisode = async (ep: Episode, quality?: { index: number; label?: string }) => {
    const d = detailRef.current;
    if (!d) return false;
    let posterData = poster?.startsWith("data:image/") ? poster : "";
    if (!posterData && cover) {
      posterData = await fetchAssetDataUrl(plugin.meta.id, cover) || "";
    }
    const coverUrl = typeof cover === "string" ? cover : cover?.url;
    const episodeLabel = ep.label || ep.title || `第 ${ep.episodeNumber ?? ep.index} 集`;
    await pluginCommand("downloads.start", {
      pluginId: plugin.meta.id, mediaId, episodeId: ep.id, playlistId: playlist || undefined,
      title: `${d.title} · ${episodeLabel}`,
      mediaTitle: d.title, episodeLabel, episodeIndex: ep.episodeNumber ?? ep.index,
      poster: posterData || undefined, cover: coverUrl,
      streamIndex: quality ? quality.index : selection.current.streamIndex, serverId: selection.current.serverId,
      resolverId: selection.current.resolverId, resolverHost: selection.current.resolverHost,
      resolverStreamIndex: selection.current.resolverStreamIndex, resolverServers: selection.current.resolverServers,
      autoQuality: quality ? false : selection.current.autoQuality !== false,
      quality: quality?.label || choices?.source.streams.find(stream => stream.index === selection.current.streamIndex)?.label || (selection.current.autoQuality !== false ? "自动 · 最高清晰度" : undefined),
    });
    return true;
  };
  const downloadSelected = async (episodes: Episode[], quality?: { index: number; label?: string }) => {
    if (!episodes.length) { setDownloadNotice("请选择可下载的分集"); return; }
    setDownloadBusy(true); setDownloadNotice("");
    let count = 0;
    try {
      /* 下载后离线打开详情时要能看到简介、评分、分类等元数据，这里把完整详情写进片库。 */
      const d = detailRef.current;
      if (d) {
        const libraryItem = { ...d, ...((d.cover || cover) ? { cover: d.cover || cover } : {}) };
        await pluginCommand("library.put", { pluginId: plugin.meta.id, item: libraryItem }).catch(() => {});
      }
      for (const ep of episodes) { await downloadEpisode(ep, quality); count++; }
      setDownloadNotice(`已加入下载队列 · ${count} 集`);
      setDownloadPickerOpen(false);
    } catch (e) { setDownloadNotice(`已加入 ${count} 集，${pluginError(e)}`); }
    finally { setDownloadBusy(false); }
  };
  const playbackPanel=<><Notice error={error}/><div className="hpp-playback-options" aria-label="播放选择">{choices && <>
    <PlaybackOptions stage="源" choices={choices.source} disabled={busy} onServer={serverId=>selectPlayback({serverId:serverId||undefined,streamIndex:0,resolverStreamIndex:0})} onStream={streamIndex=>selectPlayback({streamIndex,resolverStreamIndex:0})}/>
    {choices.resolver && <PlaybackOptions stage="解析器" choices={choices.resolver} disabled={busy} onServer={serverId=>selectPlayback({resolverServers:{...selection.current.resolverServers,[choices.resolver!.pluginId]:serverId},resolverStreamIndex:0})} onStream={resolverStreamIndex=>selectPlayback({resolverStreamIndex})}/>}</>}
    <button disabled={busy||!active} onClick={refresh}>刷新播放</button><button disabled={busy||!active} onClick={()=>selectPlayback({serverId:undefined,resolverId:undefined,streamIndex:0,resolverStreamIndex:0,resolverServers:{}})}>使用默认播放选择</button>
    <button disabled={busy||!detail} onClick={()=>setSwitching(true)}>换源</button>
    {downloadNotice && <p role="status">{downloadNotice}</p>}
    {choices?.resolverRoute && <ResolverChooser key={choices.resolverRoute.host} route={choices.resolverRoute} busy={busy||!active} select={(resolverId,resolverHost)=>{const c=current.current;return c?play(c.ep,"switch",c.playlistId,{...selection.current,resolverId,resolverHost,resolverStreamIndex:0}):Promise.resolve(undefined);}}/>}</div></>;
  const detailPanel=detail?<><div className="legacy-detail-summary">{poster&&<img src={poster} alt=""/>}<div><h2>{detail.title}</h2><p>{plugin.meta.name}</p>{detail.score!==undefined&&<strong>{detail.score.toFixed(1)} 分</strong>}<p>{detail.episodeCount||currentList?.episodes.length||0} 集</p></div></div><h3>简介</h3><p className="hpp-description">{detail.description||"暂无简介"}</p>
    <button onClick={()=>void host.put(plugin.meta.id,detail,{tracking:!entry?.tracking}).catch(e=>setError(pluginError(e)))}>{entry?.tracking?"取消追更":"追更"}</button>
    {resume&&<button disabled={busy} onClick={()=>{const list=detail.playlists.find(p=>p.id===resume.playlistId),ep=list?.episodes.find(e=>e.id===resume.episodeId);if(list&&ep){setPlaylist(list.id);const finished=resume.completed===true||(resume.completed===undefined&&resume.durationSec===undefined)||(resume.durationSec!==undefined&&resume.positionSec>=resume.durationSec-2);void play(ep,"play",list.id,selection.current,finished?0:undefined);}else setError("上次分集暂未加载，请加载对应播放列表后选集。");}}>继续观看 · {Math.floor(resume.positionSec)} 秒</button>}
    {downloadNotice && <p role="status" className="hpp-muted">{downloadNotice}</p>}
    {active&&<MediaInteractions plugin={plugin} detail={detail}/>}<button onClick={manage}>管理此插件</button></>:<p>{error||"正在读取作品…"}</p>;
  const favoriteAction = () => { const item = detail || entryItem; if (item) void host.put(plugin.meta.id,item,{favorite:!entry?.favorite}).catch(e=>setError(pluginError(e))); };
  return <div className={`legacy-media-page ${fullPlayback ? "hg-watching" : homePreview ? "hg-discovering" : "hg-detail-entry"}`}>
    {playbackRequested &&
    <PluginPlayer {...presentation} playIntent={playIntent} mode={fullPlayback ? "full" : "preview"} onOpenDetail={openDetail} media={canPlay?media:null} preparing={busy && (transitioning.current || !media)} active={active && !detailOpen && !transitioning.current} position={position.current} error={error} onRetry={refresh}
      previousPreview={fullPlayback ? previousEpisode ? {title:previousEpisode.label || '上一集',poster} : undefined : presentation.previousPreview}
      nextPreview={fullPlayback ? nextEpisode ? {title:nextEpisode.label || '下一集',poster} : undefined : presentation.nextPreview}
      onPanelChange={panel=>{if(panel==='detail'||panel==='episodes')setNeedsDetail(true);}}
      onDownload={() => setDownloadPickerOpen(true)}
      title={detail?.title||entryItem?.title||presentation.title} author={detail?.author?.name||plugin.meta.name} description={detail?.description||entryItem?.description} score={detail?.score??entryItem?.score} poster={poster}
      qualityLabel={(choices?.resolver || choices?.source)?.streams.find(s=>s.index===(choices?.resolver || choices?.source)?.streamIndex)?.label}
      episodeLabel={episode?.label||String(episode?.episodeNumber??episode?.index??1)} episodeCount={detail?.episodeCount||entryItem?.episodeCount||currentList?.episodes.length}
      social={detail&&active?<MediaInteractions compact plugin={plugin} detail={detail}/>:undefined}
      onBack={fullPlayback ? leavePlayback : onBack} favorite={!!entry?.favorite} onFavorite={detail||entryItem?()=>void host.put(plugin.meta.id,(detail||entryItem)!,{favorite:!entry?.favorite}).catch(e=>setError(pluginError(e))):undefined}
      onPreviousEpisode={!busy&&previousEpisode&&!previousEpisode.locked?()=>void advanceEpisode(-1):undefined}
      onNextEpisode={!busy&&((nextEpisode&&!nextEpisode.locked)||(!nextEpisode&&currentList?.next&&plugin.methods.includes('media.listEpisodes')))?()=>void advanceEpisode(1):undefined}
      panels={{detail:detailPanel,episodes:episodesPanel,playback:playbackPanel,comments:plugin.methods.includes("comments.list")?<CommentsPanel embedded plugin={plugin} mediaId={mediaId} episodeId={current.current?.ep.id}/>:undefined}}
      onPosition={(t,duration)=>{if(transitioning.current || media?.sessionId!==session.current?.sessionId)return;position.current=t;durationRef.current=duration||0;progress.update(t,duration);prepareNext();if(Date.now()-lastSave.current>5000){lastSave.current=Date.now();void save().catch(e=>setError(pluginError(e)));}}}
      onBuffer={seconds=>{bufferAhead.current=seconds;prepareNext();}}
      onWaiting={()=>{playing.current=false;prefetch.stopWarm();}}
      onPlaying={()=>{if(transitioning.current || media?.sessionId!==session.current?.sessionId)return;playing.current=true;progress.playing();prepareNext();}}
      onStopped={()=>{playing.current=false;prefetch.stopWarm();if(transitioning.current || media?.sessionId!==session.current?.sessionId)return;progress.pause();void save().catch(e=>setError(pluginError(e)));}}
      onEnded={()=>{if(transitioning.current || media?.sessionId!==session.current?.sessionId)return;progress.end();void save(true).catch(()=>{});if(active&&host.prefs.autoNext){if(fullPlayback)void advanceEpisode(1);else presentation.onNext?.();}}} onFailure={failed}/>}
    {detailOpen && active && <MediaDetailSheet item={detail || entryItem || null} poster={poster} source={plugin.meta.name}
      favorite={!!entry?.favorite} onFavorite={favoriteAction} onClose={()=>{setDetailOpen(false);if(!homePreview&&!fullPlayback)onBack?.();}}
      onPlay={beginPlayback} busy={busy || !canPlay || !detail || (!media && !currentList?.episodes.some(ep=>!ep.locked) && !currentList?.next)}
      playLabel={busy ? "正在准备…" : episode ? `继续${episode.label || `第 ${episode.index} 集`}` : resume ? "继续观看" : "立即播放"}
      error={error} onRetry={()=>{setError("");setDetailRound(v=>v+1);}}>
      {episodesPanel}
      {detail && <div className="hg-detail-secondary"><button aria-pressed={!!entry?.tracking} onClick={()=>void host.put(plugin.meta.id,detail,{tracking:!entry?.tracking}).catch(e=>setError(pluginError(e)))}>{entry?.tracking ? "已追更" : "追更这部作品"}</button><details><summary>更多作品信息</summary><MediaInteractions plugin={plugin} detail={detail}/><button onClick={manage}>管理此片源</button></details></div>}
    </MediaDetailSheet>}
    {downloadPickerOpen && <DownloadPicker episodes={currentList?.episodes||[]} qualities={choices?.source.streams.map(stream => ({ index: stream.index, label: stream.label, height: stream.height }))} onClose={()=>setDownloadPickerOpen(false)} onDownload={(episodes, quality)=>void downloadSelected(episodes, quality)} busy={downloadBusy}/>}
    {switching&&detail&&active&&<SourceSwitcher plugin={plugin} detail={detail} previousEpisode={current.current?.ep} getPosition={()=>position.current} beforeSwitch={save} onConfirm={onSwitch} onClose={()=>setSwitching(false)}/>}
  </div>;
}

function PlaybackOptions({ stage, choices, disabled, onServer, onStream }: {
  stage: string; choices: PlaybackChoices; disabled: boolean; onServer: (id: string) => void; onStream: (index: number) => void;
}) {
  return <div>
    {choices.servers.length > 1 && <label>{stage}播放线路<select aria-label={`${stage}播放线路`} disabled={disabled} value={choices.serverId || ""} onChange={e => onServer(e.target.value)}>
      <option value="">插件默认</option>{choices.servers.map(server => <option key={server.id} value={server.id}>{server.label || server.id}</option>)}
    </select></label>}
    {choices.streams.length > 1 && <label>{stage}清晰度 / 播放流<select aria-label={`${stage}播放流`} disabled={disabled} value={choices.streamIndex} onChange={e => onStream(Number(e.target.value))}>
      {choices.streams.map(stream => <option key={stream.index} value={stream.index}>{stream.label || [stream.height && `${stream.height}p`, stream.codec, stream.format || stream.kind].filter(Boolean).join(" · ") || `播放流 ${stream.index + 1}`}</option>)}
    </select></label>}
  </div>;
}
