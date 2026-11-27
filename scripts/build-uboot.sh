#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
    printf 'Usage: bash %s SOURCE_DIR OUTPUT_DIR\n' "$0" >&2
    exit 2
fi
kit_root="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
source_dir="$(CDPATH='' cd -- "$1" && pwd -P)"
output_dir="$(python3 -c 'import pathlib,sys; print(pathlib.Path(sys.argv[1]).resolve())' "$2")"
export CROSS_COMPILE="${CROSS_COMPILE:-aarch64-linux-gnu-}"
export ARM32_CROSS_COMPILE="${ARM32_CROSS_COMPILE:-arm-none-eabi-}"
export BUILD_JOBS="${BUILD_JOBS:-$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || printf '1')}"
export LC_ALL=C TZ=UTC
[[ "$BUILD_JOBS" =~ ^[1-9][0-9]*$ ]] || { printf 'BUILD_JOBS must be positive.\n' >&2; exit 2; }
# Upstream passes TF-A arguments as a whitespace-delimited string.
for value in "$source_dir" "$CROSS_COMPILE" "$ARM32_CROSS_COMPILE"; do
    [[ ! "$value" =~ [[:space:]] ]] || { printf 'Upstream build paths/prefixes cannot contain whitespace.\n' >&2; exit 2; }
done
for tool in git python3 make cc openssl dtc fdtget "${CROSS_COMPILE}gcc" "${ARM32_CROSS_COMPILE}gcc"; do
    command -v "$tool" >/dev/null || { printf 'Missing build dependency: %s\n' "$tool" >&2; exit 1; }
done

# Source preparation/patching belongs to prepare.py, not this build wrapper.
SOURCE_DATE_EPOCH="$(python3 - "$kit_root" "$source_dir" "$output_dir" <<'PY'
import json
import pathlib
import re
import subprocess
import sys

kit, source, output = map(pathlib.Path, sys.argv[1:])
lock = json.loads((kit / 'sources.lock.json').read_text())
def require(ok, message):
    if not ok:
        sys.exit(message)
def git(*args):
    return subprocess.check_output(['git', '-C', str(source), *args], text=True).strip()
require(lock['uboot']['commit'] == '339ff442536a1c215d73df457e92157fe33594e1', 'Unexpected U-Boot lock revision.')
require(lock['uboot']['url'].removesuffix('.git') == 'https://github.com/pbs05/uboot-an758x', 'Unexpected U-Boot source URL.')
require(type(lock['source_date_epoch']) is int and lock['source_date_epoch'] >= 0, 'Invalid source_date_epoch.')
dep = lock['downloads']['mbedtls']
require(dep['version'] == '3.4.1' and dep['url'].startswith('https://') and re.fullmatch(r'[0-9a-f]{64}', dep['sha256']), 'Invalid Mbed TLS 3.4.1 lock.')
require(pathlib.Path(git('rev-parse', '--show-toplevel')).resolve() == source, 'SOURCE_DIR must be the source repository root.')
require(git('rev-parse', 'HEAD') == lock['uboot']['commit'], 'Source HEAD differs from sources.lock.json.')
require(source != kit and source not in kit.parents, 'Source cannot contain the kit.')
for protected in ('_ref', 'scripts', 'patches', 'configs', '.github'):
    path = kit / protected
    require(source != path and path not in source.parents, 'Refusing protected source directory.')
    require(output != path and path not in output.parents and output not in path.parents, 'Refusing protected output directory.')
