import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]
source, output = (Path(arg).resolve() for arg in sys.argv[1:3])
lock = json.loads((ROOT / "sources.lock.json").read_text())
target = source / "bin/targets/airoha/an7581"


def find_dumpimage():
    # tools/mkimage builds dumpimage but only installs mkimage/mkenvimage.
    candidates = [
        source / "staging_dir/host/bin/dumpimage",
        *sorted(source.glob("build_dir/host/u-boot-*/tools/dumpimage")),
    ]
    system = shutil.which("dumpimage")
    if system:
        candidates.append(Path(system))
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    raise SystemExit("dumpimage not found; expected the ponwrt host build or u-boot-tools")


dumpimage = find_dumpimage()


def one(paths, description):
    paths = list(paths)
    if len(paths) != 1 or paths[0].stat().st_size == 0:
        raise SystemExit(f"Expected one nonempty {description}, found: {paths}")
    return paths[0]


def git_revision(directory):
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=directory, text=True).strip()


sysupgrade = one(target.glob("*hg5582a*-sysupgrade.itb"), "sysupgrade image")
recovery = one(target.glob("*hg5582a*-recovery.itb"), "initramfs recovery image")
manifest = one(target.glob("*hg5582a*.manifest"), "package manifest")
dtb = one(source.glob("build_dir/target-*/linux-airoha_an7581/image-an7581-fiberhome-hg5582a.dtb"), "compiled DTB")
kernel = one((path for path in dtb.parent.glob("linux-6.18*") if path.is_dir()), "prepared kernel directory")
kernel_config = (kernel / ".config").read_text().splitlines()
if "CONFIG_NET_AIROHA_NPU=y" not in kernel_config:
    raise SystemExit("Compiled kernel does not enable the Airoha NPU")
for option, module in (("CONFIG_MAXLINEAR_GPHY", "mxl-gpy"), ("CONFIG_WIREGUARD", "wireguard")):
    if f"{option}=y" not in kernel_config:
        if f"{option}=m" not in kernel_config:
            raise SystemExit(f"Required driver is disabled in the compiled kernel: {option}")
        one(source.glob(f"build_dir/target-*/root-airoha/lib/modules/*/{module}.ko"), f"installed {module} module")
for module in ("airoha-pon-frontend-core", "airoha-paged-bosa", "airoha-xpon"):
    one(source.glob(f"build_dir/target-*/root-airoha/lib/modules/*/{module}.ko"), f"installed {module} module")
driver = kernel / "drivers/net/ethernet/airoha"
expected_changes = {
    "airoha_eth.c": ["VLAN_ETH_HLEN + 16 + netdev->mtu", "FIELD_PREP(WAN_MTU1_MASK,"],
    "airoha_ppe.c": ["len += VLAN_ETH_HLEN + 16;", "hwe.ipv6.l2.src_mac_hi & AIROHA_FOE_MAC_PPPOE_ID",
                     "type == PPE_PKT_TYPE_BRIDGE || type >= PPE_PKT_TYPE_IPV6_ROUTE_3T",
                     "FIELD_GET(AIROHA_FOE_IB1_BIND_PACKET_TYPE, hwe->ib1) != PPE_PKT_TYPE_BRIDGE",
                     "dev_fill_forward_path(&ctx, &stack)",
                     "FIELD_GET(AIROHA_FOE_IB1_BIND_PACKET_TYPE, READ_ONCE(hwe->ib1)) >="],
}
for name, fragments in expected_changes.items():
    text = (driver / name).read_text()
    if any(fragment not in text for fragment in fragments):
        raise SystemExit(f"Selected offload changes missing from compiled kernel source: {name}")
