import ProxySettings from "./ProxySettings";
import AdultGateDialog from "./AdultGateDialog";
import { playbackSources, SourcePicker } from "./ImmersiveHome";
import { IBack, IChevR, IGrid, ISettings, IMoon, ISun, IVolMute, IPlayF, IRefresh, ILockF, IHeart, IInfo, IDownload } from "../icons";
import type { ReactNode } from "react";
import { Toggle } from "../components/ui";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { checkAppUpdate, type AppRelease } from "../appUpdates";
import { useStore } from "../store";
import { APP_VERSION } from "../environment";
import { useHost } from "./HostContext";
import { BrowseFrame, Notice, categoryTreeStats, clearCategoryTree } from "./BrowsePages";
import { assetCacheStats, clearAssetCache } from "./MediaCards";
import { clearMediaMetadata, mediaMetadataStats } from "./mediaMetadataCache";
import { clearPageCache, pageCacheStats } from "./usePagedPlugin";
import { clearPlaybackTimings, readPlaybackTimings } from "./playbackTiming";
import { pausePrecache, resumePrecache, startPrecache, usePrecacheState } from "./cacheEngine";
import { pluginCommand, pluginError } from "./client";
import { usePluginRequests } from "./usePluginRequests";
import type { UpdatePolicy } from "./updateClient";
export default function ApplicationSettings({ onBack }: { onBack: () => void }) {
  const app = useStore(), host = useHost(), [error, setError] = useState("");
  const [picker, setPicker] = useState(false);
  const available = playbackSources(host.sources), selected = available.filter(p => host.prefs.homeIds.includes(p.meta.id));
  const visibleLibrary = host.library.filter(e => host.isLibraryEntryVisible(e.pluginId));
  const [cache, setCache] = useState<{ images: number; bytes: number; metadata: number; pages: number; trees: number } | null>(null);
  const [sourceCache, setSourceCache] = useState<Record<string, { images: number; bytes: number; metadata: number; pages: number }>>({});
  const [cacheBusy, setCacheBusy] = useState(false);
  const [adultGateOpen, setAdultGateOpen] = useState(false);
  const versionTaps = useRef(0), versionTapTimer = useRef<number | undefined>(undefined);
  const tapVersion = () => {
    window.clearTimeout(versionTapTimer.current);
    versionTaps.current += 1;
    if (versionTaps.current >= 3) { versionTaps.current = 0; setAdultGateOpen(true); return; }
    versionTapTimer.current = window.setTimeout(() => { versionTaps.current = 0; }, 700);
  };
  const [timings, setTimings] = useState(() => readPlaybackTimings());
  const [downloadConcurrency, setDownloadConcurrency] = useState(3);
  const precache = usePrecacheState();
  const watchingRef = useRef(app.watching); watchingRef.current = app.watching;
  const loadCache = async () => {
    const [images, metadata, pages, trees] = await Promise.all([assetCacheStats(), Promise.resolve(mediaMetadataStats()), Promise.resolve(pageCacheStats()), Promise.resolve(categoryTreeStats())]);
    setCache({ images: images.count, bytes: images.bytes, metadata: metadata.count, pages: pages.count, trees: trees.count });
    const per = await Promise.all(host.sources.map(async p => {
      const [a, m, pg] = await Promise.all([assetCacheStats(p.meta.id), Promise.resolve(mediaMetadataStats(p.meta.id)), Promise.resolve(pageCacheStats(p.meta.id))]);
      return [p.meta.id, { images: a.count, bytes: a.bytes, metadata: m.count, pages: pg.count }] as const;
    }));
    setSourceCache(Object.fromEntries(per));
  };
  useEffect(() => { void loadCache(); }, []);
  useEffect(() => { void pluginCommand<{ concurrency: number }>("downloads.config").then(value => setDownloadConcurrency(value.concurrency)).catch(() => {}); }, []);
  const changeDownloadConcurrency = async (value: number) => {
    setDownloadConcurrency(value);
    try { await pluginCommand("downloads.concurrency.set", { concurrency: value }); }
    catch (e) { setError(pluginError(e)); }
  };
  const resetCache = async (pluginId?: string) => {
    if (cacheBusy) return;
    if (!window.confirm(pluginId ? "清除该片源的列表、元数据和海报缓存，并重新加载？" : "清除全部缓存并重新加载？")) return;
    setCacheBusy(true);
    await Promise.all([clearAssetCache(pluginId), Promise.resolve(clearMediaMetadata(pluginId)), Promise.resolve(clearPageCache(pluginId)), Promise.resolve(clearCategoryTree(pluginId))]);
    window.location.reload();
  };
  const request = usePluginRequests(), [resolverPrefs, setResolverPrefs] = useState<Record<string, string>>({}), [clearing, setClearing] = useState(false);
  useEffect(() => { let live = true; void request<Record<string, string>>("resolver.preferences.get").then(p => { if (live) setResolverPrefs(p); }).catch(e => { if (live) setError(pluginError(e)); }); return () => { live = false; }; }, [request]);
  const clearResolver = async (site?: string) => {
    setClearing(true); setError("");
    try {
      await request(site ? "resolver.preferences.set" : "resolver.preferences.clear", site ? { host: site, pluginId: null } : {});
      setResolverPrefs(await request<Record<string, string>>("resolver.preferences.get"));
    } catch (error) { setError(pluginError(error)); } finally { setClearing(false); }
  };
  const updatePolicy = async (changes: Partial<UpdatePolicy>) => {
    setClearing(true); setError("");
    try { await request("updates.policy.set", { ...host.updates.policy, ...changes }); await host.refreshUpdates(); }
    catch (e) { setError(pluginError(e)); } finally { setClearing(false); }
  };
  return <div className="absolute inset-0 bg-bg flex flex-col legacy-settings">
    <div className="shrink-0 relative overflow-hidden bg-s1" style={{paddingTop:"var(--sat, 0px)"}}>
      <div className="absolute inset-0 pointer-events-none" style={{background:"radial-gradient(90% 120% at 100% 0%, var(--p-pc) 0%, transparent 60%)",opacity:.32}}/>
      <div className="relative px-3 pt-2 pb-4"><button onClick={onBack} aria-label="返回" className="w-10 h-10 rounded-full flex items-center justify-center text-on hover:bg-s3 pressable"><IBack size={20}/></button>
        <div className="px-2 mt-1"><div className="flex items-center gap-2"><span className="w-9 h-9 rounded-(--r-sm) bg-pc text-on-pc flex items-center justify-center"><ISettings size={20}/></span><h1 className="text-[24px] font-bold tracking-wide text-on">设置</h1></div><p className="text-[11px] text-mut mt-1">外观 · 播放 · 插件 · 本地数据</p></div>
      </div>
    </div>
    <div className="flex-1 min-h-0 scroll-y px-4 pt-1 pb-10"><div className="max-w-[720px] mx-auto"><Notice error={error||app.error}/>
      {adultGateOpen && <AdultGateDialog onClose={() => setAdultGateOpen(false)} onEnabled={() => { host.setPrefs({ mature: true }); setAdultGateOpen(false); }} />}
      <Section title="外观">
        <Setting icon={<IGrid size={16}/>} title="电视模式" description="放大电视/遥控器下的卡片、按钮和焦点框；Android TV 通常会自动识别"><Toggle label="电视模式" on={host.prefs.tvMode} onChange={tvMode=>host.setPrefs({tvMode})}/></Setting><Setting icon={app.theme==="dark"?<IMoon size={16}/>:<ISun size={16}/>} title="深色外观" description="切换应用的深色与浅色外观"><Toggle label="深色外观" on={app.theme==="dark"} onChange={on=>app.setTheme(on?"dark":"light")}/></Setting></Section>
      <Section title="播放">
        <button className="w-full text-left" onClick={()=>setPicker(true)} aria-haspopup="dialog"><Setting icon={<IGrid size={16}/>} title="首页播放片源" description={host.prefs.homeMode==="all"?`全部片源 · ${available.length} 个`:host.prefs.homeMode==="single"?selected[0]?.meta.name||"尚未选择片源":`已选择 ${selected.length} 个片源`}><IChevR size={15}/></Setting></button>
        <Setting icon={<IVolMute size={16}/>} title="启动时静音" description="每次启动默认静音，下次启动生效"><Toggle label="启动时静音" on={app.muteOnStartup} onChange={app.setMuteOnStartup}/></Setting>
        <Setting icon={<IPlayF size={16}/>} title="默认最高清晰度" description="开启后首次播放自动选择最高 height/bitrate；关闭则使用插件默认流"><Toggle label="默认最高清晰度" on={host.prefs.autoHighestQuality} onChange={autoHighestQuality=>host.setPrefs({autoHighestQuality})}/></Setting>
        <Setting icon={<IPlayF size={16}/>} title="自动播放下一条" description="播完后继续下一集或下一部作品"><Toggle label="自动播放下一条" on={host.prefs.autoNext} onChange={autoNext=>host.setPrefs({autoNext})}/></Setting>
        <Setting icon={<IRefresh size={16}/>} title="播放失败后尝试其他播放流" description="尝试当前来源可用的其他播放流"><Toggle label="播放失败后尝试其他播放流" on={host.prefs.playbackFallback} onChange={playbackFallback=>host.setPrefs({playbackFallback})}/></Setting>
      </Section>
      <Section title="插件与内容">
        <Setting icon={<IRefresh size={16}/>} title="自动选择最快站点" description="探测同一插件内的站点线路，优先使用响应最快的站点"><Toggle label="自动选择最快站点" on={host.prefs.autoEndpointSpeed} onChange={autoEndpointSpeed=>host.setPrefs({autoEndpointSpeed})}/></Setting>
        <Setting icon={<IRefresh size={16}/>} title="启动时自动检查插件更新" description="每次启动时检查一次插件更新"><Toggle label="启动时自动检查插件更新" on={host.updates.policy.checkOnStartup} disabled={clearing} onChange={checkOnStartup=>void updatePolicy({checkOnStartup})}/></Setting>
        <Setting icon={<IGrid size={16}/>} title="自动安装插件更新" description="在当前播放结束后安装更高版本"><Toggle label="自动安装插件更新" on={host.updates.policy.autoInstall} disabled={clearing} onChange={autoInstall=>void updatePolicy({autoInstall})}/></Setting>
      </Section>
      <Section title="本地数据"><Setting icon={<IHeart size={16}/>} title="我的片库" description={`${visibleLibrary.filter(e=>e.favorite).length} 部收藏 · ${visibleLibrary.filter(e=>e.lastProgress).length} 条观看记录`}/>
        <details className="px-3.5 py-3 hpp-resolver-preferences" aria-label="解析器站点偏好"><summary className="text-[12.5px] cursor-pointer">解析器站点偏好</summary><div className="mt-3 text-xs text-mut">
          {Object.entries(resolverPrefs).map(([site,id])=><div className="flex gap-2 py-2" key={site}><span className="flex-1 break-all">{site} · {host.plugins.find(p=>p.meta.id===id)?.meta.name||id}</span><button aria-label={`忘记 ${site} 的解析器`} disabled={clearing} onClick={()=>void clearResolver(site)}>忘记</button></div>)}
          {!Object.keys(resolverPrefs).length&&<p>暂无记住的站点。</p>}<button className="mt-3 text-primary" disabled={clearing||!Object.keys(resolverPrefs).length} onClick={()=>void clearResolver()}>清空解析器偏好</button>
        </div></details>
      </Section>
      <Section title="预缓存">
        <Setting icon={<IRefresh size={16}/>} title="启动后自动预缓存" description="关闭后仅在设置里手动开始，避免首屏和播放被后台任务抢占"><Toggle label="启动后自动预缓存" on={host.prefs.autoPrecache} onChange={autoPrecache=>host.setPrefs({autoPrecache})}/></Setting>
        <Setting icon={<IRefresh size={16}/>} title="海报数据缓存" description="把海报转成 data URL 持久化；首次加载会多一次请求和写入，关闭可优先速度"><Toggle label="海报数据缓存" on={host.prefs.autoImageCache} onChange={autoImageCache=>host.setPrefs({autoImageCache})}/></Setting>
        <Setting icon={<IRefresh size={16}/>} title="影片元数据与海报" description={precache.running ? `${precache.done}/${precache.total || "?"} · ${precache.current}${precache.errors ? ` · ${precache.errors} 个失败` : ""}` : precache.current}>
          <button disabled={cacheBusy} onClick={() => precache.running ? (precache.paused ? resumePrecache() : pausePrecache()) : startPrecache(host.sources, { shouldPause: () => watchingRef.current })}>
            {precache.running ? precache.paused ? "继续" : "暂停" : "开始预缓存"}
          </button>
        </Setting>
        {precache.running && <progress max={Math.max(1, precache.total)} value={precache.done} style={{ width: "100%" }} />}
      </Section>

      <Section title="下载">
        <Setting icon={<IDownload size={16}/>} title="同时下载数量" description="1–10，默认 3；同时下载多个分片可提高速度">
          <select value={downloadConcurrency} onChange={event => void changeDownloadConcurrency(Number(event.target.value))} aria-label="同时下载数量">
            {Array.from({ length: 10 }, (_, index) => index + 1).map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </Setting>
        <Setting icon={<IDownload size={16}/>} title="后台下载" description="App 在后台且系统未挂起进程时继续下载；iOS 挂起后需回到前台继续"/>
      </Section>

      <Section title="播放诊断">
        <details className="px-3.5 py-3 hpp-playback-diagnostics" aria-label="播放诊断">
          <summary className="text-[12.5px] cursor-pointer">最近播放计时</summary>
          <div className="mt-3 flex gap-2"><button onClick={() => setTimings(readPlaybackTimings())}>刷新</button><button onClick={() => { clearPlaybackTimings(); setTimings([]); }}>清空</button></div>
          <ol className="mt-2 text-[11px] text-mut">
            {timings.slice(-30).map((timing, index) => <li key={`${timing.at}-${index}`}>{timing.phase}{timing.elapsedMs !== undefined ? ` · ${timing.elapsedMs} ms` : ""}</li>)}
            {!timings.length && <li>暂无记录；播放一次后回来查看。</li>}
          </ol>
        </details>
      </Section>

      <Section title="缓存与元数据">
        <Setting icon={<IRefresh size={16}/>} title="本地缓存" description={cache ? `海报 ${cache.images} 张 · ${(cache.bytes/1024/1024).toFixed(1)} MB · 元数据 ${cache.metadata} 条 · 列表 ${cache.pages} 页 · 分类树 ${cache.trees} 个` : "正在统计…"}>
          <button disabled={cacheBusy} onClick={() => void loadCache()}>刷新统计</button>
        </Setting>
        {host.sources.map(p => { const sc = sourceCache[p.meta.id]; return <Setting key={p.meta.id} icon={<IGrid size={16}/>} title={p.meta.name} description={sc ? `海报 ${sc.images} 张 · ${(sc.bytes/1024/1024).toFixed(1)} MB · 元数据 ${sc.metadata} 条 · 列表 ${sc.pages} 页` : "正在统计…"}>
          <button disabled={cacheBusy} onClick={() => void resetCache(p.meta.id)}>重新加载</button>
        </Setting>; })}
        <Setting icon={<IRefresh size={16}/>} title="全部缓存" description="清除所有片源的海报、元数据和页面缓存">
          <button disabled={cacheBusy} onClick={() => void resetCache()}>清除并重载</button>
        </Setting>
      </Section>
      <Section title="网络"><ProxySettings/><Setting icon={<ILockF size={16}/>} title="严格安全模式" description="用于插件与媒体请求。自建服务需要访问局域网时可关闭。"><Toggle label="严格安全模式" on={app.strictSecurity} disabled={!app.strictSecurityReady||app.securityPending} onChange={on=>void app.setStrictSecurity(on).catch(e=>setError(pluginError(e)))}/></Setting></Section>
      <Section title="关于"><Setting icon={<IInfo size={16}/>} title={`果粉播放器 ${APP_VERSION}`} description="由用户自行导入内容源与解析器的插件视频播放器" onTitleClick={tapVersion}>{host.prefs.mature && <button onClick={() => host.setPrefs({ mature: false })}>关闭成人内容</button>}</Setting><AppUpdateSetting/></Section>
    </div></div>
    {picker&&<SourcePicker plugins={available} close={()=>setPicker(false)} manage={()=>app.push({kind:"plugins"})}/>}
  </div>;
}

function AppUpdateSetting() {
  const [checking, setChecking] = useState(false), [opening, setOpening] = useState(false);
  const [message, setMessage] = useState("手动检查 GitHub 正式 Release"), [error, setError] = useState("");
  const [release, setRelease] = useState<AppRelease | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);
  const check = async () => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setChecking(true); setError(""); setRelease(null); setMessage("正在检查更新…");
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const result = await checkAppUpdate(APP_VERSION, controller.signal);
      if (active.current !== controller) return;
      setRelease(result);
      setMessage(result ? result.available ? `发现新版本 ${result.tag}` : `暂无更新 · 最新发布 ${result.tag}` : "暂无正式发布版本");
    } catch (e) {
      if (active.current !== controller) return;
      setMessage("检查未完成");
      setError(controller.signal.aborted ? "检查超时，请重试" : e instanceof Error ? e.message : "检查更新失败，请重试");
    } finally {
      window.clearTimeout(timeout);
      if (active.current === controller) { active.current = null; setChecking(false); }
    }
  };
  const open = async () => {
    if (!release || opening) return;
    setOpening(true); setError("");
    try { await invoke<void>("open_url", { url: release.url }); }
    catch { setError("无法打开浏览器，请重试"); }
    finally { setOpening(false); }
  };
  return <div>
    <Setting icon={<IRefresh size={16}/>} title="检查更新" description={<span role="status">{message}</span>}>
      <div className="flex flex-col items-end gap-2 text-[12px] text-primary">
        {release?.available && <button className="pressable disabled:opacity-50" disabled={opening || checking} onClick={() => void open()}>{opening ? "正在打开…" : "前往 Release"}</button>}
        <button className="pressable disabled:opacity-50" disabled={checking || opening} onClick={() => void check()}>{checking ? "检查中…" : release ? "重新检查" : "检查更新"}</button>
      </div>
    </Setting>
    {error && <div className="px-3.5 pb-3"><Notice error={error}/></div>}
  </div>;
}

// Reused Settings row/section structure from 5f88442.
function Section({title,children}:{title:string;children:ReactNode}) {return <><h2 className="text-[10.5px] font-semibold text-dim tracking-wide px-1 mt-4 mb-1.5">{title}</h2><section className="rounded-(--r-md) bg-s2 divide-y divide-s3">{children}</section></>;}
function Setting({icon,title,description,children,onTitleClick}:{icon:ReactNode;title:string;description:ReactNode;children?:ReactNode;onTitleClick?:()=>void}) {return <div className="flex items-center gap-3 px-3.5 py-3"><span className="shrink-0 w-8 h-8 rounded-full bg-s3 flex items-center justify-center text-primary">{icon}</span><div className="flex-1 min-w-0"><div className="text-[12.5px] text-on">{onTitleClick ? <button type="button" className="text-left select-none" onClick={onTitleClick}>{title}</button> : title}</div><div className="text-[10.5px] text-mut">{description}</div></div><div className="shrink-0 flex">{children}</div></div>;}
