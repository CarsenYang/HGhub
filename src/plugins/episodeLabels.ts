import type { Episode } from "./protocol";

/** Some plugins put a prose description in `label`; keep numbering primary. */
export function episodeDisplay(episode: Episode) {
  const number = episode.episodeNumber ?? episode.index;
  const raw = (episode.label || episode.title || "").trim();
  if (number !== undefined && number > 0) {
    const primary = String(number).padStart(2, "0");
    const secondary = raw && !/^\d+$/.test(raw) && raw !== primary ? raw : undefined;
    return { primary, secondary, full: `第 ${number} 集${raw ? ` · ${raw}` : ""}` };
  }
  return { primary: raw || "剧集", secondary: undefined, full: raw || "剧集" };
}
