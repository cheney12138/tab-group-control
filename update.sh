#!/usr/bin/env bash
set -eEuo pipefail

# Tab Group Search 原地更新脚本 (macOS / Linux)
# 保持扩展目录路径与 inode 不变，从而保留 Chrome 扩展 ID 与本地配置。

REPO="cheney12138/tab-group-control"
BRANCH="main"
REMOTE_MANIFEST_URL="https://raw.githubusercontent.com/${REPO}/${BRANCH}/manifest.json"
REMOTE_COMMIT_API="https://api.github.com/repos/${REPO}/commits/${BRANCH}"
ARCHIVE_TAR_URL="https://github.com/${REPO}/archive/refs/heads/${BRANCH}.tar.gz"
ARCHIVE_ZIP_URL="https://github.com/${REPO}/archive/refs/heads/${BRANCH}.zip"

LAUNCHD_LABEL="com.cheney12138.tab-group-search.updater"
HOST_NAME="com.cheney12138.tab_group_search.updater"
HOST_MANIFEST_FILE="${HOST_NAME}.json"
PLIST_PATH="${HOME}/Library/LaunchAgents/${LAUNCHD_LABEL}.plist"
CRON_MARKER="# tab-group-search-auto-update"
SHA_FILE=".tgs-update-sha"
ENV_FILE=".tgs-updater-env"
CLEANUP_TMP_DIR=""
JSON_EMITTED=0
LAST_ERR_LINE=""
LAST_ERR_CMD=""

cleanup_tmp() {
  if [[ -n "${CLEANUP_TMP_DIR:-}" && -d "$CLEANUP_TMP_DIR" ]]; then
    rm -rf "$CLEANUP_TMP_DIR"
  fi
}

on_err() {
  LAST_ERR_LINE="${1:-}"
  LAST_ERR_CMD="${2:-}"
}

on_exit() {
  local rc=$?
  cleanup_tmp
  if [[ "$rc" -ne 0 && "${JSON_MODE:-0}" -eq 1 && "${JSON_EMITTED:-0}" -eq 0 ]]; then
    local msg="命令执行失败 (退出码 ${rc})"
    if [[ -n "${LAST_ERR_LINE:-}" ]]; then
      msg="命令执行失败 (第 ${LAST_ERR_LINE} 行，退出码 ${rc}${LAST_ERR_CMD:+: ${LAST_ERR_CMD}})"
    fi
    printf '{"ok":false,"error":"%s"}\n' "$(json_escape "$msg")"
  fi
}

trap 'on_err "$LINENO" "$BASH_COMMAND"' ERR
trap on_exit EXIT

ACTION="update"
FORCE=0
QUIET=0
JSON_MODE=0
SUPPRESS_JSON_OUTPUT=0
EXT_ID_ARG=""
DETECTED_EXT_ID=""
TARGET_DIR_ARG=""
OS_NAME="$(uname -s)"
if [[ "$OS_NAME" == "Darwin" ]]; then
  LOG_FILE="${HOME}/Library/Logs/tgs-updater.log"
else
  LOG_FILE="${XDG_STATE_HOME:-${HOME}/.local/state}/tgs-updater/updater.log"
fi

SCRIPT_PATH="${BASH_SOURCE[0]:-}"
SCRIPT_ON_DISK=0
if [[ -n "$SCRIPT_PATH" && -f "$SCRIPT_PATH" ]]; then
  SCRIPT_ON_DISK=1
  DEFAULT_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)"
else
  DEFAULT_DIR="$(pwd)"
fi

json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\r'/\\r}"
  s="${s//$'\t'/\\t}"
  printf '%s' "$s"
}

emit_json() {
  if [[ "$SUPPRESS_JSON_OUTPUT" -eq 0 ]]; then
    printf '%s\n' "$1"
    JSON_EMITTED=1
  fi
}

log() {
  if [[ "$QUIET" -eq 0 && "$JSON_MODE" -eq 0 ]]; then
    printf '%s\n' "$*"
  fi
}

warn() {
  if [[ "$JSON_MODE" -eq 0 ]]; then
    printf '⚠️  %s\n' "$*" >&2
  fi
}

die() {
  local msg="$1"
  if [[ "$JSON_MODE" -eq 1 ]]; then
    printf '{"ok":false,"error":"%s"}\n' "$(json_escape "$msg")"
    JSON_EMITTED=1
  else
    printf '❌ %s\n' "$msg" >&2
  fi
  exit 1
}

show_help() {
  cat <<'EOF'
Tab Group Search 原地更新脚本 (macOS / Linux)

用法:
  ./update.sh [选项] [目标扩展目录]

选项:
  --id <EXT_ID>       指定 Chrome 扩展 ID（支持 --id=<EXT_ID>）
  --install-bridge    安装或更新 Chrome Native Messaging 本地更新桥
  --uninstall-bridge  卸载 Chrome Native Messaging 本地更新桥与 .tgs-updater-env
  --json              输出单行 JSON（适用于 update / check / status / auto / unauto）
  --check             仅检查本地与远端版本 / SHA，不改动任何文件
  --force             忽略版本与 SHA 一致检查，强制拉取并覆盖
  --quiet             静默模式（无更新时静默退出 0，仅在有更新或出错时输出）
  --auto              注册本机定时自动更新任务（每 6 小时静默检查并原地更新）
  --unauto            卸载本机定时自动更新任务
  --status            查看当前本地版本、commit SHA、自动更新与本地桥状态
  -h, --help          显示此帮助信息

参数:
  [目标扩展目录]      可选；未传入时若在扩展目录内运行则使用脚本所在目录，
                      否则自动扫描本机 Chromium 系浏览器配置定位扩展目录。

示例:
  ./update.sh
  ./update.sh --check
  ./update.sh --status
  ./update.sh --install-bridge
  ./update.sh --install-bridge --id abcdefghijklmnopabcdefghijklmnop
  ./update.sh ~/Downloads/tab-group-search
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)
      show_help
      exit 0
      ;;
    --id)
      [[ $# -ge 2 && -n "$2" ]] || die "选项 --id 需要提供扩展 ID"
      EXT_ID_ARG="$2"
      shift 2
      ;;
    --id=*)
      EXT_ID_ARG="${1#--id=}"
      [[ -n "$EXT_ID_ARG" ]] || die "选项 --id 需要提供扩展 ID"
      shift
      ;;
    --install-bridge)
      ACTION="install-bridge"
      shift
      ;;
    --uninstall-bridge)
      ACTION="uninstall-bridge"
      shift
      ;;
    --json)
      JSON_MODE=1
      shift
      ;;
    --check)
      ACTION="check"
      shift
      ;;
    --force)
      FORCE=1
      shift
      ;;
    --quiet)
      QUIET=1
      shift
      ;;
    --auto)
      ACTION="auto"
      shift
      ;;
    --unauto)
      ACTION="unauto"
      shift
      ;;
    --status)
      ACTION="status"
      shift
      ;;
    --)
      shift
      if [[ $# -gt 0 ]]; then
        if [[ -n "$TARGET_DIR_ARG" ]]; then
          die "只能指定一个目标目录: $1"
        fi
        TARGET_DIR_ARG="$1"
        shift
      fi
      ;;
    -*)
      die "未知选项: $1（使用 --help 查看用法）"
      ;;
    *)
      if [[ -n "$TARGET_DIR_ARG" ]]; then
        die "多余的位置参数: $1（使用 --help 查看用法）"
      fi
      TARGET_DIR_ARG="$1"
      shift
      ;;
  esac
done

# 运行时选择（避免 macOS 无 Xcode CLT 时触发 /usr/bin/python3 弹窗）
RUNTIME_KIND=""
RUNTIME_BIN=""

_select_python3() {
  local cand
  for cand in "/opt/homebrew/bin/python3" "/usr/local/bin/python3" "$(command -v python3 2>/dev/null || true)"; do
    [[ -n "$cand" && -x "$cand" ]] || continue
    if [[ "$OS_NAME" == "Darwin" && "$cand" == "/usr/bin/python3" ]]; then
      xcode-select -p >/dev/null 2>&1 || continue
    fi
    RUNTIME_KIND="python3"
    RUNTIME_BIN="$cand"
    return 0
  done
  return 1
}

_select_node() {
  local cand
  for cand in "/opt/homebrew/bin/node" "/usr/local/bin/node" "$(command -v node 2>/dev/null || true)"; do
    [[ -n "$cand" && -x "$cand" ]] || continue
    RUNTIME_KIND="node"
    RUNTIME_BIN="$cand"
    return 0
  done
  return 1
}

_select_perl() {
  local cand
  for cand in "/usr/bin/perl" "$(command -v perl 2>/dev/null || true)"; do
    [[ -n "$cand" && -x "$cand" ]] || continue
    if "$cand" -MJSON::PP -e '1' >/dev/null 2>&1; then
      RUNTIME_KIND="perl"
      RUNTIME_BIN="$cand"
      return 0
    fi
  done
  return 1
}

select_runtime() {
  if [[ -n "$RUNTIME_KIND" ]]; then
    return 0
  fi
  if [[ -n "${TGS_RUNTIME:-}" ]]; then
    case "$TGS_RUNTIME" in
      python3) _select_python3 ;;
      node) _select_node ;;
      perl) _select_perl ;;
      *) return 1 ;;
    esac
    return $?
  fi

  _select_python3 || _select_node || _select_perl
}