subprocess.run([sys.executable, str(ROOT / "scripts/check-tree.py"), str(source), str(kernel), str(dtb)], check=True)
with tempfile.TemporaryDirectory() as directory:
    temp = Path(directory)
    metadata_path = temp / "metadata.json"
    subprocess.run([str(source / "staging_dir/host/bin/fwtool"), "-i", str(metadata_path), str(sysupgrade)], check=True)
    metadata = json.loads(metadata_path.read_text())
    if set(metadata.get("supported_devices", [])) != {"fiberhome,hg5582a", "fiberhome,hg5382a"}:
        raise SystemExit("Unexpected sysupgrade compatibility list")
    if metadata.get("compat_version") != "1.0" or metadata["version"]["board"] != "fiberhome_hg5582a":
        raise SystemExit("Unexpected sysupgrade board metadata")
    for image in (sysupgrade, recovery):
        nodes = subprocess.check_output(["fdtget", "-l", str(image), "/images"], text=True).split()
        image_types = {}
        for node in nodes:
            image_types[node] = subprocess.check_output(
                ["fdtget", "-t", "s", str(image), f"/images/{node}", "type"], text=True
            ).strip()
        default = subprocess.check_output(
            ["fdtget", "-t", "s", str(image), "/configurations", "default"], text=True
        ).strip()
        config_node = f"/configurations/{default}"
        refs = {}
        for prop, expected_type in (("kernel", "kernel"), ("fdt", "flat_dt")):
            refs[prop] = subprocess.check_output(
                ["fdtget", "-t", "s", str(image), config_node, prop], text=True
            ).strip()
            if image_types.get(refs[prop]) != expected_type:
                raise SystemExit(f"Invalid default {prop} reference in {image.name}")
        if image == sysupgrade:
            loadables = subprocess.check_output(
                ["fdtget", "-t", "s", str(image), config_node, "loadables"], text=True
            ).split()
            if len(loadables) != 1 or image_types.get(loadables[0]) != "filesystem":
                raise SystemExit("Sysupgrade FIT does not reference its root filesystem")
        for node in nodes:
            if node == refs["kernel"] or image_types[node] == "filesystem":
                payload = temp / f"{image.name}-{node}"
                subprocess.run([str(dumpimage), "-T", "flat_dt", "-p",
                                str(nodes.index(node)), "-o", str(payload), str(image)], check=True)
                if not payload.stat().st_size:
                    raise SystemExit(f"Empty FIT payload: {node}")
        flat_dt = [index for index, node in enumerate(nodes) if image_types[node] == "flat_dt"]
        if len(flat_dt) != 1 or nodes[flat_dt[0]] != refs["fdt"]:
            raise SystemExit(f"Expected one referenced embedded board DTB in {image.name}")
        extracted = temp / f"{image.name}.dtb"
        subprocess.run([str(dumpimage), "-T", "flat_dt", "-p",
                        str(flat_dt[0]), "-o", str(extracted), str(image)], check=True)
        if extracted.read_bytes() != dtb.read_bytes():
            raise SystemExit(f"Embedded DTB does not match the native HG5582A tree: {image.name}")
    shutil.copyfile(metadata_path, output / "image-metadata.json")
packages = {line.split(" - ", 1)[0] for line in manifest.read_text().splitlines()}
required = {
    "kmod-wireguard", "kmod-inet-diag", "kmod-nft-socket", "kmod-nft-tproxy", "kmod-tun",
    "kmod-dummy", "ca-bundle", "curl", "yq", "libpcap", "libiperf3", "luci-lib-uqr", "resolveip",
    "firewall4", "ip-full", "luci-app-pon", "luci-app-iptv", "airoha-en7581-npu-firmware",
    "kmod-phy-maxlinear", "kmod-airoha-paged-bosa", "kmod-airoha-xpon",
}
if required - packages:
    raise SystemExit(f"Required packages missing from firmware manifest: {sorted(required - packages)}")
if git_revision(source) != lock["ponwrt"]["commit"]:
    raise SystemExit("Unexpected PonWrt source revision")
provenance = {
    "source": lock["ponwrt"],
    "feeds": {name: {"url": feed["url"], "commit": git_revision(source / "feeds" / name)}
              for name, feed in lock["feeds"].items()},
    "source_date_epoch": lock["source_date_epoch"],
    "kit_patches_sha256": {str(path.relative_to(ROOT)): hashlib.sha256(path.read_bytes()).hexdigest()
                           for path in sorted((ROOT / "patches/ponwrt").glob("*.patch"))},
    "hardware_tested": False,
}
for path in (sysupgrade, recovery, manifest):
    shutil.copyfile(path, output / path.name)
shutil.copyfile(source / ".config", output / "resolved.config")
shutil.copyfile(kernel / ".config", output / "kernel.config")
shutil.copyfile(ROOT / "sources.lock.json", output / "sources.lock.json")
(output / "provenance.json").write_text(json.dumps(provenance, indent=2) + "\n")
artifacts = sorted(output / name for name in (
    sysupgrade.name, recovery.name, manifest.name, "resolved.config", "kernel.config",
    "image-metadata.json", "provenance.json", "sources.lock.json",
))
(output / "SHA256SUMS").write_text("".join(
    f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n" for path in artifacts
))
print("Firmware images, embedded native DTBs, compatibility metadata and packages verified")
