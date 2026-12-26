"""Version rules shared by every workflow (see the header of each workflow).

Format:
  every version is X.Y.Z, minor and patch 0-9:  5.0.9 -> 5.1.0, 5.9.9 -> 6.0.0
  never a ".10". Older two-part tags (v4.0 - v5.0 of the first era) are read
  as X.Y.0 so versions keep comparing across the change; every version this
  pipeline writes carries three numbers.
The baseline for the next version is the release marked Latest, so an
override always becomes the baseline of the next run.

Commands (results go to $GITHUB_OUTPUT as version=, tag=, code=):
  next   <tags-file> [<latest-tag>]   primary: next version (env VERSION_OVERRIDE)
  label  <tags-file> [<latest-tag>]   test builds of the primary: same, label only
  latest <latest-tag>                 add-ons: the Latest release's version
  label-latest <tags-file> [<latest>] add-on test builds: Latest, else the next
"""
import os
import re
import subprocess
import sys

# v5.1.0 — the only format this pipeline writes. Major may grow past nine;
# minor and patch are single digits 0-9, never ".10".
LONG_RE = re.compile(r"v?(\d+)\.(\d)\.(\d)")
# Older two-part tags (v5.0) read as X.Y.0 for comparison only.
SHORT_RE = re.compile(r"v?(\d+)\.(\d+)")


def fail(message):
    print("::error::" + message)
    raise SystemExit(1)


def parse(tag):
    """(major, minor, patch) or None for tags without a valid version."""
    tag = (tag or "").strip()
    m = LONG_RE.fullmatch(tag)
    if m:
        return (int(m.group(1)), int(m.group(2)), int(m.group(3)))
    m = SHORT_RE.fullmatch(tag)
    if m:
        return (int(m.group(1)), int(m.group(2)), 0)
    return None


def text(v):
    # Every version this pipeline writes carries three numbers.
    return "%d.%d.%d" % v


def key(v):
    return v  # segments compare as numbers, never as strings


def step(v):
    major, minor, patch = v
    if patch < 9:
        return (major, minor, patch + 1)
    if minor < 9:
        return (major, minor + 1, 0)
    return (major + 1, 0, 0)


def read_tags(path):
    raw, valid = set(), []
    if path and os.path.exists(path):
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                tag = line.strip()
                if tag:
                    raw.add(tag)
                    v = parse(tag)
                    if v:
                        valid.append(v)
    return raw, valid


def taken(v, raw):
    return any(t in raw for t in ("v" + text(v), text(v)))


def next_version(tags_path, latest_tag, override):
    raw, valid = read_tags(tags_path)
    highest = max(valid, key=key) if valid else None
    if override:
        m = LONG_RE.fullmatch(override.strip())
        if not m:
            fail("Version override '%s' must be three numbers like 5.1.0, with minor and patch each 0-9." % override.strip())
        v = (int(m.group(1)), int(m.group(2)), int(m.group(3)))
        if highest and key(v) < key(highest):
            print("::warning::v%s is lower than the highest existing version v%s. It still becomes the Latest release and the baseline of the next run." % (text(v), text(highest)))
        if taken(v, raw):
            fail("Tag v%s already exists. Leave the override empty to auto-advance, or choose a free version." % text(v))
        return v
    # The release marked Latest is the active baseline; when its tag carries
    # no valid version, the highest valid tag stands in.
    base = parse(latest_tag) or highest
    v = step(base) if base else (1, 0, 0)
    while taken(v, raw):  # never reuse an existing tag
        v = step(v)
    return v


def output(**values):
    out = os.environ.get("GITHUB_OUTPUT")
    lines = "".join("%s=%s\n" % kv for kv in values.items())
    if out:
        with open(out, "a", encoding="utf-8") as fh:
            fh.write(lines)
    sys.stdout.write(lines)


def code(v):
    # Android versionCode: major*10000 + minor*100 + patch. It only ever
    # rises, so Android never refuses an update as a downgrade.
    return v[0] * 10000 + v[1] * 100 + v[2]


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    args = sys.argv[2:] + ["", ""]
    if cmd in ("next", "label"):
        override = os.environ.get("VERSION_OVERRIDE", "").strip() if cmd == "next" else ""
        v = next_version(args[0], args[1], override)
        if cmd == "next":
            exists = subprocess.run(["gh", "release", "view", "v" + text(v)],
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
            if exists:
                fail("Release v%s already exists. Leave the override empty to auto-advance, or choose a free version." % text(v))
    elif cmd == "latest":
        if not args[0].strip():
            fail("No release exists yet. Run \"Website — Release (Primary)\" first.")
        v = parse(args[0])
        if not v:
            fail("Latest release tag '%s' carries no valid version (vX.Y.Z). Run \"Website — Release (Primary)\" first." % args[0])
    elif cmd == "label-latest":
        v = parse(args[1]) or next_version(args[0], "", "")
    else:
        fail("usage: version.py next|label|latest|label-latest ...")
    output(version=text(v), tag="v" + text(v), code=code(v))


if __name__ == "__main__":
    main()
