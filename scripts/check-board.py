import os
from pathlib import Path
import subprocess
import sys


source = Path(sys.argv[1]).resolve()
boards = ("fiberhome,hg5382a", "fiberhome,hg5582a")
base = source / "target/linux/airoha"
common = """
board_name() { printf '%s' "$TEST_BOARD"; }
board_config_update() { :; }
board_config_flush() { :; }
"""


def execute(path, definitions, board, suffix=""):
    script = "\n".join(line for line in path.read_text().splitlines() if not line.startswith(". /"))
    return subprocess.run(
        ["/bin/sh", "-c", common + definitions + "\n" + script + "\n" + suffix],
        env={**os.environ, "TEST_BOARD": board}, text=True, capture_output=True,
    )


network = base / "an7581/base-files/etc/board.d/02_network"
network_stubs = """
ucidef_set_interfaces_lan_wan() { printf '%s|%s\n' "$1" "$2"; }
ucidef_set_interface_lan() { printf 'unexpected LAN-only branch\n'; }
"""
for board in boards:
    result = execute(network, network_stubs, board)
    if result.returncode or result.stdout.strip() != "lan1 lan2 lan3 lan4|pon0":
        raise SystemExit(f"Unexpected default network for {board}: {result.stdout} {result.stderr}")
pon_data = base / "base-files/etc/board.d/03_pon_data"
json_stubs = """
json_add_object() { printf 'object:%s\n' "$1"; }
json_add_string() { printf 'string:%s:%s\n' "$1" "$2"; }
json_add_int() { printf 'int:%s:%s\n' "$1" "$2"; }
json_close_object() { :; }
"""
old, new = [execute(pon_data, json_stubs, board) for board in boards]
if old.returncode or new.returncode or old.stdout != new.stdout or "int:size:1048576" not in new.stdout:
    raise SystemExit("HG5582A factory/identity defaults differ from HG5382A")
platform = base / "an7581/base-files/lib/upgrade/platform.sh"
upgrade_stubs = """
fit_check_image() { printf 'checked:%s\n' "$1"; return 7; }
fit_do_upgrade() { printf 'fit-upgrade:%s\n' "$1"; }
nand_do_upgrade() { printf 'unexpected-nand-upgrade\n'; }
"""
for board in boards:
    checked = execute(platform, upgrade_stubs, board, 'platform_check_image candidate.itb')
    if checked.returncode != 7 or checked.stdout.strip() != "checked:candidate.itb":
        raise SystemExit(f"FIT verification result is not propagated for {board}")
    upgrade = execute(platform, upgrade_stubs, board, """
airoha_require_ubi_layout() { printf 'required:%s\n' "$*"; }
platform_do_upgrade candidate.itb
""")
    if upgrade.returncode or upgrade.stdout.splitlines() != ["required:factory", "fit-upgrade:candidate.itb"]:
        raise SystemExit(f"Unexpected guarded upgrade dispatch for {board}")
    rejected = execute(platform, upgrade_stubs, board, """
nand_find_ubi() { :; }
platform_do_upgrade candidate.itb
""")
    if rejected.returncode == 0 or "fit-upgrade:" in rejected.stdout or "UBI is not initialized" not in rejected.stdout:
        raise SystemExit(f"Missing UBI does not prevent upgrade for {board}")
    missing_volume = execute(platform, upgrade_stubs, board, """
nand_find_ubi() { printf 'ubi0'; }
nand_find_volume() { [ "$2" != factory ] && printf 'ubi0_0'; }
platform_do_upgrade candidate.itb
""")
    if missing_volume.returncode == 0 or "fit-upgrade:" in missing_volume.stdout or "factory is missing" not in missing_volume.stdout:
        raise SystemExit(f"Missing factory does not prevent upgrade for {board}")
print("Four-LAN/PON defaults, factory layout, FIT checks and rejected unsafe upgrades verified")
