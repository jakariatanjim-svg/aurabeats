/**
 * Version handling for the release pipeline and the in-app updater.
 *
 * Every published version is three numbers, `MAJOR.MINOR.PATCH`, where the
 * minor and the patch each only ever run 0-9 and carry over: 5.0.9 -> 5.1.0,
 * 5.9.9 -> 6.0.0, never a ".10". Older two-part tags (v4.0 – v5.0) are read
 * as X.Y.0 so versions keep comparing across the change; nothing writes a
 * two-part version any more.
 *
 * Everything is compared numerically — never as a string — because "1.10"
 * would otherwise sort before "1.9" and a device would be told to downgrade.
 */

export interface Version {
  major: number;
  minor: number;
  patch: number;
}

const make = (m: RegExpMatchArray): Version => ({
  major: Number(m[1]),
  minor: Number(m[2]),
  patch: Number(m[3] ?? 0),
});

/**
 * Reads a version out of anything the release feed hands us: `v5.1.0`,
 * `5.1.0`, `v5.1` (read as 5.1.0), `aurabeats — v5.1.0`.
 *
 * Deliberately strict about tags that carry no version at all — date-stamp
 * tags must return null. A loose match there would look "newer" than every
 * real release and the app would offer a downgrade forever.
 */
export function parseVersion(input: string | null | undefined): Version | null {
  if (!input) return null;
  const text = String(input).trim();

  // Preferred: an explicit v-prefixed version anywhere in the string.
  const tagged = text.match(/\bv(\d+)\.(\d+)(?:\.(\d+))?\b/i);
  if (tagged) return make(tagged);

  // Otherwise the whole string must be the version, nothing more.
  const bare = text.match(/^(\d+)\.(\d+)(?:\.(\d+))?$/);
  if (bare) return make(bare);

  return null;
}

/** Negative when a is older, 0 when equal, positive when a is newer. */
export function compareVersions(a: Version, b: Version): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

/** Versions are always written with three numbers. */
export function formatVersion(version: Version): string {
  return `${version.major}.${version.minor}.${version.patch}`;
}

/** `MAJOR * 10000 + MINOR * 100 + PATCH` — the Android versionCode the
 *  release workflow stamps. It only ever rises, so Android never refuses
 *  an update as a downgrade: 5.0.0 = 50000, 5.0.1 = 50001, 5.1.0 = 50100. */
export function versionCode(version: Version): number {
  return version.major * 10000 + version.minor * 100 + version.patch;
}
