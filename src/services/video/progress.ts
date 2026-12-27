/**
 * How far every video was watched.
 *
 * Two writers: our own players (live, while the video plays) and the
 * signed-in YouTube account (the red bars YouTube keeps itself). The bar
 * on a thumbnail reads from here, so it is always current — and a video
 * watched on youtube.com shows the same bar here.
 */
import { useSyncExternalStore } from "react";
import { storage } from "@/utils/storage";

export type ProgressSource = "app" | "youtube";

export interface WatchProgress {
  /** seconds watched */
  seconds: number;
  /** the video's length (0 = not known yet) */
  duration: number;
  /** 0..1 of the video */
  percent: number;
  /** when it was last updated */
  updatedAt: number;
  source: ProgressSource;
}

/** What YouTube itself knows about a video. */
export interface ProgressEntry {
  id: string;
  /** 0..1 */
  percent: number;
  /** exact position, when YouTube gives one */
  seconds?: number;
  duration?: number;
}

const K = "video:progress";
const MAX_ENTRIES = 500;

interface Stored {
  s: number;
  d: number;
  p: number;
  u: number;
  /** 0 = the app, 1 = YouTube */
  o: 0 | 1;
}

function load(): Record<string, WatchProgress> {
  const raw = storage.get<Record<string, Stored>>(K, {});
  const out: Record<string, WatchProgress> = {};
  for (const [id, s] of Object.entries(raw)) {
    if (!s || typeof s.s !== "number" || !Number.isFinite(s.s)) continue;
    out[id] = { seconds: s.s, duration: s.d || 0, percent: s.p || 0, updatedAt: s.u || 0, source: s.o === 1 ? "youtube" : "app" };
  }
  return out;
}

let map: Record<string, WatchProgress> = load();
const listeners = new Set<() => void>();

/** Saving on every tick would be too much, so the map is written at most
 * every few seconds (and when the page is hidden). */
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function save(): void {
  const keys = Object.keys(map);
  if (keys.length > MAX_ENTRIES) {
    const newest = keys.sort((a, b) => (map[b]?.updatedAt ?? 0) - (map[a]?.updatedAt ?? 0)).slice(0, MAX_ENTRIES);
    const next: Record<string, WatchProgress> = {};
    for (const k of newest) next[k] = map[k];
    map = next;
  }
  const raw: Record<string, Stored> = {};
  for (const [id, p] of Object.entries(map)) {
    raw[id] = { s: Math.round(p.seconds), d: Math.round(p.duration), p: Math.round(p.percent * 1000) / 1000, u: p.updatedAt, o: p.source === "youtube" ? 1 : 0 };
  }
  storage.set(K, raw);
}

function scheduleSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    save();
  }, 2500);
}

function commit(id: string, entry: WatchProgress): void {
  map = { ...map, [id]: entry };
  listeners.forEach((l) => l());
  scheduleSave();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export const watchProgress = {
  /** The bar of one video (undefined = never watched here). */
  get: (id: string): WatchProgress | undefined => map[id],
  /** Our own playback: the position the video is at right now. */
  set(id: string, seconds: number, duration = 0): void {
    if (!id || !Number.isFinite(seconds) || seconds < 0) return;
    const prev = map[id];
    const dur = duration > 0 ? duration : (prev?.duration ?? 0);
    const percent = dur > 0 ? Math.min(1, seconds / dur) : (prev?.percent ?? 0);
    if (prev && prev.seconds === seconds && prev.duration === dur && prev.percent === percent) return;
    commit(id, { seconds, duration: dur, percent, updatedAt: Date.now(), source: "app" });
  },
  /**
   * The account's own bars. Ours wins when we watched the video after this
   * round started; otherwise the further position of the two is kept.
   */
  merge(entries: ProgressEntry[], at = Date.now()): void {
    for (const e of entries) {
      if (!e.id || !(e.percent > 0)) continue;
      const cur = map[e.id];
      if (cur && cur.source === "app" && cur.updatedAt > at) continue;
      const percent = Math.max(cur?.percent ?? 0, Math.min(1, e.percent));
      const seconds = e.seconds ?? cur?.seconds ?? 0;
      const duration = e.duration || cur?.duration || 0;
      if (cur && cur.source === "youtube" && cur.percent === percent) continue;
      commit(e.id, { seconds, duration, percent, updatedAt: at, source: "youtube" });
    }
  },
  /** Where to continue a video (0 = start at the beginning). */
  resumeAt(id: string, duration = 0): number {
    const p = map[id];
    if (!p) return 0;
    const dur = duration || p.duration;
    const seconds = p.seconds || (dur > 0 ? p.percent * dur : 0);
    if (!(seconds > 15)) return 0;
    if (p.percent >= 0.98) return 0; // finished
    if (dur > 0 && seconds > dur - 20) return 0; // (nearly) finished
    return Math.floor(seconds);
  },
  /** Forgets one video (or all of them). */
  clear(id?: string): void {
    if (!id) {
      map = {};
    } else {
      const next = { ...map };
      delete next[id];
      map = next;
    }
    listeners.forEach((l) => l());
    save();
  },
};

/** The bar of one video, live. */
export function useWatchProgress(id: string): WatchProgress | undefined {
  return useSyncExternalStore(
    subscribe,
    () => watchProgress.get(id),
    () => watchProgress.get(id),
  );
}

/** The bar of one video as a 0..1 number (the card knows the length). */
export function progressFraction(id: string, duration = 0): number {
  const p = map[id];
  if (!p) return 0;
  if (p.duration > 0) return p.percent;
  if (duration > 0 && p.seconds > 0) return Math.min(1, p.seconds / duration);
  return p.percent;
}

/** The same, from a value the card already has. */
export function fraction(p: WatchProgress | undefined, duration = 0): number {
  if (!p) return 0;
  if (p.duration > 0) return p.percent;
  if (duration > 0 && p.seconds > 0) return Math.min(1, p.seconds / duration);
  return p.percent;
}

/* The last words before leaving: the map is written right away. */
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") save();
  });
}
