import { useState } from "react";
import { clearAdultGate, createRecoveryCode, hasAdultGate, setAdultGate, verifyAdultPassword, verifyRecoveryCode } from "./adultGate";

type Mode = "setup" | "unlock" | "recovery" | "showRecovery";
const validPassword = (value: string) => /^[A-Za-z0-9]{4,8}$/.test(value);

export default function AdultGateDialog({ onClose, onEnabled }: { onClose: () => void; onEnabled: () => void }) {
  const [mode, setMode] = useState<Mode>(() => hasAdultGate() ? "unlock" : "setup");
  const [password, setPassword] = useState(""), [confirm, setConfirm] = useState(""), [recoveryInput, setRecoveryInput] = useState("");
  const [recoveryCode, setRecoveryCode] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const setup = async () => {
    if (!validPassword(password)) { setError("密码只能使用数字或字母，长度 4–8 位"); return; }
    if (password !== confirm) { setError("两次输入的密码不一致"); return; }
    setBusy(true); setError("");
    try {
      const code = createRecoveryCode();
      await setAdultGate(password, code);
      setRecoveryCode(code); setMode("showRecovery");
    } catch { setError("无法保存密码，请重试"); }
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
  const recover = async () => {
    setBusy(true); setError("");
    try {
      if (await verifyRecoveryCode(recoveryInput)) {
        clearAdultGate(); setPassword(""); setConfirm(""); setRecoveryInput(""); setMode("setup");
        setError("恢复码正确，请设置新密码");
      } else setError("恢复码不正确");
    } catch { setError("无法校验恢复码，请重试"); }
    finally { setBusy(false); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(recoveryCode); setCopied(true); } catch { setCopied(false); }
  };

  return <div className="hpp-gate-overlay" role="dialog" aria-modal="true" aria-labelledby="hpp-gate-title">
    <div className="hpp-gate-dialog">
      <header><h2 id="hpp-gate-title">{mode === "unlock" ? "开启成人内容" : mode === "recovery" ? "找回成人内容密码" : "设置成人内容密码"}</h2><button aria-label="关闭" onClick={onClose}>×</button></header>
      {mode === "setup" && <>
        <p>第一次开启需要设置密码，之后每次开启都要输入。密码只能使用数字或字母，长度 4–8 位。</p>
        <label>密码<input type="password" inputMode="text" autoComplete="new-password" maxLength={8} value={password} onChange={e => { setPassword(e.target.value); setError(""); }} /></label>
        <label>确认密码<input type="password" inputMode="text" autoComplete="new-password" maxLength={8} value={confirm} onChange={e => { setConfirm(e.target.value); setError(""); }} /></label>
        {error && <p className="hpp-gate-error" role="alert">{error}</p>}
        <footer><button onClick={onClose} disabled={busy}>取消</button><button className="primary" onClick={() => void setup()} disabled={busy || !password || !confirm}>{busy ? "保存中…" : "设置并开启"}</button></footer>
      </>}
      {mode === "unlock" && <>
        <p>输入成人内容密码后才会显示相关插件和内容。</p>
        <label>密码<input type="password" inputMode="text" autoComplete="current-password" maxLength={8} value={password} onChange={e => { setPassword(e.target.value); setError(""); }} /></label>
        {error && <p className="hpp-gate-error" role="alert">{error}</p>}
        <footer><button onClick={() => { setMode("recovery"); setPassword(""); setError(""); }}>忘记密码</button><button onClick={onClose} disabled={busy}>取消</button><button className="primary" onClick={() => void unlock()} disabled={busy || !password}>{busy ? "验证中…" : "验证并开启"}</button></footer>
      </>}
      {mode === "recovery" && <>
        <p>输入设置密码时保存的恢复码。恢复成功后会清除旧密码，并要求重新设置。</p>
        <label>恢复码<input inputMode="text" autoComplete="off" spellCheck={false} placeholder="XXXXX-XXXXX" value={recoveryInput} onChange={e => { setRecoveryInput(e.target.value); setError(""); }} /></label>
        {error && <p className="hpp-gate-error" role="alert">{error}</p>}
        <footer><button onClick={() => { setMode("unlock"); setError(""); }}>返回</button><button onClick={() => { if (window.confirm("清除成人内容锁？不会删除片库、插件或历史，但需要重新设置密码。")) { clearAdultGate(); setPassword(""); setConfirm(""); setMode("setup"); setError("旧密码已清除，请设置新密码"); } }}>恢复码也丢失</button><button className="primary" onClick={() => void recover()} disabled={busy || !recoveryInput.trim()}>{busy ? "验证中…" : "验证恢复码"}</button></footer>
      </>}
      {mode === "showRecovery" && <>
        <p>密码已保存。请把下面的恢复码保存到安全的地方；忘记密码时只能靠它重置。</p>
        <div className="hpp-gate-recovery"><code>{recoveryCode}</code><button onClick={() => void copy()}>{copied ? "已复制" : "复制"}</button></div>
        <p className="hpp-gate-note">恢复码只显示这一次。丢失后只能清除成人内容锁并重新设置，不会删除片库和插件。</p>
        <footer><button onClick={() => { clearAdultGate(); setMode("setup"); setRecoveryCode(""); setError("请重新设置密码"); }}>重新设置</button><button className="primary" onClick={onEnabled}>我已保存，开启</button></footer>
      </>}
    </div>
  </div>;
}
