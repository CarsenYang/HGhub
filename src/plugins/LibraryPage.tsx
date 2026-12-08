import { useEffect, useMemo, useRef, useState } from "react";
import { BrowseFrame, EmptySources, Notice, type OpenMedia } from "./BrowsePages";
import { useHost, libraryKey, type LibraryEntry } from "./HostContext";
import { onPluginAuthFailure, onPluginAuthSuccess, pluginCommand, pluginError, releaseMedia, type InstalledPlugin } from "./client";
import { usePluginRequests } from "./usePluginRequests";
import { fetchAssetUrls, useAssetUrls } from "./MediaCards";
import type { MediaDetail, MediaItem, ImageRef, UserProfile } from "./protocol";
import CloudLibrary from "./CloudLibrary";
import { ICpu, IChevR, ISettings, IStar, IHist, IUser, IDownload } from "../icons";
import DownloadPlayer from "./DownloadPlayer";
import MediaDetailSheet from "./MediaDetailSheet";
import { groupDownloads, type DownloadGroup, type DownloadRecord } from "./downloads";
import { peekMetadata } from "./metadataCache";

/** 历史页按片源批量准备封面：避免每张卡片各建一个媒体会话，触发会话数超限。 */
export function useLibraryCovers(entries: LibraryEntry[]): Record<string, string> {
  const [covers, setCovers] = useState<Record<string, string>>({});
  const signature = JSON.stringify(entries.map(e => [e.pluginId, e.mediaId, e.item.cover || e.item.backdrop]));
  useEffect(() => {
    let live = true;
    const sessions: string[] = [];
    setCovers({});
    const groups = new Map<string, { assets: NonNullable<LibraryEntry["item"]["cover"]>[]; keys: string[] }>();
    for (const entry of entries) {
      const asset = entry.item.cover || entry.item.backdrop;
      if (!asset) continue;
      const group = groups.get(entry.pluginId) || { assets: [], keys: [] };
      group.assets.push(asset);
      group.keys.push(libraryKey(entry.pluginId, entry.mediaId));
      groups.set(entry.pluginId, group);
    }
    void (async () => {
      const next: Record<string, string> = {};
      await Promise.all([...groups].map(async ([pluginId, group]) => {
        for (let start = 0; start < group.assets.length; start += 200) {
          try {
            const result = await fetchAssetUrls(pluginId, group.assets.slice(start, start + 200), undefined, 256);
            if (!live) { for (const id of result.sessions) releaseMedia(id); return; }
            sessions.push(...result.sessions);
            result.urls.forEach((url, index) => { next[group.keys[start + index]] = url; });
          } catch { /* 单个片源失败时保留占位图 */ }
        }
      }));
      if (live) setCovers(next);
    })();
    return () => { live = false; for (const id of sessions) releaseMedia(id); };
  }, [signature]);
  return covers;
}

/** 片库/会话只接受 http(s) 资源；data URL 封面交给直存的 poster。 */
const httpAsset = (value: ImageRef | undefined): ImageRef | undefined => {
  const url = typeof value === "string" ? value : value?.url;
  return url && (url.startsWith("https://") || url.startsWith("http://")) ? value : undefined;
};

function DownloadCard({ group, cover, open }: { group: DownloadGroup; cover?: string; open: () => void }) {
  /* 优先用插件封面的高清代理图（与插件页同源）；旧记录没有可用引用时退回下载时保存的 data URL。 */
  const image = cover || group.poster;
  /* 与插件页的片库卡片同源：同样的海报尺寸、圆角和字号，按钮不带背景或内边距。 */
  return <article className="hpp-local-entry">
    <button className="hpp-library-cover" onClick={open}>
      <div className="hpp-poster">{image ? <img src={image} alt="" loading="lazy"/> : <span>{group.title.slice(0, 2)}</span>}</div>
      <h3>{group.title}</h3>
    </button>
  </article>;
}

