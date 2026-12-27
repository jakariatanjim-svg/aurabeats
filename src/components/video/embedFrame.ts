/**
 * The YouTube player frame.
 *
 * The IFrame API can also attach to a frame that already exists (its src
 * needs enablejsapi=1). We build that frame ourselves, because the browser
 * reads the "autoplay" permission when the frame loads: on a frame the API
 * creates later the permission can only be asked for too late, and every
 * video then starts muted with a "tap for sound" button.
 */

/** The frame the API attaches to: permission first, then the source. */
export function createEmbedFrame(videoId: string, vars: Record<string, string | number>): HTMLIFrameElement {
  const q = new URLSearchParams();
  q.set("enablejsapi", "1");
  q.set("origin", window.location.origin);
  for (const [k, v] of Object.entries(vars)) q.set(k, String(v));
  const el = document.createElement("iframe");
  el.type = "text/html";
  el.title = "YouTube player";
  el.setAttribute("allow", "autoplay; encrypted-media; picture-in-picture; fullscreen");
  el.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
  el.tabIndex = -1;
  el.style.width = "100%";
  el.style.height = "100%";
  el.style.border = "0";
  el.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?${q.toString()}`;
  return el;
}

/**
 * If the API builds its own frame instead of using ours, it still needs the
 * permission — so every frame that shows up in the host gets it.
 */
export function allowAutoplay(host: HTMLElement): () => void {
  const allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
  const stamp = (node: Element | null) => node?.setAttribute("allow", allow);
  stamp(host.querySelector("iframe"));
  const mo = new MutationObserver((list) => {
    for (const m of list) {
      for (const n of m.addedNodes) {
        if (!(n instanceof HTMLElement)) continue;
        stamp(n.tagName === "IFRAME" ? n : n.querySelector("iframe"));
      }
    }
  });
  mo.observe(host, { childList: true, subtree: true });
  return () => mo.disconnect();
}
