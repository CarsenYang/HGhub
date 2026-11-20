import { useEffect } from "react";
import Feed from "../components/Feed";
import type { PreparedMedia } from "./client";
import { useStore } from "../store";

export interface DownloadPlayback { id: string; url: string; format: string; title: string; pluginId: string }

export default function DownloadPlayer({ playback, onClose }: { playback: DownloadPlayback; onClose: () => void }) {
  const app = useStore();
  useEffect(() => { app.setWatching(true); return () => app.setWatching(false); }, []);
  const media = {
    sessionId: `download:${playback.id}`, url: playback.url, format: playback.format === "hls" ? "hls" : "progressive",
    providerId: "download", playback: {}, choices: { source: { pluginId: "download", servers: [], streamIndex: 0, streams: [] } },
  } as unknown as PreparedMedia;
  return <div className="fixed inset-0 z-[100] bg-black">
    <Feed media={media} position={0} active title={playback.title} author="本地下载" episodeLabel="离线播放" episodeCount={0}
      mode="full" playIntent={1} onBack={onClose}
      onPosition={() => {}} onFailure={() => {}} onPlaying={() => {}} onStopped={() => {}} onEnded={() => {}} />
  </div>;
}
