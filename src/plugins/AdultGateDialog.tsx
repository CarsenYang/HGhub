import { useState } from "react";
import { hasAdultGate, setAdultGate, verifyAdultPassword } from "./adultGate";

type Mode = "setup" | "unlock";
const validPassword = (value: string) => /^[A-Za-z0-9]{4,8}$/.test(value);

export default function AdultGateDialog({ onClose, onEnabled }: { onClose: () => void; onEnabled: () => void }) {
  const [mode, setMode] = useState<Mode>(() => hasAdultGate() ? "unlock" : "setup");
  const [password, setPassword] = useState(""), [confirm, setConfirm] = useState("");
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);

  const setup = async () => {
    if (!validPassword(password)) { setError("密码只能使用数字或字母，长度 4–8 位"); return; }
    if (password !== confirm) { setError("两次输入的密码不一致"); return; }
    setBusy(true); setError("");
    try { await setAdultGate(password); onEnabled(); }
    catch { setError("无法保存密码，请重试"); }
    finally { setBusy(false); }
  };
  const unlock = async () => {
    if (!validPassword(password)) { setError("请输入 4–8 位数字或字母密码"); return; }
    setBusy(true); setError("");
    try {
      if (await verifyAdultPassword(password)) onEnabled();
      else setError("密码不正确");
    } catch { setError("无法读取密码，请重试"); }
    finally { setBusy(false); }
  };

  return <div className="hpp-gate-overlay" role="dialog" aria-modal="true" aria-labelledby="hpp-gate-title">
    <div className="hpp-gate-dialog">
      <header><h2 id="hpp-gate-title">{mode === "unlock" ? "开启成人内容" : "设置成人内容密码"}</h2><button aria-label="关闭" onClick={onClose}>×</button></header>
      {mode === "setup" && <>
        <p>第一次开启需要设置密码，之后每次开启都要输入。密码只能使用数字或字母，长度 4–8 位。</p>
        <p className="hpp-gate-warning"><strong>忘记密码无法找回。</strong>只能卸载 App、清除应用数据后重新安装；重装后插件、片库、历史等本地数据也会一起清除。</p>
        <label>密码<input type="password" inputMode="text" autoComplete="new-password" maxLength={8} value={password} onChange={e => { setPassword(e.target.value); setError(""); }} /></label>
        <label>确认密码<input type="password" inputMode="text" autoComplete="new-password" maxLength={8} value={confirm} onChange={e => { setConfirm(e.target.value); setError(""); }} /></label>
        {error && <p className="hpp-gate-error" role="alert">{error}</p>}
        <footer><button onClick={onClose} disabled={busy}>取消</button><button className="primary" onClick={() => void setup()} disabled={busy || !password || !confirm}>{busy ? "保存中…" : "设置并开启"}</button></footer>
      </>}
      {mode === "unlock" && <>
        <p>输入成人内容密码后才会显示相关插件和内容。</p>
        <label>密码<input type="password" inputMode="text" autoComplete="current-password" maxLength={8} value={password} onChange={e => { setPassword(e.target.value); setError(""); }} /></label>
        {error && <p className="hpp-gate-error" role="alert">{error}</p>}
        <footer><button onClick={onClose} disabled={busy}>取消</button><button className="primary" onClick={() => void unlock()} disabled={busy || !password}>{busy ? "验证中…" : "验证并开启"}</button></footer>
      </>}
    </div>
  </div>;
}