require(output != source and source not in output.parents and output not in source.parents, 'Output and source trees must be separate.')
require(output != kit and output not in kit.parents and kit / '_work' not in output.parents, 'Output must not overwrite the kit or scratch trees.')
require(not output.exists() or (output.is_dir() and not any(output.iterdir())), 'OUTPUT_DIR must be absent or empty; existing files are never removed.')
subprocess.run(['git', '-C', str(source), 'apply', '--reverse', '--check', str(kit / 'patches/uboot/0001-hg5582a.patch')], check=True)
print(lock['source_date_epoch'])
PY
)"
export SOURCE_DATE_EPOCH
mkdir -p "$source_dir/build"
# Unique scratch paths avoid stale artifacts and never reuse upstream output.
BUILD_ROOT="$(mktemp -d "$source_dir/build/hg5582a.XXXXXX")"
export BUILD_ROOT
export OUTPUT_ROOT="$BUILD_ROOT/upstream-output"
MBEDTLS_DIR="$(python3 - "$kit_root" "$BUILD_ROOT" <<'PY'
import hashlib
import json
import pathlib
import shutil
import sys
import tarfile
import urllib.request

kit, build = map(pathlib.Path, sys.argv[1:])
dep = json.loads((kit / 'sources.lock.json').read_text())['downloads']['mbedtls']
downloads = build / 'downloads'
downloads.mkdir()
archive = downloads / 'mbedtls-3.4.1.tar.gz'
with urllib.request.urlopen(dep['url'], timeout=120) as response, archive.open('wb') as out:
    shutil.copyfileobj(response, out)
if hashlib.sha256(archive.read_bytes()).hexdigest() != dep['sha256']:
    sys.exit('Mbed TLS download SHA256 mismatch.')
# Do not trust archive paths or extract links/devices outside this workspace.
destination = build / 'deps'
destination.mkdir()
with tarfile.open(archive, 'r:gz') as tar:
    members = tar.getmembers()
    for member in members:
        parts = pathlib.PurePosixPath(member.name)
        if parts.is_absolute() or '..' in parts.parts or not parts.parts or parts.parts[0] != 'mbedtls-3.4.1' or not (member.isdir() or member.isfile()):
            sys.exit('Unsafe or unexpected Mbed TLS archive member: ' + member.name)
    for member in members:
        target = destination / member.name
        if member.isdir():
            target.mkdir(parents=True, exist_ok=True)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            with tar.extractfile(member) as src, target.open('wb') as out:
                shutil.copyfileobj(src, out)
mbedtls = destination / 'mbedtls-3.4.1'
if not (mbedtls / 'include/mbedtls/version.h').is_file() or not (mbedtls / 'library').is_dir():
    sys.exit('Mbed TLS source layout is incomplete.')
print(mbedtls)
PY
)"
export MBEDTLS_DIR
bash "$source_dir/scripts/build-an758x.sh" hg5582a

# Validate everything in scratch BEFORE creating any deliverable files.
python3 - "$kit_root" "$source_dir" "$BUILD_ROOT" "$output_dir" <<'PY'
import hashlib
import json
import lzma
import os
import pathlib
import re
import shutil
import struct
import subprocess
import sys

kit, source, build, output = map(pathlib.Path, sys.argv[1:])
prefix = 'an7581-fiberhome-hg5582a'
artifacts = build / 'upstream-output/hg5582a'
ubuild = build / 'hg5582a/u-boot'
tfa = build / 'hg5582a/tf-a'
lock_path = kit / 'sources.lock.json'
patch_path = kit / 'patches/uboot/0001-hg5582a.patch'
lock = json.loads(lock_path.read_text())
def require(ok, message):
    if not ok:
        sys.exit('Validation failed: ' + message)
def digest(data):
    return hashlib.sha256(data).hexdigest()
def run(*args):
    return subprocess.check_output(list(map(str, args)), text=True).strip()
def git(*args):
    return subprocess.check_output(['git', '-C', str(source), *args])
require(git('rev-parse', 'HEAD').decode().strip() == lock['uboot']['commit'], 'source revision changed')
require(str(lock['source_date_epoch']) == os.environ['SOURCE_DATE_EPOCH'], 'lock epoch changed during build')
subprocess.run(['git', '-C', str(source), 'apply', '--reverse', '--check', str(patch_path)], check=True)

