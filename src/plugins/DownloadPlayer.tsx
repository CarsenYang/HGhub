import { useEffect, useMemo, useRef, useState } from "react";
import Feed from "../components/Feed";
import type { PreparedMedia } from "./client";
import { pluginCommand, pluginError } from "./client";
import { useStore } from "../store";
import { useHost, type LocalProgress } from "./HostContext";
import type { DownloadRecord } from "./downloads";
import { readMediaItem } from "./mediaMetadataCache";
import type { ImageRef } from "./protocol";

const httpCover = (value: ImageRef | undefined): ImageRef | undefined => {
  const url = typeof value === "string" ? value : value?.url;
  return url && (url.startsWith("https://") || url.startsWith("http://")) ? value : undefined;
};

export interface DownloadPlayback { id: string; url: string; format: string; title: string; pluginId: string }

export default function DownloadPlayer({ items, initialId, initialPosition, onClose }: { items: DownloadRecord[]; initialId: string; initialPosition?: number; onClose: () => void }) {
  const app = useStore(), host = useHost();
  const ordered = useMemo(() => [...items].filter(item => item.status === "done").sort((a, b) => (a.episodeIndex ?? Number.MAX_SAFE_INTEGER) - (b.episodeIndex ?? Number.MAX_SAFE_INTEGER) || a.createdAt - b.createdAt), [items]);
  const start = Math.max(0, ordered.findIndex(item => item.id === initialId));
  const [index, setIndex] = useState(start), [playback, setPlayback] = useState<DownloadPlayback | null>(null), [error, setError] = useState(""), [loading, setLoading] = useState(true), [reloadKey, setReloadKey] = useState(0);
  const [startPosition, setStartPosition] = useState(0), [resumeReady, setResumeReady] = useState(false);
  const initial = useRef(initialPosition ?? 0), initialUsed = useRef(false), localPositions = useRef<Map<string, number>>(new Map());
  const item = ordered[index], lastProgress = useRef(Date.now()), playing = useRef(false), reloads = useRef(0);
  const positionRef = useRef(0), durationRef = useRef<number | undefined>(undefined), lastSaved = useRef(0), storedItem = useRef<string | null>(null), itemRef = useRef(item);
  const started = useRef(false);
  useEffect(() => { lastProgress.current = Date.now(); positionRef.current = 0; durationRef.current = undefined; lastSaved.current = 0; itemRef.current = item; started.current = false; }, [item?.id]);
  /* 离线播放也要接续片库里的进度，而不是每次从 0 开始。 */
  useEffect(() => {
    let live = true;
    const record = item;
    setStartPosition(0); setResumeReady(!record);
    if (!record) return;
    /* 入口传入的上次位置只对首次进入的那一集生效一次。 */
    const seeded = !initialUsed.current && record.id === initialId ? initial.current : undefined;
    if (seeded !== undefined) initialUsed.current = true;
    /* 进度键包含 playlistId：带键读不到时再按不带键读一次，最后退回片库条目上的 lastProgress。 */
    const base: Record<string, unknown> = { pluginId: record.pluginId, mediaId: record.mediaId, episodeId: record.episodeId };
    void (async () => {
      let saved = record.playlistId ? await pluginCommand<LocalProgress | null>("library.progress.get", { ...base, playlistId: record.playlistId }).catch(() => null) : null;
      if (!saved) saved = await pluginCommand<LocalProgress | null>("library.progress.get", base).catch(() => null);
      if (!saved) {
        const last = host.library.find(value => value.pluginId === record.pluginId && value.mediaId === record.mediaId)?.lastProgress;
        if (last && last.episodeId === record.episodeId) saved = last;
      }
      if (!live) return;
      const duration = saved?.durationSec;
      /* 已播完的集一定从头开始，不能再用本会话里记下的位置或入口位置。 */
      const finished = saved?.completed === true || (duration !== undefined && !!saved && saved.positionSec >= duration - 2);
      const local = localPositions.current.get(record.id);
      const position = finished ? 0
        : local !== undefined && local > 0.5 ? local
        : saved ? saved.positionSec
        : seeded ?? 0;
      setStartPosition(position);
      setResumeReady(true);
    })();
    return () => { live = false; };
  }, [item?.id]);
  const reload = () => { setStartPosition(positionRef.current); setReloadKey(value => value + 1); };
  const persist = async (record: DownloadRecord | undefined, position: number, duration: number | undefined, completed = false) => {
    if (!record) return;
    const storeKey = `${record.pluginId}:${record.mediaId}`;
    if (storedItem.current !== storeKey) {
      const entry = host.library.find(value => value.pluginId === record.pluginId && value.mediaId === record.mediaId);
      const cached = readMediaItem(record.pluginId, record.mediaId);
      const cover = httpCover(entry?.item.cover) || httpCover(entry?.item.backdrop) || httpCover(cached?.cover) || httpCover(cached?.backdrop) || httpCover(record.cover);
      /* 片库封面必须是 http(s) 资源；下载海报是 data URL，不能写进片库，否则 library.put 会整体失败。
         合并已有条目，避免把简介、评分、分类等元数据覆盖掉。 */
      const base = entry?.item || cached;
      const item = { ...(base || {}), id: record.mediaId, title: base?.title || record.mediaTitle || record.title, type: base?.type || "series", ...(cover ? { cover } : {}) };
      await pluginCommand("library.put", { pluginId: record.pluginId, item });
      storedItem.current = storeKey;
    }
    const args: Record<string, unknown> = { pluginId: record.pluginId, mediaId: record.mediaId, episodeId: record.episodeId, positionSec: position, completed };
    if (record.playlistId) args.playlistId = record.playlistId;
    if (duration !== undefined) args.durationSec = duration;
    await pluginCommand("library.progress.set", args);
    await host.refreshLibrary().catch(() => {});
  };
  const saveProgress = (completed = false) => {
    const record = itemRef.current, position = positionRef.current;
    if (!record || (!completed && position <= 0.5)) return;
    lastSaved.current = Date.now();
    void persist(record, position, durationRef.current, completed).catch(() => {});
  };
  const close = () => { saveProgress(); onClose(); };
  /* 切换分集前先落盘当前进度，切回来才能接续播放。 */
  const switchTo = (position: number) => { saveProgress(); reloads.current = 0; setIndex(position); };
  useEffect(() => () => { saveProgress(); }, []);
  const onPlaying = () => {
    playing.current = true; setError("");
    if (!started.current) { started.current = true; lastSaved.current = Date.now(); void persist(itemRef.current, positionRef.current, durationRef.current).catch(() => {}); }
  };
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (playing.current && !loading && Date.now() - lastProgress.current > 20_000 && reloads.current < 3) {
        reloads.current += 1; lastProgress.current = Date.now(); reload();
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [loading]);
  const episodesPanel = <div className="hpp-offline-episodes">{ordered.map((record, position) => <button key={record.id} aria-pressed={position === index} onClick={() => switchTo(position)}>{record.episodeLabel || record.title}</button>)}</div>;
  useEffect(() => {
    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      if (!hiddenAt) return;
      const away = Date.now() - hiddenAt; hiddenAt = 0;
      if (away > 20_000) reload();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  useEffect(() => { app.setWatching(true); return () => app.setWatching(false); }, []);
  useEffect(() => {
    let live = true;
    setPlayback(null); setLoading(true); setError("");
    if (!item) { setLoading(false); return; }
    void pluginCommand<DownloadPlayback>("downloads.play", { id: item.id }).then(result => { if (live) { setPlayback(result); setLoading(false); } })
      .catch(reason => { if (live) { setError(pluginError(reason)); setLoading(false); } });
    return () => { live = false; };
  }, [item?.id, reloadKey]);
  const media = playback ? {
    sessionId: `download:${playback.id}`, url: playback.url, format: playback.format === "hls" ? "hls" : "progressive",
    providerId: "download", playback: {}, choices: { source: { pluginId: "download", servers: [], streamIndex: 0, streams: [] } },
  } as unknown as PreparedMedia : null;
  if (loading || !media || !resumeReady) return <div className="fixed inset-0 z-[100] bg-black text-white grid place-items-center"><div className="text-center"><p>{error || "正在读取本地下载…"}</p>{error && <button className="mt-4 px-4 py-2 rounded-lg bg-white/15" onClick={close}>返回</button>}</div></div>;
  return <div className="fixed inset-0 z-[100] bg-black">
    <Feed key={`${playback!.id}:${reloadKey}`} media={media} position={startPosition} active title={item?.mediaTitle || playback!.title} author="本地下载" episodeLabel={item?.episodeLabel || `第 ${index + 1} 集`} episodeCount={ordered.length}
      mode="full" playIntent={1} poster={item?.poster} onBack={close}
      onNextEpisode={index + 1 < ordered.length ? () => switchTo(index + 1) : undefined}
      onPreviousEpisode={index > 0 ? () => switchTo(index - 1) : undefined}
      onEnded={() => { saveProgress(true); if (itemRef.current) localPositions.current.delete(itemRef.current.id); if (index + 1 < ordered.length) setIndex(index + 1); }}
      onPosition={(time, duration) => { lastProgress.current = Date.now(); positionRef.current = time; durationRef.current = duration; const current = itemRef.current; if (current) localPositions.current.set(current.id, time); if (Date.now() - lastSaved.current > 5000) saveProgress(); }} onFailure={() => { setError("本地播放失败"); if (reloads.current < 3) { reloads.current += 1; reload(); } }} onPlaying={onPlaying} onStopped={() => { playing.current = false; saveProgress(); }} panels={{ episodes: episodesPanel }} />
  </div>;
}
