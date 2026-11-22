import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { onPluginAuthFailure, onPluginAuthSuccess, pluginCommand, pluginError, type InstalledPlugin } from "./client";
import type { MediaItem } from "./protocol";
import { clearMetadataCache } from './metadataCache';
import { emptyUpdateState, pendingUpdates, tickPluginUpdates, type UpdateState } from "./updateClient";

export interface LocalProgress { pluginId: string; mediaId: string; playlistId?: string; episodeId: string; positionSec: number; durationSec?: number; completed?: boolean; at: number }
export interface LibraryEntry { pluginId: string; mediaId: string; item: MediaItem; favorite: boolean; tracking: boolean; updatedAt: number; lastProgress?: LocalProgress; latestLabel?: string }
export interface Preferences { homeMode: "all" | "single" | "multiple"; homeIds: string[]; order: string[]; hiddenHomeIds: string[]; hiddenSections: string[]; sectionOrder: Record<string, string[]>; searchMode: "all" | "single" | "multiple"; searchIds: string[]; mature: boolean; playbackFallback: boolean; autoNext: boolean; autoEndpointSpeed: boolean; autoPrecache: boolean; autoImageCache: boolean; autoHighestQuality: boolean; tvMode: boolean }
const defaults: Preferences = { homeMode: "all", homeIds: [], order: [], hiddenHomeIds: [], hiddenSections: [], sectionOrder: {}, searchMode: "all", searchIds: [], mature: false, playbackFallback: true, autoNext: true, autoEndpointSpeed: false, autoPrecache: false, autoImageCache: false, autoHighestQuality: false, tvMode: false };
const MATURE_CACHE_KEY = "hpp.maturePluginIds";
function readMatureIds(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(MATURE_CACHE_KEY) || "[]");
    return new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : []);
  } catch { return new Set(); }
}
function readPreferences(): Preferences {
  try {
    const raw = JSON.parse(localStorage.getItem("hpp.preferences") || "{}"), p = { ...defaults };
    for (const key of ["homeMode", "searchMode"] as const) if (["all", "single", "multiple"].includes(raw[key])) p[key] = raw[key];
    for (const key of ["homeIds", "searchIds", "order", "hiddenHomeIds", "hiddenSections"] as const) if (Array.isArray(raw[key])) p[key] = [...new Set<string>(raw[key].filter((v: unknown) => typeof v === "string"))];
    if (raw.sectionOrder && typeof raw.sectionOrder === "object" && !Array.isArray(raw.sectionOrder)) p.sectionOrder = Object.fromEntries(Object.entries(raw.sectionOrder).filter(([,v]) => Array.isArray(v)).map(([id,v]) => [id, [...new Set((v as unknown[]).filter((id): id is string => typeof id === "string"))]]));
    p.mature = false; // Adult visibility is session-only; every launch starts hidden.
    p.playbackFallback = raw.playbackFallback !== false; p.autoNext = raw.autoNext !== false; p.autoEndpointSpeed = raw.autoEndpointSpeed === true; p.autoPrecache = raw.autoPrecache === true; p.autoImageCache = raw.autoImageCache === true; p.autoHighestQuality = raw.autoHighestQuality === true; p.tvMode = raw.tvMode === true; return p;
  } catch { return defaults; }
}
const Ctx = createContext<{
  plugins: InstalledPlugin[]; sources: InstalledPlugin[]; library: LibraryEntry[]; error: string; ready: boolean;
  isMaturePlugin: (pluginId: string) => boolean;
  isLibraryEntryVisible: (pluginId: string) => boolean;
  reload: () => Promise<void>; refreshLibrary: () => Promise<void>; prefs: Preferences; setPrefs: (p: Partial<Preferences>) => void;
  put: (pluginId: string, item: MediaItem, changes?: { favorite?: boolean; tracking?: boolean; latestLabel?: string }) => Promise<void>;
  authPrompt: { id: string; message: string } | null; clearAuth: () => void;
  updates: UpdateState; refreshUpdates: () => Promise<void>;
}>(null!);
export const useHost = () => useContext(Ctx);
export const libraryKey = (pluginId: string, mediaId: string) => JSON.stringify([pluginId, mediaId]);
export function HostProvider({ children }: { children: React.ReactNode }) {
  const [plugins, setPlugins] = useState<InstalledPlugin[]>([]), [library, setLibrary] = useState<LibraryEntry[]>([]), [error, setError] = useState(""), [ready, setReady] = useState(false);
  const [matureIds, setMatureIds] = useState<Set<string>>(readMatureIds);
  const [authPrompt, setAuthPrompt] = useState<{ id: string; message: string } | null>(null);
  const [updates, setUpdates] = useState(emptyUpdateState), startup = useRef<Promise<UpdateState> | null>(null), updateBusy = useRef(false);
  const refreshUpdates = useCallback(async () => { setUpdates(await pluginCommand<UpdateState>("updates.state")); }, []);
  useEffect(() => {
    let live = true;
    // StrictMode can subscribe twice; one host startup operation belongs to this app lifetime.
    if (!startup.current) startup.current = pluginCommand<UpdateState>("updates.startup", { requestId: crypto.randomUUID() });
    void startup.current.then(state => { if (live) setUpdates(state); }).catch(e => { if (live) setError(pluginError(e)); });
    const changed = () => { void refreshUpdates().catch(e => setError(pluginError(e))); };
    window.addEventListener("hpp.updates.changed", changed);
    return () => { live = false; window.removeEventListener("hpp.updates.changed", changed); };
  }, [refreshUpdates]);
  useEffect(() => {
    if (!updates.policy.autoInstall || !pendingUpdates(updates).length) return;
    let live = true;
    const tick = async () => {
      if (updateBusy.current) return; updateBusy.current = true;
      try { const state = await tickPluginUpdates(); if (live) setUpdates(state); }
      catch (e) { if (live) setError(pluginError(e)); } finally { updateBusy.current = false; }
    };
    const timer = window.setInterval(() => void tick(), 5000);
    const idle = () => { void tick(); };
    window.addEventListener("hpp.playback.idle", idle);
    return () => { live = false; clearInterval(timer); window.removeEventListener("hpp.playback.idle", idle); };
  }, [updates.policy.autoInstall, updates.items.map(i => `${i.id}:${i.status}:${i.version}`).join("|")]);
  const [prefs, setPreferences] = useState<Preferences>(readPreferences);
  const setPrefs = useCallback((p: Partial<Preferences>) => setPreferences(old => ({ ...old, ...p })), []);
  useEffect(() => { try { localStorage.setItem("hpp.preferences", JSON.stringify(prefs)); } catch { setError("无法保存显示偏好"); } }, [prefs]);
  useEffect(() => {
    if (!plugins.length) return;
    setMatureIds(old => {
      const next = new Set(old);
      for (const p of plugins) {
        if (p.meta.mature) next.add(p.meta.id); else next.delete(p.meta.id);
      }
      try { localStorage.setItem(MATURE_CACHE_KEY, JSON.stringify([...next])); } catch { /* 偏好仍可在本次会话生效 */ }
      return next;
    });
  }, [plugins]);
  const isMaturePlugin = useCallback((pluginId: string) => matureIds.has(pluginId) || !!plugins.find(p => p.meta.id === pluginId)?.meta.mature, [matureIds, plugins]);
  const isLibraryEntryVisible = useCallback((pluginId: string) => prefs.mature || (plugins.some(p => p.meta.id === pluginId) && !isMaturePlugin(pluginId)), [prefs.mature, plugins, isMaturePlugin]);
  const refreshLibrary = useCallback(async () => { setLibrary(await pluginCommand<LibraryEntry[]>("library.list")); }, []);
  const reload = useCallback(async () => {
    try { setPlugins(await pluginCommand<InstalledPlugin[]>("list")); setError(""); }
    catch (e) { setError(pluginError(e)); } finally { setReady(true); }
  }, []);
  useEffect(() => {
    void reload(); void refreshLibrary().catch(e => setError(pluginError(e)));
    const changed = () => { clearMetadataCache(); void reload(); void refreshLibrary().catch(e => setError(pluginError(e))); };
    window.addEventListener("hpp.changed", changed); return () => window.removeEventListener("hpp.changed", changed);
  }, [reload, refreshLibrary]);
  useEffect(() => onPluginAuthFailure(f => { clearMetadataCache(); if (!f.silent) setAuthPrompt(f); }), []);
  useEffect(() => onPluginAuthSuccess(id => { clearMetadataCache(); setAuthPrompt(old => old?.id === id ? null : old); }), []);
  const sources = useMemo(() => plugins.filter(p => p.enabled && p.meta.kind !== "resolver" && ["ready", "unloaded"].includes(p.status) && (prefs.mature || !p.meta.mature)).sort((a,b) => {
    if (a.meta.mature !== b.meta.mature) return a.meta.mature ? 1 : -1;
    const index = (id: string) => { const n=prefs.order.indexOf(id);return n<0?10000:n; }; return index(a.meta.id)-index(b.meta.id);
  }), [plugins, prefs]);
  const endpointProbed = useRef(new Set<string>());
  useEffect(() => {
    if (!prefs.autoEndpointSpeed || !plugins.length) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        for (const plugin of plugins) {
          if (!live) return;
          if (!plugin.enabled || !["ready", "unloaded"].includes(plugin.status) || !plugin.methods.includes("endpoints.list") || endpointProbed.current.has(plugin.meta.id) || document.querySelector("video")) continue;
          endpointProbed.current.add(plugin.meta.id);
          try {
            const probes = await pluginCommand<{ id: string; latencyMs: number; ok: boolean }[]>("endpoint.probe", { id: plugin.meta.id, requestId: crypto.randomUUID() });
            if (!live) return;
            const fastest = probes.filter(probe => probe.ok).sort((a, b) => a.latencyMs - b.latencyMs)[0];
            const playerOpen = !!document.querySelector("video");
            if (fastest && fastest.id !== plugin.endpoint?.id && !playerOpen) {
              await pluginCommand("endpoint.set", { id: plugin.meta.id, endpointId: fastest.id });
            }
          } catch { /* keep the current endpoint */ }
        }
      })();
    }, 12000);
    return () => { live = false; window.clearTimeout(timer); };
  }, [plugins, prefs.autoEndpointSpeed]);
  useEffect(() => {
    const endpointChanged = () => { void reload().catch(e => setError(pluginError(e))); void refreshLibrary().catch(e => setError(pluginError(e))); };
    window.addEventListener("hpp.endpoint.changed", endpointChanged);
    return () => window.removeEventListener("hpp.endpoint.changed", endpointChanged);
  }, [reload, refreshLibrary]);
  const put = useCallback(async (pluginId: string, item: MediaItem, changes = {}) => { await pluginCommand("library.put", { pluginId, item, ...changes }); await refreshLibrary(); }, [refreshLibrary]);
  return <Ctx.Provider value={{ plugins, sources, library, isMaturePlugin, isLibraryEntryVisible, error, ready, reload, refreshLibrary, prefs, setPrefs, put, authPrompt, clearAuth: () => setAuthPrompt(null), updates, refreshUpdates }}>{children}</Ctx.Provider>;
}
