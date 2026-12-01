import { useEffect, useRef, useState } from "react";
import { useStore, type Tab } from "./store";
import { isMobile } from "./environment";
import { DesktopRail, DesktopTitleBar } from "./components/DesktopChrome";
import ResizeHandles from "./components/ResizeHandles";
import Plugins from "./pages/Plugins";
import { HostProvider, useHost } from "./plugins/HostContext";
import { BrowseFrame, PluginRecommendations, PluginCategory, PluginSearch, clearCategoryTree } from "./plugins/BrowsePages";
import PluginMediaDetail from "./plugins/PluginMediaDetail";
import LibraryPage from "./plugins/LibraryPage";
import ApplicationSettings from "./plugins/ApplicationSettings";
import SectionPage from "./plugins/SectionPage";
import LivePage from "./plugins/LivePage";
import ArticlePage, { ArticleList } from "./plugins/ArticlePage";
import FeedPage from "./plugins/FeedPage";
import type { SourceStart } from "./plugins/sourceMatching";
import { pendingUpdates } from "./plugins/updateClient";
import "./plugins/plugins.css";
import "./plugins/shell.css";
import "./plugins/legacy-adapter.css";
import "./plugins/refined-search.css";
import "./plugins/refined-pages.css";
import "./plugins/watch-experience.css";
import "./plugins/tv.css";
import HomePage from "./plugins/HomePage";
import { runBack } from "./back";
import { addPluginListener, invoke } from "@tauri-apps/api/core";
import { detectTv, useTvNavigation } from "./tv";
const scrollPositions = new Map<string, number>();
export default function App() { return <HostProvider><Application/></HostProvider>; }
function Application() {
  const app=useStore(),host=useHost(),[collapsed,setCollapsed]=useState(false),top=app.stack[app.stack.length-1];
  const tv = host.prefs.tvMode || detectTv();
  useTvNavigation(tv);
  useEffect(() => { document.documentElement.classList.toggle("is-tv", tv); return () => document.documentElement.classList.remove("is-tv"); }, [tv]);
  const [refreshEpoch,setRefreshEpoch]=useState(0),[pullDistance,setPullDistance]=useState(0),[refreshing,setRefreshing]=useState(false);
  const pending = pendingUpdates(host.updates).filter(item => host.prefs.mature || !host.plugins.find(p => p.meta.id === item.id)?.meta.mature);
  const backRef=useRef(()=>{});
  backRef.current=()=>{if(runBack(10))return;if(app.fs){app.setFs(false);return;}if(document.fullscreenElement){void document.exitFullscreen();return;}if(runBack())return;if(app.stack.length)app.pop();else if(app.tab!=="home")app.setTab("home");else void invoke("plugin:app|exit",{code:0}).catch(()=>{});};
  useEffect(()=>{if(app.platform!=="android")return;let disposed=false;let listener:{unregister:()=>Promise<void>}|undefined;void addPluginListener("app","back-button",()=>backRef.current()).then(l=>{if(disposed)void l.unregister();else listener=l;}).catch(()=>{});return()=>{disposed=true;void listener?.unregister();};},[app.platform]);
  const manage=(focusId?:string)=>{host.clearAuth();app.push({kind:"plugins",focusId});};
  const open=(pluginId:string,mediaId:string)=>app.push({kind:"media",pluginId,mediaId});
  /* iOS 从后台恢复时 WebView 可能保留一个滚动/安全区偏移，表现为底部白边。 */
  useEffect(() => {
    const reset = () => { window.scrollTo(0, 0); document.documentElement.scrollTop = 0; document.body.scrollTop = 0; };
    const visible = () => { if (!document.hidden) window.setTimeout(reset, 80); };
    window.addEventListener("pageshow", reset);
    window.addEventListener("orientationchange", reset);
    document.addEventListener("visibilitychange", visible);
    window.visualViewport?.addEventListener("resize", reset);
    return () => {
      window.removeEventListener("pageshow", reset);
      window.removeEventListener("orientationchange", reset);
      document.removeEventListener("visibilitychange", visible);
      window.visualViewport?.removeEventListener("resize", reset);
    };
  }, []);
  useEffect(() => {
    const key = `hpp.scroll:${top?.key || app.tab}`;
    const timers: number[] = [];
    let cleanup: (() => void) | undefined;
    /* 只取当前页面的滚动容器。打开详情页后，分类/搜索页仍挂在 DOM 里，
       不能再按“第一个可见的 .hpp-scroll”把详情页的位置写回背景页。 */
    const scrollerFor = () => {
      const active = top
        ? [...document.querySelectorAll<HTMLElement>("[data-page-key]")].find(element => element.dataset.pageKey === top.key)
        : [...document.querySelectorAll<HTMLElement>("[data-page-tab]")].find(element => element.dataset.pageTab === app.tab);
      return active?.querySelector<HTMLElement>(".hpp-scroll") || null;
    };
    const attach = () => {
      const scroller = scrollerFor();
      if (!scroller) return false;
      const saved = scrollPositions.get(key) || 0;
      const save = () => { scrollPositions.set(key, scroller.scrollTop); };
      if (Number.isFinite(saved) && saved > 0) scroller.scrollTop = saved;
      scroller.addEventListener("scroll", save, { passive: true });
      cleanup = () => { save(); scroller.removeEventListener("scroll", save); };
      if (saved > 0) {
        /* 列表是异步渲染的：首次赋值可能被当时的高度限制住，继续追到目标位置。 */
        let attempts = 0;
        const restore = () => {
          /* 列表异步加载时高度还不够，scrollTop 会被钳住；等内容够高再落位。 */
          if (++attempts > 30) return;
          if (scroller.scrollHeight - scroller.clientHeight >= saved) {
            if (scroller.scrollTop !== saved) scroller.scrollTop = saved;
            return;
          }
          timers.push(window.setTimeout(restore, 100));
        };
        timers.push(window.setTimeout(restore, 100));
      }
      return true;
    };
    let tries = 0;
    const attachWhenReady = () => {
      if (attach() || ++tries > 10) return;
      timers.push(window.setTimeout(attachWhenReady, 150));
    };
    timers.push(window.setTimeout(attachWhenReady, 0));
    return () => { for (const timer of timers) window.clearTimeout(timer); cleanup?.(); };
  }, [top?.key, app.tab, refreshEpoch]);
  useEffect(() => {
    if (!isMobile || app.watching || app.fs) return;
    let startY = 0, startX = 0, pulling = false, distance = 0, eligible = false;
    const PULL_THRESHOLD = 110;
    const scroller = () => [...document.querySelectorAll<HTMLElement>(".hpp-scroll")].find(element => element.offsetParent !== null);
    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 1 || document.querySelector("dialog[open]")) return;
      const target = scroller();
      if (!target || target.scrollTop > 0) return;
      startY = event.touches[0].clientY; startX = event.touches[0].clientX; distance = 0; pulling = true; eligible = true;
    };
    const onMove = (event: TouchEvent) => {
      if (!pulling) return;
      const target = scroller();
      if (!target || target.scrollTop > 0) { pulling = false; setPullDistance(0); return; }
      const dx = event.touches[0].clientX - startX;
      distance = event.touches[0].clientY - startY;
      if (Math.abs(dx) > Math.abs(distance)) { pulling = false; setPullDistance(0); return; }
      if (distance <= 0) { setPullDistance(0); return; }
      if (distance > 12 && event.cancelable) event.preventDefault();
      setPullDistance(Math.min(80, distance));
    };
    const onEnd = () => {
      if (!pulling) return;
      pulling = false;
      if (eligible && distance > PULL_THRESHOLD && !refreshing) {
        setRefreshing(true); setPullDistance(0);
        clearCategoryTree();
        setRefreshEpoch(value => value + 1);
        window.dispatchEvent(new Event("hpp.pullrefresh"));
        void host.reload().catch(() => {}); void host.refreshLibrary().catch(() => {});
        window.setTimeout(() => setRefreshing(false), 700);
      } else setPullDistance(0);
      distance = 0; eligible = false;
    };
    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchmove", onMove, { passive: false });
    window.addEventListener("touchend", onEnd);
    window.addEventListener("touchcancel", onEnd);
    return () => {
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("touchcancel", onEnd);
    };
  }, [app.watching, app.fs, refreshing, host]);
  useEffect(()=>{const fn=(e:KeyboardEvent)=>{
    const target=e.target as HTMLElement;
    if(e.defaultPrevented||document.querySelector("dialog[open]")||target.closest("input,textarea,select,[contenteditable=true],[role=dialog]"))return;
    if(e.key==="Escape"){if(runBack(10)){e.preventDefault();return;}if(app.fs){e.preventDefault();app.setFs(false);return;}if(document.fullscreenElement){e.preventDefault();void document.exitFullscreen();return;}if(runBack()){e.preventDefault();return;}app.pop();}
    else if(e.key==="/"){e.preventDefault();app.setTab("search");}
    else if(!e.repeat&&["1","2","3","4"].includes(e.key))app.setTab((["home","search","category","profile"] as Tab[])[Number(e.key)-1]);
  };window.addEventListener("keydown",fn);return()=>window.removeEventListener("keydown",fn);},[app.pop,app.setTab,app.fs]);
  return <div className={`absolute inset-0 flex flex-col bg-canvas win-root plat-${app.platform}`} style={isMobile?{"--sat":"max(env(safe-area-inset-top), 12px)","--sab":"max(env(safe-area-inset-bottom), 16px)"} as React.CSSProperties:undefined}>
    {!isMobile&&!app.watching&&<DesktopTitleBar collapsed={collapsed} onToggle={()=>setCollapsed(v=>!v)}/>}
    <div className="relative flex-1 min-h-0 flex">{!isMobile&&!app.theater&&!app.watching&&<DesktopRail collapsed={collapsed}/>}<main className={`relative flex-1 min-w-0 overflow-hidden win-main ${app.watching?"is-watching-main":app.theater?"is-theater-main":""}`}>
      <div className="absolute inset-0" data-page-tab="home" inert={app.tab!=="home"||!!top} hidden={app.tab!=="home"||!!top} style={{bottom:isMobile&&!top&&!app.fs&&!app.clean&&!app.watching?"calc(40px + var(--sab, 0px))":0}}>
        <HomePage key={`home:${refreshEpoch}`} open={open} manage={manage}/>
      </div>
      <div className="absolute inset-0" data-page-tab={app.tab} inert={!!top} hidden={app.tab==="home"} style={{bottom:isMobile&&!top?"calc(40px + var(--sab, 0px))":0}}>{app.tab!=="home"&&(!top||top.kind==="media")&&(app.tab==="category"?<PluginCategory key={`category:${refreshEpoch}`} open={open} manage={manage} openContent={(kind,pluginId)=>app.push({kind,pluginId})}/>:app.tab==="search"?<PluginSearch open={open} manage={manage}/>:<LibraryPage open={open} manage={manage} settings={()=>app.push({kind:"settings"})}/>)}</div>
      {app.stack.map((page,i)=><div key={`${page.key}:${refreshEpoch}`} data-page-key={page.key} className={`absolute inset-0 ${page.kind==="media"?"":"bg-bg"} ${i===app.stack.length-1?"z-30":i===app.stack.length-2&&top?.kind==="media"&&!app.watching?"pointer-events-none":"invisible pointer-events-none"}`}>
        {page.kind==="plugins"?<Plugins onBack={app.pop} focusId={page.focusId}/>:page.kind==="settings"?<ApplicationSettings onBack={app.pop}/>:page.kind==="section"?<SectionRoute {...page} open={open} onBack={app.pop}/>:page.kind==="media"?<MediaPage pluginId={page.pluginId} mediaId={page.mediaId} start={page.start} onBack={app.pop} manage={manage} active={i===app.stack.length-1} onSwitch={(pluginId,mediaId,start)=>app.replace({kind:"media",pluginId,mediaId,start})}/>:<ContentRoute page={page} active={i===app.stack.length-1}/>}
      </div>)}
      {host.authPrompt&&<div className="hpp-global-auth" role="status"><span>{host.authPrompt.message}</span><button onClick={()=>manage(host.authPrompt?.id)}>前往插件登录</button><button onClick={host.clearAuth}>关闭</button></div>}
      {pending.length>0&&!top&&<div className="hpp-global-updates" role="status"><span>{pending.length} 个插件有更新{host.updates.policy.autoInstall?"，将在播放结束后安装":""}</span><button onClick={()=>manage()}>查看插件更新</button></div>}
    </main></div>
    {isMobile&&(pullDistance > 0 || refreshing) && <div className="hpp-pull-indicator" role="status">{refreshing ? "正在刷新…" : pullDistance > 110 ? "松开刷新" : "下拉刷新"}</div>}
    {isMobile&&!top&&!app.fs&&!app.clean&&!app.watching&&<TabBar/>}
    {app.platform==="windows"&&<ResizeHandles/>}
  </div>;
}
function ContentRoute({ page, active }: { page: Extract<import("./store").Page, { kind: "live" | "articles" | "article" | "feed" | "recommendations" }>; active: boolean }) {
  const host = useHost(), app = useStore(), plugin = host.sources.find(p => p.meta.id === page.pluginId);
  if (!plugin) return <BrowseFrame title="来源不可用" tools={<button onClick={app.pop}>返回</button>}><p>请重新启用该来源。</p></BrowseFrame>;
  const key = plugin.meta.id + plugin.revision;
  if (page.kind === "recommendations") return <PluginRecommendations key={key} plugin={plugin} open={(pluginId,mediaId)=>app.push({kind:"media",pluginId,mediaId})} openSection={(pluginId,sectionId,title)=>app.push({kind:"section",pluginId,sectionId,title})} onBack={app.pop}/>;
  if (page.kind === "feed") return <FeedPage key={key} plugin={plugin} active={active} onBack={app.pop} openMedia={mediaId => app.push({ kind: "media", pluginId: plugin.meta.id, mediaId })}/>;
  if (page.kind === "live") return <LivePage key={key} plugin={plugin} active={active} onBack={app.pop}/>;
  if (page.kind === "articles") return <ArticleList key={key} plugin={plugin} onBack={app.pop} open={articleId => app.push({ kind: "article", pluginId: plugin.meta.id, articleId })}/>;
  return <ArticlePage key={key + page.articleId} plugin={plugin} articleId={page.articleId} active={active} onBack={app.pop} openMedia={mediaId => app.push({ kind: "media", pluginId: plugin.meta.id, mediaId })}/>;
}
function SectionRoute({pluginId,sectionId,title,open,onBack}:{pluginId:string;sectionId:string;title?:string;open:(pluginId:string,mediaId:string)=>void;onBack:()=>void}) {
  const plugin=useHost().sources.find(p=>p.meta.id===pluginId);
  return plugin?<SectionPage key={pluginId+sectionId+plugin.revision} plugin={plugin} sectionId={sectionId} title={title} open={open} onBack={onBack}/>:<BrowseFrame title="来源不可用" tools={<button onClick={onBack}>返回</button>}><p>请启用该分区的数据源。</p></BrowseFrame>;
}
function MediaPage({pluginId,mediaId,onBack,manage,active,start,onSwitch}: {pluginId:string;mediaId:string;onBack:()=>void;manage:()=>void;active:boolean;start?:SourceStart;onSwitch:(pluginId:string,mediaId:string,start?:SourceStart)=>void}) {
  const host=useHost(),plugin=host.sources.find(p=>p.meta.id===pluginId);
  return plugin?<PluginMediaDetail key={pluginId+mediaId+plugin.revision} plugin={plugin} mediaId={mediaId} onBack={onBack} manage={manage} active={active} start={start} onSwitch={onSwitch}/>:<BrowseFrame title="来源不可用" tools={<button onClick={onBack}>返回</button>}><p>请重新导入或启用该作品的数据源。</p><button onClick={manage}>管理插件</button></BrowseFrame>;
}