get_browser_data_dirs() {
  if [[ -n "${TGS_BROWSER_DATA_DIRS:-}" ]]; then
    local IFS=':'
    local dir
    for dir in $TGS_BROWSER_DATA_DIRS; do
      [[ -n "$dir" ]] && printf '%s\n' "$dir"
    done
    return 0
  fi

  if [[ "$OS_NAME" == "Darwin" ]]; then
    printf '%s\n' \
      "${HOME}/Library/Application Support/Google/Chrome" \
      "${HOME}/Library/Application Support/Google/Chrome Canary" \
      "${HOME}/Library/Application Support/Google/Chrome Beta" \
      "${HOME}/Library/Application Support/Google/Chrome Dev" \
      "${HOME}/Library/Application Support/Microsoft Edge" \
      "${HOME}/Library/Application Support/Arc/User Data" \
      "${HOME}/Library/Application Support/BraveSoftware/Brave-Browser" \
      "${HOME}/Library/Application Support/Chromium" \
      "${HOME}/Library/Application Support/Vivaldi" \
      "${HOME}/Library/Application Support/Dia/User Data" \
      "${HOME}/Library/Application Support/Google/Chrome for Testing"
  elif [[ "$OS_NAME" == "Linux" ]]; then
    printf '%s\n' \
      "${HOME}/.config/google-chrome" \
      "${HOME}/.config/google-chrome-beta" \
      "${HOME}/.config/google-chrome-unstable" \
      "${HOME}/.config/chromium" \
      "${HOME}/.config/microsoft-edge" \
      "${HOME}/.config/BraveSoftware/Brave-Browser" \
      "${HOME}/.config/vivaldi"
  fi
}

get_native_host_dirs() {
  if [[ -n "${TGS_NATIVE_HOST_DIRS:-}" ]]; then
    local IFS=':'
    local dir
    for dir in $TGS_NATIVE_HOST_DIRS; do
      [[ -n "$dir" ]] && printf '%s\n' "$dir"
    done
    return 0
  fi

  local chrome_default=""
  if [[ "$OS_NAME" == "Darwin" ]]; then
    chrome_default="${HOME}/Library/Application Support/Google/Chrome"
  elif [[ "$OS_NAME" == "Linux" ]]; then
    chrome_default="${HOME}/.config/google-chrome"
  fi

  local root seen_chrome=0
  while IFS= read -r root; do
    [[ -n "$root" ]] || continue
    if [[ "$root" == "$chrome_default" ]]; then
      seen_chrome=1
      printf '%s\n' "${root}/NativeMessagingHosts"
    elif [[ -d "$root" ]]; then
      printf '%s\n' "${root}/NativeMessagingHosts"
    fi
  done < <(get_browser_data_dirs)

  if [[ -n "$chrome_default" && "$seen_chrome" -eq 0 ]]; then
    printf '%s\n' "${chrome_default}/NativeMessagingHosts"
  fi
}

run_helper_script() {
  local mode="$1"
  local arg1="${2:-}"
  local arg2="${3:-}"
  select_runtime || die "未找到可用运行时（python3 / node / perl），无法解析 JSON 或扫描浏览器配置"

  local roots
  roots="$(get_browser_data_dirs)"

  case "$RUNTIME_KIND" in
    python3)
      TGS_HELPER_ROOTS="$roots" "$RUNTIME_BIN" - "$mode" "$arg1" "$arg2" <<'PYEOF'
import hashlib
import json
import os
import re
import sys

mode = sys.argv[1]
arg1 = sys.argv[2] if len(sys.argv) > 2 else ""
arg2 = sys.argv[3] if len(sys.argv) > 3 else ""
roots = [r for r in os.environ.get("TGS_HELPER_ROOTS", "").splitlines() if r.strip()]


def iter_pref_files():
    for root in roots:
        if not os.path.isdir(root):
            continue
        profile_dirs = [root]
        try:
            for name in sorted(os.listdir(root)):
                p = os.path.join(root, name)
                if os.path.isdir(p):
                    profile_dirs.append(p)
        except OSError:
            pass
        for pdir in profile_dirs:
            for fname in ("Secure Preferences", "Preferences"):
                fpath = os.path.join(pdir, fname)
                if os.path.isfile(fpath):
                    yield fpath


def load_json_safe(fpath):
    try:
        with open(fpath, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def scan_extensions(filter_id=""):
    filter_id_l = filter_id.lower()
    seen = {}
    order = []
    for fpath in iter_pref_files():
        data = load_json_safe(fpath)
        if not isinstance(data, dict):
            continue
        exts = data.get("extensions")
        if not isinstance(exts, dict):
            continue
        settings = exts.get("settings")
        if not isinstance(settings, dict):
            continue
        for ext_id, entry in settings.items():
            if not isinstance(entry, dict):
                continue
            ext_path = entry.get("path")
            if not isinstance(ext_path, str) or not ext_path:
                continue
            manifest_file = os.path.join(ext_path, "manifest.json")
            if not os.path.isdir(ext_path) or not os.path.isfile(manifest_file):
                continue
            real_p = os.path.realpath(ext_path)
            if filter_id_l:
                if ext_id.lower() != filter_id_l:
                    continue
            else:
                entry_name = ""
                m = entry.get("manifest")
                if isinstance(m, dict) and isinstance(m.get("name"), str):
                    entry_name = m["name"]
                disk_name = ""
                if entry_name != "Tab Group Search":
                    dm = load_json_safe(manifest_file)
                    if isinstance(dm, dict) and isinstance(dm.get("name"), str):
                        disk_name = dm["name"]
                if entry_name != "Tab Group Search" and disk_name != "Tab Group Search":
                    continue
            if real_p not in seen:
                seen[real_p] = ext_id
                order.append(real_p)
    return [(seen[rp], rp) for rp in order]


if mode == "find":
    for ext_id, rp in scan_extensions(arg1):
        print(f"{ext_id}\t{rp}")
elif mode == "reverse_lookup":
    target_real = os.path.realpath(arg1)
    for fpath in iter_pref_files():
        data = load_json_safe(fpath)
        if not isinstance(data, dict):
            continue
        settings = (data.get("extensions") or {}).get("settings")
        if not isinstance(settings, dict):
            continue
        for ext_id, entry in settings.items():
            if not isinstance(entry, dict):
                continue
            ext_path = entry.get("path")
            if isinstance(ext_path, str) and ext_path and os.path.isdir(ext_path):
                if os.path.realpath(ext_path) == target_real:
                    print(ext_id)
                    sys.exit(0)
elif mode == "compute_id":
    real_p = os.path.realpath(arg1)
    digest = hashlib.sha256(real_p.encode("utf-8")).hexdigest()[:32]
    print("".join(chr(ord("a") + int(ch, 16)) for ch in digest))
elif mode == "realpath":
    print(os.path.realpath(arg1))
elif mode == "write_host_manifest":
    manifest_out = arg1
    ext_id = arg2
    host_sh = os.environ["TGS_HOST_SH_PATH"]
    origin = f"chrome-extension://{ext_id}/"
    origins = []
    if os.path.isfile(manifest_out):
        existing = load_json_safe(manifest_out)
        if isinstance(existing, dict) and isinstance(existing.get("allowed_origins"), list):
            for item in existing["allowed_origins"]:
                if isinstance(item, str) and re.match(r"^chrome-extension://[^/]+/$", item):
                    if item not in origins:
                        origins.append(item)
    if origin not in origins:
        origins.append(origin)
    doc = {
        "name": "com.cheney12138.tab_group_search.updater",
        "description": "Tab Group Search local in-place updater bridge",
        "path": host_sh,
        "type": "stdio",
        "allowed_origins": origins,
    }
    try:
        os.makedirs(os.path.dirname(manifest_out), exist_ok=True)
        with open(manifest_out, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False, indent=2)
            f.write("\n")
    except OSError as exc:
        sys.stderr.write(f"写入失败 ({manifest_out}): {exc}\n")
        sys.exit(2)
PYEOF
      ;;

    node)
      TGS_HELPER_ROOTS="$roots" "$RUNTIME_BIN" - "$mode" "$arg1" "$arg2" <<'JSEOF'
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const mode = process.argv[2];
const arg1 = process.argv[3] || "";
const arg2 = process.argv[4] || "";
const roots = (process.env.TGS_HELPER_ROOTS || "").split(/\r?\n/).filter((r) => r.trim());

function iterPrefFiles() {
  const files = [];
  for (const root of roots) {
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) continue;
    const profileDirs = [root];
    try {
      for (const name of fs.readdirSync(root).sort()) {
        const p = path.join(root, name);
        try {
          if (fs.statSync(p).isDirectory()) profileDirs.push(p);
        } catch (_) {}
      }
    } catch (_) {}
    for (const pdir of profileDirs) {
      for (const fname of ["Secure Preferences", "Preferences"]) {
        const fpath = path.join(pdir, fname);
        try {
          if (fs.statSync(fpath).isFile()) files.push(fpath);
        } catch (_) {}
      }
    }
  }
  return files;
}

