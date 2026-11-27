from pathlib import Path
import subprocess
import sys
import tempfile


source, kernel = (Path(arg).resolve() for arg in sys.argv[1:3])
board_dir = source / "target/linux/airoha/dts"
with tempfile.TemporaryDirectory() as directory:
    temp = Path(directory)
    dtbs = {}
    symbols = len(sys.argv) != 4 or "__symbols__" in subprocess.check_output(
        ["fdtget", "-l", str(Path(sys.argv[3]).resolve()), "/"], text=True
    ).split()
    for model in ("hg5382a", "hg5582a"):
        if model == "hg5582a" and len(sys.argv) == 4:
            dtbs[model] = Path(sys.argv[3]).resolve()
            continue
        preprocessed = temp / f"{model}.dts"
        subprocess.run(
            ["cpp", "-nostdinc", "-x", "assembler-with-cpp", "-undef", "-D__DTS__",
             "-I", str(board_dir), "-I", str(kernel / "arch/arm64/boot/dts"),
             "-I", str(kernel / "include"), "-I", str(kernel / "scripts/dtc/include-prefixes"),
             str(board_dir / f"an7581-fiberhome-{model}.dts"), "-o", str(preprocessed)],
            check=True,
        )
        dtbs[model] = temp / f"{model}.dtb"
        subprocess.run(
            ["dtc", *(["-@"] if symbols else []), "-I", "dts", "-O", "dtb", "-i", str(board_dir),
             "-i", str(kernel / "arch/arm64/boot/dts"),
             "-o", str(dtbs[model]), str(preprocessed)], check=True,
        )
    model = subprocess.check_output(
        ["fdtget", "-t", "s", str(dtbs["hg5582a"]), "/", "model"], text=True
    ).strip()
    compatible = subprocess.check_output(
        ["fdtget", "-t", "s", str(dtbs["hg5582a"]), "/", "compatible"], text=True
    ).split()
    if model != "FiberHome HG5582A" or compatible != [
        "fiberhome,hg5582a", "fiberhome,hg5382a", "airoha,an7581", "airoha,en7581"
    ]:
        raise SystemExit("Unexpected native board identity")
    trees = []
    for board, dtb in dtbs.items():
        text = subprocess.check_output(
            ["dtc", "-I", "dtb", "-O", "dts", "-s", str(dtb)], text=True
        )
        lines = text.splitlines()
        lines = [line for line in lines if not line.startswith("\tmodel = ")
                 and not line.startswith("\tcompatible = ")]
        trees.append("\n".join(lines))
    if trees[0] != trees[1]:
        raise SystemExit("HG5582A hardware tree differs from HG5382A beyond root identity")
print("DTB model/compatible verified; inherited hardware tree is unchanged")
