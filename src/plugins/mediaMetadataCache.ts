import type { MediaItem } from "./protocol";

const STORAGE_KEY = "hpp.mediaMetadata";
const TTL = 7 * 24 * 60 * 60_000;
const LIMIT = 1200;
type Entry = { item: MediaItem; at: number };

function readStore(): Record<string, Entry> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return raw as Record<string, Entry>;
  } catch { return {}; }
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
  try {
    const store = readStore(), now = Date.now();
    for (const item of items) {
      if (!item || typeof item.id !== "string" || !item.id || typeof item.title !== "string") continue;
      store[`${pluginId}:${item.id}`] = { item: compact(item), at: now };
    }
    const kept = Object.entries(store)
      .filter(([, entry]) => entry && typeof entry.at === "number" && now - entry.at <= TTL)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, LIMIT);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch { /* metadata cache is best-effort */ }
}

export function readMediaItem(pluginId: string, mediaId: string): MediaItem | null {
  try {
    const entry = readStore()[`${pluginId}:${mediaId}`];
    if (!entry || typeof entry.at !== "number" || Date.now() - entry.at > TTL) return null;
    return entry.item && typeof entry.item.id === "string" ? entry.item : null;
  } catch { return null; }
}


export function mediaMetadataStats(pluginId?: string) {
  const store = readStore(), prefix = pluginId ? `${pluginId}:` : "";
  let count = 0;
  for (const [key, entry] of Object.entries(store)) {
    if ((!prefix || key.startsWith(prefix)) && Date.now() - entry.at <= TTL) count++;
  }
  return { count };
}

export function clearMediaMetadata(pluginId?: string) {
  try {
    if (!pluginId) { localStorage.removeItem(STORAGE_KEY); return; }
    const store = readStore(), prefix = `${pluginId}:`;
    for (const key of Object.keys(store)) if (key.startsWith(prefix)) delete store[key];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch { /* best-effort */ }
}
