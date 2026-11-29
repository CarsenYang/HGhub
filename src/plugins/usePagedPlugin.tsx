import { useEffect, useRef, useState } from "react";
import type { MediaItem, Page } from "./protocol";
import { rememberMediaItems } from "./mediaMetadataCache";
import { pluginError, type InstalledPlugin } from "./client";
import { usePluginRequests } from "./usePluginRequests";

const PAGE_CACHE_TTL = 5 * 60_000;
const PAGE_CACHE_LIMIT = 80;
const PAGE_DISK_KEY = "hpp.pageCache";
const PAGE_DISK_TTL = 7 * 24 * 60 * 60_000;
const PAGE_DISK_LIMIT = 300;
const pageCache = new Map<string, { page: Page<unknown>; at: number }>();
type DiskPage = { page: Page<unknown>; at: number };
/* localStorage 里的页缓存只解析一次；分类页一次挂载多个预览时不再重复解析整份 JSON。 */
let diskCache: Record<string, DiskPage> | null = null;
function diskPages(): Record<string, DiskPage> {
  if (diskCache) return diskCache;
  try { diskCache = JSON.parse(localStorage.getItem(PAGE_DISK_KEY) || "{}") as Record<string, DiskPage>; }
  catch { diskCache = {}; }
  return diskCache;
}
function readDiskPage(key: string): DiskPage | null {
  const entry = diskPages()[key];
  if (!entry || typeof entry.at !== "number" || Date.now() - entry.at > PAGE_DISK_TTL) return null;
  if (!entry.page || !Array.isArray(entry.page.items)) return null;
  return entry;
}
function writeDiskPage(key: string, page: Page<unknown>) {
  const entries = diskPages();
  entries[key] = { page, at: Date.now() };
  const kept = Object.entries(entries).sort((a, b) => b[1].at - a[1].at).slice(0, PAGE_DISK_LIMIT);
  diskCache = Object.fromEntries(kept);
  try { localStorage.setItem(PAGE_DISK_KEY, JSON.stringify(diskCache)); } catch { /* best-effort cache */ }
}
function rememberPage<T>(key: string, page: Page<T>) {
  pageCache.delete(key);
  pageCache.set(key, { page: page as Page<unknown>, at: Date.now() });
  if (pageCache.size > PAGE_CACHE_LIMIT) {
    const oldest = pageCache.keys().next().value;
    if (oldest) pageCache.delete(oldest);
  }
}

export function seedPageCache<T extends { id: string }>(plugin: InstalledPlugin, method: string, args: Record<string, unknown>, limit: number, page: Page<T>) {
  const cacheKey = JSON.stringify([plugin.meta.id, method, args, limit]);
  rememberPage(cacheKey, page);
  writeDiskPage(cacheKey, page);
}

