import { pluginCommand, type InstalledPlugin } from './client';

// Only provider metadata is cached. Playback URLs and sessions are always resolved live.
const TTL = 5 * 60_000, LIMIT = 128;
const methods = new Set(['media.getDetail', 'media.listEpisodes', 'catalog.getCategories', 'catalog.getFilters', 'catalog.list', 'home.getSections', 'home.listSection']);
/* 首页快照只保存首屏第一页，用于冷启动时先铺满再后台校准；过期或插件变化即失效。 */
const snapshotMethods = new Set(['home.getSections', 'home.listSection', 'catalog.list']);
const SNAPSHOT_KEY = 'hpp.snapshot.v1';
const SNAPSHOT_TTL = 12 * 60 * 60_000, SNAPSHOT_ENTRIES = 12, SNAPSHOT_ITEMS = 24, SNAPSHOT_BYTES = 160_000;
/** 命中快照后立即在后台拉一次真实数据，因此这份副本只需撑过一次首屏渲染。 */
const SNAPSHOT_HOLD = 10_000;
type Entry = { expires: number; value?: unknown; pending?: Promise<unknown>; requestId?: string; snapshot?: boolean };
const entries = new Map<string, Entry>();
function key(plugin: InstalledPlugin, method: string, args: Record<string, unknown>) {
  return JSON.stringify([plugin.meta.id, plugin.revision, plugin.endpoint?.url, method, args]);
}
function trim() {
  while (entries.size > LIMIT) {
    const id = entries.keys().next().value!, entry = entries.get(id)!;
    if (entry.requestId) void pluginCommand('cancel', { requestId: entry.requestId }).catch(() => {});
    entries.delete(id);
  }
}
type Snapshot = { at: number; value: unknown };
function readSnapshots(): Record<string, Snapshot> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, Snapshot> : {};
  } catch { return {}; }
}
function writeSnapshots(all: Record<string, Snapshot>) {
  try { localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(all)); } catch { /* 快照是尽力而为的加速手段。 */ }
}
function compactItem(item: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const field of ['id', 'title', 'type', 'cover', 'backdrop', 'tags', 'score', 'year', 'status', 'episodeCount', 'totalEpisodes', 'badge']) {
    if (item[field] !== undefined) out[field] = item[field];
  }
  return out;
}
function compactPage(value: unknown): unknown {
  const page = value as { items?: unknown } | null;
  if (!page || !Array.isArray(page.items)) return undefined;
  const items = page.items.slice(0, SNAPSHOT_ITEMS).flatMap(raw => {
    if (!raw || typeof raw !== 'object') return [];
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== 'string') return [];
    if (Array.isArray(item.items)) {
      return [{ id: item.id, title: item.title, layout: item.layout, imageAspect: item.imageAspect, more: item.more,
        items: item.items.slice(0, SNAPSHOT_ITEMS).flatMap(child => child && typeof child === 'object' && typeof (child as { id?: unknown }).id === 'string' ? [compactItem(child as Record<string, unknown>)] : []) }];
    }
    return [compactItem(item)];
  });
  // 上一轮的游标可能早已失效，快照只负责首屏画面，分页一律等后台校准后的真实结果。
  return { items, next: null };
}
function storeSnapshot(id: string, method: string, args: Record<string, unknown>, value: unknown) {
  if (!snapshotMethods.has(method) || args.cursor !== undefined) return;
  const page = compactPage(value);
  if (!page) return;
  let raw: string;
  try { raw = JSON.stringify(page); } catch { return; }
  if (raw.length > SNAPSHOT_BYTES) return;
  const all = readSnapshots(), now = Date.now();
  all[id] = { at: now, value: page };
  writeSnapshots(Object.fromEntries(Object.entries(all)
    .filter(([, entry]) => entry && typeof entry.at === 'number' && now - entry.at <= SNAPSHOT_TTL)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, SNAPSHOT_ENTRIES)));
}
function hydrateSnapshots() {
  const now = Date.now();
  for (const [id, entry] of Object.entries(readSnapshots())) {
    if (!entry || typeof entry.at !== 'number' || now - entry.at > SNAPSHOT_TTL || entry.value === undefined) continue;
    entries.set(id, { expires: now + SNAPSHOT_HOLD, value: entry.value, snapshot: true });
  }
}
hydrateSnapshots();
/** 读取是否由磁盘快照提供；命中一次即失效，调用方据此安排后台校准。 */
export function wasSnapshot(plugin: InstalledPlugin, method: string, args: Record<string, unknown>) {
  const entry = entries.get(key(plugin, method, args));
  if (!entry?.snapshot) return false;
  entry.snapshot = false;
  return true;
}
export function clearMetadataCache() {
  for (const entry of entries.values()) if (entry.requestId) void pluginCommand('cancel', { requestId: entry.requestId }).catch(() => {});
  entries.clear();
}
export function peekMetadata<T>(plugin: InstalledPlugin, method: string, args: Record<string, unknown>): T | undefined {
  const id = key(plugin, method, args), entry = entries.get(id);
  if (!entry || entry.expires <= Date.now()) { entries.delete(id); return undefined; }
  entries.delete(id); entries.set(id, entry);
  return entry.value as T | undefined;
}
export function storeMetadata(plugin: InstalledPlugin, method: string, args: Record<string, unknown>, value: unknown) {
  const id = key(plugin, method, args);
  entries.delete(id); entries.set(id, { value, expires: Date.now() + TTL }); trim();
}
export async function readMetadata<T>(plugin: InstalledPlugin, method: string, args: Record<string, unknown>, refresh = false, notifyAuth = true): Promise<T> {
  if (!methods.has(method)) throw new Error('This method cannot be cached: ' + method);
  const id = key(plugin, method, args);
  if (!refresh) {
    const value = peekMetadata<T>(plugin, method, args);
    if (value !== undefined) return value;
    const pending = entries.get(id)?.pending;
    if (pending) return pending as Promise<T>;
  }
  const entry: Entry = { expires: Date.now() + TTL, requestId: crypto.randomUUID() };
  // A shared read survives route changes; its result may only update a live consumer.
  entry.pending = pluginCommand<T>('call', { id: plugin.meta.id, method, args, requestId: entry.requestId }, { notifyAuth }).then(value => {
    if (entries.get(id) === entry) { entry.value = value; entry.expires = Date.now() + TTL; delete entry.pending; delete entry.requestId; storeSnapshot(id, method, args, value); }
    return value;
  }, error => { if (entries.get(id) === entry) entries.delete(id); throw error; });
  entries.set(id, entry); trim();
  return entry.pending as Promise<T>;
}
