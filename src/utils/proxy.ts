/**
 * Direct fetch for metadata with an explicit timeout.
 *
 * Public keyless CORS proxies (corsproxy.io, api.allorigins.win,
 * api.codetabs.com, corsproxy.org) all died in 2026 — corsproxy.io now
 * returns 401 "API key required" and the others hang for 10–20 s. Racing
 * them added seconds to every request without ever succeeding, so requests
 * now go straight to the source; servers with CORS (or the native HTTP
 * stack in the APK) answer directly.
 */

export interface ProxyFetchOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  json?: boolean;
  headers?: Record<string, string>;
}

/** Fetch the URL directly; callers handle errors / fallbacks. */
export async function proxyFetch(
  url: string,
  opts: ProxyFetchOptions = {},
): Promise<Response> {
  const { signal, timeoutMs = 6000, headers } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { Accept: "application/json", ...headers },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Convenience: fetch and parse JSON. */
export async function proxyFetchJson<T>(url: string, opts: ProxyFetchOptions = {}): Promise<T> {
  const res = await proxyFetch(url, opts);
  return res.json() as Promise<T>;
}
