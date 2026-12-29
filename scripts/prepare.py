import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess


ROOT = Path(__file__).resolve().parents[1]
LOCK = json.loads((ROOT / "sources.lock.json").read_text())


def run(*args, cwd=None):
    subprocess.run(args, cwd=cwd, check=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("component", choices=("ponwrt", "uboot"))
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    repo = LOCK[args.component]
    for entry in (repo, *LOCK["feeds"].values()):
        if not re.fullmatch(r"[0-9a-f]{40}", entry["commit"]):
            raise SystemExit("Every source must be locked to a full Git commit")
    expected_feeds = "".join(
        f"src-git {name} {feed['url']}^{feed['commit']}\n"
        for name, feed in LOCK["feeds"].items()
    )
    if (ROOT / "configs/feeds.conf").read_text() != expected_feeds:
        raise SystemExit("feeds.conf does not match sources.lock.json")

    destination = args.destination.resolve()
    if destination.exists():
        raise SystemExit(f"Refusing to overwrite existing source directory: {destination}")
    destination.mkdir(parents=True)
    run("git", "init", str(destination))
    run("git", "remote", "add", "origin", repo["url"], cwd=destination)
    run("git", "fetch", "--depth=1", "origin", repo["commit"], cwd=destination)
    run("git", "checkout", "--detach", "FETCH_HEAD", cwd=destination)
    revision = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=destination, text=True
    ).strip()
    if revision != repo["commit"]:
        raise SystemExit("Checked-out revision does not match the source lock")

    patch = ROOT / "patches" / args.component / "0001-hg5582a.patch"
    run("git", "apply", "--check", str(patch), cwd=destination)
    run("git", "apply", str(patch), cwd=destination)
    if args.component == "ponwrt":
        kernel_dir = destination / "target/linux/airoha/patches-6.18"
        for name, digest in LOCK["kernel_patches"].items():
            source = ROOT / "patches/ponwrt" / name
            if hashlib.sha256(source.read_bytes()).hexdigest() != digest:
                raise SystemExit(f"Kernel patch checksum mismatch: {name}")
            if (kernel_dir / name).exists():
                raise SystemExit(f"Kernel patch already exists upstream: {name}")
            shutil.copyfile(source, kernel_dir / name)
        shutil.copyfile(ROOT / "configs/feeds.conf", destination / "feeds.conf")
        shutil.copyfile(ROOT / "configs/hg5582a.config", destination / ".config")
        shutil.copytree(ROOT / "files", destination / "files", dirs_exist_ok=True)
        for package in sorted((ROOT / "packages").iterdir()):
            if not (package / "Makefile").is_file():
                raise SystemExit(f"Package directory has no Makefile: {package.name}")
            shutil.copytree(package, destination / "package" / package.name, dirs_exist_ok=True)
    run("git", "diff", "--check", cwd=destination)
    print(f"Prepared {args.component} at {revision}: {destination}")


if __name__ == "__main__":
    main()
