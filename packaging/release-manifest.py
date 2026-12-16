#!/usr/bin/env python3
"""Cosmo's update manifest and checksum list for one release.

Usage: release-manifest.py DIST VERSION BASE_URL [NOTES_FILE] [--merge OLD_LATEST_JSON]

DIST holds the files packaging/package wrote for every target; BASE_URL is
where the release serves them (a GitHub release's download folder). Writes
into DIST:

latest.json, read by the in-app updater (crates/cosmo-core/src/update.rs).
Schema 2:

    {
      "schema": 2,
      "version": "0.2.0",
      "published": "2026-12-09T10:00:00Z",
      "notes": "release notes (Markdown)",
      "downloads": [
        {"platform": "linux-x86_64", "kind": "archive",
         "file": "cosmo-linux-x86_64.tar.gz", "url": "BASE_URL/cosmo-linux-x86_64.tar.gz",
         "sha256": "...", "size": 12345678},
        {"platform": "linux-x86_64", "kind": "appimage", ...},
        ...
      ]
    }

  platform  <windows|macos|linux>-<Rust's std::env::consts::ARCH>
  kind      archive (the bare app, cosmo-<platform>.tar.gz) | dmg | appimage | deb

The NSIS setup is a release file but never in the manifest: Cosmo 0.1.2 and
later update an NSIS install from the archive, and 0.1.0/0.1.1, which would
run the setup unattended after quitting (and fail on Windows), find no setup
listed and open the release page instead.
  published when this manifest was made (UTC), which the update delay counts from
  notes     NOTES_FILE's text, or "Cosmo <version>" without one

SHA256SUMS, every file in DIST in `sha256sum -c` format.

A download is listed only for a platform that has its archive; files that
fit no pattern (symbols, checksums) are left out of the manifest, and dot
files (packaging/package's records) out of both. Two files of one kind for
one platform (an old build's .deb beside the new one) stop it: which one to
list is not for it to guess.

--merge OLD_LATEST_JSON keeps the downloads of OLD (the release's manifest
as published) for every platform DIST has nothing for: adding the macOS files
built on a Mac to a release CI made, say. SHA256SUMS then lists DIST's files
only; merge it with the published one by hand (packaging/release-add).
"""

from __future__ import annotations

import datetime
import hashlib
import json
import pathlib
import re
import sys

SCHEMA = 2

# How packaging/package spells an architecture in installer names -> Rust's name.
RUST_ARCH = {"x64": "x86_64", "x86_64": "x86_64", "amd64": "x86_64", "arm64": "aarch64", "aarch64": "aarch64"}

# (file name pattern, kind, os); the pattern's `arch` group is mapped through RUST_ARCH.
PATTERNS = [
    (r"cosmo-(?P<os>windows|macos|linux)-(?P<arch>x86_64|aarch64)\.tar\.gz", "archive", None),
    (r"cosmo-windows-(?P<arch>\w+)-setup\.exe", "nsis", "windows"),
    (r"cosmo-macos-(?P<arch>\w+)\.dmg", "dmg", "macos"),
    (r"cosmo-linux-(?P<arch>\w+)\.AppImage", "appimage", "linux"),
    (r"cosmo-desktop_[^_]+_(?P<arch>\w+)\.deb", "deb", "linux"),
]


# Release files the updater must not be offered (see the docstring).
UNLISTED = {"nsis"}


def classify(name: str) -> tuple[str, str] | None:
    """(platform, kind) for a release file name, or None."""
    for pattern, kind, os_name in PATTERNS:
        m = re.fullmatch(pattern, name)
        if not m:
            continue
        arch = RUST_ARCH.get(m.group("arch"))
        if arch is None:
            return None
        return f"{os_name or m.group('os')}-{arch}", kind
    return None


