import { compareVersions, formatVersion, parseVersion, type Version } from "@/utils/version";

/**
 * In-app update plumbing for the installed Android app.
 *
 * Everything reads `https://github.com/OWNER/REPO/releases.atom` — no token,
 * no REST API, so a check never eats into GitHub's unauthenticated API limit
 * (that quota is shared by every router and carrier NAT on the public IP).
 * The download link is built from the feed's tag plus the file name this
 * project's own workflow guarantees, and probed with a lightweight request;
 * nothing is ever looked up through an API.
 *
 * Automatic checks run on app open and when the home screen is shown, at most
 * once a minute within a run, and stay silent on network errors. The manual
 * "Check for updates" button fetches the feed right away.
 *
 * Update sources — baked into the build, never fetched at runtime:
 *
 * | Project            | Where to look                                          | Pattern to match                          | Version |
 * | ------------------ | ------------------------------------------------------ | ----------------------------------------- | ------- |
 * | AuraBeats (this app) | github.com/jakariatanjim-svg/aurabeats/releases.atom | `aurabeats-<version>.apk`, legacy `AuraBeats-<X.Y>.apk` | latest |
 */

export const GITHUB_REPO = "jakariatanjim-svg/aurabeats";

const RELEASE_FEED_URL = `https://github.com/${GITHUB_REPO}/releases.atom`;
const RELEASE_DOWNLOAD_URL = `https://github.com/${GITHUB_REPO}/releases/download`;
const FEED_MIN_INTERVAL_MS = 60_000;
const APK_FILE_NAME = "AuraBeats-update.apk";
/** FileTransfer may leave a half-written download behind under this name. */
const APK_PARTIAL_NAME = `${APK_FILE_NAME}.part`;
const APK_CONTENT_TYPE = "application/vnd.android.package-archive";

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

interface FeedRelease {
  tag: string;
  version: Version;
}

let lastFeedFetchAt = 0;
let lastCheck: UpdateCheck | null = null;

/**
 * The exact links this project's release workflow guarantees, oldest naming
 * first as fallbacks so restored old releases keep working. Never guessed
 * for a project this app does not control.
 */
function apkCandidateUrls(tag: string, version: Version): string[] {
  const base = `${RELEASE_DOWNLOAD_URL}/${encodeURIComponent(tag)}`;
  const full = formatVersion(version);
  const legacy = `${version.major}.${version.minor}`;
  const names = [
    `aurabeats-${full}.apk`,
    `aurabeats-${legacy}.apk`,
    `AuraBeats-${legacy}.apk`,
  ];
  return [...new Set(names)].map((name) => `${base}/${name}`);
}

/**
 * "Is the package attached yet?" — without any API call. The built link
 * answers when the file is there and 404s when it is not. Anything else
 * (403, 429, a server error, no connection) throws: it means "not known
 * yet", never "missing", so the next check tries again and an update can
 * never stay stuck as preparing. Preparing is only ever shown when the
 * release really has no package.
 */
async function probeApkUrl(tag: string, version: Version): Promise<string | null> {
  let undecided = false;
  for (const url of apkCandidateUrls(tag, version)) {
    try {
      const response = await fetch(url, { method: "HEAD", cache: "no-store" });
      if (response.ok) return url;
      if (response.status !== 404) undecided = true;
    } catch {
      undecided = true;
    }
  }
  if (undecided) throw new Error("update probe undecided");
  return null;
}

/** Reads the newest versioned entry from the releases Atom feed.
 * Entries are newest-first; tags without a valid version (date stamps and
 * similar legacy tags) are ignored so they can never look "newer". */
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

function evaluateRelease(release: LatestRelease): UpdateStatus {
  const installed = parseVersion(APP_VERSION);
  if (!installed || !release.version) return "unknown";
  if (compareVersions(release.version, installed) <= 0) return "current";
  return release.apkUrl ? "available" : "preparing";
}

/**
 * Clears this app's own downloaded package and any half-written partial
 * from the app's private cache — never anything belonging to anything else.
 */
async function removeLeftoverUpdateFiles(): Promise<void> {
  try {
    const { Filesystem, Directory } = await import("@capacitor/filesystem");
    await Promise.all([
      Filesystem.deleteFile({ directory: Directory.Data, path: APK_FILE_NAME }),
      Filesystem.deleteFile({ directory: Directory.Data, path: APK_PARTIAL_NAME }),
    ]);
  } catch {
    // Nothing to clean, or no filesystem plugin (website) — either is fine.
  }
}

/**
 * One check: the feed for the version, then a probe of the built download
 * link for a strictly newer release. `manual: true` fetches the feed
 * immediately; automatic checks are limited to one feed fetch per minute
 * within this run.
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
    return lastCheck;
  }

  const installed = parseVersion(APP_VERSION);
  const release: LatestRelease = { tag: feed.tag, version: feed.version, apkUrl: null };

  // Equal or older: done. The leftover package (if any) has served its
  // purpose, so this app's own copy and any partial file are cleared.
  if (installed && compareVersions(feed.version, installed) <= 0) {
    lastCheck = { status: "current", release };
    void removeLeftoverUpdateFiles();
    return lastCheck;
  }
  if (!installed) {
    lastCheck = { status: "unknown", release };
    return lastCheck;
  }

  // Strictly newer: is this release's package on the release yet?
  try {
    release.apkUrl = await probeApkUrl(feed.tag, feed.version);
  } catch {
    // Feed reachable but the link could not be decided (offline mid-probe,
    // 403/429): no verdict this time — retried on the next check.
    lastCheck = null;
    return lastCheck;
  }

  lastCheck = { status: evaluateRelease(release), release };
  return lastCheck;
}

/** Human-facing version strings, e.g. "v5.1.0" / "unknown". */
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
 * release workflow) and a stable signing key (GitHub Secrets), otherwise
 * Android refuses to install over the running build.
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
  await Filesystem.deleteFile({ directory: Directory.Data, path: APK_PARTIAL_NAME }).catch(() => {});
  const target = await Filesystem.getUri({ directory: Directory.Data, path: APK_FILE_NAME });

  // Progress comes from the transfer's own Content-Length, never an API.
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
