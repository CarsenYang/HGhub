import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { libraryKey, useHost } from "./HostContext";
import { EmptySources, HomeSource, Notice, type OpenMedia } from "./BrowsePages";
import { playbackSources, SourcePicker } from "./ImmersiveHome";
import { LibraryCard, useLibraryCovers, useOfflinePlayback } from "./LibraryPage";
import MediaCards from "./MediaCards";
import { PageLoadMore, usePagedPlugin } from "./usePagedPlugin";
import { usePluginRequests } from "./usePluginRequests";
import { pluginError, type InstalledPlugin } from "./client";
import type { Category, MediaItem } from "./protocol";
import { IGrid, IRefresh } from "../icons";

/** 首页：继续观看 + 按片源分组的推荐海报流。 */
export default function HomePage({ open, manage }: { open: OpenMedia; manage: (id?: string) => void }) {
  const app = useStore(), host = useHost(), offline = useOfflinePlayback();
  const [picker, setPicker] = useState(false), [refresh, setRefresh] = useState(0), [refreshing, setRefreshing] = useState(false), [error, setError] = useState("");
  const available = playbackSources(host.sources);
  const chosen = useMemo(() => {
    const selected = host.prefs.homeMode === "all"
      ? available
      : host.prefs.homeIds.flatMap(id => available.find(p => p.meta.id === id) || []);
    return selected.slice(0, host.prefs.homeMode === "single" ? 1 : undefined);
  }, [available, host.prefs.homeMode, host.prefs.homeIds]);
  const sectionSources = chosen.filter(p => p.methods.includes("home.getSections"));
  const feedSources = chosen.filter(p => !p.methods.includes("home.getSections") && p.methods.includes("feed.list"));
  const catalogSources = chosen.filter(p => !p.methods.includes("home.getSections") && !p.methods.includes("feed.list") && p.methods.includes("catalog.list"));
  const continueWatching = host.library
    .filter(e => !!e.lastProgress)
    .filter(e => host.sources.some(p => p.meta.id === e.pluginId))
    .filter(e => host.isLibraryEntryVisible(e.pluginId))
    .sort((a, b) => (b.lastProgress?.at || 0) - (a.lastProgress?.at || 0))
    .slice(0, 8);
  const covers = useLibraryCovers(continueWatching);
  const noPlaybackSources = host.ready && host.plugins.length > 0 && !available.length;
  const refreshAll = () => {
    if (refreshing) return;
    setRefreshing(true); setError("");
    setRefresh(n => n + 1);
    void host.refreshLibrary().catch(e => setError(pluginError(e))).finally(() => { window.setTimeout(() => setRefreshing(false), 1200); });
  };
  return <div className="hpp-page hpp-home-page">
    <header className="hpp-home-heading">
      <div><h1>首页</h1><p>{chosen.length ? `${chosen.length} 个片源` : "继续观看与推荐"}</p></div>
      <div className="hpp-home-tools">
        <button onClick={refreshAll} disabled={refreshing} aria-label={refreshing ? "正在刷新首页" : "刷新首页"} className={refreshing ? "is-refreshing" : undefined}><IRefresh size={17}/></button>
        {refreshing && <span className="hpp-refresh-status" role="status">正在刷新…</span>}
        <button onClick={() => setPicker(true)} aria-haspopup="dialog"><IGrid size={16}/><span>片源</span></button>
      </div>
    </header>
    <div className="hpp-scroll">
      <div className="hpp-content">
        <Notice error={error || host.error}/>
        {!host.ready ? <div className="hpp-skeleton" aria-label="正在加载首页"/> : !available.length ? (
          noPlaybackSources
            ? <div className="hpp-empty"><h2>没有可显示的片源</h2><p>片源可能未启用，或当前被成人内容设置隐藏。</p><div className="flex gap-2"><button onClick={() => manage()}>管理插件</button><button onClick={() => app.push({ kind: "settings" })}>打开设置</button></div></div>
            : <EmptySources manage={() => manage()}/>
        ) : <>
          {!!continueWatching.length && <section className="hpp-continue" aria-label="继续观看">
            <div className="hpp-section-title"><h2>继续观看</h2></div>
            <div className="hpp-continue-strip">{continueWatching.map(entry => <LibraryCard key={libraryKey(entry.pluginId, entry.mediaId)} entry={entry} open={open} history playOffline={offline.play} fail={setError} cover={covers[libraryKey(entry.pluginId, entry.mediaId)]}/>)}</div>
          </section>}
          {!chosen.length
            ? <div className="hpp-empty"><h2>还没有选择首页片源</h2><p>选择一个片源，首页会展示它的推荐内容。</p><button onClick={() => setPicker(true)}>选择片源</button></div>
            : <>
              {sectionSources.map(plugin => <HomeSource key={plugin.meta.id + plugin.revision} plugin={plugin} open={open} openSection={(pluginId, sectionId, title) => app.push({ kind: "section", pluginId, sectionId, title })} refreshToken={refresh}/>)}
              {feedSources.map(plugin => <HomeFeedSource key={plugin.meta.id + plugin.revision} plugin={plugin} open={open} refreshToken={refresh}/>)}
              {catalogSources.map(plugin => <HomeCatalogSource key={plugin.meta.id + plugin.revision} plugin={plugin} open={open} refreshToken={refresh}/>)}
            </>}
        </>}
      </div>
    </div>
    {picker && <SourcePicker plugins={available} close={() => setPicker(false)} manage={() => { setPicker(false); manage(); }}/>}
    {offline.node}
  </div>;
}

