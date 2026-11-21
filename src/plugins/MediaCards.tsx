import { IPlayF } from "../icons";
import { useEffect, useState } from "react";
import type { ImageRef, MediaItem } from "./protocol";
import { readMediaItem, readMediaItemByTitle, rememberMediaItems } from "./mediaMetadataCache";
import { pluginCommand, releaseMedia } from "./client";

const ASSET_CACHE_TTL = 7 * 24 * 60 * 60_000;
const ASSET_CACHE_MAX = 1000;
const assetMemory = new Map<string, { urls: string[]; at: number }>();
const ASSET_DB = "hpp-asset-cache", ASSET_STORE = "images";
const ASSET_LITE_KEY = "hpp.assetCacheLite";
const ASSET_LITE_LIMIT = 1_400_000;
type LiteEntry = { urls: string[]; at: number };
function readAssetLite(key: string): string[] | null {
  try {
    const all = JSON.parse(localStorage.getItem(ASSET_LITE_KEY) || "{}") as Record<string, LiteEntry>;
    const entry = all[key];
    if (!entry || !Array.isArray(entry.urls) || typeof entry.at !== "number" || Date.now() - entry.at > ASSET_CACHE_TTL) return null;
    return entry.urls;
  } catch { return null; }
}
function writeAssetLite(key: string, urls: string[]) {
  if (!urls.length || !urls.every(url => url.startsWith("data:"))) return;
  try {
    const all = JSON.parse(localStorage.getItem(ASSET_LITE_KEY) || "{}") as Record<string, LiteEntry>;
    all[key] = { urls, at: Date.now() };
    let entries = Object.entries(all).filter(([, value]) => value && typeof value.at === "number" && Date.now() - value.at <= ASSET_CACHE_TTL).sort((a, b) => b[1].at - a[1].at);
    while (entries.length && JSON.stringify(Object.fromEntries(entries)).length > ASSET_LITE_LIMIT) entries = entries.slice(0, -1);
    localStorage.setItem(ASSET_LITE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* localStorage is only a fast-start mirror */ }
}
let assetDb: Promise<IDBDatabase | null> | null = null;

function openAssetDb(): Promise<IDBDatabase | null> {
  if (assetDb) return assetDb;
  assetDb = new Promise(resolve => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const request = indexedDB.open(ASSET_DB, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(ASSET_STORE)) {
          const store = db.createObjectStore(ASSET_STORE, { keyPath: "key" });
          store.createIndex("at", "at");
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  return assetDb;
}
async function readAssetCache(key: string): Promise<string[] | null> {
  const db = await openAssetDb(); if (!db) return null;
  return new Promise(resolve => {
    try {
      const request = db.transaction(ASSET_STORE, "readonly").objectStore(ASSET_STORE).get(key);
      request.onsuccess = () => {
        const value = request.result as { urls?: unknown; at?: unknown } | undefined;
        if (!value || !Array.isArray(value.urls) || typeof value.at !== "number" || Date.now() - value.at > ASSET_CACHE_TTL) return resolve(null);
        if (!value.urls.every(url => typeof url === "string")) return resolve(null);
        resolve(value.urls as string[]);
      };
      request.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}
async function writeAssetCache(key: string, urls: string[]) {
  if (!urls.length || !urls.every(url => url.startsWith("data:"))) return;
  const db = await openAssetDb(); if (!db) return;
  writeAssetLite(key, urls);
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(ASSET_STORE, "readwrite");
      tx.objectStore(ASSET_STORE).put({ key, urls, at: Date.now() });
      tx.oncomplete = () => resolve(); tx.onerror = () => resolve(); tx.onabort = () => resolve();
    } catch { resolve(); }
  });
  // Keep the cache bounded; delete oldest entries first.
  try {
    const tx = db.transaction(ASSET_STORE, "readwrite"), store = tx.objectStore(ASSET_STORE), count = store.count();
    count.onsuccess = () => {
      let excess = count.result - ASSET_CACHE_MAX;
      if (excess <= 0) return;
      const cursor = store.index("at").openCursor();
      cursor.onsuccess = () => { const entry = cursor.result; if (!entry || excess <= 0) return; entry.delete(); excess--; entry.continue(); };
    };
  } catch { /* cache pruning is best-effort */ }
}
export function imageCacheEnabled(): boolean {
  try { const raw = JSON.parse(localStorage.getItem("hpp.preferences") || "{}"); return raw.autoImageCache === true; } catch { return false; }
}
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

export async function fetchAssetUrls(pluginId: string, assets: ImageRef[], onRaw?: (urls: string[]) => void): Promise<{ urls: string[]; sessions: string[] }> {
  const encoded = JSON.stringify(assets), key = `${pluginId}|${encoded}`;
  const memory = assetMemory.get(key);
  if (memory && Date.now() - memory.at < ASSET_CACHE_TTL) return { urls: memory.urls, sessions: [] };
  const lite = readAssetLite(key);
  if (lite) { assetMemory.set(key, { urls: lite, at: Date.now() }); return { urls: lite, sessions: [] }; }
  const persisted = await readAssetCache(key);
  if (persisted) {
    assetMemory.set(key, { urls: persisted, at: Date.now() });
    writeAssetLite(key, persisted);
    return { urls: persisted, sessions: [] };
  }
  const urls: string[] = [], rawUrls: string[] = [], sessions: string[] = [];
  const cacheImages = imageCacheEnabled();
  let allData = true;
  for (let start = 0; start < assets.length; start += 200) {
    const batch = await loadAssetBatch(pluginId, assets.slice(start, start + 200), prepared => {
      rawUrls.push(...prepared);
      onRaw?.([...rawUrls]);
    }, cacheImages);
    urls.push(...batch.urls);
    if (batch.sessionId) { sessions.push(batch.sessionId); allData = false; }
  }
  if (allData && urls.length) {
    assetMemory.set(key, { urls, at: Date.now() });
    void writeAssetCache(key, urls);
  }
  return { urls, sessions };
}

export function useAssetUrls(pluginId: string, assets: ImageRef[]) {
  const encoded=JSON.stringify(assets);
  const key=`${pluginId}|${encoded}`;
  const [urls,setUrls]=useState<string[]>(() => {
    const cached=assetMemory.get(key);
    if(cached && Date.now()-cached.at<ASSET_CACHE_TTL)return cached.urls;
    return readAssetLite(key) || [];
  });
  useEffect(()=>{
    let disposed=false;const sessions:string[]=[];
    const memory=assetMemory.get(key);
    if(memory && Date.now()-memory.at<ASSET_CACHE_TTL){setUrls(memory.urls);return;}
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


export async function assetCacheStats(pluginId?: string) {
  let count = 0, bytes = 0;
  const prefix = pluginId ? `${pluginId}|` : null;
  for (const [key, value] of assetMemory) {
    if (prefix && !key.startsWith(prefix)) continue;
    count++; bytes += value.urls.reduce((sum, url) => sum + url.length, 0);
  }
  const db = await openAssetDb(); if (!db) return { count, bytes };
  return new Promise<{ count: number; bytes: number }>(resolve => {
    try {
      const tx = db.transaction(ASSET_STORE, "readonly"), store = tx.objectStore(ASSET_STORE), request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const key = String(cursor.key);
        if (!prefix || key.startsWith(prefix)) {
          const urls = (cursor.value as { urls?: unknown }).urls;
          if (Array.isArray(urls)) { count++; bytes += urls.reduce((sum: number, url) => sum + (typeof url === "string" ? url.length : 0), 0); }
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve({ count, bytes });
      tx.onerror = () => resolve({ count, bytes });
      tx.onabort = () => resolve({ count, bytes });
    } catch { resolve({ count, bytes }); }
  });
}
export async function clearAssetCache(pluginId?: string) {
  if (pluginId) { const prefix = `${pluginId}|`; for (const key of [...assetMemory.keys()]) if (key.startsWith(prefix)) assetMemory.delete(key); }
  else assetMemory.clear();
  try {
    const all = JSON.parse(localStorage.getItem(ASSET_LITE_KEY) || "{}") as Record<string, LiteEntry>;
    if (pluginId) { const prefix = `${pluginId}|`; for (const key of Object.keys(all)) if (key.startsWith(prefix)) delete all[key]; }
    else for (const key of Object.keys(all)) delete all[key];
    localStorage.setItem(ASSET_LITE_KEY, JSON.stringify(all));
  } catch { /* best-effort */ }
  const db = await openAssetDb(); if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(ASSET_STORE, "readwrite"), store = tx.objectStore(ASSET_STORE);
      if (!pluginId) { store.clear(); tx.oncomplete = () => resolve(); tx.onerror = () => resolve(); return; }
      const prefix = `${pluginId}|`, request = store.openCursor();
      request.onsuccess = () => { const cursor = request.result; if (!cursor) return; if (String(cursor.key).startsWith(prefix)) cursor.delete(); cursor.continue(); };
      tx.oncomplete = () => resolve(); tx.onerror = () => resolve(); tx.onabort = () => resolve();
    } catch { resolve(); }
  });
}
