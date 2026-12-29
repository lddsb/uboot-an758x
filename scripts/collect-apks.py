import hashlib
import re
from pathlib import Path
import shutil
import sys


ROOT = Path(__file__).resolve().parents[1]
source, output = (Path(arg).resolve() for arg in sys.argv[1:3])
apk_out = output / "apk"

# Human readable groups for the README shipped next to the apks. Packages not
# listed here are still collected and mentioned as ungrouped extras.
GROUPS = [
    ("WireGuard 用户态工具", [
        "wireguard-tools", "luci-proto-wireguard",
    ]),
    ("Nikki 代理", [
        "mihomo-meta", "nikki", "luci-app-nikki", "luci-i18n-nikki-zh-cn",
    ]),
    ("DDNS-Go 动态域名", [
        "ddns-go", "luci-app-ddns-go", "luci-i18n-ddns-go-zh-cn",
    ]),
    ("Watchcat 网络看门狗", [
        "watchcat", "luci-app-watchcat", "luci-i18n-watchcat-zh-cn",
    ]),
    ("诊断工具", [
        "iperf3", "tcpdump",
    ]),
]

config = (source / ".config").read_text()
optional = set(re.findall(r"^CONFIG_PACKAGE_(\S+)=m$", config, re.MULTILINE))
if not optional:
    raise SystemExit("No =m packages found in .config; expected optional apk packages")

manifest = next(source.glob("bin/targets/airoha/an7581/*hg5582a*.manifest"))
installed = {
    line.split(" - ")[0].strip()
    for line in manifest.read_text().splitlines()
    if line.strip()
}
leaked = sorted(optional & installed)
if leaked:
    raise SystemExit(
        "Optional packages were embedded into the firmware image: " + ", ".join(leaked)
    )

found = {}
for path in sorted(source.glob("bin/packages/*/*/*.apk")):
    for name in optional:
        if not path.name.startswith(name + "-"):
            continue
        if re.match(r"^\d", path.name[len(name) + 1:]):
            found.setdefault(name, []).append(path)

missing = sorted(optional - set(found))
if missing:
    raise SystemExit("Missing apk output for optional packages: " + ", ".join(missing))
dupes = sorted(name for name, paths in found.items() if len(paths) != 1)
if dupes:
    raise SystemExit("Multiple apk files found for: " + ", ".join(dupes))

apk_out.mkdir(parents=True, exist_ok=True)
checksums = []
for name in sorted(found):
    src = found[name][0]
    dst = apk_out / src.name
    shutil.copy2(src, dst)
    checksums.append(f"{hashlib.sha256(dst.read_bytes()).hexdigest()}  {dst.name}")
(apk_out / "SHA256SUMS").write_text("\n".join(checksums) + "\n")

grouped = {name for _, names in GROUPS for name in names}
extras = sorted(optional - grouped)

readme = [
    "HG5582A 可选功能 apk",
    "",
    "这些 apk 与本次构建的固件镜像来自同一次构建，固件已内置它们所需的",
    "内核模块与运行库，因此不需要软件源即可离线安装。",
    "",
    "安装方法（二选一）：",
    "  1. 把 apk 上传到设备 /tmp 目录，在 LuCI「系统 → 软件包 → 上传软件包」中逐个安装；",
    "  2. SSH 登录设备，进入 apk 所在目录后执行对应行的 apk add 命令。",
    "同一功能的 apk 请放在同一条命令里一起安装，以便解析相互依赖。",
    "",
]
for title, names in GROUPS:
    present = [name for name in names if name in found]
    if not present:
        continue
    files = " ".join(sorted(found[name][0].name for name in present))
    readme += [f"## {title}", f"apk add --allow-untrusted {files}", ""]
if extras:
    files = " ".join(sorted(found[name][0].name for name in extras))
    readme += ["## 其他", f"apk add --allow-untrusted {files}", ""]

readme += [
    "注意：",
    "  - 如 apk 提示签名不受信任，请保留 --allow-untrusted 参数（单独重新构建的 apk 签名密钥与固件不同）。",
    "  - 安装 watchcat 后需要启用服务：/etc/init.d/watchcat enable（或在 LuCI 保存一次配置）。",
    "  - 安装后如浏览器未显示新菜单，刷新页面或清理 LuCI 菜单缓存即可。",
    "  - 通过 apk 安装的软件在 sysupgrade 后不会保留，需要重新安装（配置文件按 keep.d 保留）。",
]
(apk_out / "README.txt").write_text("\n".join(readme) + "\n")

print(
    "Collected %d optional apk package(s): %s"
    % (len(found), ", ".join(sorted(found)))
)