/** Append by opaque ID; consumed cursors belong to one query, including under StrictMode. */
export function usePagedPlugin<T extends { id: string }>({ plugin, method, args = {}, limit = 40, enabled = true, cache = true }: {
  plugin: InstalledPlugin; method: string; args?: Record<string, unknown>; limit?: number; enabled?: boolean; cache?: boolean;
}) {
  const request = usePluginRequests(), epoch = useRef(0), lock = useRef(false), consumed = useRef(new Set<string>());
  const key = JSON.stringify([plugin.meta.id, plugin.revision, method, args, limit, enabled]);
  const cacheKey = JSON.stringify([plugin.meta.id, method, args, limit]);
  const [page, setPage] = useState<Page<T> | null>(() => {
    if (!enabled || !cache) return null;
    return (pageCache.get(cacheKey)?.page ?? readDiskPage(cacheKey)?.page ?? null) as Page<T> | null;
  });
  const current = useRef<Page<T> | null>(page), failed = useRef<string | undefined>(undefined);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [warning, setWarning] = useState("");
  const load = async (cursor?: string, refresh = false, silent = false) => {
    if (!enabled || lock.current || cursor !== undefined && consumed.current.has(cursor)) return;
    lock.current = true; const n = epoch.current;
    failed.current = cursor;
    if (!silent) { setBusy(true); setError(""); setWarning(""); }
    try {
      const result = ['catalog.list', 'home.getSections', 'home.listSection'].includes(method)
        ? await request.read<Page<T>>(plugin, method, { ...args, cursor, limit }, refresh)
        : await request<Page<T>>("call", { id: plugin.meta.id, method, args: { ...args, cursor, limit } });
      if (n !== epoch.current) return;
      if (cursor === undefined) consumed.current.clear(); else consumed.current.add(cursor);
      const oldItems = cursor === undefined ? [] : current.current?.items || [], ids = new Set(oldItems.map(i => i.id));
      const items = [...oldItems, ...result.items.filter(item => { if (ids.has(item.id)) return false; ids.add(item.id); return true; })];
      const repeated = result.next !== undefined && result.next !== null && consumed.current.has(result.next);
      if (repeated) setWarning("来源返回了重复分页游标，已停止继续加载。");
      current.current = { ...result, items, next: repeated ? null : result.next }; setPage(current.current);
      if (cache && cursor === undefined) { rememberPage(cacheKey, current.current); writeDiskPage(cacheKey, current.current); }
      const mediaItems = items.filter(item => typeof (item as unknown as MediaItem).title === "string" && !Object.prototype.hasOwnProperty.call(item, "items"));
      if (mediaItems.length) rememberMediaItems(plugin.meta.id, mediaItems as unknown as MediaItem[]);
    } catch (e) { if (!silent && n === epoch.current && (e as { code?: string }).code !== "CANCELLED") setError(pluginError(e)); }
    finally { if (n === epoch.current) { lock.current = false; if (!silent) setBusy(false); } }
  };
  useEffect(() => {
    epoch.current++; lock.current = false; consumed.current.clear();
    const memory = enabled && cache ? pageCache.get(cacheKey) : undefined;
    const freshMemory = memory && Date.now() - memory.at <= PAGE_CACHE_TTL ? memory : undefined;
    const cached = enabled && cache ? (freshMemory ?? readDiskPage(cacheKey) ?? undefined) : undefined;
    current.current = (cached?.page as Page<T> | undefined) ?? null;
    setPage(current.current); setError(""); setWarning(""); setBusy(false);
    if (enabled && !cached) void load();
    else if (enabled && cached && Date.now() - cached.at > 5 * 60_000) void load(undefined, true, true);
    return () => { epoch.current++; lock.current = false; request.cancelAll(); };
  }, [key, request, cache]);
  return { page, busy, error, warning, refresh: () => load(undefined, true), retry: () => load(failed.current, true), more: () => load(current.current?.next || undefined) };
}

export function PageLoadMore({ next, busy, error, more, label = "加载更多", auto = true }: {
  next?: string | null; busy: boolean; error: string; more: () => void; label?: string; auto?: boolean;
}) {
  const sentinel = useRef<HTMLDivElement>(null), latest = useRef(more); latest.current = more;
  useEffect(() => {
    const node = sentinel.current;
    if (!auto || !node || !next || busy || error) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) latest.current();
    }, { root: node.closest(".hpp-scroll"), rootMargin: "0px 0px 120px 0px" });
    observer.observe(node); return () => observer.disconnect();
  }, [next, busy, error, auto]);
  return <><div ref={sentinel} className="hpp-page-sentinel" aria-hidden="true"/><button className="hpp-more" disabled={busy || !next} onClick={more}>{busy ? "正在加载…" : next ? label : "没有更多内容"}</button></>;
}


function pageKeyPlugin(key: string): string | null {
  try { const parsed = JSON.parse(key); return Array.isArray(parsed) && typeof parsed[0] === "string" ? parsed[0] : null; } catch { return null; }
}
export function pageCacheStats(pluginId?: string) {
  let count = 0;
  for (const key of pageCache.keys()) if (!pluginId || pageKeyPlugin(key) === pluginId) count++;
  const disk = diskPages();
  for (const key of Object.keys(disk)) if ((!pluginId || pageKeyPlugin(key) === pluginId) && !pageCache.has(key)) count++;
  return { count };
}
export function clearPageCache(pluginId?: string) {
  for (const key of [...pageCache.keys()]) if (!pluginId || pageKeyPlugin(key) === pluginId) pageCache.delete(key);
  const disk = diskPages();
  for (const key of Object.keys(disk)) if (!pluginId || pageKeyPlugin(key) === pluginId) delete disk[key];
  try { localStorage.setItem(PAGE_DISK_KEY, JSON.stringify(disk)); } catch { /* best-effort */ }
}


if (typeof window !== "undefined") {
  window.addEventListener("hpp.changed", () => {
    pageCache.clear();
    diskCache = null;
    try { localStorage.removeItem(PAGE_DISK_KEY); } catch { /* best-effort */ }
  });
}
