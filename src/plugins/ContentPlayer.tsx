import { useEffect, useRef, useState } from "react";
import { pluginError, releaseMedia, type InstalledPlugin, type PlaybackChoices, type PreparedMedia } from "./client";
import { initialPlaybackSelection, rememberPlaybackSelection, type PlaybackSelection } from "./playbackSelection";
import { usePluginRequests } from "./usePluginRequests";
import PluginPlayer from "./PluginPlayer";
import { Notice } from "./BrowsePages";
import ResolverChooser from "./ResolverChooser";

/** Live, article and feed playback share the provider-owned proxy and resolver chain. */
const FAILOVER_LIMIT = 4;
/** 失败后按「下一条流 → 下一个线路 → 下一个解析流」找候选；全部试完返回 null。 */
function nextCandidate(c: PreparedMedia["choices"], s: PlaybackSelection): PlaybackSelection | null {
  if (s.streamIndex + 1 < c.source.streams.length) return { ...s, streamIndex: s.streamIndex + 1, resolverStreamIndex: 0 };
  const order = c.source.servers.map(server => server.id);
  const at = Math.max(0, order.indexOf(s.serverId ?? order[0] ?? ""));
  if (at + 1 < order.length) return { ...s, serverId: order[at + 1], streamIndex: 0, resolverStreamIndex: 0 };
  if (c.resolver && s.resolverStreamIndex + 1 < c.resolver.streams.length) return { ...s, resolverStreamIndex: s.resolverStreamIndex + 1 };
  return null;
}
export default function ContentPlayer({ plugin, action, contentId, active = true, episodeId, playlistId, initialPosition = 0, onPosition, onPlaying, onStopped, onEnded }: {
  plugin: InstalledPlugin; action: "live.prepare" | "article.prepare" | "media.prepare"; contentId: string; active?: boolean;
  episodeId?: string; playlistId?: string; initialPosition?: number;
  onPosition?: (position: number, duration?: number) => void; onPlaying?: () => void; onStopped?: () => void; onEnded?: () => void;
}) {
  const request = usePluginRequests(), epoch = useRef(0), session = useRef<PreparedMedia | null>(null);
  const selection = useRef(initialPlaybackSelection(plugin.meta.id)), position = useRef(initialPosition), refreshed = useRef(false);
  const choicesRef = useRef<PreparedMedia["choices"] | null>(null), failovers = useRef(0);
  const [media, setMedia] = useState<PreparedMedia | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [hint, setHint] = useState("");
  const [choices, setChoices] = useState<PreparedMedia["choices"] | null>(null);
  const prepare = async (reason: "play" | "refresh", chosen = selection.current) => {
    const n = ++epoch.current; request.cancelAll(); setBusy(true); setError("");
    const previous = session.current;
    try {
      const { serverId, ...options } = chosen;
      const result = await request<PreparedMedia>(action, { id: plugin.meta.id, ...options, args: {
        ...(action === "live.prepare" ? { channelId: contentId } : action === "article.prepare" ? { articleId: contentId } : { mediaId: contentId, episodeId, playlistId }), serverId, reason,
      } });
      if (epoch.current !== n) { releaseMedia(result.sessionId); return; }
      selection.current = rememberPlaybackSelection(result, chosen); session.current = result;
      choicesRef.current = result.choices; failovers.current = 0; setHint("");
      setMedia(result); setChoices(result.choices);
      if (previous && previous.sessionId !== result.sessionId) releaseMedia(previous.sessionId);
      return result.choices.resolverRoute;
    } catch (e) {
      if (epoch.current !== n) return;
      setError(pluginError(e));
      const failure = e as { playbackChoices?: PreparedMedia["choices"] };
      if (failure.playbackChoices) { choicesRef.current = failure.playbackChoices; setChoices(failure.playbackChoices); }
    } finally { if (epoch.current === n) setBusy(false); }
  };
  useEffect(() => {
    failovers.current = 0; setHint("");
    if (active) { refreshed.current = false; void prepare("play"); }
    else setMedia(null);
    return () => { epoch.current++; request.cancelAll(); if (session.current) releaseMedia(session.current.sessionId); session.current = null; };
  }, [active, contentId, episodeId, playlistId, plugin.revision]);
  const change = (update: Partial<PlaybackSelection>) => { refreshed.current = false; failovers.current = 0; setHint(""); void prepare("play", { ...selection.current, ...update }); };
  /* 播放失败先在同一次解析结果里依次换流、换线路；试完才回落到重新解析。 */
  const recover = () => {
    if (busy) return;
    const planned = choicesRef.current ? nextCandidate(choicesRef.current, selection.current) : null;
    if (planned && failovers.current < FAILOVER_LIMIT) {
      failovers.current += 1;
      selection.current = planned;
      refreshed.current = true;
      setHint(`当前线路播放失败，已自动切换线路（${failovers.current}/${FAILOVER_LIMIT}）`);
      void prepare("play", planned);
      return;
    }
    if (!refreshed.current) { refreshed.current = true; setHint(""); void prepare("refresh"); return; }
    setHint("");
    setError("播放失败，请切换播放线路或稍后重试。");
  };
  return <section aria-label={action === "live.prepare" ? "直播播放器" : action === "article.prepare" ? "图文视频播放器" : "信息流播放器"}>
    <Notice error={error}/>{hint && <p className="hpp-muted" role="status">{hint}</p>}<div className="hpp-player-box legacy-inline-player">{media && active ? <PluginPlayer media={media} preparing={busy} active={!busy} position={action === "live.prepare" ? 0 : position.current} onPosition={(t, duration) => { if (media.sessionId !== session.current?.sessionId) return; position.current = t; onPosition?.(t, duration); }} onPlaying={onPlaying} onStopped={onStopped} onEnded={onEnded} onFailure={recover}/> : <div className="hpp-player-empty">{busy ? "正在解析播放地址…" : "等待播放"}</div>}</div>
    <details className="hpp-content-settings" open={error ? true : undefined}><summary>播放设置</summary><div className="hpp-playback-options">{choices && <><ContentPlaybackOptions label="源" choices={choices.source} disabled={busy} server={serverId => change({ serverId: serverId || undefined, streamIndex: 0, resolverStreamIndex: 0 })} stream={streamIndex => change({ streamIndex, resolverStreamIndex: 0 })}/>
      {choices.resolver && <ContentPlaybackOptions label="解析器" choices={choices.resolver} disabled={busy} server={serverId => change({ resolverServers: { ...selection.current.resolverServers, [choices.resolver!.pluginId]: serverId }, resolverStreamIndex: 0 })} stream={resolverStreamIndex => change({ resolverStreamIndex })}/>}</>}
      <button disabled={busy || !active} onClick={() => { refreshed.current = false; void prepare("refresh"); }}>重试播放</button>
    </div>
    {choices?.resolverRoute && <ResolverChooser key={choices.resolverRoute.host} route={choices.resolverRoute} busy={busy || !active} select={(resolverId, resolverHost) => {
      refreshed.current = false;
      return prepare("play", { ...selection.current, resolverId, resolverHost, resolverStreamIndex: 0 });
    }}/>}
    </details>
  </section>;
}
function ContentPlaybackOptions({ label, choices, disabled, server, stream }: {
  label: string; choices: PlaybackChoices; disabled: boolean; server: (id: string) => void; stream: (index: number) => void;
}) {
  return <div>{choices.servers.length > 1 && <label>{label}播放线路<select aria-label={`${label}播放线路`} disabled={disabled} value={choices.serverId || ""} onChange={e => server(e.target.value)}><option value="">插件默认</option>{choices.servers.map(s => <option key={s.id} value={s.id}>{s.label || s.id}</option>)}</select></label>}
    {choices.streams.length > 1 && <label>{label}播放流<select aria-label={`${label}播放流`} disabled={disabled} value={choices.streamIndex} onChange={e => stream(Number(e.target.value))}>{choices.streams.map(s => <option key={s.index} value={s.index}>{s.label || `${s.height ? `${s.height}p · ` : ""}${s.format || s.kind || "播放流"}`}</option>)}</select></label>}</div>;
}