/** 下载海报墙按片源批量取封面：逐张建会话会在下载很多时触发媒体会话数超限。 */
function useDownloadCovers(groups: DownloadGroup[], request: ReturnType<typeof usePluginRequests>): Record<string, string> {
  const [covers, setCovers] = useState<Record<string, string>>({});
  const [recovered, setRecovered] = useState<Record<string, ImageRef>>({});
  const signature = JSON.stringify(groups.map(group => [group.key, group.pluginId, group.mediaId, group.cover, group.coverRef, group.poster]));
  /* 旧下载记录只存了封面 URL（没有解密参数），代理拿到的是密文；没有海报可退回时向插件补一次详情。 */
  useEffect(() => {
    const legacy = groups.filter(group => !group.coverRef && !group.poster).slice(0, 6);
    if (!legacy.length) return;
    let live = true;
    void (async () => {
      const next: Record<string, ImageRef> = {};
      await Promise.all(legacy.map(async group => {
        try {
          const detail = await request<MediaDetail>("call", { id: group.pluginId, method: "media.getDetail", args: { id: group.mediaId } });
          const asset = httpAsset(detail?.cover);
          if (asset) next[group.key] = asset;
        } catch { /* 来源不可用时保留占位图 */ }
      }));
      if (live && Object.keys(next).length) setRecovered(old => ({ ...old, ...next }));
    })();
    return () => { live = false; };
  }, [signature, request]);
  const requests = useMemo(() => groups.map(group => {
    /* 旧记录里的字符串封面不带变换参数，交给下面的恢复流程或海报兜底。 */
    const asset = httpAsset(group.coverRef) || httpAsset(recovered[group.key]);
    return asset ? { key: group.key, pluginId: group.pluginId, asset } : null;
  }).filter((value): value is { key: string; pluginId: string; asset: ImageRef } => !!value), [signature, recovered]);
  useEffect(() => {
    let live = true;
    const sessions: string[] = [];
    setCovers({});
    const byPlugin = new Map<string, { keys: string[]; assets: ImageRef[] }>();
    for (const item of requests) {
      const bucket = byPlugin.get(item.pluginId) || { keys: [], assets: [] };
      bucket.keys.push(item.key);
      bucket.assets.push(item.asset);
      byPlugin.set(item.pluginId, bucket);
    }
    void (async () => {
      const next: Record<string, string> = {};
      await Promise.all([...byPlugin].map(async ([pluginId, bucket]) => {
        try {
          const result = await fetchAssetUrls(pluginId, bucket.assets, undefined, 256);
          if (!live) { for (const id of result.sessions) releaseMedia(id); return; }
          sessions.push(...result.sessions);
          result.urls.forEach((url, index) => { next[bucket.keys[index]] = url; });
        } catch { /* 单个片源失败时保留占位图 */ }
      }));
      if (live) setCovers(next);
    })();
    return () => { live = false; for (const id of sessions) releaseMedia(id); };
  }, [requests]);
  return covers;
}

