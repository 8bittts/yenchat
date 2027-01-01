"""Compare the verified upstream collection with the themes YEN currently pins."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
TELEMETRY = ROOT / "tmp/skill-telemetry"
RUN = TELEMETRY / "yen-vendor-eval-run.id"
REVIEW = TELEMETRY / "yen-vendor-theme-review.json"
CUSTOM = ROOT / "yen-terminal/customizations"
THEMES = "yen/themes/"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def run(*args, cwd=ROOT):
    return subprocess.check_output(args, cwd=cwd, timeout=120).decode().strip()


def dependency(zon):
    entries = re.findall(r"^\s*\.iterm2_themes\s*=\s*\.\{([^}]*)\}", zon, re.M)
    require(len(entries) == 1, "Expected one active theme dependency")
    fields = re.findall(r'^\s*\.(url|hash)\s*=\s*"([^"]+)"', entries[0], re.M)
    require(sorted(key for key, _ in fields) == ["hash", "url"], "Expected one theme URL and hash")
    return collection(dict(fields)["url"], dict(fields)["hash"])


def collection(url, pin):
    require(re.fullmatch(r"https://deps\.files\.ghostty\.org/ghostty-themes-release-[a-zA-Z0-9-]+\.tgz", url),
            "Unexpected theme archive URL")
    require(re.fullmatch(r"[A-Za-z0-9_-]{48}", pin), "Unexpected theme package hash")
    return url, pin


def upstream():
    def read(command):
        return run("/bin/bash", "-c", "set -euo pipefail; source scripts/lib/upstream.sh; " + command)

    commit = read("upstream_newest_verified_commit_sha main")
    require(re.fullmatch(r"[0-9a-f]{40}", commit), "Expected a signed commit on Ghostty main")
    url, pin = dependency(read(f"upstream_file_content {commit} build.zig.zon"))
    return commit, url, pin


def add(themes, name, digest):
    name = unicodedata.normalize("NFC", name)
    if name == "Ghostty Default Style Dark":
        name = "YEN Default Style Dark"
    require(name not in ("", ".", "..") and "/" not in name and "|" not in name
            and all(c.isprintable() for c in name), "Unexpected theme name")
    require(name not in themes, "Duplicate theme name")
    require(re.fullmatch(r"[0-9a-f]{64}", digest), "Missing theme digest")
    themes[name] = digest


def pinned(manifest):
    result = {}
    for entry in manifest["files"]:
        if entry["path"].startswith(THEMES):
            add(result, entry["path"][len(THEMES):], entry["sha256"])
    require(result, "Expected bundled themes")
    return result


def read_archive(path):
    result = {}
    with tarfile.open(path, "r:gz") as archive:
        for item in archive:
            if item.isdir() and item.name == "ghostty":
                continue
            require(item.isfile() and item.name.startswith("ghostty/"), "Unexpected theme entry")
            with archive.extractfile(item) as data:
                add(result, item.name[len("ghostty/"):], hashlib.sha256(data.read()).hexdigest())
    require(result, "Empty theme archive")
    return result


def download(url, pin, digest=None):
    with tempfile.TemporaryDirectory(prefix="yen-themes-") as work:
        path = Path(work) / "archive.tgz"
        with path.open("wb") as file:
            subprocess.run(["curl", "--proto", "=https", "-fsS", "--max-time", "60", url],
                           cwd=ROOT, stdout=file, check=True)
        if digest is not None:
            require(hashlib.sha256(path.read_bytes()).hexdigest() == digest, "Wrong direct theme digest")
        # Zig's package hash covers the package, not the compressed download.
        actual = run("zig", "fetch", "--pkg-dir", str(Path(work) / "pkg"), str(path), cwd=work)
        require(actual == pin, "Wrong theme package hash")
        return read_archive(path)


def compare(before, after):
    picker = {unicodedata.normalize("NFC", line.strip()) for line in
              (CUSTOM / "theme-curated-manifest.txt").read_text().splitlines()
              if line.strip() and not line.strip().startswith("#")}
    overrides = {unicodedata.normalize("NFC", p.name) for p in (CUSTOM / "themes").iterdir() if p.is_file()}
    changes = []
    for name in sorted(before.keys() | after.keys()):
        if before.get(name) == after.get(name):
            continue
        kind = "added" if name not in before else "removed" if name not in after else "changed"
        custom = name in overrides or f"{name}.yen" in overrides
        visible = name in picker or (name.endswith(".yen") and name[:-4] in picker)
        mark = "|override" if custom else "|picker" if visible else ""
        changes.append(f"THEME|{kind}|{name}{mark}")
    return changes


def inventory():
    manifest = json.loads((ROOT / "yen-app/share.json").read_text())
    digest = manifest["themes"]["sha256"]
    require(isinstance(digest, str) and re.fullmatch(r"[0-9a-f]{64}", digest), "Missing direct archive digest")
    before = pinned(manifest)
    source = manifest["themes"]
    local = collection(source["archive"], source["zig_hash"])
    engine = ROOT / "yen-terminal/ghostty"
    try:
        engine.lstat()
    except FileNotFoundError:
        return source, local, before
    require(dependency((engine / "build.zig.zon").read_text()) == local, "The engine moved the theme pin")
    return source, local, before


def review(options):
    run_id = RUN.read_text().strip()
    require(re.fullmatch(r"\d{8}T\d{6}Z-\d+", run_id), "Start the vendor phase first")
    source, local, before = inventory()
    commit, url, pin = upstream()
    baseline = download(*local, source["sha256"])
    require(before == baseline, "Bundled themes differ from the verified baseline")
    after = baseline if local == (url, pin) else download(url, pin)
    require(inventory() == (source, local, before), "Local theme inputs changed during review")
    changes = compare(before, after)
    inputs = [run_id, source, local, before, url, pin, after, changes]
    key = hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()
    require(RUN.read_text().strip() == run_id, "The vendor run changed")
    if options.check or options.keep is not None:
        record = json.loads(REVIEW.read_text())
        require(record["review"] == key, "List the current themes again")
        if options.check:
            require(record["answer"] == ("keep" if changes else "unchanged"), "Theme decision required")
        else:
            require(changes and options.keep == key, "Expected the listed review ID")
            record["answer"] = "keep"
    else:
        record = {"review": key, "answer": "pending" if changes else "unchanged"}
        for line in changes:
            print(line)
    if not options.check:
        REVIEW.write_text(json.dumps(record) + "\n")
    print(f"RAN|theme-review|commit={commit} archive={url.split('/')[-1]} before={len(before)} "
          f"after={len(after)} changes={len(changes)} answer={record['answer']} review={key}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--keep", metavar="REVIEW_ID")
    try:
        # Zig can leave unpacked Unicode names under its global cache after hashing.
        with tempfile.TemporaryDirectory(prefix="yen-theme-zig-") as cache:
            os.environ["ZIG_GLOBAL_CACHE_DIR"] = cache
            review(parser.parse_args())
    except (KeyError, TypeError, ValueError, OSError, tarfile.TarError, subprocess.SubprocessError) as error:
        sys.exit(f"FAIL|theme-review|{error}")
