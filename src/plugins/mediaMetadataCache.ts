import type { MediaItem } from "./protocol";

const STORAGE_KEY = "hpp.mediaMetadata";
const TTL = 7 * 24 * 60 * 60_000;
const LIMIT = 5000;
type Entry = { item: MediaItem; at: number };

/* 本地元数据缓存只解析一次；分类页/历史页会批量查询，重复解析整份 JSON 会直接卡住主线程。 */
let storeCache: Record<string, Entry> | null = null;
let titleIndex: Map<string, Entry[]> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | undefined;

function readStore(): Record<string, Entry> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return raw as Record<string, Entry>;
  } catch { return {}; }
}
function store(): Record<string, Entry> {
  if (!storeCache) storeCache = readStore();
  return storeCache;
}
function normalizeTitle(title: string): string {
  return title.normalize("NFKC").replace(/[\p{P}\p{Z}\s]/gu, "").toLowerCase();
}
function titleEntries(pluginId: string, normalized: string): Entry[] {
  if (!titleIndex) {
    titleIndex = new Map();
    for (const [key, entry] of Object.entries(store())) {
      const item = entry?.item;
      if (!item || typeof item.title !== "string") continue;
      const normalizedTitle = normalizeTitle(item.title);
      if (!normalizedTitle) continue;
      const indexKey = `${key.slice(0, key.indexOf(":"))}\u0000${normalizedTitle}`;
      const list = titleIndex.get(indexKey) || [];
      list.push(entry);
      titleIndex.set(indexKey, list);
    }
  }
  return titleIndex.get(`${pluginId}\u0000${normalized}`) || [];
}
function flush() {
  flushTimer = undefined;
  const now = Date.now();
  const kept = Object.entries(store())
    .filter(([, entry]) => entry && typeof entry.at === "number" && now - entry.at <= TTL)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, LIMIT);
  storeCache = Object.fromEntries(kept);
  titleIndex = null;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(storeCache)); } catch { /* metadata cache is best-effort */ }
}
function scheduleFlush() {
  if (flushTimer !== undefined) return;
  flushTimer = setTimeout(flush, 400);
}

function compact(item: MediaItem): MediaItem {
  return {
    id: item.id, title: item.title, type: item.type, cover: item.cover, backdrop: item.backdrop,
    year: item.year, episodeCount: item.episodeCount, totalEpisodes: item.totalEpisodes,
    badge: item.badge, updatedAt: item.updatedAt, entryEpisodeId: item.entryEpisodeId,
  };
}

export function rememberMediaItems(pluginId: string, items: MediaItem[]) {
  if (!items.length) return;
  const now = Date.now(), entries = store();
  for (const item of items) {
    if (!item || typeof item.id !== "string" || !item.id || typeof item.title !== "string") continue;
    entries[`${pluginId}:${item.id}`] = { item: compact(item), at: now };
  }
  titleIndex = null;
  scheduleFlush();
}

export function readMediaItem(pluginId: string, mediaId: string): MediaItem | null {
  const entry = store()[`${pluginId}:${mediaId}`];
  if (!entry || typeof entry.at !== "number" || Date.now() - entry.at > TTL) return null;
  return entry.item && typeof entry.item.id === "string" ? entry.item : null;
}


export function mediaMetadataStats(pluginId?: string) {
  const entries = store(), prefix = pluginId ? `${pluginId}:` : "";
  let count = 0;
  for (const [key, entry] of Object.entries(entries)) {
    if ((!prefix || key.startsWith(prefix)) && Date.now() - entry.at <= TTL) count++;
  }
  return { count };
}

export function clearMediaMetadata(pluginId?: string) {
  try {
    if (!pluginId) {
      storeCache = {};
      titleIndex = null;
      if (flushTimer !== undefined) { clearTimeout(flushTimer); flushTimer = undefined; }
      localStorage.removeItem(STORAGE_KEY);
      return;
    }
    const entries = store(), prefix = `${pluginId}:`;
    for (const key of Object.keys(entries)) if (key.startsWith(prefix)) delete entries[key];
    titleIndex = null;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch { /* best-effort */ }
}


export function readMediaItemByTitle(pluginId: string, title: string, year?: number, type?: string): MediaItem | null {
  const normalized = normalizeTitle(title);
  if (!normalized) return null;
  const now = Date.now();
  let fallback: MediaItem | null = null;
  for (const entry of titleEntries(pluginId, normalized)) {
    if (now - entry.at > TTL) continue;
    const item = entry.item;
    if (!item || (item.cover === undefined && item.backdrop === undefined)) continue;
    if (year !== undefined && item.year !== undefined && year !== item.year) continue;
    if (type && item.type && type !== item.type) continue;
    if (year !== undefined && item.year === year) return item;
    fallback ||= item;
  }
  return fallback;
}
