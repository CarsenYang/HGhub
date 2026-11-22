import { useEffect } from "react";

export function detectTv(): boolean {
  const ua = navigator.userAgent;
  if (/Android TV|Google TV|BRAVIA|AFT[A-Z]|SmartTV|TV\b/i.test(ua)) return true;
  // Android TV WebViews usually report Android without touch points.
  return /Android/i.test(ua) && navigator.maxTouchPoints === 0 && window.innerWidth >= 1000;
}

function focusables(scope: ParentNode): HTMLElement[] {
  return [...scope.querySelectorAll<HTMLElement>(
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
  )].filter(element => {
    if (element.closest('[inert], [hidden]')) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1 && getComputedStyle(element).visibility !== "hidden";
  });
}

function navigate(direction: "up" | "down" | "left" | "right") {
  const dialog = document.querySelector<HTMLElement>("dialog[open]");
  const scope = dialog || document;
  const items = focusables(scope);
  if (!items.length) return false;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (!active || active === document.body || !items.includes(active)) {
    items[0].focus({ preventScroll: true });
    items[0].scrollIntoView({ block: "nearest", inline: "nearest" });
    return true;
  }
  const from = active.getBoundingClientRect();
  const fx = from.left + from.width / 2, fy = from.top + from.height / 2;
  let best: HTMLElement | null = null, bestScore = Infinity;
  for (const item of items) {
    if (item === active) continue;
    const rect = item.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    const dx = x - fx, dy = y - fy;
    const primary = direction === "left" ? -dx : direction === "right" ? dx : direction === "up" ? -dy : dy;
    if (primary <= 1) continue;
    const secondary = direction === "left" || direction === "right" ? Math.abs(dy) : Math.abs(dx);
    const score = primary + secondary * 2.5;
    if (score < bestScore) { best = item; bestScore = score; }
  }
  if (!best) return false;
  best.focus({ preventScroll: true });
  best.scrollIntoView({ block: "nearest", inline: "nearest" });
  return true;
}

export function useTvNavigation(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select")) return;
      const directions: Record<string, "up" | "down" | "left" | "right"> = {
        ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
      };
      const direction = directions[event.key];
      if (!direction) return;
      if (navigate(direction)) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}
