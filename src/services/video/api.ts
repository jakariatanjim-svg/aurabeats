/**
 * Video-mode public API. Strategy per environment:
 *
 *   APK      → on-device extraction (direct from YouTube, every quality,
 *              no ads), falling back to the ad-free proxy servers. Never the
 *              official player, so the app never shows ads.
 *   Web/PWA  → official YouTube player (iframe) for playback, because the
 *              browser can't reach YouTube's streams directly; video info
 *              comes from Invidious / Piped, then YouTube's oEmbed.
 *
 * The player reports a failing source back via `exclude`, so a dead server
 * is skipped transparently ("try another server").
 */
import { devicePlayer, deviceExtractionAvailable, webAnon } from "./innertube";
import { bestImage, findAll, isObj, readPage, text, type Obj } from "@/services/yt/parse";
import { http, isNative } from "./net";
import {
  EmptyChannelError,
  providerChannel,
  providerDetails,
  providerFromKey,
  providerKey,
  providerSearch,
  providerTrending,
  race,
  type Provider,
  type SearchFilter,
  type SearchPage,
} from "./providers";
import { guessRegion } from "./settings";
import type { ChannelPage, VideoDetails, VideoItem } from "./types";
import { thumbFor } from "./types";

export type { SearchPage };

/* --------------------------- tiny TTL cache ----------------------------- */
const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, ttl: number, fn: () => Promise<T>, keep: (v: T) => boolean = () => true): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value as T;
  const value = await fn();
  if (keep(value)) cache.set(key, { at: Date.now(), value });
  return value;
}

/* ------------------------------- video ---------------------------------- */

/**
 * Details + streams. `exclude` lists sources that failed in the player, so
 * the next call returns a different one.
 */
export async function getVideo(id: string, exclude: string[] = []): Promise<VideoDetails> {
  const key = `v:${id}:${exclude.join(",")}`;
  return cached(key, 4 * 60 * 1000, () => {
    const servers = () => race((p) => providerDetails(p, id), { exclude, stagger: 700, scope: "streams" }).then((r) => r.value);
    if (!deviceExtractionAvailable() || exclude.includes("device")) return servers();
    // Every source at once: this device first, the servers join after a short
    // head start (or right away if the device fails). The first answer plays.
    return new Promise<VideoDetails>((resolve, reject) => {
      let deviceErr: unknown = null;
      let serverErr: unknown = null;
      let started = false;
      let done = false;
      const finish = () => {
        if (done || deviceErr === null || serverErr === null) return; // wait for both
        done = true;
        // The device's own answer explains far more than "servers busy".
        const d = deviceErr instanceof Error ? deviceErr.message : String(deviceErr);
        reject(new Error(`${d} • servers: ${serverErr instanceof Error ? serverErr.message : serverErr}`));
      };
      const win = (v: VideoDetails) => {
        if (done) return;
        done = true;
        resolve(v);
      };
      const startServers = () => {
        if (started || done) return;
        started = true;
        servers().then(win, (e) => {
          serverErr = e ?? "failed";
          finish();
        });
      };
      const timer = setTimeout(startServers, 1500);
      devicePlayer(id).then(
        (v) => {
          clearTimeout(timer);
          win(v);
        },
        (e) => {
          deviceErr = e ?? "failed";
          clearTimeout(timer);
          startServers();
          finish();
        },
      );
    });
  });
}

/** Website: info only (playback is the YouTube player). */
export async function getVideoInfo(id: string): Promise<VideoDetails> {
  return cached(`info:${id}`, 10 * 60 * 1000, async () => {
    try {
      // Two servers at most: a blocked video fails on all of them alike, and
      // the page already shows the card / oEmbed / search info meanwhile.
      return (await race((p) => providerDetails(p, id, false), { stagger: 300, max: 2 })).value;
    } catch {
      return getVideoMeta(id);
    }
  });
}

/**
 * Title + channel name only, from YouTube's oEmbed. Used for the YouTube-player
 * fallback when no ad-free server answered at all.
 */
