#!/usr/bin/env bash
set -Eeuo pipefail

if [[ $# -ne 2 ]]; then
    printf 'Usage: bash %s SOURCE_DIR OUTPUT_DIR\n' "$0" >&2
    exit 2
fi
kit=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
source_dir=$(realpath -- "$1")
output_dir=$(realpath -m -- "$2")
if [[ -e "$output_dir" && -n $(ls -A -- "$output_dir") ]]; then
    printf 'Refusing to overwrite nonempty output directory: %s\n' "$output_dir" >&2
    exit 1
fi
mkdir -p -- "$output_dir"
export SOURCE_DATE_EPOCH
SOURCE_DATE_EPOCH=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["source_date_epoch"])' "$kit/sources.lock.json")
export CCACHE_DIR="${CCACHE_DIR:-$source_dir/.ccache}"
jobs=${BUILD_JOBS:-$(nproc)}
cd -- "$source_dir"
trap 'if [[ -f .config ]]; then cp -- .config "$output_dir/failed.config"; fi' ERR
python3 "$kit/scripts/check-board.py" "$source_dir"

./scripts/feeds update -a 2>&1 | tee "$output_dir/feeds-update.log"
./scripts/feeds install -a 2>&1 | tee "$output_dir/feeds-install.log"
for feed_patch in "$kit"/patches/packages/*.patch; do
    git -C feeds/packages apply --check "$feed_patch"
    git -C feeds/packages apply "$feed_patch"
done
for feed_patch in "$kit"/patches/pon_drivers/*.patch; do
    [ -e "$feed_patch" ] || continue
    git -C feeds/pon_drivers apply --check "$feed_patch"
    git -C feeds/pon_drivers apply "$feed_patch"
done
cp -- "$kit/configs/hg5582a.config" .config
make defconfig 2>&1 | tee "$output_dir/defconfig.log"
python3 "$kit/scripts/check-config.py" "$source_dir"
make download -j"$jobs" 2>&1 | tee "$output_dir/download.log"
make -j"$jobs" V=s 2>&1 | tee "$output_dir/build.log"
python3 "$kit/scripts/check-images.py" "$source_dir" "$output_dir"
python3 "$kit/scripts/collect-apks.py" "$source_dir" "$output_dir"
trap - ERR