function HomeFeedSource({ plugin, open, refreshToken }: { plugin: InstalledPlugin; open: OpenMedia; refreshToken: number }) {
  const list = usePagedPlugin<MediaItem>({ plugin, method: "feed.list", limit: 20 });
  const lastRefresh = useRef(refreshToken);
  useEffect(() => { if (lastRefresh.current !== refreshToken) { lastRefresh.current = refreshToken; list.refresh(); } }, [refreshToken]);
  return <section className="hpp-home-source" aria-label={`${plugin.meta.name}的信息流`}>
    <div className="hpp-section-title"><h2>{plugin.meta.name}<small>信息流</small></h2></div>
    <Notice error={list.error || list.warning}/>
    {list.error && <button onClick={list.retry}>重试 {plugin.meta.name}</button>}
    {list.busy && !list.page ? <div className="hpp-skeleton" aria-label="正在加载信息流"/> : <MediaCards pluginId={plugin.meta.id} items={list.page?.items || []} open={item => open(plugin.meta.id, item.id)}/>}
    <PageLoadMore next={list.page?.next} busy={list.busy} error={list.error} more={list.more}/>
  </section>;
}

function HomeCatalogSource({ plugin, open, refreshToken }: { plugin: InstalledPlugin; open: OpenMedia; refreshToken: number }) {
  const request = usePluginRequests();
  const [category, setCategory] = useState(""), [treeError, setTreeError] = useState(""), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setCategory(""); setTreeError("");
    void request<Category[]>("call", { id: plugin.meta.id, method: "catalog.getCategories", args: {} }).then(categories => {
      if (!live) return;
      const id = categories[0]?.children?.[0]?.id || categories[0]?.id || "";
      if (id) setCategory(id); else setTreeError("该片源还没有可用分类");
    }).catch(e => { if (live) setTreeError(pluginError(e)); });
    return () => { live = false; request.cancelAll(); };
  }, [plugin.meta.id, plugin.revision, attempt, request]);
  const list = usePagedPlugin<MediaItem>({ plugin, method: "catalog.list", args: { categoryId: category }, limit: 20, enabled: !!category });
  const lastRefresh = useRef(refreshToken);
  useEffect(() => { if (lastRefresh.current !== refreshToken) { lastRefresh.current = refreshToken; list.refresh(); } }, [refreshToken]);
  return <section className="hpp-home-source" aria-label={`${plugin.meta.name}的分类`}>
    <div className="hpp-section-title"><h2>{plugin.meta.name}<small>分类</small></h2></div>
    <Notice error={treeError || list.error || list.warning}/>
    {treeError && <button onClick={() => setAttempt(n => n + 1)}>重试分类</button>}
    {list.error && <button onClick={list.retry}>重试 {plugin.meta.name}</button>}
    {list.busy && !list.page ? <div className="hpp-skeleton" aria-label="正在加载分类"/> : <MediaCards pluginId={plugin.meta.id} items={list.page?.items || []} open={item => open(plugin.meta.id, item.id)}/>}
    <PageLoadMore next={list.page?.next} busy={list.busy} error={list.error} more={list.more}/>
  </section>;
}
