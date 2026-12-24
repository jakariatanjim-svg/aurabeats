/**
 * Automatic season + event skinning for web and Android.
 *
 * Dates follow Bangladesh time (UTC+6): Oct–Feb = winter, Mar–Sep = summer.
 * Events override the icon on their day: New Year (Jan 1), Pohela Boishakh
 * (Apr 14) and Christmas (Dec 25). Everything is derived from the device
 * clock — no network call, no sign-in, no manual switch.
 */
import { useSyncExternalStore } from "react";

export type Season = "summer" | "winter";
export type SeasonEvent = "none" | "new-year" | "pohela-boishakh" | "christmas";
export type IconKey = Season | Exclude<SeasonEvent, "none">;

export interface SeasonInfo {
  season: Season;
  event: SeasonEvent;
  icon: IconKey;
  iconSrc: string;
  color: string;
  label: string;
}

const ICONS: Record<IconKey, { src: string; color: string; label: string }> = {
  summer: { src: "/icons/summer.png", color: "#f59e0b", label: "Summer" },
  winter: { src: "/icons/winter.png", color: "#38bdf8", label: "Winter" },
  "new-year": { src: "/icons/new-year.png", color: "#1e3a8a", label: "New Year" },
  "pohela-boishakh": { src: "/icons/pohela-boishakh.png", color: "#dc2626", label: "Pohela Boishakh" },
  christmas: { src: "/icons/christmas.png", color: "#1d4ed8", label: "Christmas" },
};

/** Month and day in Asia/Dhaka (UTC+6, no daylight saving). */
function banglaDate(now: Date): { month: number; day: number } {
  const bd = new Date(now.getTime() + 6 * 60 * 60 * 1000);
  return { month: bd.getUTCMonth() + 1, day: bd.getUTCDate() };
}

export function seasonFor(now: Date = new Date()): SeasonInfo {
  const { month, day } = banglaDate(now);
  const season: Season = month >= 3 && month <= 9 ? "summer" : "winter";
  let event: SeasonEvent = "none";
  if (month === 1 && day === 1) event = "new-year";
  else if (month === 4 && day === 14) event = "pohela-boishakh";
  else if (month === 12 && day === 25) event = "christmas";
  const icon: IconKey = event === "none" ? season : event;
  const meta = ICONS[icon];
  return { season, event, icon, iconSrc: meta.src, color: meta.color, label: meta.label };
}

let current = seasonFor();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;

/** Recompute at the next Bangladesh midnight, and when the tab wakes up. */
function schedule() {
  if (timer) clearTimeout(timer);
  const now = Date.now();
  const bd = new Date(now + 6 * 60 * 60 * 1000);
  const next = Date.UTC(bd.getUTCFullYear(), bd.getUTCMonth(), bd.getUTCDate() + 1) - 6 * 60 * 60 * 1000;
  timer = setTimeout(refresh, Math.max(1000, next - now + 1000));
}

export function refresh() {
  current = seasonFor();
  applySeasonChrome(current);
  listeners.forEach((l) => l());
  schedule();
}

function subscribe(f: () => void) {
  listeners.add(f);
  if (!timer) {
    schedule();
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
  }
  return () => {
    listeners.delete(f);
    if (!listeners.size) {
      if (timer) clearTimeout(timer);
      timer = null;
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible);
    }
  };
}
const onVisible = () => {
  if (document.visibilityState === "visible") refresh();
};
const getSnapshot = () => current;

export function useSeason(): SeasonInfo {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Write the season to <html> and swap browser/PWA icons in place. */
export function applySeasonChrome(info: SeasonInfo = current) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.season = info.season;
  root.dataset.event = info.event;
  root.dataset.icon = info.icon;
  const set = (sel: string, attr: string, value: string) => document.querySelectorAll(sel).forEach((el) => el.setAttribute(attr, value));
  set('link[rel="icon"][type="image/png"]', "href", info.iconSrc);
  set('link[rel="apple-touch-icon"]', "href", info.iconSrc);
  set('meta[name="msapplication-TileImage"]', "content", info.iconSrc);
  set('meta[name="theme-color"]', "content", info.color);
  // Installed PWA: point the live manifest at this season's generated icons.
  const manifest = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (manifest && manifest.dataset.season !== info.icon) {
    fetch("/manifest.json", { cache: "no-store" })
      .then((r) => r.json())
      .then((json) => {
        if (!json?.icons) return;
        json.icons = json.icons
          .filter((i: { type?: string }) => i.type !== "image/svg+xml")
          .map((i: Record<string, unknown>) => ({ ...i, src: info.iconSrc }));
        if (!json.icons.some((i: { purpose?: string }) => i.purpose === "maskable")) {
          json.icons.push({ src: info.iconSrc, sizes: "512x512", type: "image/png", purpose: "maskable" });
        }
        if (manifest.href.startsWith("blob:")) URL.revokeObjectURL(manifest.href);
        manifest.dataset.season = info.icon;
        manifest.href = URL.createObjectURL(new Blob([JSON.stringify(json)], { type: "application/manifest+json" }));
      })
      .catch(() => {});
  }
}
