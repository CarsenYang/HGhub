import { useSyncExternalStore } from "react";
import { pluginCommand, releaseMedia, type InstalledPlugin } from "./client";
import type { Category, MediaItem, Page } from "./protocol";
import { rememberMediaItems } from "./mediaMetadataCache";
import { fetchAssetUrls } from "./MediaCards";
import { seedPageCache } from "./usePagedPlugin";
import { cachedCategoryTree, rememberCategoryTree } from "./BrowsePages";

export type PrecacheState = {
  running: boolean;
  paused: boolean;
  done: number;
  total: number;
  current: string;
  errors: number;
};

const idle: PrecacheState = { running: false, paused: false, done: 0, total: 0, current: "尚未开始", errors: 0 };
let state: PrecacheState = idle;
let pausedByUser = false;
let runToken = 0;
let shouldPause: () => boolean = () => false;
const listeners = new Set<() => void>();

function emit(patch: Partial<PrecacheState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function usePrecacheState(): PrecacheState {
  return useSyncExternalStore(subscribe, () => state, () => idle);
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function waitForResume() {
  while (pausedByUser || shouldPause()) await sleep(250);
}
function flattenCategories(tree: Category[], out: Category[] = []): Category[] {
  for (const category of tree) { out.push(category); if (category.children?.length) flattenCategories(category.children, out); }
  return out;
}
function mediaIn(items: unknown[]): MediaItem[] {
  const out: MediaItem[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (Array.isArray(item.items)) out.push(...mediaIn(item.items));
    else if (typeof item.id === "string" && typeof item.title === "string") out.push(item as unknown as MediaItem);
  }
  return out;
}
function assetsOf(items: MediaItem[]): string[] {
  const out: string[] = [], seen = new Set<string>();
  for (const item of items) for (const asset of [item.cover, item.backdrop]) {
    if (typeof asset === "string" && asset && !seen.has(asset)) { seen.add(asset); out.push(asset); }
  }
  return out;
}

type Task = { label: string; run: () => Promise<void> };
async function pagedTask(plugin: InstalledPlugin, method: string, args: Record<string, unknown>, limit: number): Promise<void> {
  let cursor: string | undefined;
  let first = true;
  const assets: string[] = [];
  for (let pageIndex = 0; pageIndex < 8; pageIndex++) {
    await waitForResume();
    const page = await pluginCommand<Page<Record<string, unknown>>>("call", {
      id: plugin.meta.id, method, args: { ...args, ...(cursor ? { cursor } : {}), limit },
    });
    if (first) {
      seedPageCache(plugin, method, args, limit, page as Page<{ id: string }>);
      first = false;
    }
    const items = mediaIn(page.items || []);
    if (items.length) rememberMediaItems(plugin.meta.id, items);
    assets.push(...assetsOf(items));
    if (!page.next || page.next === cursor) break;
    cursor = page.next;
  }
  if (assets.length) {
    await waitForResume();
    const loaded = await fetchAssetUrls(plugin.meta.id, [...new Set(assets)]);
    for (const session of loaded.sessions) releaseMedia(session);
  }
}

async function planSource(plugin: InstalledPlugin, tasks: Task[], onError: () => void): Promise<void> {
  if (plugin.methods.includes("catalog.getCategories")) {
    try {
      let tree = cachedCategoryTree(plugin.meta.id, plugin.revision);
      if (!tree) {
        tree = await pluginCommand<Category[]>("call", { id: plugin.meta.id, method: "catalog.getCategories", args: {} });
        rememberCategoryTree(plugin.meta.id, plugin.revision, tree);
      }
      for (const category of flattenCategories(tree)) {
        tasks.push({ label: `${plugin.meta.name} · ${category.label}`, run: () => pagedTask(plugin, "catalog.list", { categoryId: category.id }, 40) });
      }
    } catch { onError(); }
  }
  const sources: [string, string, number][] = [
    ["home.getSections", "推荐分区", 20],
    ["feed.list", "信息流", 20],
    ["live.resolve", "直播", 40],
    ["articles.list", "图文", 40],
  ];
  for (const [method, label, limit] of sources) {
    if (plugin.methods.includes(method)) tasks.push({ label: `${plugin.meta.name} · ${label}`, run: () => pagedTask(plugin, method, {}, limit) });
  }
}

export function pausePrecache() {
  pausedByUser = true;
  emit({ paused: true });
}
export function resumePrecache() {
  pausedByUser = false;
  emit({ paused: false });
}
export function stopPrecache() {
  runToken++;
  pausedByUser = false;
  shouldPause = () => false;
  emit({ ...idle });
}
export function startPrecache(sources: InstalledPlugin[], options: { shouldPause?: () => boolean } = {}) {
  if (state.running) return;
  const token = ++runToken;
  pausedByUser = false;
  shouldPause = options.shouldPause || (() => false);
  emit({ running: true, paused: false, done: 0, total: 0, current: "准备中", errors: 0 });
  void (async () => {
    const tasks: Task[] = [];
    let errors = 0;
    for (const source of sources) {
      if (token !== runToken) return;
      emit({ current: `读取 ${source.meta.name} 分类` });
      await planSource(source, tasks, () => { errors++; });
    }
    if (token !== runToken) return;
    emit({ total: tasks.length, current: tasks.length ? tasks[0].label : "没有可缓存的页面" });
    for (const task of tasks) {
      if (token !== runToken) return;
      await waitForResume();
      emit({ current: task.label });
      try { await task.run(); } catch { errors++; }
      if (token !== runToken) return;
      emit({ done: state.done + 1, errors });
      await sleep(80);
    }
    if (token === runToken) emit({ running: false, paused: false, current: tasks.length ? "缓存完成" : "没有可缓存的页面", errors });
  })();
}