function loadJsonSafe(fpath) {
  try {
    return JSON.parse(fs.readFileSync(fpath, "utf8"));
  } catch (_) {
    return null;
  }
}

function scanExtensions(filterId) {
  const filterL = (filterId || "").toLowerCase();
  const seen = new Map();
  for (const fpath of iterPrefFiles()) {
    const data = loadJsonSafe(fpath);
    const settings = data && data.extensions && data.extensions.settings;
    if (!settings || typeof settings !== "object") continue;
    for (const [extId, entry] of Object.entries(settings)) {
      if (!entry || typeof entry !== "object") continue;
      const extPath = entry.path;
      if (typeof extPath !== "string" || !extPath) continue;
      const manifestFile = path.join(extPath, "manifest.json");
      try {
        if (!fs.statSync(extPath).isDirectory() || !fs.statSync(manifestFile).isFile()) continue;
      } catch (_) {
        continue;
      }
      const realP = fs.realpathSync(extPath);
      if (filterL) {
        if (extId.toLowerCase() !== filterL) continue;
      } else {
        const entryName = entry.manifest && typeof entry.manifest.name === "string" ? entry.manifest.name : "";
        let diskName = "";
        if (entryName !== "Tab Group Search") {
          const dm = loadJsonSafe(manifestFile);
          if (dm && typeof dm.name === "string") diskName = dm.name;
        }
        if (entryName !== "Tab Group Search" && diskName !== "Tab Group Search") continue;
      }
      if (!seen.has(realP)) seen.set(realP, extId);
    }
  }
  return Array.from(seen.entries());
}

if (mode === "find") {
  for (const [rp, extId] of scanExtensions(arg1)) {
    process.stdout.write(`${extId}\t${rp}\n`);
  }
} else if (mode === "reverse_lookup") {
  const targetReal = fs.realpathSync(arg1);
  for (const fpath of iterPrefFiles()) {
    const data = loadJsonSafe(fpath);
    const settings = data && data.extensions && data.extensions.settings;
    if (!settings || typeof settings !== "object") continue;
    for (const [extId, entry] of Object.entries(settings)) {
      if (!entry || typeof entry !== "object") continue;
      if (typeof entry.path === "string" && entry.path) {
        try {
          if (fs.statSync(entry.path).isDirectory() && fs.realpathSync(entry.path) === targetReal) {
            process.stdout.write(`${extId}\n`);
            process.exit(0);
          }
        } catch (_) {}
      }
    }
  }
} else if (mode === "compute_id") {
  const realP = fs.realpathSync(arg1);
  const hex = crypto.createHash("sha256").update(realP, "utf8").digest("hex").slice(0, 32);
  const out = hex.replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
  process.stdout.write(`${out}\n`);
} else if (mode === "realpath") {
  process.stdout.write(`${fs.realpathSync(arg1)}\n`);
} else if (mode === "write_host_manifest") {
  const manifestOut = arg1;
  const extId = arg2;
  const hostSh = process.env.TGS_HOST_SH_PATH;
  const origin = `chrome-extension://${extId}/`;
  const origins = [];
  if (fs.existsSync(manifestOut)) {
    const existing = loadJsonSafe(manifestOut);
    if (existing && Array.isArray(existing.allowed_origins)) {
      for (const item of existing.allowed_origins) {
        if (typeof item === "string" && /^chrome-extension:\/\/[^/]+\/$/.test(item)) {
          if (!origins.includes(item)) origins.push(item);
        }
      }
    }
  }
  if (!origins.includes(origin)) origins.push(origin);
  const doc = {
    name: "com.cheney12138.tab_group_search.updater",
    description: "Tab Group Search local in-place updater bridge",
    path: hostSh,
    type: "stdio",
    allowed_origins: origins,
  };
  try {
    fs.mkdirSync(path.dirname(manifestOut), { recursive: true });
    fs.writeFileSync(manifestOut, JSON.stringify(doc, null, 2) + "\n", "utf8");
  } catch (err) {
    process.stderr.write(`写入失败 (${manifestOut}): ${err.message}\n`);
    process.exit(2);
  }
}
JSEOF
      ;;

    perl)
      TGS_HELPER_ROOTS="$roots" "$RUNTIME_BIN" - "$mode" "$arg1" "$arg2" <<'PLEOF'
use strict;
use warnings;
use JSON::PP;
use Cwd qw(realpath);
use File::Basename qw(dirname);
use File::Path qw(make_path);
use Digest::SHA qw(sha256_hex);
use Encode qw(encode_utf8);

