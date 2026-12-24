/** Route keys are plain strings so playlists can be addressed as `playlist:<id>`. */
export type RouteKey =
  | "home"
  | "search"
  | "library"
  | "favorites"
  | "history"
  | "settings"
  | "about"
  | "privacy"
  | "downloads"
  | "device"
  | `playlist:${string}`
  // Video mode (ad-free YouTube)
  | "video"
  | "video-search"
  | "video-subs"
  | "video-library"
  | "video-history"
  | "video-later"
  | "video-liked"
  | "video-playlists"
  | "video-shorts"
  | `watch:${string}`
  | `channel:${string}`;

/** Video-mode routes; everything else is Music mode. */
export function isVideoRoute(route: RouteKey): boolean {
  return route === "video" || route.startsWith("video-") || route.startsWith("watch:") || route.startsWith("channel:");
}

export interface RouteMeta {
  key: RouteKey;
  label: string;
}

/* -------------------- clean slash URLs (History API) -------------------- *
 * Sections live on real paths — /home /search /library /favorites
 * /history /settings /about /playlist/<id> — served by ONE index.html thanks
 * to public/_redirects (Cloudflare SPA fallback). Static assets keep working
 * (Cloudflare serves the real file first; the fallback only catches routes
 * that have no matching asset). On file:// (double-click offline) it degrades
 * gracefully to the Discover section without any URL mangling.
 * Deep-linkable, back/forward friendly, and every section can be audited
 * directly as a real path — no hash fragment weirdness.
 * ------------------------------------------------------------------------ */

export function routeToPath(route: RouteKey): string {
  if (route.startsWith("playlist:")) return `/playlist/${route.slice("playlist:".length)}`;
  if (route.startsWith("watch:")) return `/watch/${encodeURIComponent(route.slice("watch:".length))}`;
  if (route.startsWith("channel:")) return `/channel/${encodeURIComponent(route.slice("channel:".length))}`;
  if (route.startsWith("video-")) return `/video/${route.slice("video-".length)}`;
  return route === "home" ? "/home" : `/${route}`;
}

export function pathToRoute(pathname: string): RouteKey {
  const clean = (pathname || "/").replace(/\/+$/, "") || "/";
  if (clean === "/") return "home";
  if (clean.startsWith("/playlist/")) {
    const id = clean.slice("/playlist/".length);
    return id ? (`playlist:${id}` as RouteKey) : "library";
  }
  // YouTube-style addresses (youtube.com → aurabeats.pages.dev) open the video
  if (clean === "/watch") {
    const v = typeof location !== "undefined" ? new URLSearchParams(location.search).get("v") : null;
    return v && /^[\w-]{11}$/.test(v) ? (`watch:${v}` as RouteKey) : "video";
  }
  // a Short's address opens the Shorts player at it
  if (/^\/shorts\/[\w-]{11}$/.test(clean)) return "video-shorts";
  const yt = clean.match(/^\/(?:live|embed)\/([\w-]{11})$/) ?? clean.match(/^\/([\w-]{11})$/);
  if (yt && !["home", "search", "library", "favorites", "history", "settings", "about", "privacy", "downloads", "device", "video"].includes(yt[1]))
    return `watch:${yt[1]}` as RouteKey;
  if (clean.startsWith("/watch/")) {
    const id = decodeURIComponent(clean.slice("/watch/".length));
    return id ? (`watch:${id}` as RouteKey) : "video";
  }
  if (clean.startsWith("/channel/")) {
    const id = decodeURIComponent(clean.slice("/channel/".length));
    return id ? (`channel:${id}` as RouteKey) : "video";
  }
  if (clean === "/video") return "video";
  if (clean.startsWith("/video/")) {
    const sub = clean.slice("/video/".length);
    return (["search", "subs", "library", "history", "later", "liked", "playlists", "shorts"].includes(sub) ? `video-${sub}` : "video") as RouteKey;
  }
  const key = clean.slice(1);
  const valid: RouteKey[] = ["home", "search", "library", "favorites", "history", "settings", "about", "privacy", "downloads", "device"];
  return valid.includes(key as RouteKey) ? (key as RouteKey) : "home";
}

export function routeLabel(route: RouteKey): string {
  if (route.startsWith("playlist:")) return "Playlist";
  if (route.startsWith("watch:")) return "Watch";
  if (route.startsWith("channel:")) return "Channel";
  switch (route) {
    case "video":
      return "Video";
    case "video-search":
      return "Search videos";
    case "video-subs":
      return "Following";
    case "video-library":
    case "video-history":
    case "video-later":
    case "video-liked":
    case "video-playlists":
      return "Video library";
    case "video-shorts":
      return "Shorts";
    case "home":
      return "Discover";
    case "search":
      return "Search";
    case "library":
      return "Your Library";
    case "favorites":
      return "Favourites";
    case "history":
      return "Recently Played";
    case "device":
      return "On this device";
    case "settings":
      return "Settings";
    case "about":
      return "About AuraBeats";
    case "privacy":
      return "Privacy Policy";
    case "downloads":
      return "Downloads";
    default:
      return "AuraBeats";
  }
}
