import type { ImageRef } from "./protocol";

export interface DownloadRecord {
  id: string;
  pluginId: string;
  mediaId: string;
  episodeId: string;
  playlistId?: string;
  title: string;
  mediaTitle?: string;
  episodeLabel?: string;
  episodeIndex?: number;
  poster?: string;
  cover?: string;
  /** 下载海报墙使用的完整封面引用；旧记录只有 cover，没有这一项。 */
  coverRef?: ImageRef;
  quality?: string;
  autoQuality?: boolean;
  streamIndex?: number;
  serverId?: string;
  resolverId?: string;
  resolverHost?: string;
  resolverStreamIndex?: number;
  resolverServers?: Record<string, string>;
  status: string;
  done: number;
  total: number;
  bytes: number;
  format: string;
  error?: string;
  createdAt: number;
}

export interface DownloadGroup {
  key: string;
  pluginId: string;
  mediaId: string;
  title: string;
  poster?: string;
  cover?: string;
  coverRef?: ImageRef;
  items: DownloadRecord[];
}

const episodeOrder = (record: DownloadRecord) => record.episodeIndex ?? Number.MAX_SAFE_INTEGER;
export function groupDownloads(records: DownloadRecord[]): DownloadGroup[] {
  const groups = new Map<string, DownloadGroup>();
  for (const record of records) {
    const key = `${record.pluginId}:${record.mediaId}`;
    const group = groups.get(key) || { key, pluginId: record.pluginId, mediaId: record.mediaId, title: record.mediaTitle || record.title, poster: record.poster, cover: record.cover, coverRef: record.coverRef, items: [] };
    group.items.push(record);
    if (!group.poster && record.poster) group.poster = record.poster;
    if (!group.cover && record.cover) group.cover = record.cover;
    if (!group.coverRef && record.coverRef) group.coverRef = record.coverRef;
    if (!group.title && record.mediaTitle) group.title = record.mediaTitle;
    groups.set(key, group);
  }
  for (const group of groups.values()) group.items.sort((a, b) => episodeOrder(a) - episodeOrder(b) || a.createdAt - b.createdAt);
  return [...groups.values()].sort((a, b) => (b.items[0]?.createdAt || 0) - (a.items[0]?.createdAt || 0));
}