my $mode = $ARGV[0] // '';
my $arg1 = $ARGV[1] // '';
my $arg2 = $ARGV[2] // '';
my @roots = grep { /\S/ } split(/\r?\n/, $ENV{'TGS_HELPER_ROOTS'} // '');
my $json = JSON::PP->new->utf8(1)->canonical(0);

sub iter_pref_files {
  my @files;
  for my $root (@roots) {
    next unless -d $root;
    my @pdirs = ($root);
    if (opendir(my $dh, $root)) {
      my @entries = sort readdir($dh);
      closedir($dh);
      for my $name (@entries) {
        next if $name eq '.' || $name eq '..';
        my $p = "$root/$name";
        push @pdirs, $p if -d $p;
      }
    }
    for my $pdir (@pdirs) {
      for my $fname ('Secure Preferences', 'Preferences') {
        my $fpath = "$pdir/$fname";
        push @files, $fpath if -f $fpath;
      }
    }
  }
  return @files;
}

sub load_json_safe {
  my ($fpath) = @_;
  open(my $fh, '<:raw', $fpath) or return undef;
  local $/;
  my $raw = <$fh>;
  close($fh);
  return undef unless defined $raw;
  my $obj = eval { $json->decode($raw) };
  return $@ ? undef : $obj;
}

sub scan_extensions {
  my ($filter_id) = @_;
  my $filter_l = lc($filter_id // '');
  my %seen;
  my @order;
  for my $fpath (iter_pref_files()) {
    my $data = load_json_safe($fpath);
    next unless ref($data) eq 'HASH';
    my $exts = $data->{'extensions'};
    next unless ref($exts) eq 'HASH';
    my $settings = $exts->{'settings'};
    next unless ref($settings) eq 'HASH';
    for my $ext_id (keys %$settings) {
      my $entry = $settings->{$ext_id};
      next unless ref($entry) eq 'HASH';
      my $ext_path = $entry->{'path'};
      next unless defined $ext_path && !ref($ext_path) && $ext_path ne '';
      my $manifest_file = "$ext_path/manifest.json";
      next unless -d $ext_path && -f $manifest_file;
      my $real_p = realpath($ext_path);
      next unless defined $real_p;
      if ($filter_l ne '') {
        next unless lc($ext_id) eq $filter_l;
      } else {
        my $entry_name = '';
        if (ref($entry->{'manifest'}) eq 'HASH' && defined $entry->{'manifest'}{'name'}) {
          $entry_name = $entry->{'manifest'}{'name'};
        }
        my $disk_name = '';
        if ($entry_name ne 'Tab Group Search') {
          my $dm = load_json_safe($manifest_file);
          if (ref($dm) eq 'HASH' && defined $dm->{'name'}) {
            $disk_name = $dm->{'name'};
          }
        }
        next unless $entry_name eq 'Tab Group Search' || $disk_name eq 'Tab Group Search';
      }
      if (!exists $seen{$real_p}) {
        $seen{$real_p} = $ext_id;
        push @order, $real_p;
      }
    }
  }
  return map { [$seen{$_}, $_] } @order;
}

if ($mode eq 'find') {
  for my $pair (scan_extensions($arg1)) {
    print "$pair->[0]\t$pair->[1]\n";
  }
} elsif ($mode eq 'reverse_lookup') {
  my $target_real = realpath($arg1);
  if (defined $target_real) {
    for my $fpath (iter_pref_files()) {
      my $data = load_json_safe($fpath);
      next unless ref($data) eq 'HASH';
      my $settings = ($data->{'extensions'} || {})->{'settings'};
      next unless ref($settings) eq 'HASH';
      for my $ext_id (keys %$settings) {
        my $entry = $settings->{$ext_id};
        next unless ref($entry) eq 'HASH';
        my $ext_path = $entry->{'path'};
        next unless defined $ext_path && !ref($ext_path) && -d $ext_path;
        my $rp = realpath($ext_path);
        if (defined $rp && $rp eq $target_real) {
          print "$ext_id\n";
          exit 0;
        }
      }
    }
  }
} elsif ($mode eq 'compute_id') {
  my $real_p = realpath($arg1) // $arg1;
  my $hex = substr(sha256_hex(encode_utf8($real_p)), 0, 32);
  $hex =~ s/([0-9a-f])/chr(97 + hex($1))/ge;
  print "$hex\n";
} elsif ($mode eq 'realpath') {
  my $rp = realpath($arg1) // $arg1;
  print "$rp\n";
} elsif ($mode eq 'write_host_manifest') {
  my $manifest_out = $arg1;
  my $ext_id = $arg2;
  my $host_sh = $ENV{'TGS_HOST_SH_PATH'};
  my $origin = "chrome-extension://$ext_id/";
  my @origins;
  my %seen;
  if (-f $manifest_out) {
    my $existing = load_json_safe($manifest_out);
    if (ref($existing) eq 'HASH' && ref($existing->{'allowed_origins'}) eq 'ARRAY') {
      for my $item (@{$existing->{'allowed_origins'}}) {
        if (defined $item && !ref($item) && $item =~ m{^chrome-extension://[^/]+/$}) {
          if (!$seen{$item}++) {
            push @origins, $item;
          }
        }
      }
    }
  }
  if (!$seen{$origin}++) {
    push @origins, $origin;
  }
  my $doc = {
    name => 'com.cheney12138.tab_group_search.updater',
    description => 'Tab Group Search local in-place updater bridge',
    path => $host_sh,
    type => 'stdio',
    allowed_origins => \@origins,
  };
  eval {
    make_path(dirname($manifest_out));
    my $encoded = JSON::PP->new->utf8(1)->pretty(1)->encode($doc);
    open(my $out, '>:raw', $manifest_out) or die "$!";
    print $out $encoded;
    close($out);
    1;
  } or do {
    warn "写入失败 ($manifest_out): $@\n";
    exit 2;
  };
}
PLEOF
      ;;
  esac
}

resolve_target_dir() {
  local allow_missing="${1:-0}"

  if [[ -n "$TARGET_DIR_ARG" ]]; then
    [[ -d "$TARGET_DIR_ARG" ]] || die "目标目录不存在: $TARGET_DIR_ARG"
    TARGET_DIR="$(cd "$TARGET_DIR_ARG" && pwd)"
    return 0
  fi

  if [[ -z "$EXT_ID_ARG" && "$SCRIPT_ON_DISK" -eq 1 && -f "${DEFAULT_DIR}/manifest.json" ]]; then
    TARGET_DIR="$DEFAULT_DIR"
    return 0
  fi

  local matches=() line eid epath
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    matches+=("$line")
  done < <(run_helper_script "find" "$EXT_ID_ARG")

  if [[ ${#matches[@]} -eq 0 ]]; then
    if [[ "$allow_missing" -eq 1 ]]; then
      TARGET_DIR=""
      return 0
    fi
    if [[ -n "$EXT_ID_ARG" ]]; then
      die "未在本机 Chromium 系浏览器配置中找到扩展 ID '${EXT_ID_ARG}' 对应的已解压目录；请确认已在 chrome://extensions 加载，或手动传入目标扩展目录。"
    else
      die "未在本机 Chromium 系浏览器配置中自动定位到 Tab Group Search 扩展目录；请显式传入 --id <扩展ID> 或目标扩展目录路径。"
    fi
  elif [[ ${#matches[@]} -gt 1 ]]; then
    if [[ "$allow_missing" -eq 1 ]]; then
      TARGET_DIR=""
      return 0
    fi
    local msg="检测到多份 Tab Group Search 安装目录，请通过 --id <扩展ID> 或显式目录路径指定其中一个："
    local item
    for item in "${matches[@]}"; do
      eid="${item%%$'\t'*}"
      epath="${item#*$'\t'}"
      msg="${msg}"$'\n'"  - ${epath} (ID: ${eid})"
    done
    die "$msg"
  fi

  eid="${matches[0]%%$'\t'*}"
  epath="${matches[0]#*$'\t'}"
  TARGET_DIR="$epath"
  DETECTED_EXT_ID="$eid"
}

# 安全加载 .tgs-updater-env（仅允许代理环境变量，且不覆盖当前终端已显式设置的变量）
load_updater_env_if_needed() {
  [[ -n "${TARGET_DIR:-}" ]] || return 0
  local env_file="${TARGET_DIR}/${ENV_FILE}"
  [[ -f "$env_file" ]] || return 0

  local line key val first_ch last_ch
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*$ ]] && continue
    [[ "$line" =~ ^[[:space:]]*# ]] && continue
    [[ "$line" == *"="* ]] || continue

    key="${line%%=*}"
    val="${line#*=}"
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"

    case "$key" in
      HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|http_proxy|https_proxy|all_proxy|no_proxy)
        ;;
      *)
        continue
        ;;
    esac

    if [[ -n "${!key:-}" ]]; then
      continue
    fi

    if [[ ${#val} -ge 2 ]]; then
      first_ch="${val:0:1}"
      last_ch="${val: -1}"
      if [[ ( "$first_ch" == '"' && "$last_ch" == '"' ) || ( "$first_ch" == "'" && "$last_ch" == "'" ) ]]; then
        val="${val:1:${#val}-2}"
      fi
    fi

    export "${key}=${val}"
  done < "$env_file"
}

# 读取 .tgs-updater-env 中缓存的代理（不修改当前进程环境变量），输出 "https:<url>" 或 "all:<url>"
read_updater_env_proxy() {
  [[ -n "${TARGET_DIR:-}" ]] || return 0
  local env_file="${TARGET_DIR}/${ENV_FILE}"
  [[ -f "$env_file" ]] || return 0

  local p_https_u="" p_https_l="" p_all_u="" p_all_l="" p_http_u="" p_http_l=""
  local line key val first_ch last_ch
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ "$line" =~ ^[[:space:]]*$ ]] && continue
    [[ "$line" =~ ^[[:space:]]*# ]] && continue
    [[ "$line" == *"="* ]] || continue

    key="${line%%=*}"
    val="${line#*=}"
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"

    case "$key" in
      HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|http_proxy|https_proxy|all_proxy)
        ;;
      *)
        continue
        ;;
    esac

    if [[ ${#val} -ge 2 ]]; then
      first_ch="${val:0:1}"
      last_ch="${val: -1}"
      if [[ ( "$first_ch" == '"' && "$last_ch" == '"' ) || ( "$first_ch" == "'" && "$last_ch" == "'" ) ]]; then
        val="${val:1:${#val}-2}"
      fi
    fi

    [[ -n "$val" ]] || continue
    case "$key" in
      HTTPS_PROXY) p_https_u="$val" ;;
      https_proxy) p_https_l="$val" ;;
      ALL_PROXY)   p_all_u="$val" ;;
      all_proxy)   p_all_l="$val" ;;
      HTTP_PROXY)  p_http_u="$val" ;;
      http_proxy)  p_http_l="$val" ;;
    esac
  done < "$env_file"

  if [[ -n "$p_https_u" ]]; then
    printf 'https:%s\n' "$p_https_u"
  elif [[ -n "$p_https_l" ]]; then
    printf 'https:%s\n' "$p_https_l"
  elif [[ -n "$p_all_u" ]]; then
    printf 'all:%s\n' "$p_all_u"
  elif [[ -n "$p_all_l" ]]; then
    printf 'all:%s\n' "$p_all_l"
  elif [[ -n "$p_http_u" ]]; then
    printf 'https:%s\n' "$p_http_u"
  elif [[ -n "$p_http_l" ]]; then
    printf 'https:%s\n' "$p_http_l"
  fi
}

# 实时检测 macOS 系统代理，输出 "HTTPS=http://host:port" 或 "ALL=socks5h://host:port"
detect_macos_system_proxy() {
  [[ "$OS_NAME" == "Darwin" ]] || return 0
  command -v scutil >/dev/null 2>&1 || return 0

  local proxy_info
  proxy_info="$(scutil --proxy 2>/dev/null || true)"
  [[ -n "$proxy_info" ]] || return 0

  printf '%s\n' "$proxy_info" | awk '
    /HTTPSEnable[[:space:]]*:[[:space:]]*1/ { https_on=1 }
    /HTTPSProxy[[:space:]]*:/ { https_host=$3 }
    /HTTPSPort[[:space:]]*:/ { https_port=$3 }
    /HTTPEnable[[:space:]]*:[[:space:]]*1/ { http_on=1 }
    /HTTPProxy[[:space:]]*:/ { http_host=$3 }
    /HTTPPort[[:space:]]*:/ { http_port=$3 }
    /SOCKSEnable[[:space:]]*:[[:space:]]*1/ { socks_on=1 }
    /SOCKSProxy[[:space:]]*:/ { socks_host=$3 }
    /SOCKSPort[[:space:]]*:/ { socks_port=$3 }
    END {
      if (https_on && https_host != "" && https_port != "") {
        printf "HTTPS=http://%s:%s\n", https_host, https_port
      } else if (http_on && http_host != "" && http_port != "") {
        printf "HTTPS=http://%s:%s\n", http_host, http_port
      } else if (socks_on && socks_host != "" && socks_port != "") {
        printf "ALL=socks5h://%s:%s\n", socks_host, socks_port
      }
    }
  '
}

apply_macos_system_proxy() {
  [[ "$OS_NAME" == "Darwin" ]] || return 0
  if [[ -n "${HTTPS_PROXY:-}" || -n "${https_proxy:-}" || -n "${ALL_PROXY:-}" || -n "${all_proxy:-}" ]]; then
    return 0
  fi

  local inferred=""
  inferred="$(detect_macos_system_proxy)"
  if [[ "$inferred" == HTTPS=* ]]; then
    export HTTPS_PROXY="${inferred#HTTPS=}"
  elif [[ "$inferred" == ALL=* ]]; then
    export ALL_PROXY="${inferred#ALL=}"
  fi
}

ACTIVE_PROXY_MODE=""

clear_all_proxy_vars() {
  unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy
}

apply_proxy_candidate() {
  local mode="$1"
  local url="${2:-}"
  ACTIVE_PROXY_MODE="$mode"
  case "$mode" in
    env)
      return 0
      ;;
    https)
      clear_all_proxy_vars
      if [[ -n "$url" ]]; then
        export HTTPS_PROXY="$url" HTTP_PROXY="$url" https_proxy="$url" http_proxy="$url"
      fi
      ;;
    all)
      clear_all_proxy_vars
      if [[ -n "$url" ]]; then
        export ALL_PROXY="$url" all_proxy="$url"
      fi
      ;;
    direct)
      clear_all_proxy_vars
      ;;
  esac
}