def digest(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while block := f.read(1 << 20):
            h.update(block)
    return h.hexdigest()


def build(dist: pathlib.Path, version: str, base_url: str, notes: str, now: datetime.datetime) -> dict:
    files = sorted(p for p in dist.iterdir() if p.is_file())
    found = [(p, classify(p.name)) for p in files]
    found = [(p, c) for p, c in found if c is not None]
    by_kind: dict[tuple[str, str], list[str]] = {}
    for p, c in found:
        by_kind.setdefault(c, []).append(p.name)
    twice = sorted((c, names) for c, names in by_kind.items() if len(names) > 1)
    if twice:
        listed = "; ".join(f"{platform} {kind}: {', '.join(names)}" for (platform, kind), names in twice)
        raise SystemExit(f"release-manifest: more than one file of a kind in {dist} ({listed}); remove the stale ones")
    with_archive = {platform for _, (platform, kind) in found if kind == "archive"}
    if not with_archive:
        raise SystemExit(f"release-manifest: no cosmo-<os>-<arch>.tar.gz in {dist}")
    order = {kind: i for i, (_, kind, _) in enumerate(PATTERNS)}
    downloads = [
        {
            "platform": platform,
            "kind": kind,
            "file": p.name,
            "url": f"{base_url.rstrip('/')}/{p.name}",
            "sha256": digest(p),
            "size": p.stat().st_size,
        }
        for p, (platform, kind) in found
        if platform in with_archive and kind not in UNLISTED
    ]
    downloads.sort(key=lambda d: (d["platform"], order[d["kind"]]))
    return {
        "schema": SCHEMA,
        "version": version,
        "published": now.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "notes": notes,
        "downloads": downloads,
    }


def merge(manifest: dict, old: dict) -> dict:
    """`manifest` plus OLD's downloads for the platforms it lacks; OLD's
    notes and publication time stay (the release is the same one)."""
    if old.get("version") != manifest["version"]:
        raise SystemExit(f"release-manifest: --merge {old.get('version')!r} into {manifest['version']!r}: not the same release")
    have = {d["platform"] for d in manifest["downloads"]}
    kept = [d for d in old.get("downloads", []) if d["platform"] not in have and d["kind"] not in UNLISTED]
    order = {kind: i for i, (_, kind, _) in enumerate(PATTERNS)}
    downloads = sorted(manifest["downloads"] + kept, key=lambda d: (d["platform"], order.get(d["kind"], 99)))
    return {**manifest, "published": old.get("published", manifest["published"]), "notes": old.get("notes") or manifest["notes"], "downloads": downloads}


def main(argv: list[str]) -> None:
    old = None
    if "--merge" in argv:
        i = argv.index("--merge")
        if i + 1 >= len(argv):
            raise SystemExit(__doc__)
        old = json.loads(pathlib.Path(argv[i + 1]).read_text(encoding="utf-8"))
        argv = argv[:i] + argv[i + 2 :]
    if len(argv) not in (4, 5):
        raise SystemExit(__doc__)
    dist, version, base_url = pathlib.Path(argv[1]), argv[2].removeprefix("v"), argv[3]
    notes = ""
    if len(argv) == 5 and pathlib.Path(argv[4]).is_file():
        notes = pathlib.Path(argv[4]).read_text(encoding="utf-8").strip()
    manifest = build(dist, version, base_url, notes or f"Cosmo {version}", datetime.datetime.now(datetime.timezone.utc))
    if old is not None:
        manifest = merge(manifest, old)
    text = json.dumps(manifest, indent=2, ensure_ascii=False) + "\n"
    (dist / "latest.json").write_text(text, encoding="utf-8", newline="\n")
    sums = "".join(f"{digest(p)}  {p.name}\n" for p in sorted(dist.iterdir()) if p.is_file() and p.name != "SHA256SUMS" and not p.name.startswith("."))
    (dist / "SHA256SUMS").write_text(sums, encoding="utf-8", newline="\n")
    sys.stdout.write(text)


if __name__ == "__main__":
    main(sys.argv)
