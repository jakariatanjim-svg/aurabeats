import { storage } from "@/utils/storage";
import { compareVersions, formatVersion, parseVersion, type Version } from "@/utils/version";

/**
 * In-app update plumbing for the installed Android app.
 *
 * Routine checks read `https://github.com/OWNER/REPO/releases.atom` — no token,
 * no REST API, so checks do not eat into GitHub's unauthenticated API limit.
 * The GitHub REST API is called only when the feed shows a version strictly
 * newer than the one baked into this build, to find this platform's asset;
 * that asset is cached on the device and reused for the same release.
 *
 * Automatic checks run on app open and when the home screen is shown, at most
 * once a minute within a run, and stay silent on network errors. The manual
 * "Check for updates" button fetches the feed right away.
 */

export const GITHUB_REPO = "jakariatanjim-svg/aurabeats";

const RELEASE_FEED_URL = `https://github.com/${GITHUB_REPO}/releases.atom`;
const RELEASE_TAG_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/tags`;
const FEED_MIN_INTERVAL_MS = 60_000;
const ASSET_CACHE_PREFIX = "update:asset:";

/**
 * Forgiving Android package pattern: matches `aurabeats-1.4.apk` (current
 * naming), `AuraBeats-1.4.apk` / `AuraBeats.apk` (older releases) and any
 * case or separator variation, while ignoring web bundles and other assets.
 */
const APK_ASSET_PATTERN = /^aurabeats(?:[-_.][\w.-]*)?\.apk$/i;
const APK_CONTENT_TYPE = "application/vnd.android.package-archive";
const APK_FILE_NAME = "AuraBeats-update.apk";

/** Version of the bundle running right now, baked in at build time. */
export const APP_VERSION: string = (() => {
  try {
    return __APP_VERSION__ || "0.0.0";
  } catch {
    return "0.0.0";
  }
})();

/** Commit the running bundle was built from (installed builds bake this in). */
export const APP_BUILD_SHA: string = (() => {
  try {
    return __APP_BUILD_SHA__ || "";
  } catch {
    return "";
  }
})();

export interface LatestRelease {
  tag: string;
  version: Version | null;
  apkUrl: string | null;
  apkBytes: number;
}

export type UpdateStatus =
  /** Release is strictly newer and this platform's package is attached. */
  | "available"
  /** Release is strictly newer but its package is not attached yet. */
  | "preparing"
  /** Installed version is the latest (or newer). Nothing to do. */
  | "current"
  /** Could not decide (no parseable version in the installed build or feed). */
  | "unknown";

export interface UpdateCheck {
  status: UpdateStatus;
  release: LatestRelease;
}

interface ReleaseAsset {
  name?: string;
  browser_download_url?: string;
  size?: number;
}

interface FeedRelease {
  tag: string;
  version: Version;
}

interface AssetInfo {
  apkUrl: string | null;
  apkBytes: number;
}

let lastFeedFetchAt = 0;
let lastCheck: UpdateCheck | null = null;

/** Finds the Android package in a release, tolerating older asset names. */
function findApkAsset(assets: ReleaseAsset[]): ReleaseAsset | undefined {
  return assets.find((asset) => typeof asset?.name === "string" && APK_ASSET_PATTERN.test(asset.name));
}

/**
 * Reads the newest versioned entry from the releases Atom feed.
 * Entries are newest-first; tags without a valid version (date stamps and
 * similar legacy tags) are ignored so they can never look "newer".
 */
export function parseReleaseFeed(xml: string): FeedRelease | null {
  if (typeof DOMParser === "undefined") return null;
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) return null;

  const textOf = (entry: Element, name: string) =>
    entry.getElementsByTagNameNS("*", name)[0]?.textContent?.trim() || "";

  for (const entry of Array.from(doc.getElementsByTagNameNS("*", "entry"))) {
    const alternate = Array.from(entry.getElementsByTagNameNS("*", "link")).find(
      (link) => link.getAttribute("rel") === "alternate" || !link.getAttribute("rel"),
    );
    const href = alternate?.getAttribute("href") || "";
    const tagFromLink = decodeURIComponent(href.match(/\/releases\/tag\/([^/?#]+)/)?.[1] || "");
    const tagFromId = decodeURIComponent(textOf(entry, "id").match(/\/([^/]+)$/)?.[1] || "");
    const title = textOf(entry, "title");

    const version = parseVersion(tagFromLink) ?? parseVersion(tagFromId) ?? parseVersion(title);
    if (!version) continue;
    return { tag: tagFromLink || `v${formatVersion(version)}`, version };
  }
  return null;
}

async function fetchFeedRelease(): Promise<FeedRelease | null> {
  const response = await fetch(RELEASE_FEED_URL, {
    headers: { Accept: "application/atom+xml" },
    cache: "no-store",
  });
  if (!response.ok) return null;
  return parseReleaseFeed(await response.text());
}

/** Resolves this platform's asset for a specific tag through the REST API. */
async function fetchReleaseAsset(tag: string): Promise<AssetInfo | null> {
  const response = await fetch(`${RELEASE_TAG_API}/${encodeURIComponent(tag)}`, {
    headers: { Accept: "application/vnd.github+json" },
    cache: "no-store",
  });
  if (!response.ok) return null;

  const data = (await response.json()) as { assets?: ReleaseAsset[] };
  const apk = findApkAsset(Array.isArray(data.assets) ? data.assets : []);
  return { apkUrl: apk?.browser_download_url || null, apkBytes: Number(apk?.size ?? 0) };
}

function loadCachedAsset(tag: string): AssetInfo | null {
  const cached = storage.get<AssetInfo | null>(ASSET_CACHE_PREFIX + tag, null);
  return cached && typeof cached === "object" && "apkUrl" in cached ? cached : null;
}

/** Decides what to do with a release whose version came from the feed. */
export function evaluateRelease(release: LatestRelease): UpdateStatus {
  const installed = parseVersion(APP_VERSION);
  if (!installed || !release.version) return "unknown";
  if (compareVersions(release.version, installed) <= 0) return "current";
  return release.apkUrl ? "available" : "preparing";
}

/**
 * One check: feed for the version, REST API only for a newer release's asset.
 * `manual: true` fetches the feed immediately; automatic checks are limited to
 * one feed fetch per minute within this run.
 */
export async function checkForUpdate(options?: { manual?: boolean }): Promise<UpdateCheck | null> {
  const now = Date.now();
  const manual = Boolean(options?.manual);
  if (!manual && now - lastFeedFetchAt < FEED_MIN_INTERVAL_MS) return lastCheck;
  lastFeedFetchAt = now;

  let feed: FeedRelease | null;
  try {
    feed = await fetchFeedRelease();
  } catch {
    feed = null;
  }
  if (!feed) {
    lastCheck = null;
    return null;
  }

  const installed = parseVersion(APP_VERSION);
  const release: LatestRelease = {
    tag: feed.tag,
    version: feed.version,
    apkUrl: null,
    apkBytes: 0,
  };

  // Equal or older: done, without ever touching the REST API.
  if (installed && compareVersions(feed.version, installed) <= 0) {
    lastCheck = { status: "current", release };
    return lastCheck;
  }
  if (!installed) {
    lastCheck = { status: "unknown", release };
    return lastCheck;
  }

  // Strictly newer: find our asset. Reuse the on-device result when present.
  let asset = loadCachedAsset(feed.tag);
  if (!asset) {
    try {
      asset = await fetchReleaseAsset(feed.tag);
    } catch {
      asset = null;
    }
    if (asset?.apkUrl) storage.set(ASSET_CACHE_PREFIX + feed.tag, asset);
  }
  if (!asset) {
    // Feed or API unreachable (offline, 403/429): no verdict to show.
    lastCheck = null;
    return null;
  }

  release.apkUrl = asset.apkUrl;
  release.apkBytes = asset.apkBytes;
  lastCheck = { status: evaluateRelease(release), release };
  return lastCheck;
}

/** Human-facing version strings, e.g. "v1.4" / "unknown". */
export function installedVersionLabel(): string {
  const parsed = parseVersion(APP_VERSION);
  return parsed ? `v${formatVersion(parsed)}` : "unknown";
}

export function releaseVersionLabel(release: LatestRelease): string {
  return release.version ? `v${formatVersion(release.version)}` : release.tag || "unknown";
}

/**
 * Downloads the APK inside the app, reporting progress, then hands it straight
 * to the system package installer — no browser hop, no notification shade.
 *
 * Requires REQUEST_INSTALL_PACKAGES in the Android manifest (declared by the
 * APK workflows) and a stable signing key (GitHub Secrets), otherwise Android
 * refuses to install over the running build.
 */
export async function downloadAndInstallApk(
  url: string,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  const [{ Filesystem, Directory }, { FileTransfer }, { FileOpener }] = await Promise.all([
    import("@capacitor/filesystem"),
    import("@capacitor/file-transfer"),
    import("@capacitor-community/file-opener"),
  ]);

  // Never hand a half-finished APK from an earlier attempt to the installer.
  await Filesystem.deleteFile({ directory: Directory.Data, path: APK_FILE_NAME }).catch(() => {});
  const target = await Filesystem.getUri({ directory: Directory.Data, path: APK_FILE_NAME });

  const listener = await FileTransfer.addListener("progress", (progress) => {
    if (progress && progress.contentLength > 0) {
      onProgress?.(Math.max(0, Math.min(1, progress.bytes / progress.contentLength)));
    }
  });

  try {
    await FileTransfer.downloadFile({ url, path: target.uri, progress: true });
  } finally {
    await listener.remove().catch(() => {});
  }
  onProgress?.(1);

  await FileOpener.open({ filePath: target.uri, contentType: APK_CONTENT_TYPE });
}
