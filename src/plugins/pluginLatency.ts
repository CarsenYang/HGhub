/** Rolling API latency samples; host policy only, never sent to plugins. */
const KEY = "hpp.pluginLatency";
const TTL = 7 * 24 * 60 * 60_000;
const MIN_SAMPLES = 2;
type Sample = { avg: number; count: number; at: number };
let samples: Record<string, Sample> = read();
let version = 0;
let flush: number | undefined;
const listeners = new Set<() => void>();

function read(): Record<string, Sample> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<string, Sample> = {};
    for (const [id, value] of Object.entries(raw)) {
      const entry = value as Partial<Sample>;
      if (typeof entry.avg === "number" && Number.isFinite(entry.avg) && typeof entry.count === "number" && typeof entry.at === "number" && Date.now() - entry.at <= TTL) out[id] = { avg: entry.avg, count: entry.count, at: entry.at };
    }
    return out;
  } catch { return {}; }
}
function persist() {
  if (flush !== undefined) return;
  flush = window.setTimeout(() => {
    flush = undefined;
    try { localStorage.setItem(KEY, JSON.stringify(samples)); } catch { /* best-effort */ }
  }, 800);
}
export function recordPluginLatency(pluginId: string, ms: number) {
  if (!pluginId || !Number.isFinite(ms) || ms < 0) return;
  const previous = samples[pluginId];
  const count = (previous?.count || 0) + 1;
  const avg = previous ? previous.avg * 0.7 + ms * 0.3 : ms;
  samples[pluginId] = { avg, count, at: Date.now() };
  version++;
  for (const listener of listeners) listener();
  persist();
}
export function getPluginLatency(pluginId: string): number | null {
  const sample = samples[pluginId];
  if (!sample || sample.count < MIN_SAMPLES || Date.now() - sample.at > TTL) return null;
  return sample.avg;
}
export function clearPluginLatency(pluginId?: string) {
  if (pluginId) delete samples[pluginId]; else samples = {};
  version++;
  for (const listener of listeners) listener();
  persist();
}
export function subscribePluginLatency(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function pluginLatencyVersion() { return version; }
