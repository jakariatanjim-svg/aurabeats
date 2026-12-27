import type { Track } from "@/types";

const HOSTS = [
  // Verified serving fresh 2026 songs with playable stream URLs (Dec 2026).
  "https://jiosaavn-api-taupe-phi.vercel.app",
  // saavn.sumit.co answers 500 since Nov 2026 (upstream issue #188) and the
  // JioSaavn WAF silently empties results on cloud IPs (issue #183), so the
  // mirrors below may return valid-but-empty pages; the race takes whichever
  // mirror actually answers with results.
  "https://saavn.sumit.co",
  "https://jiosaavn-api-liart-three.vercel.app",
  "https://jiosaavn-api-sumit.vercel.app",
];

async function raceFetch<T>(path: string): Promise<T> {
  const controllers = HOSTS.map(() => new AbortController());
  const timer = setTimeout(() => controllers.forEach((c) => c.abort()), 7000);

  return new Promise((resolve, reject) => {
    let done = false;
    let failed = 0;
    // The JioSaavn WAF sometimes answers cloud mirrors with a valid but EMPTY
    // results page (issue #183). An empty answer must not win the race over a
    // slower mirror that actually has the songs — remember it as a fallback
    // and keep waiting for one with results.
    let fallback: T | null = null;

    const finish = (value: T) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      controllers.forEach((c) => c.abort());
      resolve(value);
    };
    const settle = () => {
      if (done) return;
      if (fallback !== null) return finish(fallback);
      done = true;
      clearTimeout(timer);
      reject(new Error("All JioSaavn mirrors failed"));
    };
    const softFail = () => {
      failed++;
      if (failed >= HOSTS.length && !done) settle();
    };

    HOSTS.forEach((host, i) => {
      fetch(`${host}${path}`, {
        signal: controllers[i].signal,
        headers: { Accept: "application/json" },
      })
        .then(async (res) => {
          if (!res.ok) throw new Error(`${res.status}`);
          const data = (await res.json()) as T;
          const results = (data as unknown as { data?: { results?: unknown[] } } | undefined)?.data?.results;
          if (Array.isArray(results) && results.length > 0) finish(data);
          else {
            if (fallback === null) fallback = data;
            softFail();
          }
        })
        .catch(softFail);
    });
  });
}

function normalize(raw: Record<string, unknown>): Track | null {
  const id = raw.id as string;
  if (!id) return null;
  const images = (raw.image as { url: string }[] | undefined) ?? [];
  const art = images[2]?.url || images[1]?.url || images[0]?.url || "";
  const downloads = (raw.downloadUrl as { url: string }[] | undefined) ?? [];
  const stream = downloads[4]?.url || downloads[3]?.url || downloads[2]?.url || downloads[0]?.url || "";
  if (!stream) return null;

  const artistsObj = raw.artists as { primary?: { name: string }[] } | undefined;
  const artist = artistsObj?.primary?.[0]?.name || (raw.subtitle as string) || "Unknown";

  return {
    id: `js:${id}`,
    title: ((raw.name || raw.title) as string)?.replace(/&quot;/g, '"').replace(/&amp;/g, "&") || "Unknown",
    artist,
    artwork: art,
    artworkLarge: art.replace("150x150", "500x500"),
    duration: parseInt(raw.duration as string) || 0,
    source: "jiosaavn",
    streamUrl: stream,
    fallbackUrls: downloads.map((d) => d.url).reverse(),
    homepage: raw.url as string || "",
    album: (raw.album as { name?: string } | undefined)?.name,
    isLive: false,
  };
}

export async function searchTracks(query: string, limit = 20, page = 0): Promise<Track[]> {
  try {
    const json = await raceFetch<Record<string, unknown>>(
      `/api/search/songs?query=${encodeURIComponent(query)}&limit=${limit}${page ? `&page=${page}` : ""}`
    );
    const results = (json.data as { results?: Record<string, unknown>[] } | undefined)?.results ?? [];
    return results.map(normalize).filter((t): t is Track => t !== null);
  } catch {
    return [];
  }
}

export async function fetchTrending(limit = 12): Promise<Track[]> {
  return searchTracks("top hindi songs 2026", limit);
}

/** Song names (title + primary artist) for a query — used as a last-resort suggestion source. */
export async function fetchSuggestionItems(query: string, limit = 8): Promise<{ title: string; artist: string }[]> {
  try {
    const json = await raceFetch<Record<string, unknown>>(
      `/api/search/songs?query=${encodeURIComponent(query)}&limit=${limit}`
    );
    const results = (json.data as { results?: Record<string, unknown>[] } | undefined)?.results ?? [];
    return results
      .map((r) => ({
        title: ((r.name || r.title) as string) || "",
        artist: (r.artists as { primary?: { name: string }[] } | undefined)?.primary?.[0]?.name || "",
      }))
      .filter((r) => r.title)
      .slice(0, limit);
  } catch {
    return [];
  }
}
