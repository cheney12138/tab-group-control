#!/usr/bin/env bash
set -euo pipefail

# Tab Group Search 原地更新脚本 (macOS / Linux)
# 保持扩展目录路径与 inode 不变，从而保留 Chrome 扩展 ID 与本地配置。

REPO="cheney12138/tab-group-control"
BRANCH="main"
REMOTE_MANIFEST_URL="https://raw.githubusercontent.com/${REPO}/${BRANCH}/manifest.json"
REMOTE_COMMIT_API="https://api.github.com/repos/${REPO}/commits/${BRANCH}"
ARCHIVE_TAR_URL="https://github.com/${REPO}/archive/refs/heads/${BRANCH}.tar.gz"
ARCHIVE_ZIP_URL="https://github.com/${REPO}/archive/refs/heads/${BRANCH}.zip"

LAUNCHD_LABEL="com.cheney12138.tab-group-search.updater"
PLIST_PATH="${HOME}/Library/LaunchAgents/${LAUNCHD_LABEL}.plist"
CRON_MARKER="# tab-group-search-auto-update"
LOG_FILE="/tmp/tgs-updater.log"
SHA_FILE=".tgs-update-sha"
CLEANUP_TMP_DIR=""

cleanup_tmp() {
  if [[ -n "${CLEANUP_TMP_DIR:-}" && -d "$CLEANUP_TMP_DIR" ]]; then
    rm -rf "$CLEANUP_TMP_DIR"
  fi
}
trap cleanup_tmp EXIT

ACTION="update"
FORCE=0
QUIET=0
TARGET_DIR_ARG=""

SCRIPT_PATH="${BASH_SOURCE[0]:-}"
if [[ -n "$SCRIPT_PATH" && -f "$SCRIPT_PATH" ]]; then
  DEFAULT_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)"
else
  DEFAULT_DIR="$(pwd)"
fi

log() {
  if [[ "$QUIET" -eq 0 ]]; then
    printf '%s\n' "$*"
  fi
}

warn() {
  printf '⚠️  %s\n' "$*" >&2
}

die() {
  printf '❌ %s\n' "$*" >&2
  exit 1
}

show_help() {
  cat <<'EOF'
Tab Group Search 原地更新脚本 (macOS / Linux)

用法:
  ./update.sh [选项] [目标扩展目录]

选项:
  --check     仅检查本地与远端版本 / SHA，不改动任何文件
  --force     忽略版本与 SHA 一致检查，强制拉取并覆盖
  --quiet     静默模式（无更新时静默退出 0，仅在有更新或出错时输出）
  --auto      注册本机定时自动更新任务（每 6 小时静默检查并原地更新）
  --unauto    卸载本机定时自动更新任务
  --status    查看当前本地版本、commit SHA 与自动更新任务状态
  -h, --help  显示此帮助信息

参数:
  [目标扩展目录]  可选，默认为脚本所在目录；
                  通过 curl ... | bash -s -- /path/to/ext 运行时建议显式传入。

示例:
  ./update.sh
  ./update.sh --check
  ./update.sh --auto
  ./update.sh ~/Downloads/tab-group-search
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)
      show_help
      exit 0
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

if [[ -n "$TARGET_DIR_ARG" ]]; then
  [[ -d "$TARGET_DIR_ARG" ]] || die "目标目录不存在: $TARGET_DIR_ARG"
  TARGET_DIR="$(cd "$TARGET_DIR_ARG" && pwd)"
else
  TARGET_DIR="$DEFAULT_DIR"
fi

OS_NAME="$(uname -s)"

extract_json_version() {
  local json_content="$1"
  if command -v python3 >/dev/null 2>&1; then
    printf '%s' "$json_content" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("version",""))' 2>/dev/null && return 0
  fi
  printf '%s' "$json_content" | grep -m1 -oE '"version"[[:space:]]*:[[:space:]]*"[^"]+"' | sed -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/' || true
}

