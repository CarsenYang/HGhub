import { useEffect, useMemo, useState } from "react";
import Feed from "../components/Feed";
import type { PreparedMedia } from "./client";
import { pluginCommand, pluginError } from "./client";
import { useStore } from "../store";
import type { DownloadRecord } from "./downloads";

export interface DownloadPlayback { id: string; url: string; format: string; title: string; pluginId: string }

export default function DownloadPlayer({ items, initialId, onClose }: { items: DownloadRecord[]; initialId: string; onClose: () => void }) {
  const app = useStore();
  const ordered = useMemo(() => [...items].filter(item => item.status === "done").sort((a, b) => (a.episodeIndex ?? Number.MAX_SAFE_INTEGER) - (b.episodeIndex ?? Number.MAX_SAFE_INTEGER) || a.createdAt - b.createdAt), [items]);
  const start = Math.max(0, ordered.findIndex(item => item.id === initialId));
  const [index, setIndex] = useState(start), [playback, setPlayback] = useState<DownloadPlayback | null>(null), [error, setError] = useState(""), [loading, setLoading] = useState(true), [reloadKey, setReloadKey] = useState(0);
  const item = ordered[index];
  useEffect(() => {
    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      if (!hiddenAt) return;
      const away = Date.now() - hiddenAt; hiddenAt = 0;
      if (away > 20_000) setReloadKey(value => value + 1);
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
  if (loading || !media) return <div className="fixed inset-0 z-[100] bg-black text-white grid place-items-center"><div className="text-center"><p>{error || "正在读取本地下载…"}</p>{error && <button className="mt-4 px-4 py-2 rounded-lg bg-white/15" onClick={onClose}>返回</button>}</div></div>;
  return <div className="fixed inset-0 z-[100] bg-black">
    <Feed key={`${playback!.id}:${reloadKey}`} media={media} position={0} active title={item?.mediaTitle || playback!.title} author="本地下载" episodeLabel={item?.episodeLabel || `第 ${index + 1} 集`} episodeCount={ordered.length}
      mode="full" playIntent={1} poster={item?.poster} onBack={onClose}
      onNextEpisode={index + 1 < ordered.length ? () => setIndex(index + 1) : undefined}
      onPreviousEpisode={index > 0 ? () => setIndex(index - 1) : undefined}
      onEnded={() => { if (index + 1 < ordered.length) setIndex(index + 1); }}
      onPosition={() => {}} onFailure={() => setError("本地播放失败")} onPlaying={() => setError("")} onStopped={() => {}} />
  </div>;
}
