import { IPlayF } from "../icons";
import { useEffect, useState } from "react";
import type { ImageRef, MediaItem } from "./protocol";
import { pluginCommand, releaseMedia } from "./client";

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/* 封面缩放交给宿主代理：宽度随批次下发，代理按显示尺寸返回 JPEG，失败时原件透传。 */

/* 分类页会同时挂载很多行；限制并发批次，避免一次建立过多会话挤占播放资源。 */
const MAX_ASSET_BATCHES = 8;
let activeAssetBatches = 0;
const assetWaiters: (() => void)[] = [];
async function withAssetSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeAssetBatches >= MAX_ASSET_BATCHES) await new Promise<void>(resolve => assetWaiters.push(resolve));
  activeAssetBatches++;
  try { return await task(); }
  finally { activeAssetBatches--; assetWaiters.shift()?.(); }
}
async function requestAssetBatch(pluginId: string, assets: ImageRef[], width?: number): Promise<{ sessionId: string; urls: string[] }> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await pluginCommand<{ sessionId: string; urls: string[] }>("assets.prepare", { id: pluginId, assets, ...(width ? { width } : {}) });
    } catch (error) {
      if (attempt < 2 && (error as { code?: string }).code === "RATE_LIMITED") {
        await new Promise(resolve => setTimeout(resolve, 350));
        continue;
      }
      throw error;
    }
  }
}
async function loadAssetBatch(pluginId: string, assets: ImageRef[], onPrepared?: (urls: string[]) => void, cacheImages = true, width?: number): Promise<{ urls: string[]; sessionId: string | null }> {
  return withAssetSlot(async () => {
    const result = await requestAssetBatch(pluginId, assets, width);
    if (onPrepared) onPrepared(result.urls);
    if (!cacheImages) return { urls: result.urls, sessionId: result.sessionId };
    let allData = true;
    const urls = await Promise.all(result.urls.map(async url => {
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error("fetch failed");
        const blob = await response.blob();
        return await blobToDataUrl(blob);
      } catch { allData = false; return url; }
    }));
    if (allData) releaseMedia(result.sessionId);
    return { urls, sessionId: allData ? null : result.sessionId };
  });
}

export async function fetchAssetDataUrl(pluginId: string, asset: ImageRef): Promise<string | undefined> {
  if (typeof asset === "string" && asset.startsWith("data:image/")) return asset;
  return withAssetSlot(async () => {
    const result = await requestAssetBatch(pluginId, [asset]);
    try {
      const response = await fetch(result.urls[0]);
      if (!response.ok) return undefined;
      const data = await blobToDataUrl(await response.blob());
      return data.length <= 2 * 1024 * 1024 && data.startsWith("data:image/") ? data : undefined;
    } catch { return undefined; }
    finally { releaseMedia(result.sessionId); }
  });
}

export async function fetchAssetUrls(pluginId: string, assets: ImageRef[], onRaw?: (urls: string[]) => void, width?: number): Promise<{ urls: string[]; sessions: string[] }> {
  if (assets.every(asset => typeof asset === "string" && asset.startsWith("data:image/"))) return { urls: assets as string[], sessions: [] };
  const urls: string[] = [], rawUrls: string[] = [], sessions: string[] = [];
  for (let start = 0; start < assets.length; start += 200) {
    const batch = await loadAssetBatch(pluginId, assets.slice(start, start + 200), prepared => {
      rawUrls.push(...prepared);
      onRaw?.([...rawUrls]);
    }, false, width);
    urls.push(...batch.urls);
    if (batch.sessionId) sessions.push(batch.sessionId);
  }
  return { urls, sessions };
}

export function useAssetUrls(pluginId: string, assets: ImageRef[], width?: number) {
  const encoded=JSON.stringify(assets);
  const key=`${pluginId}|${encoded}`;
  const [urls,setUrls]=useState<string[]>([]);
  useEffect(()=>{
    let disposed=false;const sessions:string[]=[];
    setUrls([]);
    if(!assets.length)return;
    void (async()=>{
      const result=await fetchAssetUrls(pluginId,assets,raw=>{if(!disposed)setUrls(raw);},width);
      if(disposed){for(const id of result.sessions)releaseMedia(id);return;}
      sessions.push(...result.sessions);
      setUrls(result.urls);
    })().catch(()=>{});
    return ()=>{disposed=true;for(const id of sessions)releaseMedia(id);};
  },[pluginId,encoded,width]);return urls;
}
/** 封面取不到或链接过期时退回标题首字，避免快照或缓存留下空白海报。 */
function Cover({ src, title }: { src?: string; title: string }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [src]);
  if (!src || broken) return <span>{title.slice(0, 2)}</span>;
  return <img src={src} alt="" loading="lazy" onError={() => setBroken(true)} />;
}
export default function MediaCards({ pluginId, items, open, landscape=false }: {pluginId:string;items:MediaItem[];open:(item:MediaItem)=>void;landscape?:boolean}) {
  const rows=items;
  const assets=rows.flatMap(i=>(landscape?i.backdrop||i.cover:i.cover)?[landscape?i.backdrop||i.cover!:i.cover!]:[]);
  const urls=useAssetUrls(pluginId,assets,landscape?720:256);let n=0;
  return <div className={`hpp-cards ${landscape?"hpp-landscape":""}`}>{rows.map((item,index)=>{
    const cover=(landscape?item.backdrop||item.cover:item.cover)?urls[n++]:undefined;
    return <button className="hpp-media-card" key={`${item.id}-${index}`} onClick={()=>open(item)}><div className="hpp-poster"><Cover src={cover} title={item.title}/>{item.badge&&<small>{item.badge}</small>}</div><strong>{item.title}</strong><p>{[item.year,item.type,item.episodeCount?`${item.episodeCount} 集`:null].filter(Boolean).join(" · ")}</p></button>;
  })}</div>;
}

export function RowCard({ v, onOpen, cover }: { v: MediaItem; onOpen: () => void; cover?: string }) {
  return (
    <button onClick={onOpen} className="legacy-row-card w-[104px] shrink-0 text-left snap-start pressable group">
      <div className="relative w-full rounded-(--r-sm) overflow-hidden bg-s1 elev-1" style={{ paddingTop: "133%" }}>
        {cover ? <img src={cover} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover"/> : <span className="absolute inset-0 grid place-items-center text-mut">{v.title.slice(0,2)}</span>}
        <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/75 to-transparent" />
        <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md text-[8.5px] font-bold brand-grad">
          {v.badge || (v.status === "finished" ? "完结" : v.episodeCount ? `${v.episodeCount}集` : v.type || "")}
        </span>
        <span className="absolute bottom-1.5 right-1.5 flex items-center gap-0.5 text-[9px] font-semibold text-white/90 tsh"><IPlayF size={9} />{v.stats?.plays ?? ""}</span>
      </div>
      <div className="mt-1.5 text-[11.5px] font-medium text-on clamp-1 leading-tight">{v.title}</div>
      <div className="text-[10px] text-mut clamp-1 mt-0.5">{v.tags?.slice(0, 2).join(" · ")}</div>
    </button>
  );
}


export function MediaRow({pluginId,items,open}:{pluginId:string;items:MediaItem[];open:(item:MediaItem)=>void}) {
  const rows=items,urls=useAssetUrls(pluginId,rows.flatMap(i=>i.cover?[i.cover]:[]),256);let index=0;
  return <>{rows.map(item=><RowCard key={item.id} v={item} cover={item.cover?urls[index++]:undefined} onOpen={()=>open(item)}/>)}</>;
}
