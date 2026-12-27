/*
 * AuraBeats Connector — background worker.
 *
 * The AuraBeats website asks (through bridge.js) for YouTube requests; this
 * worker makes them with this browser's own youtube.com sign-in. Only
 * youtube.com / music.youtube.com addresses are allowed. The sign-in itself
 * (cookies) never leaves the browser: only the answers go back to the page.
 */
const HOSTS = new Set(["www.youtube.com", "music.youtube.com"]);
const DEVICE_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

// Requests from this worker look like they come from youtube.com itself
// (only requests made by the extension, not by any tab). Dynamic rules
// persist across worker restarts, so they are set once when the extension
// is installed or updated — nothing has to run on every wake-up.
const RULES = [
  ...[...HOSTS].map((host, i) => ({
    id: i + 1,
    priority: 1,
    action: {
      type: "modifyHeaders",
      requestHeaders: [
        { header: "origin", operation: "set", value: `https://${host}` },
        { header: "referer", operation: "set", value: `https://${host}/` },
      ],
    },
    condition: { urlFilter: `|https://${host}/`, tabIds: [-1], resourceTypes: ["xmlhttprequest", "other"] },
  })),
  // Video streams (no sign-in): YouTube's player answer is asked for as the
  // same Apple Vision device the Android app uses, so the stream addresses
  // need no deciphering. They are tied to this computer's address, which is
  // why the request has to come from this browser.
  ...["youtubei/v1/player", "sw.js_data"].map((path, i) => ({
    id: 10 + i,
    priority: 2,
    action: { type: "modifyHeaders", requestHeaders: [{ header: "user-agent", operation: "set", value: DEVICE_UA }] },
    condition: { urlFilter: `|https://www.youtube.com/${path}`, tabIds: [-1], resourceTypes: ["xmlhttprequest", "other"] },
  })),
];
const RULE_IDS = RULES.map((r) => r.id);
chrome.runtime.onInstalled.addListener(() => {
  chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: RULE_IDS, addRules: RULES }).catch(() => {});
});

// No keep-alive port: incoming messages wake this worker on demand, and a
// page-held port only produced back/forward-cache errors when the tab was
// frozen. The worker sleeps between requests — lighter and faster.

async function sha1(s) {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function cookie(name) {
  const c = await chrome.cookies.get({ url: "https://www.youtube.com", name });
  return c ? c.value : null;
}

/** SAPISIDHASH (plus 1P / 3P) for an origin; null when signed out. */
async function authHeader(origin) {
  // all cookie reads and hashes in parallel: this runs on every request
  const [sap, p3, p1] = await Promise.all([cookie("SAPISID"), cookie("__Secure-3PAPISID"), cookie("__Secure-1PAPISID")]);
  const sapisid = sap || p3;
  if (!sapisid) return null;
  const ts = Math.floor(Date.now() / 1000);
  const jobs = [[`SAPISIDHASH ${ts}_`, sapisid]];
  if (p1) jobs.push([`SAPISID1PHASH ${ts}_`, p1]);
  if (p3) jobs.push([`SAPISID3PHASH ${ts}_`, p3]);
  const hashes = await Promise.all(jobs.map(async ([prefix, v]) => prefix + (await sha1(`${ts} ${v} ${origin}`))));
  return hashes.join(" ");
}

/* ---------------- request protection ----------------
 * This worker can act with the browser's YouTube sign-in, so it accepts
 * only the exact calls the AuraBeats website itself makes: allow-listed
 * endpoints and methods, bounded sizes, a rate limit and a timeout.
 * (A shipped extension cannot hide a secret key — anyone can read its
 * files — so the protection is a narrow surface, not encryption:
 * cookies never leave this worker, and only answers go back.) */
const READ_APIS = new Set(["browse", "next", "player", "guide", "search", "account/accounts_list", "playlist/get_add_to_playlist"]);
const WRITE_APIS = new Set([
  "like/like",
  "like/removelike",
  "subscription/subscribe",
  "subscription/unsubscribe",
  "comment/create_comment",
  "comment/perform_comment_action",
  "playlist/create",
  "browse/edit_playlist",
]);
const MAX_BODY = 256 * 1024;
const MAX_RESP = 16 * 1024 * 1024;
const RATE_MAX = 150;
const RATE_WINDOW = 60_000;
const hits = [];
function rateLimited() {
  const now = Date.now();
  while (hits.length && now - hits[0] > RATE_WINDOW) hits.shift();
  if (hits.length >= RATE_MAX) return true;
  hits.push(now);
  return false;
}
/** Page-supplied headers, minus anything that could fake the sign-in. */
function cleanHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== "object") return out;
  for (const [k, v] of Object.entries(headers)) {
    if (typeof v !== "string" || v.length > 512) continue;
    const lk = k.toLowerCase();
    if (!/^[a-z0-9-]+$/.test(lk)) continue;
    if (["cookie", "authorization", "host", "content-length", "origin", "referer", "x-goog-authuser", "x-origin", "x-goog-pageid"].includes(lk)) continue;
    out[k] = v;
  }
  return out;
}

