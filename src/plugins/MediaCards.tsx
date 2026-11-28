import { IPlayF } from "../icons";
import { useEffect, useState } from "react";
import type { ImageRef, MediaItem } from "./protocol";
import { readMediaItem, readMediaItemByTitle, rememberMediaItems } from "./mediaMetadataCache";
import { pluginCommand, releaseMedia } from "./client";

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/* 分类页会同时挂载很多行；限制并发批次，避免一下子占满 64 个媒体会话。 */
const MAX_ASSET_BATCHES = 3;
let activeAssetBatches = 0;
const assetWaiters: (() => void)[] = [];
async function withAssetSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeAssetBatches >= MAX_ASSET_BATCHES) await new Promise<void>(resolve => assetWaiters.push(resolve));
  activeAssetBatches++;
  try { return await task(); }
  finally { activeAssetBatches--; assetWaiters.shift()?.(); }
}
async function requestAssetBatch(pluginId: string, assets: ImageRef[]): Promise<{ sessionId: string; urls: string[] }> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await pluginCommand<{ sessionId: string; urls: string[] }>("assets.prepare", { id: pluginId, assets });
    } catch (error) {
      if (attempt < 2 && (error as { code?: string }).code === "RATE_LIMITED") {
        await new Promise(resolve => setTimeout(resolve, 350));
        continue;
      }
      throw error;
    }
  }
}
async function loadAssetBatch(pluginId: string, assets: ImageRef[], onPrepared?: (urls: string[]) => void, cacheImages = true): Promise<{ urls: string[]; sessionId: string | null }> {
  return withAssetSlot(async () => {
    const result = await requestAssetBatch(pluginId, assets);
    if (onPrepared) onPrepared(result.urls);
    if (!cacheImages) return { urls: result.urls, sessionId: result.sessionId };
    let allData = true;
    const urls = await Promise.all(result.urls.map(async url => {
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error("fetch failed");
        return await blobToDataUrl(await response.blob());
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

export async function fetchAssetUrls(pluginId: string, assets: ImageRef[], onRaw?: (urls: string[]) => void): Promise<{ urls: string[]; sessions: string[] }> {
  if (assets.every(asset => typeof asset === "string" && asset.startsWith("data:image/"))) return { urls: assets as string[], sessions: [] };
  const urls: string[] = [], rawUrls: string[] = [], sessions: string[] = [];
  for (let start = 0; start < assets.length; start += 200) {
    const batch = await loadAssetBatch(pluginId, assets.slice(start, start + 200), prepared => {
      rawUrls.push(...prepared);
      onRaw?.([...rawUrls]);
    }, false);
    urls.push(...batch.urls);
    if (batch.sessionId) sessions.push(batch.sessionId);
  }
  return { urls, sessions };
}

export function useAssetUrls(pluginId: string, assets: ImageRef[]) {
  const encoded=JSON.stringify(assets);
  const key=`${pluginId}|${encoded}`;
  const [urls,setUrls]=useState<string[]>([]);
  useEffect(()=>{
    let disposed=false;const sessions:string[]=[];
    setUrls([]);
    if(!assets.length)return;
    void (async()=>{
      const result=await fetchAssetUrls(pluginId,assets,raw=>{if(!disposed)setUrls(raw);});
      if(disposed){for(const id of result.sessions)releaseMedia(id);return;}
      sessions.push(...result.sessions);
      setUrls(result.urls);
    })().catch(()=>{});
    return ()=>{disposed=true;for(const id of sessions)releaseMedia(id);};
  },[pluginId,encoded]);return urls;
}
function withCachedCovers(pluginId: string, items: MediaItem[]): MediaItem[] {
  return items.map(item => {
    if (item.cover || item.backdrop) return item;
    const cached = readMediaItem(pluginId, item.id) ?? readMediaItemByTitle(pluginId, item.title, item.year, item.type);
    return cached?.cover || cached?.backdrop ? { ...item, cover: item.cover ?? cached.cover, backdrop: item.backdrop ?? cached.backdrop } : item;
  });
}

export default function MediaCards({ pluginId, items, open, landscape=false }: {pluginId:string;items:MediaItem[];open:(item:MediaItem)=>void;landscape?:boolean}) {
  const rows=withCachedCovers(pluginId,items);
  const assets=rows.flatMap(i=>(landscape?i.backdrop||i.cover:i.cover)?[landscape?i.backdrop||i.cover!:i.cover!]:[]);
  const urls=useAssetUrls(pluginId,assets);let n=0;
  const metadataSignature=JSON.stringify(rows.map(i=>[i.id,i.title,i.cover,i.backdrop]));
  useEffect(()=>{ if(rows.length) rememberMediaItems(pluginId,rows); },[pluginId,metadataSignature]);
  return <div className={`hpp-cards ${landscape?"hpp-landscape":""}`}>{rows.map((item,index)=>{
    const cover=(landscape?item.backdrop||item.cover:item.cover)?urls[n++]:undefined;
    return <button className="hpp-media-card" key={`${item.id}-${index}`} onClick={()=>open(item)}><div className="hpp-poster">{cover?<img src={cover} alt="" loading="lazy"/>:<span>{item.title.slice(0,2)}</span>}{item.badge&&<small>{item.badge}</small>}</div><strong>{item.title}</strong><p>{[item.year,item.type,item.episodeCount?`${item.episodeCount} 集`:null].filter(Boolean).join(" · ")}</p></button>;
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
  const rows=withCachedCovers(pluginId,items),urls=useAssetUrls(pluginId,rows.flatMap(i=>i.cover?[i.cover]:[]));let index=0;
  return <>{rows.map(item=><RowCard key={item.id} v={item} cover={item.cover?urls[index++]:undefined} onOpen={()=>open(item)}/>)}</>;
}
