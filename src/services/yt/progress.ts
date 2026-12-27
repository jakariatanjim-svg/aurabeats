/**
 * The signed-in account's own watch progress — the red bars YouTube keeps.
 *
 * YouTube stores how far every video was watched and shows it as a red bar
 * on the thumbnail (history, "continue watching"). We read the same bars
 * from the account's history, so a video watched on youtube.com shows the
 * same bar here — and keeps it in step while we watch it here.
 */
import { useEffect } from "react";
import { watchProgress, type ProgressEntry } from "@/services/video/progress";
import { findAll, isObj, parseDuration, text } from "./parse";
import { call, useYtSession, ytSession } from "./session";
import { extension, extensionRequest, useExtension } from "./extension";
import { WEB_CLIENT } from "./transport";

/** Reads YouTube's own progress out of a history response. */
export function parseAccountProgress(root: unknown): ProgressEntry[] {
  const out: ProgressEntry[] = [];
  const seen = new Set<string>();
  const add = (id: string, percent: number, seconds?: number, duration?: number) => {
    if (!id || seen.has(id) || !(percent > 0)) return;
    seen.add(id);
    out.push({ id, percent, seconds, duration });
  };
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!isObj(node)) return;
    for (const [k, v] of Object.entries(node)) {
      if (!isObj(v)) continue;
      if (k === "videoRenderer" || k === "gridVideoRenderer" || k === "compactVideoRenderer" || k === "playlistVideoRenderer") {
        const id = typeof v.videoId === "string" ? v.videoId : "";
        const resume = findAll(v.thumbnailOverlays, "thumbnailOverlayResumePlaybackRenderer")[0];
        const watched = resume?.percentDurationWatched;
        const percent = (typeof watched === "number" ? watched : 0) / 100;
        const start = findAll(v, "watchEndpoint")[0]?.startTimeSeconds;
        const length = Number(v.lengthSeconds) || parseDuration(text(v.lengthText));
        add(id, percent, typeof start === "number" ? start : undefined, length || undefined);
      } else if (k === "lockupViewModel" && v.contentType === "LOCKUP_CONTENT_TYPE_VIDEO") {
        const id = typeof v.contentId === "string" ? v.contentId : "";
        const bar = findAll(v.contentImage, "thumbnailOverlayProgressBarViewModel")[0];
        const watched = bar?.startPercent;
        const percent = (typeof watched === "number" ? watched : 0) / 100;
        const start = findAll(v, "watchEndpoint")[0]?.startTimeSeconds;
        add(id, percent, typeof start === "number" ? start : undefined);
      }
      walk(v);
    }
  };
  walk(root);
  return out;
}

/**
 * The account's history: through the signed-in session, or — on the website
 * — through the extension, which holds the browser's own YouTube sign-in
 * (so the bars are there even before the account was added here).
 */
async function readHistory(): Promise<unknown> {
  const s = ytSession();
  if (s) return call("browse", { browseId: "FEhistory" });
  if (!extension.get().connected) throw new Error("not signed in");
  const res = await extensionRequest({
    url: "https://www.youtube.com/youtubei/v1/browse?prettyPrint=false",
    method: "POST",
    body: JSON.stringify({ context: { client: WEB_CLIENT }, browseId: "FEhistory" }),
    headers: { "X-Youtube-Client-Name": "1", "X-Youtube-Client-Version": WEB_CLIENT.clientVersion },
    authUser: "0",
  });
  if (res.status >= 400) throw new Error(`YouTube answered ${res.status}`);
  return JSON.parse(res.body || "{}");
}

/** One round: the account's history and the bars it keeps. */
export async function readAccountProgress(): Promise<ProgressEntry[]> {
  return parseAccountProgress(await readHistory());
}

let lastRound = 0;
let running = false;

/** Brings the account's bars into the app (at most once a minute). */
export async function syncAccountProgress(force = false): Promise<void> {
  if (running) return;
  const now = Date.now();
  if (!force && now - lastRound < 60_000) return;
  lastRound = now;
  running = true;
  try {
    const list = await readAccountProgress();
    watchProgress.merge(list, now);
  } catch {
    /* not signed in, or YouTube didn't answer */
  } finally {
    running = false;
  }
}

/**
 * Keeps the account's bars in step with ours: on sign-in, when the
 * extension connects, and every few minutes after that.
 */
export function useAccountProgressSync(): void {
  const session = useYtSession();
  const ext = useExtension();
  const key = session?.key ?? null;
  const connected = ext.connected;
  useEffect(() => {
    if (!key && !connected) return;
    void syncAccountProgress(true);
    const t = setInterval(() => void syncAccountProgress(), 5 * 60_000);
    return () => clearInterval(t);
  }, [key, connected]);
}
