/**
 * SoundCloud via public-facing widget API.
 * No private client_id needed — uses the resolve endpoint.
 */
import type { Track } from "@/types";

const SC_SEARCH = "https://api-v2.soundcloud.com/search/tracks";

// These client IDs are embedded in SoundCloud's JS bundles. They rotate but
// the fallback chain makes at least one work at any given time.
const CLIENT_IDS = [
  "iZIs9mchVcX5lhVRyQGGAYlNPVldzAoX",
  "a3e059563d7fd3372b49b37f00a00bcf",
  "2t9loNQH90kzJcsFCODdigxfp325aq4z",
  "eK5Gg2OQNF7xFV8aBdTtjqpGMF6JMhh",
];

// Keyless public CORS proxies are dead in 2026 (corsproxy.io 401, allorigins
// hangs). SoundCloud's api-v2 answers directly with CORS / via CapacitorHttp;
// try the client IDs in order with a short timeout instead of a dead proxy.
async function fetchViaProxy<T>(url: string): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json() as Promise<T>;
  } finally {
    clearTimeout(timer);
  }
}

interface SCTrack {
  id: number;
  title: string;
  user: { username: string };
  artwork_url: string | null;
  duration: number;
  permalink_url: string;
  playback_count: number;
  media?: { transcodings?: { url: string; format: { protocol: string } }[] };
  stream_url?: string;
}

function toTrack(t: SCTrack): Track {
  const art = t.artwork_url?.replace("-large", "-t500x500") || "";
  return {
    id: `sc:${t.id}`,
    title: t.title,
    artist: t.user?.username || "SoundCloud",
    artwork: art,
    artworkLarge: art,
    duration: Math.floor(t.duration / 1000),
    source: "soundcloud",
    streamUrl: `sc-resolve:${t.id}`,
    fallbackUrls: [],
    homepage: t.permalink_url,
    isLive: false,
    playCount: t.playback_count,
  };
}

export async function searchTracks(query: string, limit = 15, offset = 0): Promise<Track[]> {
  // Race the client IDs instead of waiting out a dead one for 6 s each.
  const attempts = CLIENT_IDS.map(async (cid) => {
    const url = `${SC_SEARCH}?q=${encodeURIComponent(query)}&limit=${limit}&offset=${offset}&client_id=${cid}`;
    const data = await fetchViaProxy<{ collection: SCTrack[] }>(url);
    const tracks = (data.collection ?? []).map(toTrack);
    if (!tracks.length) throw new Error("empty");
    return tracks;
  });
  return Promise.any(attempts).catch(() => []);
}

export async function resolveStreamUrls(scId: string): Promise<{ urls: string[] }> {
  const attempts = CLIENT_IDS.map(async (cid) => {
    const data = await fetchViaProxy<SCTrack>(`https://api-v2.soundcloud.com/tracks/${scId}?client_id=${cid}`);
    const transcodings = data.media?.transcodings ?? [];
    const progressive = transcodings.find((t) => t.format?.protocol === "progressive") ?? transcodings[0];
    if (!progressive) throw new Error("no transcoding");
    const streamData = await fetchViaProxy<{ url: string }>(`${progressive.url}?client_id=${cid}`);
    if (!streamData.url) throw new Error("no stream url");
    return { urls: [streamData.url] };
  });
  return Promise.any(attempts).catch(() => {
    throw new Error("SoundCloud stream resolve failed");
  });
}