async function request({ url, method = "POST", body, headers = {}, pageId, authUser = "0", anon = false }) {
  const bad = (error) => ({ status: 0, body: "", error });
  let u;
  try {
    u = new URL(url);
  } catch {
    return bad("bad url");
  }
  if (u.protocol !== "https:" || !HOSTS.has(u.hostname)) return bad("bad url");
  const m = String(method || "POST").toUpperCase();
  const api = u.pathname.startsWith("/youtubei/v1/") ? u.pathname.slice("/youtubei/v1/".length) : null;
  if (api) {
    if (m !== "POST") return bad("method not allowed");
    if (WRITE_APIS.has(api)) {
      if (anon) return bad("sign-in required");
    } else if (!READ_APIS.has(api)) return bad("endpoint not allowed");
  } else if (!(anon && m === "GET" && (u.pathname === "/" || u.pathname === "/sw.js_data" || /^\/channel\/[\w-]+$/.test(u.pathname)))) {
    return bad("endpoint not allowed");
  }
  if (body != null && String(body).length > MAX_BODY) return bad("body too large");
  if (rateLimited()) return bad("rate limited");
  const h = cleanHeaders(headers);
  const origin = `https://${u.hostname}`;
  let signedIn = false;
  if (!anon) {
    h["X-Origin"] = origin;
    h["X-Goog-AuthUser"] = /^[0-5]$/.test(String(authUser)) ? String(authUser) : "0";
    const auth = await authHeader(origin);
    if (auth) {
      h.Authorization = auth;
      signedIn = true;
    }
    if (pageId && /^[\w-]{1,64}$/.test(String(pageId))) h["X-Goog-PageId"] = String(pageId);
  }
  if (body != null && m !== "GET" && !h["Content-Type"]) h["Content-Type"] = "application/json";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(url, { method: m, headers: h, body: m === "GET" ? undefined : body, credentials: anon ? "omit" : "include", signal: ctrl.signal });
    const text = await res.text();
    if (text.length > MAX_RESP) return bad("response too large");
    return { status: res.status, body: text, signedIn };
  } catch (e) {
    return bad(e && e.name === "AbortError" ? "timeout" : String((e && e.message) || e));
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- accounts (for the popup) ---------------- */

const WEB_CLIENT = { clientName: "WEB", clientVersion: "2.20261020.01.00", hl: "en", gl: "US" };

function findFirst(root, key) {
  const stack = [root];
  while (stack.length) {
    const v = stack.pop();
    if (Array.isArray(v)) stack.push(...v);
    else if (v && typeof v === "object") {
      if (v[key] && typeof v[key] === "object") return v[key];
      stack.push(...Object.values(v));
    }
  }
  return null;
}
const textOf = (t) => (!t ? "" : typeof t === "string" ? t : t.simpleText || (t.runs || []).map((r) => r.text).join(""));
function photoOf(t) {
  const list = (t && t.thumbnails) || [];
  const url = list.length ? list[list.length - 1].url : "";
  return url && url.startsWith("//") ? `https:${url}` : url;
}

// cached in memory and in session storage (survives worker restarts,
// cleared when the browser closes — accounts are only names and pictures)
let memCache = null; // { at, accounts }
async function readCache() {
  if (memCache && Date.now() - memCache.at < 60000) return memCache.accounts;
  try {
    const s = await chrome.storage.session.get("accounts");
    if (s.accounts && Date.now() - s.accounts.at < 60000) {
      memCache = s.accounts;
      return memCache.accounts;
    }
  } catch {
    /* storage unavailable: memory only */
  }
  return null;
}
async function writeCache(accounts) {
  memCache = { at: Date.now(), accounts };
  try {
    await chrome.storage.session.set({ accounts: memCache });
  } catch {
    /* memory only */
  }
}

/** Google accounts signed in to YouTube in this browser (name, email, picture). */
async function listAccounts() {
  const hit = await readCache();
  if (hit) return hit;
  const out = [];
  for (let i = 0; i < 6; i++) {
    const res = await request({
      url: "https://www.youtube.com/youtubei/v1/account/accounts_list?prettyPrint=false",
      body: JSON.stringify({ context: { client: WEB_CLIENT } }),
      headers: { "X-Youtube-Client-Name": "1", "X-Youtube-Client-Version": WEB_CLIENT.clientVersion },
      authUser: String(i),
    });
    if (res.status !== 200) break;
    let data;
    try {
      data = JSON.parse(res.body);
    } catch {
      break;
    }
    if (/"key":"logged_in","value":"0"/.test(JSON.stringify(data.responseContext || {}))) break;
    const header = findFirst(data, "googleAccountHeaderRenderer");
    const item = findFirst(data, "accountItem");
    if (!header && !item) break;
    const email = textOf(header && header.email);
    if (out.some((a) => a.email && a.email === email)) break; // past the last one
    out.push({ name: textOf(item && item.accountName) || textOf(header && header.name), email, photo: photoOf(item && item.accountPhoto) });
  }
  await writeCache(out);
  return out;
}

const SITES = [/^https:\/\/([a-z0-9-]+\.)?aurabeats\.pages\.dev\//, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//];

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || sender.id !== chrome.runtime.id) return false;
  // status and accounts are for the extension's own popup only — never a tab
  if (msg.kind === "status" && !sender.tab) {
    authHeader("https://www.youtube.com").then((a) => reply({ signedIn: !!a }), () => reply({ signedIn: false }));
    return true;
  }
  if (msg.kind === "accounts" && !sender.tab) {
    listAccounts().then((accounts) => reply({ accounts }), () => reply({ accounts: [] }));
    return true;
  }
  // page requests only from the content script (a real tab) on our origins
  if (msg.kind !== "yt-request" || !sender.tab || !SITES.some((re) => re.test(sender.url || ""))) return false;
  request(msg.req || {}).then(reply, (e) => reply({ status: 0, body: "", error: String((e && e.message) || e) }));
  return true; // answer comes later
});