config_path = ubuild / '.config'
config = dict(re.findall(r'^(CONFIG_\w+)=(.*)$', config_path.read_text(), re.M))
expected_config = {
    'CONFIG_DEFAULT_DEVICE_TREE': '"airoha/an7581-fiberhome-hg5582a"',
    'CONFIG_DEFAULT_FDT_FILE': '"airoha/an7581-fiberhome-hg5582a.dtb"',
    'CONFIG_SYS_PROMPT': '"HG5582A> "',
    'CONFIG_ENV_SOURCE_FILE': '"an7581_fiberhome_hg5582a"',
    'CONFIG_TARGET_AN7581': 'y', 'CONFIG_NAND_AIROHA_EN7581': 'y',
    'CONFIG_MTD_RAW_NAND': 'y', 'CONFIG_AIROHA_UBI_ENV': 'y',
    'CONFIG_ENV_IS_IN_UBI': 'y', 'CONFIG_OF_UPSTREAM': 'y',
    'CONFIG_SYS_LOAD_ADDR': '0x90000000', 'CONFIG_TEXT_BASE': '0x81e00000',
    'CONFIG_MTDIDS_DEFAULT': '"nand0=nand0"',
    'CONFIG_MTDPARTS_DEFAULT': '"mtdparts=nand0:128k(bl2),-(ubi)"',
}
for key, value in expected_config.items():
    require(config.get(key) == value, 'compiled config ' + key)
uboot = (artifacts / 'u-boot.bin').read_bytes()
dtb = artifacts / 'u-boot.dtb'
require(uboot == (ubuild / 'u-boot.bin').read_bytes(), 'U-Boot output/build mismatch')
require(dtb.read_bytes() == (ubuild / 'u-boot.dtb').read_bytes(), 'DTB output/build mismatch')
model = run('fdtget', '-t', 's', dtb, '/', 'model')
compatible = run('fdtget', '-t', 's', dtb, '/', 'compatible').split()
require(model == 'FiberHome HG5582A', 'DTB model')
require(compatible == ['fiberhome,hg5582a', 'fiberhome,hg5382a', 'airoha,an7581', 'airoha,en7581'], 'DTB compatible/fallback list')
require(b'HG5582A> \0' in uboot and b'HG5382A> \0' not in uboot, 'compiled native prompt')
env = dict(re.findall(r'^(\w+)=(.*)$', (ubuild / 'include/generated/env.in').read_text(), re.M))
expected_env = {
    'loadaddr': '0x90000000', 'bootmenu_title': 'U-Boot HG5582A',
    'bootfile': 'ponwrt-airoha-an7581-fiberhome_hg5582a-initramfs-recovery.itb',
    'bootfile_upg': 'ponwrt-airoha-an7581-fiberhome_hg5582a-squashfs-sysupgrade.itb',
    'bootfile_bl2': prefix + '-preloader.bin',
    'bootfile_fip': prefix + '-bl31-u-boot.fip',
    'bootled_status': 'blue:power', 'mtdids': 'nand0=nand0',
    'mtdparts': 'mtdparts=nand0:128k(bl2),-(ubi)',
}
for key, value in expected_env.items():
    require(env.get(key) == value, 'generated environment ' + key)
    require((key + '=' + value + '\0').encode() in uboot, 'compiled environment ' + key)