export async function getVideoMeta(id: string): Promise<VideoDetails> {
  return cached(`meta:${id}`, 60 * 60 * 1000, async () => {
    const watch = `https://www.youtube.com/watch?v=${id}`;
    const o = await http<{ title?: string; author_name?: string }>(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`,
      { timeout: 8000 },
    );
    if (!o?.title) throw new Error("no info");
    return {
      id,
      title: o.title,
      author: o.author_name || "",
      duration: 0,
      thumbnail: thumbFor(id),
      description: "",
      related: [],
      streams: { source: "embed", video: [], audio: [], muxed: [], live: false },
    };
  });
}

/**
 * The picture's shape (width / height) — vertical, 4:3, wide… — so the
 * website's player can be sized like YouTube's instead of cropping. oEmbed's
 * /shorts/ form reports the real shape (the /watch form is always 16:9) and
 * works for every video. Falls back to 16:9.
 */
export async function getVideoAspect(id: string, fallback = 16 / 9): Promise<number> {
  return cached(`aspect:${id}`, 24 * 60 * 60 * 1000, async () => {
    const url = `https://www.youtube.com/shorts/${id}`;
    const o = await http<{ width?: number; height?: number }>(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`,
      { timeout: 6000 },
    );
    const w = Number(o?.width);
    const h = Number(o?.height);
    if (!(w > 0 && h > 0)) throw new Error("no size");
    const r = w / h;
    // the sizes are small (200 × 113), so snap to the usual shapes
    for (const s of [16 / 9, 9 / 16, 4 / 3, 1]) if (Math.abs(r - s) < 0.03) return s;
    return Math.min(3, Math.max(0.4, r));
  }).catch(() => fallback);
}

/**
 * The video as it appears in search results — views, date, channel id,
 * avatar and the first lines of the description. Search keeps working when
 * YouTube bot-blocks the servers' watch-page access (most videos, Oct 2026).
 */
export async function findInSearch(id: string, title: string): Promise<VideoItem | null> {
  const list = await searchVideosOnly(title).catch(() => [] as VideoItem[]);
  return list.find((v) => v.id === id) ?? null;
}

/** Fill-only merge: what is known stays, new facts are added; the longer description wins. */
export function mergeInfo(id: string, prev: VideoDetails | null, next: Partial<VideoDetails>): VideoDetails {
  const base: VideoDetails = prev ?? {
    id,
    title: "",
    author: "",
    duration: 0,
    thumbnail: thumbFor(id),
    description: "",
    related: [],
    streams: { source: "embed", video: [], audio: [], muxed: [], live: false },
  };
  const out = { ...base } as VideoDetails & Record<string, unknown>;
  for (const [k, v] of Object.entries(next)) {
    if (v === undefined || v === null || v === "" || k === "id" || k === "related" || k === "streams") continue;
    const cur = out[k];
    if (k === "description" || k === "snippet") {
      if (typeof v === "string" && v.length > String(cur ?? "").length) out[k] = v;
    } else if (cur === undefined || cur === null || cur === "" || (k === "duration" && !cur)) out[k] = v;
  }
  return out;
}

/** Related videos for the APK path (device extraction has none). */
export async function getRelated(id: string): Promise<VideoItem[]> {
  return cached(`rel:${id}`, 15 * 60 * 1000, async () => {
    // Related videos don't need playable streams (and must not fail on them).
    const { value } = await race((p) => providerDetails(p, id, false), { stagger: 600, max: 5 });
    if (!value.related.length) throw new Error("no related");
    return value.related;
  });
}

/**
 * "Up next" when the servers can't open the video itself (YouTube bot-checks
 * some videos on their IPs, which kills the whole details call). Search still
 * works then, so build the list the way YouTube's sidebar looks: more like
 * this title, then more from the same channel.
 */
export async function relatedFallback(id: string, title: string, author: string): Promise<VideoItem[]> {
  return cached(`relfb:${id}`, 15 * 60 * 1000, async () => {
    const words = title
      .replace(/\[[^\]]*\]|\([^)]*\)|official|video|lyrics?|hd|4k|mv|full/gi, " ")
      .split(/[\s|\-–—:,]+/)
      .filter((w) => w.length > 1)
      .slice(0, 6)
      .join(" ");
    const queries = [words || title, author].filter((q, i, a) => q && a.indexOf(q) === i);
    const pages = await Promise.all(queries.map((q) => searchVideosOnly(q).catch(() => [] as VideoItem[])));
    const seen = new Set([id]);
    const out: VideoItem[] = [];
    // interleave: similar, channel, similar, channel…
    for (let i = 0; i < 25; i++) {
      for (const list of pages) {
        const v = list[i];
        if (v && !seen.has(v.id) && !v.live) {
          seen.add(v.id);
          out.push(v);
        }
      }
    }
    if (!out.length) throw new Error("no related");
    return out;
  }, (v) => v.length > 0);
}

/** Related list for any path: the server's own list, else the search fallback. */
export async function relatedFor(id: string, title?: string, author?: string): Promise<VideoItem[]> {
  try {
    const r = await getRelated(id);
    if (r.length) return r;
  } catch {
    /* fall back */
  }
  let t = title || "";
  let a = author || "";
  if (!t) {
    const m = await getVideoMeta(id).catch(() => null);
    t = m?.title || "";
    a = a || m?.author || "";
  }
  if (!t && !a) return [];
  return relatedFallback(id, t, a);
}

/** Plain video results (no channels / playlists) for one query. */
export async function searchVideosOnly(q: string, filter: SearchFilter = "videos"): Promise<VideoItem[]> {
  return cached(`sv:${filter}:${q}`, 15 * 60 * 1000, async () => {
    const { value } = await race((p) => providerSearch(p, q, undefined, filter), { stagger: 500, max: 5 });
    return value.items.filter((i): i is Extract<typeof i, { kind: "video" }> => i.kind === "video").map(({ kind: _k, ...v }) => v as VideoItem);
  }, (v) => v.length > 0);
}

/* ------------------------------ discover -------------------------------- */

export function getTrending(region = guessRegion()): Promise<VideoItem[]> {
  return cached(`trend:${region}`, 30 * 60 * 1000, async () => {
    try {
      return (await race((p) => providerTrending(p, region), { stagger: 600, max: 6 })).value;
    } catch (err) {
      if (region !== "US") return (await race((p) => providerTrending(p, "US"), { stagger: 600, max: 6 })).value;
      throw err;
    }
  });
}

export interface SearchResult extends SearchPage {
  /** keep paging on the same server */
  source: string;
}

/**
 * One page of results. Page 1 races the servers; every later page goes back
 * to the same server with its continuation token (tokens only work there).
 */
export async function searchVideos(q: string, cursor?: string, source?: string, filter: SearchFilter = "all"): Promise<SearchResult> {
  return cached(`s:${filter}:${q}:${source ?? ""}:${cursor ?? ""}`, 10 * 60 * 1000, async () => {
    const same = cursor && source ? providerFromKey(source) : null;
    if (same) return { ...(await providerSearch(same, q, cursor, filter)), source: source! };
    const { value, provider } = await race((p) => providerSearch(p, q, undefined, filter), { stagger: 700, max: 6 });
    return { ...value, source: providerKey(provider) };
  });
}

let lastChannelProvider: Provider | null = null;
/* YouTube's own channel page (app, or website with the extension): the most
   reliable list of a channel's videos — the servers often return none. */
const VIDEOS_TAB = "EgZ2aWRlb3PyBgQKAjoA";

async function ytChannel(id: string, cursor?: string): Promise<ChannelPage> {
  const r = await webAnon<Obj>("browse", cursor ? { continuation: cursor } : { browseId: id, params: VIDEOS_TAB });
  const page = readPage(cursor ? r : (findAll(r.contents, "richGridRenderer")[0] ?? findAll(r.contents, "tabRenderer").find((t) => t.selected) ?? r.contents));
  const videos = page.videos.map(({ setVideoId: _, ...v }) => v);
  if (cursor) return { id, name: "", videos, next: page.next };
  const meta = findAll(r.metadata, "channelMetadataRenderer")[0] ?? {};
  const header = isObj(r.header) ? r.header : {};
  let subscribers: string | undefined;
  const walk = (n: unknown) => {
    if (subscribers) return;
    if (typeof n === "string") {
      if (/subscriber/i.test(n) && n.length < 40) subscribers = n;
    } else if (Array.isArray(n)) n.forEach(walk);
    else if (isObj(n)) Object.values(n).forEach(walk);
  };
  walk(header);
  const banner = bestImage(findAll(header, "imageBannerViewModel")[0]) ?? bestImage(findAll(header, "banner")[0]);
  return {
    id,
    name: text(meta.title) || (typeof meta.title === "string" ? meta.title : ""),
    avatar: bestImage(meta.avatar),
    banner,
    description: typeof meta.description === "string" ? meta.description : text(meta.description) || undefined,
    subscribers,
    videos: videos.map((v) => ({ ...v, author: v.author || text(meta.title), authorId: v.authorId || id })),
    next: page.next,
  };
}

export async function getChannel(id: string, cursor?: string, source?: string): Promise<ChannelPage & { source: string }> {
  return cached(`c:${id}:${cursor ?? ""}`, 15 * 60 * 1000, async () => {
    if (deviceExtractionAvailable() && (!cursor || source === "yt")) {
      try {
        const c = await ytChannel(id, cursor);
        if (c.videos.length || cursor) return { ...c, source: "yt" };
      } catch {
        /* the servers below */
      }
      if (cursor) return { id, name: "", videos: [], source: "yt" };
    }
    if (cursor && source && lastChannelProvider && providerKey(lastChannelProvider) === source) {
      return { ...(await providerChannel(lastChannelProvider, id, cursor)), source };
    }
    // Servers that know the channel but return no videos still give us the
    // header (banner, avatar, description) — keep the richest one.
    let partial: ChannelPage | null = null;
    const keep = (c: ChannelPage) => {
      const filled = (x: ChannelPage) => [x.avatar, x.banner, x.description, x.subscribers].filter(Boolean).length;
      if (!partial || filled(c) > filled(partial)) partial = c;
    };
    const withHeader = (c: ChannelPage): ChannelPage => {
      const h = partial as ChannelPage | null;
      return h
        ? { ...c, name: c.name || h.name, avatar: c.avatar || h.avatar, banner: c.banner || h.banner, description: c.description || h.description, subscribers: c.subscribers || h.subscribers }
        : c;
    };
    try {
      const { value, provider } = await race(
        (p) =>
          providerChannel(p, id).catch((e: unknown) => {
            if (e instanceof EmptyChannelError) keep(e.partial);
            throw e;
          }),
        { stagger: 800, max: 6 },
      );
      lastChannelProvider = provider;
      return { ...withHeader(value), source: providerKey(provider) };
    } catch (err) {
      // No server had videos: the channel's RSS still gives the latest uploads.
      const rss = await channelRss(id).catch(() => null);
    // (an empty answer isn't kept, so "Try again" really asks again)
      if (rss?.videos.length) return { ...withHeader({ id, name: rss.name, videos: rss.videos }), source: "rss" };
      if (partial) return { ...(partial as ChannelPage), source: "partial" };
      throw err;
    }
  }, (c) => c.videos.length > 0);
}

/* --------------------------- following feed ----------------------------- */

const NS = {
  atom: "http://www.w3.org/2005/Atom",
  yt: "http://www.youtube.com/xml/schemas/2015",
  media: "http://search.yahoo.com/mrss/",
};

/** Latest uploads straight from YouTube's public RSS — always fresh. */
export async function channelRss(channelId: string): Promise<{ name: string; videos: VideoItem[] }> {
  return cached(`rss:${channelId}`, 15 * 60 * 1000, async () => {
    const url = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
    // youtube.com sends no CORS headers and no keyless proxy works on web:
    // native HTTP in the app only, fail fast on the website.
    if (!isNative) throw new Error("YouTube RSS is native-only");
    const xml = await http<string>(url, { timeout: 9000 }, "text");
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    const feedTitle = doc.getElementsByTagNameNS(NS.atom, "title")[0]?.textContent || "";
    const videos: VideoItem[] = [];
    for (const e of Array.from(doc.getElementsByTagNameNS(NS.atom, "entry"))) {
      const id = e.getElementsByTagNameNS(NS.yt, "videoId")[0]?.textContent;
      if (!id) continue;
      const link = e.getElementsByTagNameNS(NS.atom, "link")[0]?.getAttribute("href") || "";
      if (link.includes("/shorts/")) continue; // keep the feed to real videos
      const views = e.getElementsByTagNameNS(NS.media, "statistics")[0]?.getAttribute("views");
      const published = e.getElementsByTagNameNS(NS.atom, "published")[0]?.textContent;
      videos.push({
        id,
        title: e.getElementsByTagNameNS(NS.atom, "title")[0]?.textContent || "",
        author: e.getElementsByTagNameNS(NS.atom, "name")[0]?.textContent || feedTitle,
        authorId: channelId,
        duration: 0,
        views: views ? Number(views) : undefined,
        published: published ? Date.parse(published) : undefined,
        thumbnail: thumbFor(id),
      });
    }
    if (!videos.length && !feedTitle) throw new Error("empty feed");
    return { name: feedTitle, videos };
  }, (r) => r.videos.length > 0);
}

async function latestFor(channelId: string): Promise<VideoItem[]> {
  // App: YouTube's RSS directly (fast, always fresh). Website: the servers
  // first — the RSS needs a public CORS proxy there, which is slow / flaky.
  if (isNative) {
    try {
      return (await channelRss(channelId)).videos;
    } catch {
      return (await getChannel(channelId)).videos;
    }
  }
  try {
    return (await getChannel(channelId)).videos;
  } catch {
    return (await channelRss(channelId)).videos;
  }
}

/** Merged newest-first feed of all followed channels. */
export async function followingFeed(channelIds: string[]): Promise<VideoItem[]> {
  const ids = channelIds.slice(0, 60);
  const out: VideoItem[] = [];
  let i = 0;
  const worker = async () => {
    while (i < ids.length) {
      const id = ids[i++];
      try {
        out.push(...(await latestFor(id)));
      } catch {
        /* skip that channel */
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, ids.length) }, worker));
  const seen = new Set<string>();
  return out
    .filter((v) => (seen.has(v.id) ? false : (seen.add(v.id), true)))
    .sort((a, b) => (b.published ?? 0) - (a.published ?? 0));
}

/**
 * Home recommendations from the user's own signals only — like YouTube's home:
 * videos related to what they watched recently (newest first) mixed with
 * uploads from the channels they follow. No generic trending.
 */
export async function recommendedVideos(
  watched: { id: string; title?: string; author?: string }[],
  follows: string[],
  skip: string[] = [],
): Promise<VideoItem[]> {
  const seeds = watched.slice(0, 6);
  const [relLists, following] = await Promise.all([
    Promise.all(seeds.map((w) => relatedFor(w.id, w.title, w.author).catch(() => [] as VideoItem[]))),
    follows.length ? followingFeed(follows).catch(() => [] as VideoItem[]) : Promise.resolve([] as VideoItem[]),
  ]);
  const seen = new Set([...watched.map((w) => w.id), ...skip]);
  const lists = [...relLists.map((l) => l.slice(0, 12)), following.slice(0, 24)];
  const out: VideoItem[] = [];
  for (let i = 0; i < 24; i++) {
    for (const list of lists) {
      const v = list[i];
      if (v && !seen.has(v.id) && !v.live) {
        seen.add(v.id);
        out.push(v);
      }
    }
  }
  if (!out.length && (seeds.length || follows.length)) throw new Error("Couldn't load recommendations right now");
  return out;
}

/** Extract an 11-char video id from a pasted link, if any. */
export function parseVideoId(input: string): string | null {
  const s = input.trim();
  const m = s.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/live\/|\/embed\/)([\w-]{11})/);
  return m ? m[1] : null;
}