function TabBar() {
  const { tab, setTab, theme } = useStore();
  const items: { k: Tab; label: string }[] = [
    { k: "home", label: "首页" },
    { k: "search", label: "搜索" },
    { k: "category", label: "分类" },
    { k: "profile", label: "我的" },
  ];
  /* 细瘦纯文字分栏：只有选中项高亮，没有指示点。
     首页已改为海报流，底栏跟随主题使用浅色/深色。 */
  const lightBar = theme === "light";
  return (
    <nav className="hg-tabbar absolute bottom-0 inset-x-0 z-30"
      style={{
        paddingBottom: "var(--sab, 0px)",
        background: lightBar ? "rgba(250, 250, 250, .97)" : "#141414",
        borderTop: lightBar ? "1px solid rgba(0,0,0,.08)" : "1px solid rgba(255,255,255,.07)",
        boxShadow: lightBar ? "0 -2px 14px rgba(0,0,0,.05)" : "none",
      }}>
      <div className="h-[40px] flex items-center px-1">
        {items.map(({ k, label }) => {
          const on = tab === k;
          return (
            <button key={k} onClick={() => setTab(k)} className="flex-1 h-full flex items-center justify-center pressable">
              <span className="text-[12.5px] leading-none transition-colors duration-200"
                style={{
                  fontWeight: on ? 700 : 400,
                  color: lightBar
                    ? (on ? "var(--p-primary)" : "rgba(0,0,0,.45)")
                    : (on ? "#ffffff" : "rgba(255,255,255,.6)"),
                }}>
                {label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
