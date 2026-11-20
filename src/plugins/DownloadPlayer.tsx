import { useRef, useState } from "react";
import VideoSurface, { type VideoHandle } from "../components/VideoSurface";
import type { PreparedMedia } from "./client";

export interface DownloadPlayback { id: string; url: string; format: string; title: string; pluginId: string }

export default function DownloadPlayer({ playback, onClose }: { playback: DownloadPlayback; onClose: () => void }) {
  const ref = useRef<VideoHandle>(null);
  const [time, setTime] = useState(0), [duration, setDuration] = useState(0), [playing, setPlaying] = useState(false), [error, setError] = useState("");
  const media = {
    sessionId: `download:${playback.id}`, url: playback.url, format: playback.format === "hls" ? "hls" : "progressive",
    providerId: "download", playback: {}, choices: { source: { pluginId: "download", servers: [], streamIndex: 0, streams: [] } },
  } as unknown as PreparedMedia;
  return <div className="fixed inset-0 z-[100] bg-black text-white flex flex-col">
    <header className="shrink-0 flex items-center gap-3 px-4 py-3 bg-black/70" style={{ paddingTop: "calc(var(--sat, 0px) + 10px)" }}>
      <button onClick={onClose} aria-label="关闭下载播放" className="px-3 py-1.5 rounded-lg bg-white/10">关闭</button>
      <strong className="truncate text-sm">{playback.title}</strong>
      {error && <span className="ml-auto text-xs text-red-300">{error}</span>}
    </header>
    <div className="relative flex-1 min-h-0">
      <VideoSurface ref={ref} media={media} position={0} active autoPlay muted={false} volume={0.8} rate={1} fit="contain" scale={1} panX={0} panY={0} isGesturing={false}
        onClick={() => ref.current?.toggle()} onTime={value => setTime(value)} onDuration={value => setDuration(value)} onSize={() => {}} onBuffered={() => {}}
        onPlaying={() => { setPlaying(true); setError(""); }} onPause={() => setPlaying(false)} onWaiting={() => {}} onEnded={() => setPlaying(false)}
        onError={() => setError("本地文件播放失败")} />
      <div className="absolute inset-x-0 bottom-0 p-4 bg-gradient-to-t from-black/85 to-transparent">
        <input aria-label="播放进度" type="range" min={0} max={Math.max(1, duration)} step={0.1} value={Math.min(time, duration || 1)}
          onChange={event => { const value = Number(event.target.value); setTime(value); ref.current?.seek(value, "download-seek"); }} className="w-full" />
        <div className="flex items-center gap-3 mt-2"><button onClick={() => ref.current?.toggle()} className="px-3 py-1.5 rounded-lg bg-white/15">{playing ? "暂停" : "播放"}</button><span className="text-xs text-white/70">{Math.floor(time / 60)}:{String(Math.floor(time % 60)).padStart(2, "0")} / {Math.floor(duration / 60)}:{String(Math.floor(duration % 60)).padStart(2, "0")}</span></div>
      </div>
    </div>
  </div>;
}
