import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Episode } from "./protocol";

export default function DownloadPicker({ episodes, page, pageCount, onClose, onDownload, busy }: {
  episodes: Episode[]; page: number; pageCount: number; onClose: () => void; onDownload: (episodes: Episode[]) => void; busy: boolean;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => { if (element?.open) element.close(); };
  }, []);
  const available = episodes.filter(episode => !episode.locked);
  const all = available.length > 0 && available.every(episode => selected.has(episode.id));
  const toggle = (id: string) => setSelected(old => { const next = new Set(old); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const toggleAll = () => setSelected(all ? new Set() : new Set(available.map(episode => episode.id)));
  const chosen = episodes.filter(episode => selected.has(episode.id) && !episode.locked);
  return createPortal(<dialog ref={dialog} className="hpp-download-picker" aria-labelledby="download-picker-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <div>
      <header><h2 id="download-picker-title">下载选集</h2><button onClick={onClose} aria-label="关闭下载选集">×</button></header>
      <p>第 {page + 1} / {Math.max(1, pageCount)} 页 · 全选只选择本页剧集</p>
      <label className="hpp-download-all"><input type="checkbox" checked={all} onChange={toggleAll} disabled={busy || !available.length}/> 全选本页（{available.length} 集）</label>
      <div className="hpp-download-episodes">{episodes.map(episode => <label key={episode.id} className={episode.locked ? "locked" : ""}>
        <input type="checkbox" checked={selected.has(episode.id)} disabled={busy || episode.locked} onChange={() => toggle(episode.id)} />
        <span>{episode.label || episode.title || `第 ${episode.episodeNumber ?? episode.index} 集`}</span>
        {episode.locked && <small>不可下载</small>}
      </label>)}</div>
      <footer><button onClick={onClose} disabled={busy}>取消</button><button className="primary" disabled={busy || !chosen.length} onClick={() => onDownload(chosen)}>{busy ? "加入中…" : `下载所选（${chosen.length}）`}</button></footer>
    </div>
  </dialog>, document.body);
}