tgs_curl() {
  if [[ "${ACTIVE_PROXY_MODE:-}" == "direct" ]]; then
    curl --noproxy '*' "$@"
  else
    curl "$@"
  fi
}

extract_json_field() {
  local json_content="$1"
  local field="$2"
  if select_runtime; then
    case "$RUNTIME_KIND" in
      python3)
        printf '%s' "$json_content" | "$RUNTIME_BIN" -c 'import json,sys; d=json.load(sys.stdin); print(d.get(sys.argv[1],"") if isinstance(d,dict) else "")' "$field" 2>/dev/null && return 0
        ;;
      node)
        printf '%s' "$json_content" | "$RUNTIME_BIN" -e 'const fs=require("fs"); const f=process.argv[1]; const d=JSON.parse(fs.readFileSync(0,"utf8")); process.stdout.write(d && d[f]!=null ? String(d[f]) : "");' "$field" 2>/dev/null && return 0
        ;;
      perl)
        printf '%s' "$json_content" | "$RUNTIME_BIN" -MJSON::PP -e 'local $/; my $raw=<STDIN>; my $f=$ARGV[0]; my $d=eval{decode_json($raw)}; print((ref($d) eq "HASH" && defined $d->{$f}) ? $d->{$f} : "")' "$field" 2>/dev/null && return 0
        ;;
    esac
  fi
  printf '%s' "$json_content" | grep -m1 -oE "\"${field}\"[[:space:]]*:[[:space:]]*\"[^\"]+\"" | sed -E "s/.*\"${field}\"[[:space:]]*:[[:space:]]*\"([^\"]+)\".*/\1/" || true
}

read_local_version() {
  local manifest_path="${TARGET_DIR}/manifest.json"
  local content
  content="$(cat "$manifest_path")"
  extract_json_field "$content" "version"
}

read_local_sha() {
  local sha_path="${TARGET_DIR}/${SHA_FILE}"
  if [[ -f "$sha_path" ]]; then
    tr -d '[:space:]' < "$sha_path"
    return 0
  fi
  if [[ -d "${TARGET_DIR}/.git" ]] && command -v git >/dev/null 2>&1; then
    git -C "$TARGET_DIR" rev-parse HEAD 2>/dev/null || true
    return 0
  fi
  printf ''
}

validate_target_dir() {
  if [[ ! -f "${TARGET_DIR}/manifest.json" ]]; then
    die "安全检查失败：目标目录 '${TARGET_DIR}' 中未找到 manifest.json，已中止以免误覆盖无关目录。"
  fi
}

is_launchd_loaded() {
  launchctl print "gui/$(id -u)/${LAUNCHD_LABEL}" >/dev/null 2>&1 || \
    launchctl list 2>/dev/null | awk -v lbl="$LAUNCHD_LABEL" '$3 == lbl { found=1 } END { exit !found }'
}

is_auto_enabled() {
  if [[ "$OS_NAME" == "Darwin" ]]; then
    [[ -f "$PLIST_PATH" ]] || return 1
    if is_launchd_loaded; then
      return 0
    fi
    return 1
  elif [[ "$OS_NAME" == "Linux" ]]; then
    command -v crontab >/dev/null 2>&1 || return 1
    (crontab -l 2>/dev/null || true) | grep -qF "$CRON_MARKER"
    return $?
  else
    return 1
  fi
}

is_bridge_installed() {
  local expected_host="${TARGET_DIR}/native-host.sh"
  [[ -x "$expected_host" ]] || return 1

  local expected_real=""
  if select_runtime >/dev/null 2>&1; then
    expected_real="$(run_helper_script "realpath" "$expected_host" 2>/dev/null || true)"
  fi

  local host_dir manifest_file manifest_raw manifest_path manifest_real
  while IFS= read -r host_dir; do
    [[ -n "$host_dir" ]] || continue
    manifest_file="${host_dir}/${HOST_MANIFEST_FILE}"
    if [[ -f "$manifest_file" ]]; then
      manifest_raw="$(cat "$manifest_file" 2>/dev/null || true)"
      manifest_path="$(extract_json_field "$manifest_raw" "path")"
      if [[ "$manifest_path" == "$expected_host" ]]; then
        return 0
      fi
      if [[ -n "$manifest_path" && -n "$expected_real" && -e "$manifest_path" ]]; then
        manifest_real="$(run_helper_script "realpath" "$manifest_path" 2>/dev/null || true)"
        if [[ -n "$manifest_real" && "$manifest_real" == "$expected_real" ]]; then
          return 0
        fi
      fi
    fi
  done < <(get_native_host_dirs)
  return 1
}

shell_sq() {
  local s="$1"
  local rep="'\\''"
  printf "'%s'" "${s//\'/$rep}"
}

xml_escape() {
  local s="$1"
  s="${s//&/&amp;}"
  s="${s//</&lt;}"
  s="${s//>/&gt;}"
  s="${s//\"/&quot;}"
  printf '%s' "$s"
}

do_auto() {
  validate_target_dir
  [[ -f "${TARGET_DIR}/update.sh" ]] || die "目标目录缺少 update.sh，无法注册自动更新任务: ${TARGET_DIR}/update.sh"
  chmod +x "${TARGET_DIR}/update.sh" || die "设置 update.sh 可执行权限失败"

  if [[ "$OS_NAME" == "Darwin" ]]; then
    mkdir -p "$(dirname "$PLIST_PATH")" "$(dirname "$LOG_FILE")" || die "创建定时任务目录失败"
    local escaped_script escaped_dir escaped_log
    escaped_script="$(xml_escape "${TARGET_DIR}/update.sh")"
    escaped_dir="$(xml_escape "$TARGET_DIR")"
    escaped_log="$(xml_escape "$LOG_FILE")"

    local proxy_xml=""
    if [[ -n "${HTTPS_PROXY:-}" ]]; then
      proxy_xml="${proxy_xml}    <key>HTTPS_PROXY</key><string>$(xml_escape "$HTTPS_PROXY")</string>"$'\n'
    fi
    if [[ -n "${ALL_PROXY:-}" ]]; then
      proxy_xml="${proxy_xml}    <key>ALL_PROXY</key><string>$(xml_escape "$ALL_PROXY")</string>"$'\n'
    fi
    if [[ -n "$proxy_xml" ]]; then
      proxy_xml="${proxy_xml}    <key>TGS_PROXY_FROM_ENV_FILE</key><string>1</string>"$'\n'
    fi

    cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${escaped_script}</string>
    <string>--quiet</string>
    <string>${escaped_dir}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
${proxy_xml}  </dict>
  <key>StartInterval</key>
  <integer>21600</integer>
  <key>RunAtLoad</key>
  <false/>
  <key>StandardOutPath</key>
  <string>${escaped_log}</string>
  <key>StandardErrorPath</key>
  <string>${escaped_log}</string>
</dict>
</plist>
EOF

    launchctl unload "$PLIST_PATH" >/dev/null 2>&1 || launchctl bootout "gui/$(id -u)" "$PLIST_PATH" >/dev/null 2>&1 || true
    if ! launchctl load "$PLIST_PATH" >/dev/null 2>&1; then
      launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH" >/dev/null 2>&1 || die "注册 launchd 定时任务失败"
    fi

    if [[ "$JSON_MODE" -eq 1 ]]; then
      emit_json "{\"ok\":true,\"autoEnabled\":true,\"message\":\"已注册 macOS 定时自动更新（每 6 小时静默检查）\"}"
    else
      log "✅ 已注册 macOS 定时自动更新（每 6 小时静默检查）"
      log "   目标目录: ${TARGET_DIR}"
      log "   配置文件: ${PLIST_PATH}"
      log "   日志输出: ${LOG_FILE}"
    fi
  elif [[ "$OS_NAME" == "Linux" ]]; then
    command -v crontab >/dev/null 2>&1 || die "未找到 crontab 命令，无法注册 Linux 定时任务"
    if [[ "$TARGET_DIR" == *$'\n'* || "$LOG_FILE" == *$'\n'* ]]; then
      die "目标目录或日志路径包含换行符，无法写入 crontab"
    fi
    mkdir -p "$(dirname "$LOG_FILE")" || die "创建日志目录失败"
    local existing cmd_part new_line
    existing="$(crontab -l 2>/dev/null || true)"
    cmd_part="/usr/bin/env bash $(shell_sq "${TARGET_DIR}/update.sh") --quiet $(shell_sq "$TARGET_DIR") >> $(shell_sq "$LOG_FILE") 2>&1"
    cmd_part="${cmd_part//%/\\%}"
    new_line="0 */6 * * * ${cmd_part} ${CRON_MARKER}"
    {
      if [[ -n "$existing" ]]; then
        printf '%s\n' "$existing" | grep -vF "$CRON_MARKER" || true
      fi
      printf '%s\n' "$new_line"
    } | crontab - || die "写入 Linux crontab 定时任务失败"

    if [[ "$JSON_MODE" -eq 1 ]]; then
      emit_json "{\"ok\":true,\"autoEnabled\":true,\"message\":\"已注册 Linux crontab 定时自动更新（每 6 小时静默检查）\"}"
    else
      log "✅ 已注册 Linux crontab 定时自动更新（每 6 小时静默检查）"
      log "   目标目录: ${TARGET_DIR}"
      log "   日志输出: ${LOG_FILE}"
    fi
  else
    die "不支持的操作系统: ${OS_NAME}"
  fi
}