key_source = 'path' if os.environ.get('AIROHA_SIGN_KEY_PATH') else ('environment' if os.environ.get('AIROHA_SIGN_KEY') else None)
signed = key_source is not None
# Raw UUID bytes follow pinned TF-A include/tools_share/firmware_image_package.h.
uuids = {
    'tb-fw': '5ff9ec0b4d223e4da544c39d81c73f0a',
    'tb-fw-cert': 'd6e269ea5d63e4118d8c9fbabe9956a5',
    'soc-fw': '47d4086d4cfe98469b952950cbbd5a00',
    'nt-fw': 'd6d0eea7fcead54b97829934f234b6e4',
    'trusted-key-cert': '827ee890f860e411a1b4777a21b4f94c',
    'soc-fw-key-cert': '8ab8beccf960e4119ad0eb4822d8dcf8',
    'soc-fw-cert': 'e2b20c205e63e4119ce8abccf92bb666',
    'nt-fw-key-cert': '8ad5832afb60e4118aafdf30bbc49859',
    'nt-fw-cert': '8ec4c1f35d63e411a7a987ee40b23fa7',
}
by_uuid = {bytes.fromhex(value): name for name, value in uuids.items()}
validation = build / 'validation'
validation.mkdir()
def check_fip(path, window, expected):
    data = path.read_bytes()
    require(16 + 40 <= len(data) <= window, path.name + ' window size')
    magic, serial, flags = struct.unpack_from('<IIQ', data)
    require(magic == 0xaa640001 and serial != 0 and flags == 0, path.name + ' header')
    cursor, entries, ranges = 16, {}, []
    while True:
        require(cursor + 40 <= len(data), 'truncated FIP table')
        uuid, offset, size, entry_flags = struct.unpack_from('<16sQQQ', data, cursor)
        cursor += 40
        if uuid == bytes(16):
            require(size == 0 and entry_flags == 0 and offset == len(data), 'FIP terminator')
            break
        name = by_uuid.get(uuid)
        require(name in expected and name not in entries, 'unexpected/duplicate FIP component')
        require(size > 0 and offset % 1024 == 0 and offset + size <= len(data) and entry_flags == 0, 'FIP component bounds/alignment')
        entries[name] = {'offset': offset, 'size': size, 'sha256': digest(data[offset:offset + size])}
        ranges.append((offset, offset + size))
    require(set(entries) == expected, 'missing FIP components')
    last = cursor
    for start, end in sorted(ranges):
        require(start >= last, 'FIP table/payload overlap')
        last = end
    for name, entry in entries.items():
        if name.endswith('-cert'):
            cert = validation / (path.name + '-' + name + '.der')
            cert.write_bytes(data[entry['offset']:entry['offset'] + entry['size']])
            subprocess.run(['openssl', 'x509', '-inform', 'DER', '-in', str(cert), '-noout'], check=True)
    info = run(tfa / 'tools/fiptool/fiptool', 'info', path)
    return data, entries, {'size': len(data), 'window_limit': window, 'components': entries, 'fiptool_info': info}

stage2_path = artifacts / (prefix + '-bl31-u-boot.fip')
expected_stage2 = {'soc-fw', 'nt-fw'}
if signed:
    expected_stage2 |= {'trusted-key-cert', 'soc-fw-key-cert', 'soc-fw-cert', 'nt-fw-key-cert', 'nt-fw-cert'}
# Conservative native windows include certificate and alignment overhead.
stage2, entries, stage2_meta = check_fip(stage2_path, 0x7f800, expected_stage2)
preloader_path = artifacts / (prefix + '-preloader.bin')
preloader, pre_entries, pre_meta = check_fip(preloader_path, 0x1f800, {'tb-fw', 'tb-fw-cert'} if signed else {'tb-fw'})
entry = pre_entries['tb-fw']
require(preloader[entry['offset']:entry['offset'] + entry['size']] == (artifacts / 'bl2.bin').read_bytes(), 'scratch preloader payload mismatch')
for name, compressed_name, raw_limit in [('soc-fw', 'bl31.lzma', 0x32000), ('nt-fw', 'u-boot.lzma', 0x100000)]:
    entry = entries[name]
    payload = stage2[entry['offset']:entry['offset'] + entry['size']]
    require(payload == (artifacts / compressed_name).read_bytes(), 'FIP payload mismatch: ' + name)
    require(13 <= len(payload) <= 0x58000, 'compressed BL2 buffer window: ' + name)
    raw_size = int.from_bytes(payload[5:13], 'little')
    require(0 < raw_size <= raw_limit, 'LZMA declared output window: ' + name)
    decoder = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE, memlimit=64 * 1024 * 1024)
    raw = decoder.decompress(payload, max_length=raw_limit + 1)
    require(decoder.eof and not decoder.unused_data and len(raw) == raw_size, 'LZMA output/stream: ' + name)
    if name == 'nt-fw':
        require(raw == uboot, 'FIP BL33 does not match delivered U-Boot')
    entry.update({'uncompressed_size': len(raw), 'uncompressed_window_limit': raw_limit, 'uncompressed_sha256': digest(raw)})

