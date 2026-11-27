import json
from pathlib import Path
import re
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[1]
source = Path(sys.argv[1]).resolve()
lock = json.loads((ROOT / "sources.lock.json").read_text())
config = (source / ".config").read_text()
selected = set(re.findall(r"^(CONFIG_\S+)=y$", config, re.MULTILINE))
required = set(
    re.findall(r"^(CONFIG_\S+)=y$", (ROOT / "configs/hg5582a.config").read_text(), re.MULTILINE)
)
required.update(
    "CONFIG_PACKAGE_" + name
    for name in (
        "kmod-phy-maxlinear", "kmod-airoha-paged-bosa", "kmod-airoha-xpon",
        "airoha-ponctl", "airoha-pond", "fitblk", "nand-utils", "ubi-utils",
        "kmod-inet-diag", "kmod-nft-socket", "kmod-nft-tproxy", "kmod-tun", "kmod-dummy",
    )
)
missing = sorted(required - selected)
if missing:
    raise SystemExit("Required configuration was dropped: " + ", ".join(missing))
profiles = {name for name in selected if name.startswith("CONFIG_TARGET_airoha_an7581_DEVICE_")}
if profiles != {"CONFIG_TARGET_airoha_an7581_DEVICE_fiberhome_hg5582a"}:
    raise SystemExit(f"Unexpected device profile selection: {sorted(profiles)}")
if "CONFIG_PACKAGE_mihomo-alpha" in selected:
    raise SystemExit("Both stable and alpha Mihomo must not be installed")
provider = (source / "feeds/nikki/mihomo-meta/Makefile").read_text()
if not re.search(r"^\s*PROVIDES\s*:=\s*mihomo\s*$", provider, re.MULTILINE):
    raise SystemExit("Stable Mihomo no longer provides Nikki's required dependency")
for name, feed in lock["feeds"].items():
    actual = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=source / "feeds" / name, text=True
    ).strip()
    if actual != feed["commit"]:
        raise SystemExit(f"Feed revision mismatch: {name}")
print("Native profile, PON drivers, IPv6/IPTV, plugins and locked feeds verified")