do_unauto() {
  if [[ "$OS_NAME" == "Darwin" ]]; then
    if [[ -f "$PLIST_PATH" ]]; then
      launchctl unload "$PLIST_PATH" >/dev/null 2>&1 || launchctl bootout "gui/$(id -u)" "$PLIST_PATH" >/dev/null 2>&1 || true
      rm -f "$PLIST_PATH"
      if [[ "$JSON_MODE" -eq 1 ]]; then
        emit_json "{\"ok\":true,\"autoEnabled\":false,\"message\":\"已卸载 macOS 定时自动更新任务\"}"
      else
        log "✅ 已卸载 macOS 定时自动更新任务 (${PLIST_PATH})"
      fi
    else
      if [[ "$JSON_MODE" -eq 1 ]]; then
        emit_json "{\"ok\":true,\"autoEnabled\":false,\"message\":\"未检测到已安装的 macOS 定时自动更新任务\"}"
      else
        log "ℹ️  未检测到已安装的 macOS 定时自动更新任务"
      fi
    fi
  elif [[ "$OS_NAME" == "Linux" ]]; then
    command -v crontab >/dev/null 2>&1 || die "未找到 crontab 命令"
    local existing filtered
    existing="$(crontab -l 2>/dev/null || true)"
    if printf '%s\n' "$existing" | grep -qF "$CRON_MARKER"; then
      filtered="$(printf '%s\n' "$existing" | grep -vF "$CRON_MARKER" || true)"
      printf '%s\n' "$filtered" | crontab - || die "卸载 Linux crontab 定时自动更新任务失败"
      if [[ "$JSON_MODE" -eq 1 ]]; then
        emit_json "{\"ok\":true,\"autoEnabled\":false,\"message\":\"已卸载 Linux crontab 定时自动更新任务\"}"
      else
        log "✅ 已卸载 Linux crontab 定时自动更新任务"
      fi
    else
      if [[ "$JSON_MODE" -eq 1 ]]; then
        emit_json "{\"ok\":true,\"autoEnabled\":false,\"message\":\"未检测到已安装的 Linux 定时自动更新任务\"}"
      else
        log "ℹ️  未检测到已安装的 Linux 定时自动更新任务"
      fi
    fi
  else
    die "不支持的操作系统: ${OS_NAME}"
  fi
}

do_status() {
  validate_target_dir
  local local_ver local_sha is_git="false" auto_bool="false" bridge_bool="false"
  local auto_state="未开启" bridge_state="未安装"

  local_ver="$(read_local_version)"
  local_sha="$(read_local_sha)"
  if [[ -d "${TARGET_DIR}/.git" ]]; then
    is_git="true"
  fi
  if is_auto_enabled; then
    auto_bool="true"
    if [[ "$OS_NAME" == "Darwin" ]]; then
      auto_state="已开启 (launchd 运行中: ${PLIST_PATH})"
    else
      auto_state="已开启 (crontab: ${CRON_MARKER})"
    fi
  elif [[ "$OS_NAME" == "Darwin" && -f "$PLIST_PATH" ]]; then
    auto_state="已配置 plist（未加载，可运行 --auto 重新激活: ${PLIST_PATH}）"
  fi
  if is_bridge_installed; then
    bridge_bool="true"
    bridge_state="已安装 (${HOST_NAME})"
  fi

  if [[ "$JSON_MODE" -eq 1 ]]; then
    emit_json "{\"ok\":true,\"version\":\"$(json_escape "${local_ver:-}")\",\"sha\":\"$(json_escape "${local_sha:-}")\",\"targetDir\":\"$(json_escape "$TARGET_DIR")\",\"isGit\":${is_git},\"autoEnabled\":${auto_bool},\"bridgeInstalled\":${bridge_bool}}"
    return 0
  fi

  printf 'Tab Group Search 状态\n'
  printf '  扩展目录: %s\n' "$TARGET_DIR"
  printf '  本地版本: %s\n' "${local_ver:-未知}"
  printf '  本地 SHA: %s\n' "${local_sha:-未记录}"
  printf '  自动更新: %s\n' "$auto_state"
  printf '  本地更新桥: %s\n' "$bridge_state"
}