extract_json_sha() {
  local json_content="$1"
  if command -v python3 >/dev/null 2>&1; then
    printf '%s' "$json_content" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("sha",""))' 2>/dev/null && return 0
  fi
  printf '%s' "$json_content" | grep -m1 -oE '"sha"[[:space:]]*:[[:space:]]*"[0-9a-fA-F]{40}"' | sed -E 's/.*"([0-9a-fA-F]{40})".*/\1/' || true
}

read_local_version() {
  local manifest_path="${TARGET_DIR}/manifest.json"
  local content
  content="$(cat "$manifest_path")"
  extract_json_version "$content"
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

is_auto_enabled() {
  if [[ "$OS_NAME" == "Darwin" ]]; then
    [[ -f "$PLIST_PATH" ]] || return 1
    if launchctl list 2>/dev/null | grep -q "$LAUNCHD_LABEL"; then
      return 0
    fi
    return 0
  elif [[ "$OS_NAME" == "Linux" ]]; then
    command -v crontab >/dev/null 2>&1 || return 1
    (crontab -l 2>/dev/null || true) | grep -qF "$CRON_MARKER"
    return $?
  else
    return 1
  fi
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
  chmod +x "${TARGET_DIR}/update.sh"

  if [[ "$OS_NAME" == "Darwin" ]]; then
    mkdir -p "$(dirname "$PLIST_PATH")"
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
      launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
    fi

    log "✅ 已注册 macOS 定时自动更新（每 6 小时静默检查）"
    log "   目标目录: ${TARGET_DIR}"
    log "   配置文件: ${PLIST_PATH}"
    log "   日志输出: ${LOG_FILE}"
  elif [[ "$OS_NAME" == "Linux" ]]; then
    command -v crontab >/dev/null 2>&1 || die "未找到 crontab 命令，无法注册 Linux 定时任务"
    local existing new_line
    existing="$(crontab -l 2>/dev/null || true)"
    new_line="0 */6 * * * /usr/bin/env bash \"${TARGET_DIR}/update.sh\" --quiet \"${TARGET_DIR}\" >> \"${LOG_FILE}\" 2>&1 ${CRON_MARKER}"
    {
      if [[ -n "$existing" ]]; then
        printf '%s\n' "$existing" | grep -vF "$CRON_MARKER" || true
      fi
      printf '%s\n' "$new_line"
    } | crontab -

    log "✅ 已注册 Linux crontab 定时自动更新（每 6 小时静默检查）"
    log "   目标目录: ${TARGET_DIR}"
    log "   日志输出: ${LOG_FILE}"
  else
    die "不支持的操作系统: ${OS_NAME}"
  fi
}

do_unauto() {
  if [[ "$OS_NAME" == "Darwin" ]]; then
    if [[ -f "$PLIST_PATH" ]]; then
      launchctl unload "$PLIST_PATH" >/dev/null 2>&1 || launchctl bootout "gui/$(id -u)" "$PLIST_PATH" >/dev/null 2>&1 || true
      rm -f "$PLIST_PATH"
      log "✅ 已卸载 macOS 定时自动更新任务 (${PLIST_PATH})"
    else
      log "ℹ️  未检测到已安装的 macOS 定时自动更新任务"
    fi
  elif [[ "$OS_NAME" == "Linux" ]]; then
    command -v crontab >/dev/null 2>&1 || die "未找到 crontab 命令"
    local existing filtered
    existing="$(crontab -l 2>/dev/null || true)"
    if printf '%s\n' "$existing" | grep -qF "$CRON_MARKER"; then
      filtered="$(printf '%s\n' "$existing" | grep -vF "$CRON_MARKER" || true)"
      printf '%s\n' "$filtered" | crontab -
      log "✅ 已卸载 Linux crontab 定时自动更新任务"
    else
      log "ℹ️  未检测到已安装的 Linux 定时自动更新任务"
    fi
  else
    die "不支持的操作系统: ${OS_NAME}"
  fi
}

do_status() {
  validate_target_dir
  local local_ver local_sha auto_state="未开启"
  local_ver="$(read_local_version)"
  local_sha="$(read_local_sha)"
  if is_auto_enabled; then
    if [[ "$OS_NAME" == "Darwin" ]]; then
      if launchctl list 2>/dev/null | grep -q "$LAUNCHD_LABEL"; then
        auto_state="已开启 (launchd 运行中: ${PLIST_PATH})"
      else
        auto_state="已配置 plist（未加载，可运行 --auto 重新激活: ${PLIST_PATH}）"
      fi
    else
      auto_state="已开启 (crontab: ${CRON_MARKER})"
    fi
  fi

  printf 'Tab Group Search 状态\n'
  printf '  扩展目录: %s\n' "$TARGET_DIR"
  printf '  本地版本: %s\n' "${local_ver:-未知}"
  printf '  本地 SHA: %s\n' "${local_sha:-未记录}"
  printf '  自动更新: %s\n' "$auto_state"
}

fetch_remote_info() {
  command -v curl >/dev/null 2>&1 || die "未找到 curl，请先安装 curl"

  local manifest_body commit_body
  manifest_body="$(curl -fsSL --connect-timeout 8 --max-time 20 -H "User-Agent: tab-group-search-updater" "$REMOTE_MANIFEST_URL")" || \
    die "无法获取远端 manifest.json（请检查网络或设置 HTTPS_PROXY / ALL_PROXY）"

  REMOTE_VERSION="$(extract_json_version "$manifest_body")"
  [[ -n "$REMOTE_VERSION" ]] || die "解析远端 manifest.json 版本号失败"

  REMOTE_SHA=""
  if commit_body="$(curl -fsSL --connect-timeout 8 --max-time 20 -H "User-Agent: tab-group-search-updater" "$REMOTE_COMMIT_API" 2>/dev/null)"; then
    REMOTE_SHA="$(extract_json_sha "$commit_body")"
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

  if [[ "$ACTION" == "check" ]]; then
    printf 'Tab Group Search 版本检查\n'
    printf '  扩展目录: %s\n' "$TARGET_DIR"
    printf '  本地版本: %s\n' "${local_ver:-未知}"
    printf '  本地 SHA: %s\n' "${local_sha:-未记录}"
    printf '  远端版本: %s\n' "$REMOTE_VERSION"
    printf '  远端 SHA: %s\n' "${REMOTE_SHA:-获取失败(可能受 API 限流)}"
    if is_up_to_date "$local_ver" "$local_sha" "$REMOTE_VERSION" "$REMOTE_SHA"; then
      printf '  状态: 已是最新版本\n'
    else
      printf '  状态: 发现新版本或新提交，可运行 ./update.sh 原地更新\n'
    fi
    return 0
  fi

  if [[ "$FORCE" -eq 0 ]] && is_up_to_date "$local_ver" "$local_sha" "$REMOTE_VERSION" "$REMOTE_SHA"; then
    log "✅ 已是最新版本 (${local_ver}${local_sha:+, ${local_sha:0:7}})"
    return 0
  fi

  # Git 仓库保护与快速路径
  if [[ -d "${TARGET_DIR}/.git" ]]; then
    command -v git >/dev/null 2>&1 || die "检测到 .git 目录，但未找到 git 命令"
    local dirty branch
    dirty="$(git -C "$TARGET_DIR" status --porcelain)"
    if [[ -n "$dirty" && "$FORCE" -eq 0 ]]; then
      die "检测到 Git 工作区存在未提交改动，已拒绝覆盖！请先 commit 或 stash 改动后再试（或明确使用 --force）。"
    fi
    branch="$(git -C "$TARGET_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null || printf '')"
    if [[ "$branch" == "$BRANCH" && -z "$dirty" ]]; then
      git -C "$TARGET_DIR" pull --ff-only origin "$BRANCH"
      local new_ver new_sha
      new_ver="$(read_local_version)"
      new_sha="$(git -C "$TARGET_DIR" rev-parse HEAD 2>/dev/null || printf '')"
      printf '✅ Git 快速更新完成: %s -> %s (%s)\n' "${local_ver:-未知}" "${new_ver:-未知}" "${new_sha:0:7}"
      printf '👉 请在扩展「设置 → 功能 → 版本更新」点击「重载扩展」，或在 chrome://extensions 点击刷新以生效。\n'
      return 0
    elif [[ "$FORCE" -eq 0 ]]; then
      die "当前 Git 分支为 '${branch}'（非 '${BRANCH}'），为保护本地开发状态已中止；请切换至 '${BRANCH}' 或使用 --force。"
    fi
  fi

  # 普通解压用户路径（或 --force 强制覆盖）
  local tmp_dir extract_dir src_dir=""
  tmp_dir="$(mktemp -d)"
  CLEANUP_TMP_DIR="$tmp_dir"
  extract_dir="${tmp_dir}/extract"
  mkdir -p "$extract_dir"

  local downloaded=0
  if command -v tar >/dev/null 2>&1; then
    local tar_path="${tmp_dir}/main.tar.gz"
    if curl -fsSL --connect-timeout 8 --max-time 60 -H "User-Agent: tab-group-search-updater" "$ARCHIVE_TAR_URL" -o "$tar_path" 2>/dev/null; then
      if tar -xzf "$tar_path" -C "$extract_dir" 2>/dev/null; then
        downloaded=1
      fi
    fi
  fi

  if [[ "$downloaded" -eq 0 ]]; then
    local zip_path="${tmp_dir}/main.zip"
    curl -fsSL --connect-timeout 8 --max-time 60 -H "User-Agent: tab-group-search-updater" "$ARCHIVE_ZIP_URL" -o "$zip_path" || \
      die "下载源码包失败（tar.gz 与 zip 均失败），请检查网络或代理设置。"
    if command -v unzip >/dev/null 2>&1; then
      unzip -q "$zip_path" -d "$extract_dir"
    elif command -v python3 >/dev/null 2>&1; then
      python3 -m zipfile -e "$zip_path" "$extract_dir"
    else
      die "未找到 unzip 或 python3，无法解压 zip 源码包"
    fi
  fi

  # 定位解压后的源码根目录
  if [[ -f "${extract_dir}/manifest.json" ]]; then
    src_dir="$extract_dir"
  else
    local candidate
    for candidate in "${extract_dir}"/*; do
      if [[ -d "$candidate" && -f "${candidate}/manifest.json" ]]; then
        src_dir="$candidate"
        break
      fi
    done
  fi

  [[ -n "$src_dir" ]] || die "解压包中未找到包含 manifest.json 的源码根目录，已中止"

  # 严格校验关键文件，防止残包破坏扩展
  local required_file
  for required_file in manifest.json popup.html background.js; do
    [[ -f "${src_dir}/${required_file}" ]] || die "完整性校验失败：解压包缺少必要文件 '${required_file}'，已中止覆盖。"
  done

  # 原地覆盖（保留目标目录本身及 .git / .tgs-update-sha）
  if command -v rsync >/dev/null 2>&1; then
    rsync -a --exclude='.git' --exclude="$SHA_FILE" "${src_dir}/" "${TARGET_DIR}/"
  else
    (
      cd "$src_dir"
      for item in * .[!.]* ..?*; do
        [[ -e "$item" ]] || continue
        [[ "$item" == ".git" || "$item" == "$SHA_FILE" ]] && continue
        cp -R "$item" "${TARGET_DIR}/"
      done
    )
  fi

  if [[ -f "${TARGET_DIR}/update.sh" ]]; then
    chmod +x "${TARGET_DIR}/update.sh"
  fi

  if [[ -n "$REMOTE_SHA" && ! -d "${TARGET_DIR}/.git" ]]; then
    printf '%s\n' "$REMOTE_SHA" > "${TARGET_DIR}/${SHA_FILE}"
  fi

  local new_ver
  new_ver="$(read_local_version)"
  printf '✅ 更新完成: %s -> %s%s\n' "${local_ver:-未知}" "${new_ver:-未知}" "${REMOTE_SHA:+ (${REMOTE_SHA:0:7})}"
  printf '👉 请在扩展「设置 → 功能 → 版本更新」点击「重载扩展」，或在 chrome://extensions 点击刷新即可生效（路径未变，配置不会丢失）。\n'
}

case "$ACTION" in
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