function formatBytes(bytes: number) {
  if (!bytes) return "0 B";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 有本地下载时优先离线播放，避免插件不可用时报“调用插件超时”。 */
export function useOfflinePlayback() {
  const host = useHost();
  const [queue, setQueue] = useState<{ items: DownloadRecord[]; initialId: string; initialPosition?: number } | null>(null);
  const play = async (pluginId: string, mediaId: string, episodeId?: string) => {
    try {
      const records = await pluginCommand<DownloadRecord[]>("downloads.list");
      const done = records.filter(record => record.pluginId === pluginId && record.mediaId === mediaId && record.status === "done");
      if (!done.length) return false;
      const target = (episodeId && done.find(record => record.episodeId === episodeId)) || done[0];
      const last = host.library.find(entry => entry.pluginId === pluginId && entry.mediaId === mediaId)?.lastProgress;
      const initialPosition = last && last.episodeId === target.episodeId && last.completed !== true ? last.positionSec : undefined;
      setQueue({ items: done, initialId: target.id, initialPosition });
      return true;
    } catch { return false; }
  };
  return { play, node: queue ? <DownloadPlayer items={queue.items} initialId={queue.initialId} initialPosition={queue.initialPosition} onClose={() => setQueue(null)} /> : null };
}

export default function LibraryPage({ open, manage, settings }: { open: OpenMedia; manage: (id?: string) => void; settings: () => void }) {
  const host = useHost(), request = usePluginRequests(), [kind, setKind] = useState<"favorite" | "cloud" | "history" | "downloads">("favorite");
  const [trackingOnly, setTrackingOnly] = useState(false);
  const [error, setError] = useState(""), [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const visible = host.library.filter(e => kind === "history" ? !!e.lastProgress : trackingOnly ? e.tracking : e.favorite)
    .filter(e => host.isLibraryEntryVisible(e.pluginId))
    .sort((a, b) => kind === "history" ? (b.lastProgress?.at || 0) - (a.lastProgress?.at || 0) : b.updatedAt - a.updatedAt);
  const covers = useLibraryCovers(visible);
  useEffect(() => {
    const refresh = () => void host.refreshLibrary().catch(() => {});
    window.addEventListener("hpp.pullrefresh", refresh);
    return () => window.removeEventListener("hpp.pullrefresh", refresh);
  }, [host]);
  /* 旧片库条目可能没有保存 cover；进入历史时按详情接口补一次并写回片库。 */
  const backfilled = useRef(new Set<string>());
  useEffect(() => {
    if (kind !== "history") return;
    const missing = visible.filter(e => !e.item.cover && !e.item.backdrop).slice(0, 12);
    if (!missing.length) return;
    let live = true;
    void (async () => {
      let changed = false;
      for (const entry of missing) {
        const key = libraryKey(entry.pluginId, entry.mediaId);
        if (backfilled.current.has(key)) continue;
        backfilled.current.add(key);
        try {
          const detail = await request<MediaDetail>("call", { id: entry.pluginId, method: "media.getDetail", args: { id: entry.mediaId } });
          if (!live) return;
          if (detail.cover || detail.backdrop) {
            await pluginCommand("library.put", { pluginId: entry.pluginId, item: { ...entry.item, ...detail } });
            changed = true;
          }
        } catch { /* 单个条目失败不影响其他历史记录 */ }
      }
      if (live && changed) await host.refreshLibrary().catch(() => {});
    })();
    return () => { live = false; };
  }, [kind, visible, request, host]);
  const [downloads, setDownloads] = useState<DownloadRecord[]>([]);
  const [downloadQueue, setDownloadQueue] = useState<{ items: DownloadRecord[]; initialId: string; initialPosition?: number } | null>(null);
  const [selectedDownloadKey, setSelectedDownloadKey] = useState<string | null>(null);
  useEffect(() => {
    if (kind !== "downloads") return;
    let live = true;
    const load = () => void pluginCommand<DownloadRecord[]>("downloads.list").then(records => { if (live) setDownloads(records); }).catch(e => { if (live) setError(pluginError(e)); });
    load();
    const timer = window.setInterval(load, 1500);
    return () => { live = false; window.clearInterval(timer); };
  }, [kind]);
  const playDownload = (record: DownloadRecord, initialPosition?: number) => {
    const group = groupDownloads(visibleDownloads).find(value => value.key === `${record.pluginId}:${record.mediaId}`);
    if (group) setDownloadQueue({ items: group.items, initialId: record.id, initialPosition });
    else setError("下载记录不完整");
  };
  const retryDownload = async (record: DownloadRecord) => {
    try {
      await pluginCommand("downloads.start", {
        pluginId: record.pluginId, mediaId: record.mediaId, episodeId: record.episodeId,
        playlistId: record.playlistId, title: record.title, mediaTitle: record.mediaTitle,
        episodeLabel: record.episodeLabel, episodeIndex: record.episodeIndex, poster: record.poster, cover: record.coverRef || record.cover,
        streamIndex: record.streamIndex, serverId: record.serverId, resolverId: record.resolverId,
        resolverHost: record.resolverHost, resolverStreamIndex: record.resolverStreamIndex,
        resolverServers: record.resolverServers, autoQuality: record.autoQuality, quality: record.quality,
      });
      await pluginCommand("downloads.remove", { id: record.id });
      setDownloads(old => old.filter(item => item.id !== record.id));
    } catch (e) { setError(pluginError(e)); }
  };
  const removeDownload = async (record: DownloadRecord) => {
    if (!window.confirm(`删除下载「${record.title}」？`)) return;
    try { await pluginCommand("downloads.remove", { id: record.id }); setDownloads(old => old.filter(item => item.id !== record.id)); }
    catch (e) { setError(pluginError(e)); }
  };
  const pauseDownload = async (record: DownloadRecord) => { try { await pluginCommand("downloads.pause", { id: record.id }); } catch (e) { setError(pluginError(e)); } };
  const resumeDownload = async (record: DownloadRecord) => { try { await pluginCommand("downloads.resume", { id: record.id }); } catch (e) { setError(pluginError(e)); } };
  const visibleDownloads = downloads.filter(record => host.isLibraryEntryVisible(record.pluginId));
  const downloadGroups = groupDownloads(visibleDownloads);
  const downloadCovers = useDownloadCovers(downloadGroups, request);
  const offline = useOfflinePlayback();
  const selectedDownloadGroup = selectedDownloadKey ? downloadGroups.find(group => group.key === selectedDownloadKey) || null : null;
  const selectedDownloads = selectedDownloadGroup?.items || [];
  const selectedDone = selectedDownloads.filter(item => item.status === "done");
  const selectedCover = selectedDownloadGroup ? downloadCovers[selectedDownloadGroup.key] || selectedDownloadGroup.poster : undefined;
  const selectedEntry = selectedDownloadGroup ? host.library.find(entry => entry.pluginId === selectedDownloadGroup.pluginId && entry.mediaId === selectedDownloadGroup.mediaId) : undefined;
  const selectedPlugin = selectedDownloadGroup ? host.plugins.find(plugin => plugin.meta.id === selectedDownloadGroup.pluginId) : undefined;
  const selectedLive = selectedPlugin && selectedDownloadGroup ? peekMetadata<MediaDetail>(selectedPlugin, "media.getDetail", { id: selectedDownloadGroup.mediaId }) : undefined;
  const selectedSummary = selectedDownloadGroup ? `${selectedDone.length} / ${selectedDownloadGroup.items.length} 集已下载 · ${formatBytes(selectedDownloadGroup.items.reduce((sum, item) => sum + item.bytes, 0))}` : "";
  const selectedItem: MediaItem | null = selectedDownloadGroup ? {
    ...(selectedEntry?.item || {}),
    ...(selectedLive || {}),
    id: selectedDownloadGroup.mediaId, title: selectedDownloadGroup.title, episodeCount: selectedDownloadGroup.items.length,
    description: selectedEntry?.item.description || selectedLive?.description || selectedSummary,
  } : null;
  /* library.put 会整体替换条目，收藏时保留缓存里的海报，且只写 http(s) 封面。 */
  const selectedFavoriteItem: MediaItem | null = selectedItem ? { ...selectedItem, cover: httpAsset(selectedItem.cover), backdrop: httpAsset(selectedItem.backdrop) } : null;
  const lastWatched = selectedEntry?.lastProgress?.episodeId;
  const resumeTarget = (lastWatched ? selectedDone.find(record => record.episodeId === lastWatched) : undefined) || selectedDone[0];
  /* 下载播放的进度写入片库后，切到历史分栏时重新读取一次，避免列表停留在旧的 lastProgress。 */
  useEffect(() => { if (kind === "history") void host.refreshLibrary().catch(() => {}); }, [kind]);
  useEffect(() => { if (kind !== "downloads") setSelectedDownloadKey(null); }, [kind]);
  const checkUpdates = async () => {
    setBusy(true); setError(""); setNotice(""); let count = 0;
    try {
      for (const source of host.sources.filter(p => p.methods.includes("updates.check"))) {
        const entries = host.library.filter(e => e.pluginId === source.meta.id && e.tracking);
        for (let i = 0; i < entries.length; i += 50) {
          const batch = entries.slice(i, i + 50);
          try {
            const results = await request<{ mediaId: string; latestLabel?: string; episodeCount?: number; updatedAt?: number }[]>("call", { id: source.meta.id, method: "updates.check", args: { items: batch.map(e => ({ mediaId: e.mediaId, episodeCount: e.item.episodeCount, updatedAt: e.item.updatedAt })) } });
            for (const result of results) {
              const entry = batch.find(e => e.mediaId === result.mediaId); if (!entry) continue;
              await pluginCommand("library.put", { pluginId: source.meta.id, item: { ...entry.item, episodeCount: result.episodeCount ?? entry.item.episodeCount, updatedAt: result.updatedAt ?? entry.item.updatedAt }, latestLabel: result.latestLabel || "有更新" }); count++;
            }
          } catch (e) { setError(`${source.meta.name}：${pluginError(e)}`); }
        }
      }
      await host.refreshLibrary(); setNotice(`已检查追更，${count} 部作品有变化`);
    } finally { setBusy(false); }
  };
  const accounts = host.sources.filter(p => p.methods.includes("auth.getProfile") || p.methods.includes("library.listMedia"));
  return <><div className="hpp-page hpp-library-page"><header className="shrink-0 px-4 pb-2 flex items-center" style={{paddingTop:"calc(var(--sat,0px) + 14px)"}}><h1 className="text-[24px] font-bold text-on leading-none">我的片库</h1><button aria-label="设置" onClick={settings} className="ml-auto w-9 h-9 rounded-full bg-s3 flex items-center justify-center"><ISettings size={17}/></button></header><div className="hpp-scroll"><div className="hpp-content">
    <button className="hpp-library-plugins" onClick={() => manage()}><span className="hpp-plugin-icon"><ICpu size={24}/></span><span><strong>插件中心</strong><small>管理片源、导入插件与账号登录</small></span><IChevR size={18}/></button>
    <nav className="hpp-library-tabs" aria-label="片库分栏">{([["favorite","收藏",IStar],["cloud","来自片源",IUser],["history","历史",IHist],["downloads","下载",IDownload]] as const).map(([id,label,Icon])=><button key={id} aria-pressed={kind===id} onClick={()=>setKind(id)}><Icon size={18}/>{label}</button>)}</nav>
    <Notice error={error || host.error}/>{notice && <p role="status">{notice}</p>}
    {kind === "downloads" ? <>
      <div className="hpp-library-toolbar"><span>{downloadGroups.length} 部作品 · 本地离线</span></div>
      <section className="hpp-local-library">{downloadGroups.map(group => <DownloadCard key={group.key} group={group} cover={downloadCovers[group.key]} open={() => { setError(""); setSelectedDownloadKey(group.key); }}/>)}</section>
      {!downloadGroups.length && <div className="hpp-empty"><IDownload size={36}/><h2>还没有下载</h2><p>在作品详情页打开下载，选择本页剧集。</p></div>}
    </> : kind === "cloud" ? <><p className="hpp-library-caption">登录各片源，查看它们的收藏与观看记录。</p>{accounts.map(p=><Account key={p.meta.id+p.revision} plugin={p} open={open} manage={()=>manage(p.meta.id)}/>)}{!accounts.length&&<div className="hpp-empty"><IUser size={36}/><h2>还没有可用的片源账号</h2><p>添加支持账号或云端片库的数据源后，即可在这里查看。</p><button onClick={()=>manage()}>前往插件中心</button></div>}</> : <>
      <div className="hpp-library-toolbar"><span>{visible.length} 部作品 · 仅保存在本机</span>{kind==="favorite"?<><button aria-pressed={trackingOnly} onClick={()=>setTrackingOnly(v=>!v)}>只看追更</button>{trackingOnly&&<button disabled={busy} onClick={()=>void checkUpdates()}>检查追更</button>}</>:<button disabled={!visible.length} onClick={()=>{if(window.confirm("清空本机观看历史？收藏不会被删除。"))void pluginCommand("library.history.clear").then(host.refreshLibrary).catch(e=>setError(pluginError(e)));}}>清空观看历史</button>}</div>
      <section className={"hpp-local-library"+(kind==="history"?" library-history":"")}>{visible.map(entry=><LibraryCard key={libraryKey(entry.pluginId,entry.mediaId)} entry={entry} open={open} history={kind==="history"} playOffline={offline.play} fail={setError} cover={covers[libraryKey(entry.pluginId,entry.mediaId)]}/>)}</section>
      {!visible.length&&<div className="hpp-empty">{kind==="history"?<IHist size={38}/>:<IStar size={38}/>}<h2>{kind==="history"?"你的下一段故事，从这里继续":trackingOnly?"还没有追更作品":"把喜欢的作品，留在这里"}</h2><p>{kind==="history"?"播放过的作品与观看进度会自动保存。":"在播放器或作品详情中收藏，无需登录。"}</p></div>}
    </>}
  </div></div></div>
  {selectedDownloadGroup && selectedItem && <MediaDetailSheet item={selectedItem} poster={selectedCover}
    source={`${host.plugins.find(plugin => plugin.meta.id === selectedDownloadGroup.pluginId)?.meta.name || selectedDownloadGroup.pluginId} · 本地下载`}
    favorite={!!selectedEntry?.favorite}
    onFavorite={() => { if (selectedFavoriteItem) void host.put(selectedDownloadGroup.pluginId, selectedFavoriteItem, { favorite: !selectedEntry?.favorite }).catch(e => setError(pluginError(e))); }}
    onClose={() => setSelectedDownloadKey(null)}
    onPlay={() => { const last = selectedEntry?.lastProgress; if (resumeTarget) { setSelectedDownloadKey(null); playDownload(resumeTarget, last && last.episodeId === resumeTarget.episodeId && last.completed !== true ? last.positionSec : undefined); } }}
    playLabel={resumeTarget ? (lastWatched ? "继续播放" : "播放") : "暂无可播放剧集"}
    busy={!selectedDone.length} error={error} onRetry={() => setError("")}>
    <div className="hg-episode-picker">
      <div className="hg-section-title"><h3>剧集</h3><span>共 {selectedDownloads.length} 集</span></div>
      <div className="hpp-episodes">{selectedDownloads.map((record, position) => {
        const status = record.status === "done" ? "" : record.status === "downloading" ? "下载中" : record.status === "paused" ? "已暂停" : record.status === "queued" ? "等待" : record.status === "failed" ? "失败" : record.status;
        return <button key={record.id} type="button" disabled={record.status !== "done"} onClick={() => { setSelectedDownloadKey(null); const last = selectedEntry?.lastProgress; playDownload(record, last && last.episodeId === record.episodeId && last.completed !== true ? last.positionSec : undefined); }} title={record.episodeLabel || record.title}>
          {record.episodeIndex ?? position + 1}{status && <small>{status}</small>}
        </button>;
      })}</div>
    </div>
    <div className="hg-detail-secondary"><details><summary>下载管理</summary>
      <div className="hpp-download-episodes-list">{selectedDownloads.map(record => <div key={record.id} className="hpp-download-episode">
        <button disabled={record.status !== "done"} onClick={() => { setSelectedDownloadKey(null); const last = selectedEntry?.lastProgress; playDownload(record, last && last.episodeId === record.episodeId && last.completed !== true ? last.positionSec : undefined); }}>{record.episodeLabel || record.title}</button>
        <small>{record.status === "done" ? formatBytes(record.bytes) : record.status === "downloading" ? `${record.done}/${record.total || "?"} · ${formatBytes(record.bytes)}` : record.status === "paused" ? `已暂停 · ${formatBytes(record.bytes)}` : record.status === "queued" ? "等待下载" : record.status === "failed" ? (record.error || "下载失败") : record.status}</small>
        {record.total > 0 && <progress max={record.total} value={record.done}/>}
        {record.status === "downloading" && <button onClick={() => void pauseDownload(record)}>暂停</button>}
        {record.status === "paused" && <button onClick={() => void resumeDownload(record)}>继续</button>}
        {record.status === "failed" && <button onClick={() => void retryDownload(record)}>重试</button>}
        <button className="hpp-danger" onClick={() => void removeDownload(record)}>删除</button>
      </div>)}</div>
    </details></div>
  </MediaDetailSheet>}
  {downloadQueue && <DownloadPlayer items={downloadQueue.items} initialId={downloadQueue.initialId} initialPosition={downloadQueue.initialPosition} onClose={() => setDownloadQueue(null)} />}
  {offline.node}</>;
}
export function LibraryCard({entry,open,history,fail,cover,playOffline}:{entry:LibraryEntry;open:OpenMedia;history:boolean;fail:(error:string)=>void;cover?:string;playOffline?:(pluginId:string,mediaId:string,episodeId?:string)=>Promise<boolean>}) {
  const [opening,setOpening]=useState(false);
  const activate=()=>{
    if(opening)return;
    setOpening(true);
    void (async()=>{
      const offline=playOffline?await playOffline(entry.pluginId,entry.mediaId,entry.lastProgress?.episodeId).catch(()=>false):false;
      if(!offline){
        if(plugin?.methods.includes("media.getDetail"))open(entry.pluginId,entry.mediaId);
        else fail("来源不可用，且没有本地下载");
      }
      setOpening(false);
    })();
  };
  const host=useHost(),plugin=host.sources.find(p=>p.meta.id===entry.pluginId),installed=host.plugins.find(p=>p.meta.id===entry.pluginId);
  const image=cover,progress=entry.lastProgress;
  return <article className="hpp-local-entry"><button className="hpp-library-cover" aria-label={history ? "继续观看" : "查看作品"} disabled={opening} onClick={activate}><div className="hpp-poster">{image?<img src={image} alt="" loading="lazy"/>:<span>{entry.item.title.slice(0,2)}</span>}<small>{!plugin?"来源不可用":entry.latestLabel|| (history?"继续观看":entry.tracking?"追更中":"已收藏")}</small>{progress?.durationSec&&<progress max={progress.durationSec} value={progress.positionSec}/>}</div><h3>{entry.item.title}</h3></button><p className="hpp-muted">{installed?.meta.name||"来源已移除"}{history&&progress?` · 看到 ${Math.floor(progress.positionSec/60)}:${String(Math.floor(progress.positionSec%60)).padStart(2,"0")}`:""}</p><details><summary aria-label={"管理作品 · "+entry.item.title}>{history?"•••":"管理作品"}</summary>{entry.favorite&&<button onClick={()=>void host.put(entry.pluginId,entry.item,{favorite:false}).catch(e=>fail(pluginError(e)))}>取消本地收藏</button>}{history&&<button onClick={()=>{if(window.confirm(`删除「${entry.item.title}」的观看历史？`))void pluginCommand("library.progress.remove",{pluginId:entry.pluginId,mediaId:entry.mediaId}).then(()=>host.refreshLibrary()).catch(e=>fail(pluginError(e)));}}>删除这条历史</button>}<AssociatedSources entry={entry} open={open}/></details></article>;
}
function AssociatedSources({ entry, open }: { entry: LibraryEntry; open: OpenMedia }) {
  const host = useHost(), request = usePluginRequests(), [expanded, setExpanded] = useState(false);
  const [sources, setSources] = useState<LibraryEntry[]>([]), [error, setError] = useState("");
  useEffect(() => {
    if (!expanded) return;
    let live = true;
    void request<LibraryEntry[]>("library.sources.get", { pluginId: entry.pluginId, mediaId: entry.mediaId }).then(result => { if (live) setSources(result); }).catch(e => { if (live) setError(pluginError(e)); });
    return () => { live = false; request.cancelAll(); };
  }, [expanded, entry.pluginId, entry.mediaId, request]);
  return <div><button aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>关联来源</button>{expanded && <><Notice error={error}/>{sources.filter(e => host.isLibraryEntryVisible(e.pluginId)).map(source => {
    const plugin = host.sources.find(p => p.meta.id === source.pluginId);
    return <p key={libraryKey(source.pluginId, source.mediaId)}><button disabled={!plugin?.methods.includes("media.getDetail")} onClick={() => open(source.pluginId, source.mediaId)}>{source.item.title} · {plugin?.meta.name || source.pluginId}{plugin ? "" : " · 来源不可用"}</button></p>;
  })}{!sources.length && !error && <p className="hpp-muted">尚未关联其他来源</p>}</>}</div>;
}
function Account({ plugin: p, open, manage }: { plugin: InstalledPlugin; open: OpenMedia; manage: () => void }) {
  const request = usePluginRequests(), epoch = useRef(0);
  const [profile, setProfile] = useState<UserProfile | null>(null), [error, setError] = useState("");
  const avatar = useAssetUrls(p.meta.id, profile?.avatar ? [profile.avatar] : []);
  const getProfile = () => {
    const n = ++epoch.current;
    if (p.methods.includes("auth.getProfile")) void request<UserProfile | null>("call", { id: p.meta.id, method: "auth.getProfile", args: {} }).then(r => { if (n === epoch.current) setProfile(r); }).catch(e => { if (n === epoch.current) setError(pluginError(e)); });
  };
  useEffect(() => { getProfile(); return () => { epoch.current++; }; }, [p.meta.id]);
  useEffect(() => onPluginAuthFailure(f => { if (f.id === p.meta.id) { epoch.current++; setProfile(null); if (!f.silent) setError(f.message); } }), [p.meta.id]);
  useEffect(() => onPluginAuthSuccess(id => { if (id === p.meta.id) { setError(""); getProfile(); } }), [p.meta.id]);
  return <section className="hpp-account"><div className="hpp-section-title"><h3>{p.meta.name}</h3><button onClick={manage}>账号与操作</button></div><Notice error={error}/>{profile ? <div className="hpp-profile">{avatar[0] && <img src={avatar[0]} alt=""/>}<strong>{profile.name}</strong><p>{profile.description}</p></div> : p.methods.includes("auth.getProfile") && <p className="hpp-muted">未登录此插件</p>}
    {p.methods.includes("library.listMedia") && (!p.methods.includes("auth.getProfile") || profile) && <CloudLibrary plugin={p} open={open}/>}
  </section>;
}