fetch_remote_info() {
  command -v curl >/dev/null 2>&1 || die "未找到 curl，请先安装 curl"

  local explicit_proxy=0 explicit_url="" incoming_cand=""
  if [[ -n "${HTTPS_PROXY:-}" || -n "${https_proxy:-}" || -n "${ALL_PROXY:-}" || -n "${all_proxy:-}" || -n "${HTTP_PROXY:-}" || -n "${http_proxy:-}" ]]; then
    if [[ "${TGS_PROXY_FROM_ENV_FILE:-0}" != "1" ]]; then
      explicit_proxy=1
      explicit_url="${HTTPS_PROXY:-${https_proxy:-${ALL_PROXY:-${all_proxy:-${HTTP_PROXY:-${http_proxy:-}}}}}}"
    else
      if [[ -n "${HTTPS_PROXY:-}" ]]; then
        incoming_cand="https:${HTTPS_PROXY}"
      elif [[ -n "${https_proxy:-}" ]]; then
        incoming_cand="https:${https_proxy}"
      elif [[ -n "${ALL_PROXY:-}" ]]; then
        incoming_cand="all:${ALL_PROXY}"
      elif [[ -n "${all_proxy:-}" ]]; then
        incoming_cand="all:${all_proxy}"
      elif [[ -n "${HTTP_PROXY:-}" ]]; then
        incoming_cand="https:${HTTP_PROXY}"
      elif [[ -n "${http_proxy:-}" ]]; then
        incoming_cand="https:${http_proxy}"
      fi
    fi
  fi

  load_updater_env_if_needed

  local -a candidates=()
  local -a seen_urls=()
  local cand_list_item url_item already_seen dup

  if [[ "$explicit_proxy" -eq 1 ]]; then
    if [[ -n "$explicit_url" ]]; then
      seen_urls+=("$explicit_url")
    fi
    candidates+=("env:")
  fi

  local sys_proxy="" sys_cand=""
  sys_proxy="$(detect_macos_system_proxy)"
  if [[ "$sys_proxy" == HTTPS=* ]]; then
    sys_cand="https:${sys_proxy#HTTPS=}"
  elif [[ "$sys_proxy" == ALL=* ]]; then
    sys_cand="all:${sys_proxy#ALL=}"
  fi

  local cached_cand=""
  cached_cand="$(read_updater_env_proxy)"
  if [[ -z "$cached_cand" && -n "$incoming_cand" ]]; then
    cached_cand="$incoming_cand"
  fi

  for cand_list_item in "$sys_cand" "$cached_cand"; do
    [[ -n "$cand_list_item" ]] || continue
    url_item="${cand_list_item#*:}"
    [[ -n "$url_item" ]] || continue
    dup=0
    if [[ ${#seen_urls[@]} -gt 0 ]]; then
      for already_seen in "${seen_urls[@]}"; do
        if [[ "$already_seen" == "$url_item" ]]; then
          dup=1
          break
        fi
      done
    fi
    if [[ "$dup" -eq 0 ]]; then
      seen_urls+=("$url_item")
      candidates+=("$cand_list_item")
    fi
  done

  candidates+=("direct:")

  local manifest_body="" commit_body="" cand cand_mode cand_url fetched=0 parsed_ver=""
  for cand in "${candidates[@]}"; do
    cand_mode="${cand%%:*}"
    cand_url="${cand#*:}"
    apply_proxy_candidate "$cand_mode" "$cand_url"
    if manifest_body="$(tgs_curl -fsSL --connect-timeout 6 --max-time 15 -H "User-Agent: tab-group-search-updater" "$REMOTE_MANIFEST_URL" 2>/dev/null)"; then
      parsed_ver="$(extract_json_field "$manifest_body" "version" 2>/dev/null || true)"
      if [[ -n "$parsed_ver" ]]; then
        REMOTE_VERSION="$parsed_ver"
        fetched=1
        break
      fi
    fi
  done

  if [[ "$fetched" -ne 1 ]]; then
    die "无法获取远端 manifest.json（已尝试实时系统代理、缓存代理与直连均失败，请检查网络或代理设置）"
  fi

  REMOTE_SHA=""
  if commit_body="$(tgs_curl -fsSL --connect-timeout 8 --max-time 20 -H "User-Agent: tab-group-search-updater" "$REMOTE_COMMIT_API" 2>/dev/null)"; then
    REMOTE_SHA="$(extract_json_field "$commit_body" "sha")"
  fi
}

is_up_to_date() {
  local local_ver="$1"
  local local_sha="$2"
  local remote_ver="$3"
  local remote_sha="$4"

  if [[ -n "$local_sha" && -n "$remote_sha" ]]; then
    [[ "$local_sha" == "$remote_sha" ]]
    return $?
  fi
  [[ -n "$local_ver" && "$local_ver" == "$remote_ver" ]]
}

do_check_or_update() {
  validate_target_dir

  local local_ver local_sha
  local_ver="$(read_local_version)"
  local_sha="$(read_local_sha)"

  fetch_remote_info

  local up_to_date=0
  if is_up_to_date "$local_ver" "$local_sha" "$REMOTE_VERSION" "$REMOTE_SHA"; then
    up_to_date=1
  fi

  if [[ "$ACTION" == "check" ]]; then
    if [[ "$JSON_MODE" -eq 1 ]]; then
      local utd_bool="false"
      [[ "$up_to_date" -eq 1 ]] && utd_bool="true"
      emit_json "{\"ok\":true,\"targetDir\":\"$(json_escape "$TARGET_DIR")\",\"localVersion\":\"$(json_escape "${local_ver:-}")\",\"localSha\":\"$(json_escape "${local_sha:-}")\",\"remoteVersion\":\"$(json_escape "$REMOTE_VERSION")\",\"remoteSha\":\"$(json_escape "${REMOTE_SHA:-}")\",\"upToDate\":${utd_bool}}"
      return 0
    fi
    printf 'Tab Group Search 版本检查\n'
    printf '  扩展目录: %s\n' "$TARGET_DIR"
    printf '  本地版本: %s\n' "${local_ver:-未知}"
    printf '  本地 SHA: %s\n' "${local_sha:-未记录}"
    printf '  远端版本: %s\n' "$REMOTE_VERSION"
    printf '  远端 SHA: %s\n' "${REMOTE_SHA:-获取失败(可能受 API 限流)}"
    if [[ "$up_to_date" -eq 1 ]]; then
      printf '  状态: 已是最新版本\n'
    else
      printf '  状态: 发现新版本或新提交，可运行 ./update.sh 原地更新\n'
    fi
    return 0
  fi

  if [[ "$FORCE" -eq 0 && "$up_to_date" -eq 1 ]]; then
    local sha_hint=""
    [[ -n "$local_sha" ]] && sha_hint=", ${local_sha:0:7}"
    if [[ "$JSON_MODE" -eq 1 ]]; then
      local out_sha="${local_sha:-${REMOTE_SHA:-}}"
      emit_json "{\"ok\":true,\"updated\":false,\"prevVersion\":\"$(json_escape "${local_ver:-}")\",\"newVersion\":\"$(json_escape "${local_ver:-}")\",\"sha\":\"$(json_escape "$out_sha")\",\"message\":\"已是最新版本 (${local_ver}${sha_hint})\"}"
    else
      log "✅ 已是最新版本 (${local_ver}${sha_hint})"
    fi
    return 0
  fi

  # Git 仓库保护与快速路径
  if [[ -d "${TARGET_DIR}/.git" ]]; then
    command -v git >/dev/null 2>&1 || die "检测到 .git 目录，但未找到 git 命令"
    local dirty branch
    dirty="$(git -C "$TARGET_DIR" status --porcelain)"
    if [[ -n "$dirty" && "${TGS_ALLOW_DIRTY:-0}" != "1" ]]; then
      die "检测到 Git 工作区存在未提交改动，已拒绝覆盖！请先 commit 或 stash 改动后再试（如确需强制覆盖请设置 TGS_ALLOW_DIRTY=1）。"
    fi
    branch="$(git -C "$TARGET_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null || printf '')"
    if [[ "$branch" == "$BRANCH" && -z "$dirty" ]]; then
      local pull_out=""
      if [[ "$JSON_MODE" -eq 1 ]]; then
        pull_out="$(git -C "$TARGET_DIR" pull --ff-only origin "$BRANCH" 2>&1)" || \
          die "git pull --ff-only origin ${BRANCH} 失败: ${pull_out}"
      else
        git -C "$TARGET_DIR" pull --ff-only origin "$BRANCH"
      fi
      [[ -f "${TARGET_DIR}/update.sh" ]] && chmod +x "${TARGET_DIR}/update.sh"
      [[ -f "${TARGET_DIR}/native-host.sh" ]] && chmod +x "${TARGET_DIR}/native-host.sh"
      local new_ver new_sha
      new_ver="$(read_local_version)"
      new_sha="$(git -C "$TARGET_DIR" rev-parse HEAD 2>/dev/null || printf '')"
      if [[ "$JSON_MODE" -eq 1 ]]; then
        emit_json "{\"ok\":true,\"updated\":true,\"prevVersion\":\"$(json_escape "${local_ver:-}")\",\"newVersion\":\"$(json_escape "${new_ver:-}")\",\"sha\":\"$(json_escape "$new_sha")\",\"message\":\"Git 快速更新完成: ${local_ver:-未知} -> ${new_ver:-未知}${new_sha:+ (${new_sha:0:7})}\"}"
      else
        printf '✅ Git 快速更新完成: %s -> %s (%s)\n' "${local_ver:-未知}" "${new_ver:-未知}" "${new_sha:0:7}"
        printf '👉 请在扩展「设置 → 功能 → 版本更新」点击「重载扩展」，或在 chrome://extensions 点击刷新以生效。\n'
      fi
      return 0
    elif [[ "$FORCE" -eq 0 ]]; then
      die "当前 Git 分支为 '${branch}'（非 '${BRANCH}'），为保护本地开发状态已中止；请切换至 '${BRANCH}' 或使用 --force。"
    fi
  fi

  # 普通解压用户路径（或 --force 强制覆盖）
  local tmp_dir extract_dir src_dir=""
  tmp_dir="$(mktemp -d)" || die "创建临时目录失败"
  CLEANUP_TMP_DIR="$tmp_dir"
  extract_dir="${tmp_dir}/extract"
  mkdir -p "$extract_dir" || die "创建临时解压目录失败"

  local downloaded=0
  if command -v tar >/dev/null 2>&1; then
    local tar_path="${tmp_dir}/main.tar.gz"
    if tgs_curl -fsSL --connect-timeout 8 --max-time 60 -H "User-Agent: tab-group-search-updater" "$ARCHIVE_TAR_URL" -o "$tar_path" 2>/dev/null; then
      if tar -tzf "$tar_path" 2>/dev/null | grep -qE '(^/|(^|/)\.\.(/|$))'; then
        die "压缩包包含非法路径穿越"
      fi
      if tar -xzf "$tar_path" -C "$extract_dir" 2>/dev/null; then
        downloaded=1
      fi
    fi
  fi

  if [[ "$downloaded" -eq 0 ]]; then
    local zip_path="${tmp_dir}/main.zip"
    tgs_curl -fsSL --connect-timeout 8 --max-time 60 -H "User-Agent: tab-group-search-updater" "$ARCHIVE_ZIP_URL" -o "$zip_path" || \
      die "下载源码包失败（tar.gz 与 zip 均失败），请检查网络或代理设置。"
    if command -v unzip >/dev/null 2>&1; then
      unzip -q "$zip_path" -d "$extract_dir" || die "解压 zip 源码包失败"
    elif select_runtime && [[ "$RUNTIME_KIND" == "python3" ]]; then
      "$RUNTIME_BIN" -m zipfile -e "$zip_path" "$extract_dir" || die "使用 python3 解压 zip 源码包失败"
    else
      die "未找到 unzip 或可用的 python3，无法解压 zip 源码包"
    fi
  fi

  # 安全校验：禁止压缩包内包含符号链接
  if [[ -n "$(find "$extract_dir" -type l 2>/dev/null | head -n 1)" ]]; then
    die "压缩包包含非法符号链接"
  fi

  # 定位解压后的源码根目录
  if [[ -f "${extract_dir}/manifest.json" ]]; then
    src_dir="$extract_dir"
  else
    local candidate
    for candidate in "${extract_dir}"/*; do
      if [[ -d "$candidate" && ! -L "$candidate" && -f "${candidate}/manifest.json" ]]; then
        src_dir="$candidate"
        break
      fi
    done
  fi

  [[ -n "$src_dir" ]] || die "解压包中未找到包含 manifest.json 的源码根目录，已中止"

  if [[ -L "$src_dir" || -n "$(find "$src_dir" -type l 2>/dev/null | head -n 1)" ]]; then
    die "压缩包包含非法符号链接"
  fi

  if select_runtime >/dev/null 2>&1; then
    local real_extract real_src
    real_extract="$(run_helper_script "realpath" "$extract_dir" 2>/dev/null || true)"
    real_src="$(run_helper_script "realpath" "$src_dir" 2>/dev/null || true)"
    if [[ -n "$real_extract" && -n "$real_src" && "$real_src" != "$real_extract" && "$real_src" != "$real_extract/"* ]]; then
      die "压缩包路径校验失败：源码目录越界"
    fi
  fi

  # 严格校验关键文件，防止残包破坏扩展
  local required_file
  for required_file in manifest.json popup.html background.js; do
    [[ -f "${src_dir}/${required_file}" ]] || die "完整性校验失败：解压包缺少必要文件 '${required_file}'，已中止覆盖。"
  done

  # 原地覆盖（保留目标目录本身及 .git / .tgs-update-sha / .tgs-updater-env）
  if command -v rsync >/dev/null 2>&1; then
    rsync -a --no-links --exclude='.git' --exclude="$SHA_FILE" --exclude="$ENV_FILE" "${src_dir}/" "${TARGET_DIR}/" || \
      die "同步更新文件到目标目录失败"
  else
    (
      cd "$src_dir" || exit 1
      for item in * .[!.]* ..?*; do
        [[ -e "$item" ]] || continue
        [[ "$item" == "." || "$item" == ".." || "$item" == ".git" || "$item" == "$SHA_FILE" || "$item" == "$ENV_FILE" ]] && continue
        cp -R "$item" "${TARGET_DIR}/" || exit 1
      done
    ) || die "复制更新文件到目标目录失败"
  fi

  if [[ -f "${TARGET_DIR}/update.sh" ]]; then
    chmod +x "${TARGET_DIR}/update.sh" || die "设置 update.sh 可执行权限失败"
  fi
  if [[ -f "${TARGET_DIR}/native-host.sh" ]]; then
    chmod +x "${TARGET_DIR}/native-host.sh" || die "设置 native-host.sh 可执行权限失败"
  fi

  if [[ -n "$REMOTE_SHA" && ! -d "${TARGET_DIR}/.git" ]]; then
    printf '%s\n' "$REMOTE_SHA" > "${TARGET_DIR}/${SHA_FILE}"
  fi

  local new_ver out_sha
  new_ver="$(read_local_version)"
  out_sha="${REMOTE_SHA:-$(read_local_sha)}"
  if [[ "$JSON_MODE" -eq 1 ]]; then
    emit_json "{\"ok\":true,\"updated\":true,\"prevVersion\":\"$(json_escape "${local_ver:-}")\",\"newVersion\":\"$(json_escape "${new_ver:-}")\",\"sha\":\"$(json_escape "${out_sha:-}")\",\"message\":\"更新完成: ${local_ver:-未知} -> ${new_ver:-未知}${out_sha:+ (${out_sha:0:7})}\"}"
  else
    printf '✅ 更新完成: %s -> %s%s\n' "${local_ver:-未知}" "${new_ver:-未知}" "${REMOTE_SHA:+ (${REMOTE_SHA:0:7})}"
    printf '👉 请在扩展「设置 → 功能 → 版本更新」点击「重载扩展」，或在 chrome://extensions 点击刷新即可生效（路径未变，配置不会丢失）。\n'
  fi
}

write_updater_env_if_proxy_set() {
  local env_file="${TARGET_DIR}/${ENV_FILE}"
  local lines=""
  local var val
  for var in HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY http_proxy https_proxy all_proxy no_proxy; do
    val="${!var:-}"
    if [[ -n "$val" ]]; then
      val="${val//$'\n'/}"
      val="${val//$'\r'/}"
      lines="${lines}${var}=${val}"$'\n'
    fi
  done

  if [[ -n "$lines" ]]; then
    printf '%s' "$lines" > "$env_file"
    chmod 600 "$env_file"
  fi
}

do_install_bridge() {
  validate_target_dir

  # 若用户终端显式设置了代理环境变量，先行持久化到 .tgs-updater-env
  write_updater_env_if_proxy_set

  # 自举闭环：若目标目录尚未包含 native-host.sh，先执行一次原地更新拉取下来
  if [[ ! -f "${TARGET_DIR}/native-host.sh" ]]; then
    log "ℹ️  检测到当前目录缺少 native-host.sh，正在自动执行一次原地更新拉取本地桥..."
    local saved_action="$ACTION"
    local saved_force="$FORCE"
    local saved_suppress="$SUPPRESS_JSON_OUTPUT"
    ACTION="update"
    FORCE=1
    SUPPRESS_JSON_OUTPUT=1
    do_check_or_update
    ACTION="$saved_action"
    FORCE="$saved_force"
    SUPPRESS_JSON_OUTPUT="$saved_suppress"
    [[ -f "${TARGET_DIR}/native-host.sh" ]] || die "原地更新后仍未找到 ${TARGET_DIR}/native-host.sh"
  fi

  chmod +x "${TARGET_DIR}/native-host.sh"
  [[ -f "${TARGET_DIR}/update.sh" ]] && chmod +x "${TARGET_DIR}/update.sh"

  local ext_id=""
  if [[ -n "$EXT_ID_ARG" ]]; then
    ext_id="$EXT_ID_ARG"
  elif [[ -n "$DETECTED_EXT_ID" ]]; then
    ext_id="$DETECTED_EXT_ID"
  else
    ext_id="$(run_helper_script "reverse_lookup" "$TARGET_DIR" | head -n 1 | tr -d '[:space:]')"
    if [[ -z "$ext_id" ]]; then
      ext_id="$(run_helper_script "compute_id" "$TARGET_DIR" | head -n 1 | tr -d '[:space:]')"
    fi
  fi

  [[ -n "$ext_id" ]] || die "无法确定扩展 ID，请通过 --id <扩展ID> 指定"

  local host_sh="${TARGET_DIR}/native-host.sh"
  local written_paths=()
  local skipped_dirs=()
  local host_dir manifest_out
  while IFS= read -r host_dir; do
    [[ -n "$host_dir" ]] || continue
    manifest_out="${host_dir}/${HOST_MANIFEST_FILE}"
    if TGS_HOST_SH_PATH="$host_sh" run_helper_script "write_host_manifest" "$manifest_out" "$ext_id" 2>/dev/null; then
      written_paths+=("$manifest_out")
    else
      skipped_dirs+=("$host_dir")
    fi
  done < <(get_native_host_dirs)

  [[ ${#written_paths[@]} -gt 0 ]] || die "未能写入任何 NativeMessagingHosts 目录（均无写权限或目录不可用）"

  if [[ "$JSON_MODE" -eq 1 ]]; then
    emit_json "{\"ok\":true,\"bridgeInstalled\":true,\"extensionId\":\"$(json_escape "$ext_id")\",\"targetDir\":\"$(json_escape "$TARGET_DIR")\",\"message\":\"已安装 Chrome Native Messaging 本地更新桥\"}"
  else
    log "✅ 已安装 Chrome Native Messaging 本地更新桥"
    log "   Host 名称: ${HOST_NAME}"
    log "   扩展 ID:   ${ext_id}"
    log "   扩展目录:  ${TARGET_DIR}"
    log "   已写入清单:"
    local wp
    for wp in "${written_paths[@]}"; do
      log "     - ${wp}"
    done
    if [[ ${#skipped_dirs[@]} -gt 0 ]]; then
      log "   已跳过无写权限目录:"
      local sd
      for sd in "${skipped_dirs[@]}"; do
        log "     - ${sd}"
      done
    fi
    if [[ -f "${TARGET_DIR}/${ENV_FILE}" ]]; then
      log "   代理配置:  ${TARGET_DIR}/${ENV_FILE} (chmod 600)"
    fi
    log "👉 现在可在扩展「设置 → 功能 → 版本更新」中一键检测并原地更新。"
  fi
}

do_uninstall_bridge() {
  local removed_count=0
  local host_dir manifest_out
  while IFS= read -r host_dir; do
    [[ -n "$host_dir" ]] || continue
    manifest_out="${host_dir}/${HOST_MANIFEST_FILE}"
    if [[ -f "$manifest_out" ]]; then
      if rm -f "$manifest_out" 2>/dev/null; then
        removed_count=$((removed_count + 1))
        log "🗑️  已移除清单: ${manifest_out}"
      else
        warn "无权限移除清单，已跳过: ${manifest_out}"
      fi
    fi
  done < <(get_native_host_dirs)

  if [[ -n "${TARGET_DIR:-}" && -f "${TARGET_DIR}/${ENV_FILE}" ]]; then
    rm -f "${TARGET_DIR}/${ENV_FILE}"
    log "🗑️  已移除代理配置: ${TARGET_DIR}/${ENV_FILE}"
  fi

  if [[ "$JSON_MODE" -eq 1 ]]; then
    emit_json "{\"ok\":true,\"bridgeInstalled\":false,\"removedCount\":${removed_count},\"message\":\"已卸载 Chrome Native Messaging 本地更新桥\"}"
  else
    if [[ "$removed_count" -eq 0 ]]; then
      log "ℹ️  未检测到已安装的本地更新桥清单"
    else
      log "✅ 本地更新桥已卸载完成"
    fi
  fi
}

if [[ "$ACTION" == "uninstall-bridge" ]]; then
  resolve_target_dir 1
  do_uninstall_bridge
  exit 0
fi

resolve_target_dir 0

case "$ACTION" in
  install-bridge)
    do_install_bridge
    ;;
  auto)
    do_auto
    ;;
  unauto)
    do_unauto
    ;;
  status)
    do_status
    ;;
  check|update)
    do_check_or_update
    ;;
esac