board_files = [
    'configs/an7581_fiberhome_hg5582a_defconfig',
    'dts/upstream/src/arm64/airoha/an7581-fiberhome-hg5582a.dts',
    'arch/arm/dts/an7581-fiberhome-hg5582a-u-boot.dtsi',
    'board/airoha/an7581/an7581_fiberhome_hg5582a.env',
    'scripts/build-an758x.sh',
]
metadata = {
    'board': 'FiberHome HG5582A', 'artifact_state': 'candidate_not_for_deployment',
    'source': lock['uboot'], 'source_date_epoch': int(os.environ['SOURCE_DATE_EPOCH']),
    'sources_lock_sha256': digest(lock_path.read_bytes()),
    'board_patch_sha256': digest(patch_path.read_bytes()),
    'build_wrapper_sha256': digest((kit / 'scripts/build-uboot.sh').read_bytes()),
    'source_tracked_diff_sha256': digest(git('diff', 'HEAD', '--binary', '--no-ext-diff')),
    'board_sources_sha256': {name: digest((source / name).read_bytes()) for name in board_files},
    'mbedtls': lock['downloads']['mbedtls'],
    'toolchains': {name: run(os.environ[name] + 'gcc', '--version').splitlines()[0] for name in ('CROSS_COMPILE', 'ARM32_CROSS_COMPILE')},
    'build_jobs': int(os.environ['BUILD_JOBS']),
    'device_tree': {'model': model, 'compatible': compatible},
    'validated_config': expected_config, 'validated_environment': expected_env,
    'signing': {
        'state': 'signed_candidate' if signed else 'unsigned_candidate',
        'key_source': key_source, 'certificate_structure_checked': signed,
        'cryptographic_signature_verified': False, 'current_bl2_acceptance': 'unverified',
        'note': 'Upstream signing only. No assertion that the device BL2 trusts this candidate.' if signed else 'No signing key supplied; unsigned stage-two candidate. Device BL2 acceptance is not asserted.',
    },
    'stage_two_fip': stage2_meta,
    'scratch_preloader': {'size': pre_meta['size'], 'window_limit': pre_meta['window_limit'], 'delivered': False},
    'excluded': ['BL2', 'preloader', 'firstblock'],
}
# An allowlist, not an upstream directory copy: no stage-one images can escape.
deliverables = {
    prefix + '-bl31-u-boot.fip': stage2_path,
    prefix + '-u-boot.bin': artifacts / 'u-boot.bin',
    prefix + '-u-boot.dtb': dtb,
    prefix + '-u-boot.config': config_path,
}
require(not output.exists() or (output.is_dir() and not any(output.iterdir())), 'output no longer empty')
output.mkdir(parents=True, exist_ok=True)
metadata['artifacts'] = {name: {'size': path.stat().st_size, 'sha256': digest(path.read_bytes())} for name, path in deliverables.items()}
for name, path in deliverables.items():
    shutil.copyfile(path, output / name)
(output / 'build-metadata.json').write_text(json.dumps(metadata, indent=2, sort_keys=True) + '\n')
files = sorted([*deliverables, 'build-metadata.json'])
(output / 'SHA256SUMS').write_text(''.join(digest((output / name).read_bytes()) + '  ' + name + '\n' for name in files))
print('Validated HG5582A stage-two candidates: ' + str(output))
print('Signing state: ' + metadata['signing']['state'] + '; current BL2 acceptance unverified.')
PY
