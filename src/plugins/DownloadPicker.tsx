import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Episode } from "./protocol";
import { episodeDisplay } from "./episodeLabels";

const PAGE_SIZE = 50;
export default function DownloadPicker({ episodes, qualities = [], onClose, onDownload, busy }: {
  episodes: Episode[]; qualities?: { index: number; label?: string; height?: number }[]; onClose: () => void; onDownload: (episodes: Episode[], quality?: { index: number; label?: string }) => void; busy: boolean;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(0);
  const [quality, setQuality] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => { if (element?.open) element.close(); };
  }, []);
  const pageCount = Math.max(1, Math.ceil(episodes.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageEpisodes = episodes.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const available = pageEpisodes.filter(episode => !episode.locked);
  const all = available.length > 0 && available.every(episode => selected.has(episode.id));
  const toggle = (id: string) => setSelected(old => { const next = new Set(old); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const toggleAll = () => setSelected(old => { const next = new Set(old); for (const episode of available) { if (all) next.delete(episode.id); else next.add(episode.id); } return next; });
  const chosen = episodes.filter(episode => selected.has(episode.id) && !episode.locked);
  const selectedQuality = quality === "" ? undefined : qualities.find(item => String(item.index) === quality);
  return createPortal(<dialog ref={dialog} className="hpp-download-picker" aria-labelledby="download-picker-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <div>
      <header><h2 id="download-picker-title">下载选集</h2><button onClick={onClose} aria-label="关闭下载选集">×</button></header>
      <label className="hpp-download-quality">下载清晰度<select value={quality} onChange={event => setQuality(event.target.value)} disabled={busy}>
        <option value="">自动 · 最高清晰度</option>
        {qualities.map(item => <option key={item.index} value={item.index}>{item.label || (item.height ? `${item.height}p` : `播放流 ${item.index + 1}`)}</option>)}
      </select></label>
      <div className="hpp-download-pager"><button type="button" disabled={busy || currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</button><span>第 {currentPage + 1} / {pageCount} 页 · 共 {episodes.length} 集</span><button type="button" disabled={busy || currentPage >= pageCount - 1} onClick={() => setPage(currentPage + 1)}>下一页</button></div>
      <label className="hpp-download-all"><input type="checkbox" checked={all} onChange={toggleAll} disabled={busy || !available.length}/> 全选本页（{available.length} 集）· 已选 {chosen.length} 集</label>
      <div className="hpp-download-episodes">{pageEpisodes.map(episode => <label key={episode.id} className={episode.locked ? "locked" : ""}>
        <input type="checkbox" checked={selected.has(episode.id)} disabled={busy || episode.locked} onChange={() => toggle(episode.id)} />
        <span className="hpp-download-episode-label"><strong>{episodeDisplay(episode).primary}</strong>{episodeDisplay(episode).secondary && <small>{episodeDisplay(episode).secondary}</small>}</span>
        {episode.locked && <small>不可下载</small>}
      </label>)}</div>
      <footer><button onClick={onClose} disabled={busy}>取消</button><button className="primary" disabled={busy || !chosen.length} onClick={() => onDownload(chosen, selectedQuality ? { index: selectedQuality.index, label: selectedQuality.label || (selectedQuality.height ? `${selectedQuality.height}p` : undefined) } : undefined)}>{busy ? "加入中…" : `下载所选（${chosen.length}）`}</button></footer>
    </div>
  </dialog>, document.body);
}
