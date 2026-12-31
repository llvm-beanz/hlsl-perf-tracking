#!/usr/bin/env python3
"""Keep copies of recent DXC builds, so a slow or fast run can be rerun later.

Each call copies the build's binaries into a new folder under --dest, named
after the time, the workflow run and the DXC commit, for example

  C:\\Users\\Public\\DXC-Cache\\20261231T003714Z-52872236474-9c9779de\\

with a manifest.json recording where they came from and their SHA-256 hashes,
which match the compiler_binaries in that run's run.json. Folders this script
made more than --keep-hours ago are then deleted. A folder that can't be deleted
yet, say because a process still has a file open, is left for the next call.

  venv/Scripts/python perf/utils/archive_dxc.py --dxc-bin build/dxc/bin --dxc-source dxc
"""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

MANIFEST = "manifest.json"
# The compiler, its validator, and their symbols when the build has them.
PATTERNS = ("dxc.exe", "dxcompiler.dll", "dxil.dll", "dxv.exe",
            "dxc.pdb", "dxcompiler.pdb", "dxil.pdb", "dxv.pdb")


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def revision(source):
    if not source:
        return None
    try:
        return subprocess.run(["git", "-C", str(source), "rev-parse", "HEAD"],
                              capture_output=True, text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def archive(dxc_bin, dest, sha, now):
    files = [dxc_bin / name for name in PATTERNS if (dxc_bin / name).is_file()]
    if not any(path.name == "dxcompiler.dll" for path in files):
        sys.exit(f"no dxcompiler.dll in {dxc_bin}")
    run_id = os.environ.get("GITHUB_RUN_ID", "local")
    name = "-".join(part for part in (now.strftime("%Y%m%dT%H%M%SZ"), run_id,
                                      (sha or "")[:8]) if part)
    final = dest / name
    partial = dest / (name + ".partial")
    shutil.rmtree(partial, ignore_errors=True)
    partial.mkdir(parents=True)
    manifest = {
        "created": now.isoformat(timespec="seconds"),
        "github_run_id": os.environ.get("GITHUB_RUN_ID"),
        "machine": os.environ.get("RUNNER_NAME") or os.environ.get("COMPUTERNAME"),
        "dxc_sha": sha,
        "source": str(dxc_bin),
        "files": {},
    }
    for path in files:
        shutil.copy2(path, partial / path.name)
        manifest["files"][path.name] = {"sha256": sha256(partial / path.name),
                                        "bytes": path.stat().st_size}
    (partial / MANIFEST).write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    # Renamed only once complete, so a folder without ".partial" is always whole.
    partial.rename(final)
    return final


def created(folder):
    try:
        text = json.loads((folder / MANIFEST).read_text(encoding="utf-8"))["created"]
        return datetime.fromisoformat(text).timestamp()
    except (OSError, ValueError, KeyError, TypeError):
        return None


def prune(dest, keep_hours, current):
    """Delete this script's folders older than keep_hours. Anything else in dest,
    without a manifest, is left alone."""
    cutoff = time.time() - keep_hours * 3600
    for folder in sorted(dest.iterdir()):
        if not folder.is_dir() or folder == current:
            continue
        when = created(folder)
        if when is None and folder.name.endswith(".partial"):
            when = folder.stat().st_mtime  # A copy that was interrupted.
        if when is None or when >= cutoff:
            continue
        shutil.rmtree(folder, ignore_errors=True)
        if folder.exists():
            print(f"::warning::could not delete {folder} yet; will try again next run")
        else:
            print(f"deleted {folder}")


def main():
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dxc-bin", type=Path, required=True, help="DXC build's bin directory")
    parser.add_argument("--dxc-source", type=Path, help="DXC checkout, to record its commit")
    parser.add_argument("--dest", type=Path, default=Path(r"C:\Users\Public\DXC-Cache"))
    parser.add_argument("--keep-hours", type=float, default=48)
    args = parser.parse_args()
    args.dest.mkdir(parents=True, exist_ok=True)
    folder = archive(args.dxc_bin.resolve(), args.dest, revision(args.dxc_source),
                     datetime.now(timezone.utc))
    print(f"copied DXC to {folder}")
    prune(args.dest, args.keep_hours, folder)


if __name__ == "__main__":
    main()
