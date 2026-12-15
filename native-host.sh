#!/usr/bin/env bash
set -euo pipefail

# Tab Group Search Chrome Native Messaging 本地更新桥 (macOS / Linux)
# 协议: 4 字节 little-endian uint32 长度头 + UTF-8 JSON，单条入站上限 524288 字节。

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin${PATH:+:$PATH}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
TARGET_DIR="$SCRIPT_DIR"
export TGS_TARGET_DIR="$TARGET_DIR"

OS_NAME="$(uname -s)"

# 安全加载 .tgs-updater-env（逐行解析，仅允许代理白名单键，禁止 source/eval）
load_updater_env() {
  local env_file="${TARGET_DIR}/.tgs-updater-env"
  [[ -f "$env_file" ]] || return 0

  local had_process_proxy=0 loaded_proxy_from_file=0 pvar
  for pvar in HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy; do
    if [[ -n "${!pvar:-}" ]]; then
      had_process_proxy=1
      break
    fi
  done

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
    case "$key" in
      HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|http_proxy|https_proxy|all_proxy)
        [[ -n "$val" ]] && loaded_proxy_from_file=1
        ;;
    esac
  done < "$env_file"

  if [[ "$had_process_proxy" -eq 0 && "$loaded_proxy_from_file" -eq 1 ]]; then
    export TGS_PROXY_FROM_ENV_FILE=1
  fi
}

load_updater_env

# 选择运行时（避免 macOS 无 Xcode CLT 时触发 /usr/bin/python3 弹窗）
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
    if "$cand" -MJSON::PP -e "1" >/dev/null 2>&1; then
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

if ! select_runtime; then
  exit 1
fi

case "$RUNTIME_KIND" in
  python3)
    exec "$RUNTIME_BIN" -u -c '
import json
import os
import struct
import subprocess
import sys
import tempfile

MAX_MSG_BYTES = 524288
MAX_BACKUP_READ_BYTES = 850000
MAX_HISTORY_ENTRIES = 50
BACKUP_FILENAME = "tab_group_rule_bak.json"
RULES_FILENAME = "tab-group-rules.json"
TARGET_DIR = os.environ["TGS_TARGET_DIR"]
UPDATE_SH = os.path.join(TARGET_DIR, "update.sh")
MANIFEST_PATH = os.path.join(TARGET_DIR, "manifest.json")

stdin_buf = sys.stdin.buffer
stdout_buf = sys.stdout.buffer


def get_home_dir():
    home = os.environ.get("HOME") or os.path.expanduser("~")
    if len(home) > 1:
        home = home.rstrip("/")
    return home


def get_backup_dir():
    env_dir = os.environ.get("TGS_BACKUP_DIR", "")
    raw = env_dir if env_dir else os.path.join(get_home_dir(), "Downloads")
    return os.path.abspath(raw)


def format_display_path(full_path):
    home = get_home_dir()
    if home and (full_path == home or full_path.startswith(home + "/")):
        return "~" + full_path[len(home):]
    return full_path


def canonical_json(obj):
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def atomic_write_utf8(target_dir, full_path, text):
    os.makedirs(target_dir, exist_ok=True)
    data = text.encode("utf-8")
    base = os.path.basename(full_path)
    fd, tmp_path = tempfile.mkstemp(prefix=f".{base}.tmp.", dir=target_dir)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, full_path)
    except Exception:
        try:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
        except Exception:
            pass
        raise
    return len(data)


def to_str(val):
    if val is None:
        return ""
    if isinstance(val, str):
        return val
    if isinstance(val, bool):
        return "true" if val else "false"
    return str(val)


def handle_backup_append(req):
    snap = req.get("snapshot")
    if not isinstance(snap, dict) or snap.get("format") != "tgs-backup" or not isinstance(snap.get("data"), dict):
        return {"ok": False, "error": "备份快照格式无效"}

    entry = {
        "exportedAt": to_str(snap.get("exportedAt")),
        "app": to_str(snap.get("app")),
        "counts": snap.get("counts") if isinstance(snap.get("counts"), dict) else {},
        "data": snap.get("data"),
    }

    backup_dir = get_backup_dir()
    full_path = os.path.join(backup_dir, BACKUP_FILENAME)
    display_path = format_display_path(full_path)

    history = []
    mode = "created"

    if os.path.exists(full_path):
        if not os.path.isfile(full_path):
            return {"ok": False, "error": "默认目录下已有非本插件格式的 tab_group_rule_bak.json，已中止写入"}
        try:
            with open(full_path, "r", encoding="utf-8") as fh:
                existing = json.load(fh)
        except Exception:
            return {"ok": False, "error": "默认目录下已有非本插件格式的 tab_group_rule_bak.json，已中止写入"}

        if not isinstance(existing, dict) or existing.get("format") != "tgs-backup":
            return {"ok": False, "error": "默认目录下已有非本插件格式的 tab_group_rule_bak.json，已中止写入"}

        raw_history = existing.get("history")
        if isinstance(raw_history, list):
            for item in raw_history:
                if isinstance(item, dict) and isinstance(item.get("data"), dict):
                    history.append(item)
        elif isinstance(existing.get("data"), dict):
            history.append({
                "exportedAt": to_str(existing.get("exportedAt")),
                "app": to_str(existing.get("app")),
                "counts": existing.get("counts") if isinstance(existing.get("counts"), dict) else {},
                "data": existing.get("data"),
            })

        if history and canonical_json(history[-1]["data"]) == canonical_json(entry["data"]):
            history[-1]["exportedAt"] = entry["exportedAt"]
            history[-1]["app"] = entry["app"]
            history[-1]["counts"] = entry["counts"]
            mode = "updated-latest"
        else:
            history.append(entry)
            if len(history) > MAX_HISTORY_ENTRIES:
                history = history[-MAX_HISTORY_ENTRIES:]
            mode = "appended"
    else:
        history = [entry]
        mode = "created"

    doc = {
        "format": "tgs-backup",
        "version": 1,
        "app": entry["app"],
        "exportedAt": entry["exportedAt"],
        "counts": entry["counts"],
        "data": entry["data"],
        "history": history,
    }
    out_text = json.dumps(doc, ensure_ascii=False, indent=2) + "\n"
    try:
        written_bytes = atomic_write_utf8(backup_dir, full_path, out_text)
    except Exception as exc:
        return {"ok": False, "error": f"写入备份失败: {exc}"}

    return {
        "ok": True,
        "mode": mode,
        "file": BACKUP_FILENAME,
        "path": display_path,
        "fullPath": full_path,
        "totalEntries": len(history),
        "bytes": written_bytes,
    }


def handle_backup_read():
    backup_dir = get_backup_dir()
    full_path = os.path.join(backup_dir, BACKUP_FILENAME)
    display_path = format_display_path(full_path)

    if not os.path.isfile(full_path):
        return {"ok": False, "notFound": True, "error": "默认目录下未找到 tab_group_rule_bak.json"}

    try:
        size = os.path.getsize(full_path)
    except Exception as exc:
        return {"ok": False, "error": f"读取备份失败: {exc}"}

    if size > MAX_BACKUP_READ_BYTES:
        return {"ok": False, "error": "备份文件过大，请手动拖入恢复"}

    try:
        with open(full_path, "r", encoding="utf-8") as fh:
            content = fh.read()
    except Exception as exc:
        return {"ok": False, "error": f"读取备份失败: {exc}"}

    return {
        "ok": True,
        "file": BACKUP_FILENAME,
        "path": display_path,
        "fullPath": full_path,
        "content": content,
    }


def is_valid_rules_map(obj):
    if not isinstance(obj, dict):
        return False
    for hosts in obj.values():
        if not isinstance(hosts, list):
            return False
        for h in hosts:
            if not isinstance(h, str):
                return False
    return True


def handle_rules_append(req):
    rules = req.get("rules")
    if not is_valid_rules_map(rules):
        return {"ok": False, "error": "规则格式无效"}

    backup_dir = get_backup_dir()
    full_path = os.path.join(backup_dir, RULES_FILENAME)
    display_path = format_display_path(full_path)

    merged = {}
    seen = {}
    mode = "created"

    if os.path.exists(full_path):
        if not os.path.isfile(full_path):
            return {"ok": False, "error": "默认目录下已有格式无效的 tab-group-rules.json，已中止写入"}
        try:
            with open(full_path, "r", encoding="utf-8") as fh:
                existing = json.load(fh)
        except Exception:
            return {"ok": False, "error": "默认目录下已有格式无效的 tab-group-rules.json，已中止写入"}

        if not is_valid_rules_map(existing):
            return {"ok": False, "error": "默认目录下已有格式无效的 tab-group-rules.json，已中止写入"}

        for group, hosts in existing.items():
            merged[group] = list(hosts)
            seen[group] = {h.lower() for h in hosts}
        mode = "appended"

    for group, hosts in rules.items():
        if group not in merged:
            merged[group] = []
            seen[group] = set()
        group_seen = seen[group]
        group_list = merged[group]
        for h in hosts:
            key = h.lower()
            if key not in group_seen:
                group_seen.add(key)
                group_list.append(h)

    ordered = {k: merged[k] for k in sorted(merged.keys())}
    out_text = json.dumps(ordered, ensure_ascii=False, indent=2) + "\n"
    try:
        atomic_write_utf8(backup_dir, full_path, out_text)
    except Exception as exc:
        return {"ok": False, "error": f"写入规则失败: {exc}"}

    total_hosts = sum(len(v) for v in ordered.values())
    return {
        "ok": True,
        "mode": mode,
        "file": RULES_FILENAME,
        "path": display_path,
        "fullPath": full_path,
        "groups": len(ordered),
        "hosts": total_hosts,
    }


def read_exact(stream, n):
    chunks = []
    remaining = n
    while remaining > 0:
        chunk = stream.read(remaining)
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def send_msg(obj):
    data = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    stdout_buf.write(struct.pack("<I", len(data)) + data)
    stdout_buf.flush()


def run_update_sh(args):
    try:
        proc = subprocess.run(
            ["/usr/bin/env", "bash", UPDATE_SH] + args,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
    except Exception as exc:
        return None, f"执行更新脚本失败: {exc}"

    out_text = proc.stdout.decode("utf-8", errors="replace").strip()
    err_text = proc.stderr.decode("utf-8", errors="replace").strip()
    if out_text:
        try:
            parsed = json.loads(out_text)
            if isinstance(parsed, dict) and "ok" in parsed:
                return parsed, ""
        except Exception:
            pass
    err_msg = err_text or out_text or f"update.sh 执行失败 (退出码 {proc.returncode})"
    return None, err_msg


def handle_request(req):
    if not isinstance(req, dict):
        return {"ok": False, "error": "无效请求"}

    if not os.path.isfile(MANIFEST_PATH):
        return {"ok": False, "error": "目标目录缺少 manifest.json"}
    if not os.path.isfile(UPDATE_SH):
        return {"ok": False, "error": "目标目录缺少 update.sh"}

    action = req.get("action")
    if action == "ping":
        res, err = run_update_sh(["--status", "--json", TARGET_DIR])
        if res is None:
            return {"ok": False, "error": err}
        if not res.get("ok"):
            return {"ok": False, "error": str(res.get("error") or "获取状态失败")}
        return {
            "ok": True,
            "bridgeVersion": 1,
            "version": str(res.get("version") or ""),
            "targetDir": str(res.get("targetDir") or TARGET_DIR),
            "isGit": bool(res.get("isGit", False)),
            "autoEnabled": bool(res.get("autoEnabled", False)),
        }

    if action == "update":
        args = ["--json"]
        if req.get("force") is True:
            args.append("--force")
        args.append(TARGET_DIR)
        res, err = run_update_sh(args)
        if res is None:
            return {"ok": False, "error": err}
        if not res.get("ok"):
            return {"ok": False, "error": str(res.get("error") or "更新失败")}
        return {
            "ok": True,
            "updated": bool(res.get("updated", False)),
            "prevVersion": str(res.get("prevVersion") or ""),
            "newVersion": str(res.get("newVersion") or ""),
            "sha": str(res.get("sha") or ""),
            "message": str(res.get("message") or ""),
        }

    if action == "set-auto":
        enabled = req.get("enabled")
        if not isinstance(enabled, bool):
            return {"ok": False, "error": "无效请求: enabled 必须为布尔值"}
        flag = "--auto" if enabled else "--unauto"
        res, err = run_update_sh([flag, "--json", TARGET_DIR])
        if res is None:
            return {"ok": False, "error": err}
        if not res.get("ok"):
            return {"ok": False, "error": str(res.get("error") or "设置自动更新失败")}
        return {
            "ok": True,
            "autoEnabled": bool(res.get("autoEnabled", enabled)),
            "message": str(res.get("message") or ""),
        }

    if action == "backup-append":
        return handle_backup_append(req)

    if action == "backup-read":
        return handle_backup_read()

    if action == "rules-append":
        return handle_rules_append(req)

    return {"ok": False, "error": "不支持的操作"}


while True:
    header = read_exact(stdin_buf, 4)
    if len(header) == 0:
        break
    if len(header) < 4:
        send_msg({"ok": False, "error": "无效请求"})
        break
    (msg_len,) = struct.unpack("<I", header)
    if msg_len == 0 or msg_len > MAX_MSG_BYTES:
        send_msg({"ok": False, "error": "无效请求"})
        break
    payload = read_exact(stdin_buf, msg_len)
    if len(payload) < msg_len:
        send_msg({"ok": False, "error": "无效请求"})
        break
    try:
        req = json.loads(payload.decode("utf-8"))
    except Exception:
        send_msg({"ok": False, "error": "无效请求"})
        continue
    if not isinstance(req, dict):
        send_msg({"ok": False, "error": "无效请求"})
        continue
    send_msg(handle_request(req))
'
    ;;

  node)
    exec "$RUNTIME_BIN" -e '
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const MAX_MSG_BYTES = 524288;
const MAX_BACKUP_READ_BYTES = 850000;
const MAX_HISTORY_ENTRIES = 50;
const BACKUP_FILENAME = "tab_group_rule_bak.json";
const RULES_FILENAME = "tab-group-rules.json";
const TARGET_DIR = process.env.TGS_TARGET_DIR;
const UPDATE_SH = path.join(TARGET_DIR, "update.sh");
const MANIFEST_PATH = path.join(TARGET_DIR, "manifest.json");

function isPlainObject(val) {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

function getHomeDir() {
  let home = process.env.HOME || os.homedir() || "";
  if (home.length > 1) {
    home = home.replace(/\/+$/, "");
  }
  return home;
}

function getBackupDir() {
  const envDir = process.env.TGS_BACKUP_DIR || "";
  const raw = envDir || path.join(getHomeDir(), "Downloads");
  return path.resolve(raw);
}

function formatDisplayPath(fullPath) {
  const home = getHomeDir();
  if (home && (fullPath === home || fullPath.startsWith(home + "/"))) {
    return "~" + fullPath.slice(home.length);
  }
  return fullPath;
}

function canonicalJson(val) {
  if (Array.isArray(val)) {
    return "[" + val.map(canonicalJson).join(",") + "]";
  }
  if (val && typeof val === "object") {
    const keys = Object.keys(val).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(val[k])).join(",") + "}";
  }
  return JSON.stringify(val);
}

function atomicWriteUtf8(targetDir, fullPath, text) {
  fs.mkdirSync(targetDir, { recursive: true });
  const buf = Buffer.from(text, "utf8");
  const base = path.basename(fullPath);
  let tmpPath = "";
  let fd = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    const rand = crypto.randomBytes(6).toString("hex");
    const candidate = path.join(targetDir, `.${base}.tmp.${process.pid}.${rand}`);
    try {
      fd = fs.openSync(candidate, "wx", 0o600);
      tmpPath = candidate;
      break;
    } catch (err) {
      if (err && err.code === "EEXIST" && attempt < 7) continue;
      throw err;
    }
  }
  try {
    let offset = 0;
    while (offset < buf.length) {
      const written = fs.writeSync(fd, buf, offset, buf.length - offset, null);
      if (written <= 0) {
        throw new Error("写入临时文件失败");
      }
      offset += written;
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, fullPath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (_) {}
    }
    if (tmpPath) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch (_) {}
    }
    throw err;
  }
  return buf.length;
}

function toStr(val) {
  if (val === null || val === undefined) return "";
  if (typeof val === "string") return val;
  return String(val);
}

function handleBackupAppend(req) {
  const snap = req.snapshot;
  if (!isPlainObject(snap) || snap.format !== "tgs-backup" || !isPlainObject(snap.data)) {
    return { ok: false, error: "备份快照格式无效" };
  }

  const entry = {
    exportedAt: toStr(snap.exportedAt),
    app: toStr(snap.app),
    counts: isPlainObject(snap.counts) ? snap.counts : {},
    data: snap.data,
  };

  const backupDir = getBackupDir();
  const fullPath = path.join(backupDir, BACKUP_FILENAME);
  const displayPath = formatDisplayPath(fullPath);

  let history = [];
  let mode = "created";

  if (fs.existsSync(fullPath)) {
    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch (_) {
      return { ok: false, error: "默认目录下已有非本插件格式的 tab_group_rule_bak.json，已中止写入" };
    }
    if (!stat.isFile()) {
      return { ok: false, error: "默认目录下已有非本插件格式的 tab_group_rule_bak.json，已中止写入" };
    }

    let existing;
    try {
      existing = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    } catch (_) {
      return { ok: false, error: "默认目录下已有非本插件格式的 tab_group_rule_bak.json，已中止写入" };
    }

    if (!isPlainObject(existing) || existing.format !== "tgs-backup") {
      return { ok: false, error: "默认目录下已有非本插件格式的 tab_group_rule_bak.json，已中止写入" };
    }

    if (Array.isArray(existing.history)) {
      for (const item of existing.history) {
        if (isPlainObject(item) && isPlainObject(item.data)) {
          history.push(item);
        }
      }
    } else if (isPlainObject(existing.data)) {
      history.push({
        exportedAt: toStr(existing.exportedAt),
        app: toStr(existing.app),
        counts: isPlainObject(existing.counts) ? existing.counts : {},
        data: existing.data,
      });
    }

    if (history.length > 0 && canonicalJson(history[history.length - 1].data) === canonicalJson(entry.data)) {
      const last = history[history.length - 1];
      last.exportedAt = entry.exportedAt;
      last.app = entry.app;
      last.counts = entry.counts;
      mode = "updated-latest";
    } else {
      history.push(entry);
      if (history.length > MAX_HISTORY_ENTRIES) {
        history = history.slice(-MAX_HISTORY_ENTRIES);
      }
      mode = "appended";
    }
  } else {
    history = [entry];
    mode = "created";
  }

  const doc = {
    format: "tgs-backup",
    version: 1,
    app: entry.app,
    exportedAt: entry.exportedAt,
    counts: entry.counts,
    data: entry.data,
    history,
  };
  const outText = JSON.stringify(doc, null, 2) + "\n";
  let writtenBytes;
  try {
    writtenBytes = atomicWriteUtf8(backupDir, fullPath, outText);
  } catch (err) {
    return { ok: false, error: `写入备份失败: ${err.message}` };
  }

  return {
    ok: true,
    mode,
    file: BACKUP_FILENAME,
    path: displayPath,
    fullPath,
    totalEntries: history.length,
    bytes: writtenBytes,
  };
}

function handleBackupRead() {
  const backupDir = getBackupDir();
  const fullPath = path.join(backupDir, BACKUP_FILENAME);
  const displayPath = formatDisplayPath(fullPath);

  if (!fs.existsSync(fullPath)) {
    return { ok: false, notFound: true, error: "默认目录下未找到 tab_group_rule_bak.json" };
  }
  let stat;
  try {
    stat = fs.statSync(fullPath);
  } catch (err) {
    return { ok: false, error: `读取备份失败: ${err.message}` };
  }
  if (!stat.isFile()) {
    return { ok: false, notFound: true, error: "默认目录下未找到 tab_group_rule_bak.json" };
  }
  if (stat.size > MAX_BACKUP_READ_BYTES) {
    return { ok: false, error: "备份文件过大，请手动拖入恢复" };
  }

  let content;
  try {
    content = fs.readFileSync(fullPath, "utf8");
  } catch (err) {
    return { ok: false, error: `读取备份失败: ${err.message}` };
  }

  return {
    ok: true,
    file: BACKUP_FILENAME,
    path: displayPath,
    fullPath,
    content,
  };
}

function isValidRulesMap(obj) {
  if (!isPlainObject(obj)) return false;
  for (const hosts of Object.values(obj)) {
    if (!Array.isArray(hosts)) return false;
    for (const h of hosts) {
      if (typeof h !== "string") return false;
    }
  }
  return true;
}

function handleRulesAppend(req) {
  const rules = req.rules;
  if (!isValidRulesMap(rules)) {
    return { ok: false, error: "规则格式无效" };
  }

  const backupDir = getBackupDir();
  const fullPath = path.join(backupDir, RULES_FILENAME);
  const displayPath = formatDisplayPath(fullPath);

  const merged = {};
  const seen = {};
  let mode = "created";

  if (fs.existsSync(fullPath)) {
    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch (_) {
      return { ok: false, error: "默认目录下已有格式无效的 tab-group-rules.json，已中止写入" };
    }
    if (!stat.isFile()) {
      return { ok: false, error: "默认目录下已有格式无效的 tab-group-rules.json，已中止写入" };
    }

    let existing;
    try {
      existing = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    } catch (_) {
      return { ok: false, error: "默认目录下已有格式无效的 tab-group-rules.json，已中止写入" };
    }

    if (!isValidRulesMap(existing)) {
      return { ok: false, error: "默认目录下已有格式无效的 tab-group-rules.json，已中止写入" };
    }

    for (const [group, hosts] of Object.entries(existing)) {
      merged[group] = [...hosts];
      seen[group] = new Set(hosts.map((h) => h.toLowerCase()));
    }
    mode = "appended";
  }

  for (const [group, hosts] of Object.entries(rules)) {
    if (!(group in merged)) {
      merged[group] = [];
      seen[group] = new Set();
    }
    const groupSeen = seen[group];
    const groupList = merged[group];
    for (const h of hosts) {
      const key = h.toLowerCase();
      if (!groupSeen.has(key)) {
        groupSeen.add(key);
        groupList.push(h);
      }
    }
  }

  const ordered = {};
  const sortedKeys = Object.keys(merged).sort();
  let totalHosts = 0;
  for (const k of sortedKeys) {
    ordered[k] = merged[k];
    totalHosts += merged[k].length;
  }

  const outText = JSON.stringify(ordered, null, 2) + "\n";
  try {
    atomicWriteUtf8(backupDir, fullPath, outText);
  } catch (err) {
    return { ok: false, error: `写入规则失败: ${err.message}` };
  }

  return {
    ok: true,
    mode,
    file: RULES_FILENAME,
    path: displayPath,
    fullPath,
    groups: sortedKeys.length,
    hosts: totalHosts,
  };
}

function sendMsg(obj) {
  const payload = Buffer.from(JSON.stringify(obj), "utf8");
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(payload.length, 0);
  fs.writeSync(1, Buffer.concat([header, payload]));
}

function runUpdateSh(args) {
  const res = spawnSync("/usr/bin/env", ["bash", UPDATE_SH, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
  if (res.error) {
    return { res: null, err: `执行更新脚本失败: ${res.error.message}` };
  }
  const outText = (res.stdout || "").trim();
  const errText = (res.stderr || "").trim();
  if (outText) {
    try {
      const parsed = JSON.parse(outText);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && "ok" in parsed) {
        return { res: parsed, err: "" };
      }
    } catch (_) {}
  }
  return {
    res: null,
    err: errText || outText || `update.sh 执行失败 (退出码 ${res.status})`,
  };
}

function handleRequest(req) {
  if (!req || typeof req !== "object" || Array.isArray(req)) {
    return { ok: false, error: "无效请求" };
  }
  if (!fs.existsSync(MANIFEST_PATH)) {
    return { ok: false, error: "目标目录缺少 manifest.json" };
  }
  if (!fs.existsSync(UPDATE_SH)) {
    return { ok: false, error: "目标目录缺少 update.sh" };
  }

  const action = req.action;
  if (action === "ping") {
    const { res, err } = runUpdateSh(["--status", "--json", TARGET_DIR]);
    if (!res) return { ok: false, error: err };
    if (!res.ok) return { ok: false, error: String(res.error || "获取状态失败") };
    return {
      ok: true,
      bridgeVersion: 1,
      version: String(res.version || ""),
      targetDir: String(res.targetDir || TARGET_DIR),
      isGit: Boolean(res.isGit),
      autoEnabled: Boolean(res.autoEnabled),
    };
  }

  if (action === "update") {
    const args = ["--json"];
    if (req.force === true) args.push("--force");
    args.push(TARGET_DIR);
    const { res, err } = runUpdateSh(args);
    if (!res) return { ok: false, error: err };
    if (!res.ok) return { ok: false, error: String(res.error || "更新失败") };
    return {
      ok: true,
      updated: Boolean(res.updated),
      prevVersion: String(res.prevVersion || ""),
      newVersion: String(res.newVersion || ""),
      sha: String(res.sha || ""),
      message: String(res.message || ""),
    };
  }

  if (action === "set-auto") {
    if (typeof req.enabled !== "boolean") {
      return { ok: false, error: "无效请求: enabled 必须为布尔值" };
    }
    const flag = req.enabled ? "--auto" : "--unauto";
    const { res, err } = runUpdateSh([flag, "--json", TARGET_DIR]);
    if (!res) return { ok: false, error: err };
    if (!res.ok) return { ok: false, error: String(res.error || "设置自动更新失败") };
    return {
      ok: true,
      autoEnabled: Boolean("autoEnabled" in res ? res.autoEnabled : req.enabled),
      message: String(res.message || ""),
    };
  }

  if (action === "backup-append") {
    return handleBackupAppend(req);
  }

  if (action === "backup-read") {
    return handleBackupRead();
  }

  if (action === "rules-append") {
    return handleRulesAppend(req);
  }

  return { ok: false, error: "不支持的操作" };
}

function readExactFromFd(fd, n) {
  const buf = Buffer.allocUnsafe(n);
  let offset = 0;
  while (offset < n) {
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(fd, buf, offset, n - offset, null);
    } catch (e) {
      if (e.code === "EAGAIN" || e.code === "EINTR") continue;
      throw e;
    }
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  return buf.subarray(0, offset);
}

while (true) {
  const header = readExactFromFd(0, 4);
  if (header.length === 0) break;
  if (header.length < 4) {
    sendMsg({ ok: false, error: "无效请求" });
    break;
  }
  const msgLen = header.readUInt32LE(0);
  if (msgLen === 0 || msgLen > MAX_MSG_BYTES) {
    sendMsg({ ok: false, error: "无效请求" });
    break;
  }
  const payload = readExactFromFd(0, msgLen);
  if (payload.length < msgLen) {
    sendMsg({ ok: false, error: "无效请求" });
    break;
  }
  let req;
  try {
    req = JSON.parse(payload.toString("utf8"));
  } catch (_) {
    sendMsg({ ok: false, error: "无效请求" });
    continue;
  }
  if (!req || typeof req !== "object" || Array.isArray(req)) {
    sendMsg({ ok: false, error: "无效请求" });
    continue;
  }
  sendMsg(handleRequest(req));
}
'
    ;;

  perl)
    exec "$RUNTIME_BIN" -e '
use strict;
use warnings;
use utf8;
use JSON::PP;
use IPC::Open3;
use Symbol qw(gensym);
use File::Spec;
use File::Path qw(make_path);
use File::Basename qw(basename);
use File::Temp qw(tempfile);
use IO::Handle;
use Encode qw(decode encode);
use B qw(svref_2object);

binmode(STDIN, ":raw");
binmode(STDOUT, ":raw");
select(STDOUT);
$| = 1;

my $MAX_MSG_BYTES = 524288;
my $MAX_BACKUP_READ_BYTES = 850000;
my $MAX_HISTORY_ENTRIES = 50;
my $BACKUP_FILENAME = "tab_group_rule_bak.json";
my $RULES_FILENAME = "tab-group-rules.json";
my $TARGET_DIR_RAW = $ENV{"TGS_TARGET_DIR"} // "";
my $UPDATE_SH_RAW = "$TARGET_DIR_RAW/update.sh";
my $MANIFEST_PATH_RAW = "$TARGET_DIR_RAW/manifest.json";
my $TARGET_DIR = decode("UTF-8", $TARGET_DIR_RAW);
my $json = JSON::PP->new->utf8(1)->allow_nonref(0);
my $json_canon = JSON::PP->new->utf8(1)->canonical(1)->allow_nonref(1);
my $json_pretty = JSON::PP->new->utf8(1)->canonical(0)->allow_nonref(1)->indent(1)->indent_length(2)->space_after(1);
my $json_pretty_sorted = JSON::PP->new->utf8(1)->canonical(1)->indent(1)->indent_length(2)->space_after(1);

sub fs_path {
  my ($p) = @_;
  return encode("UTF-8", $p);
}

sub is_json_str {
  my ($v) = @_;
  return 0 if !defined($v) || ref($v);
  my $sv = svref_2object(\$v);
  return ($sv->FLAGS & B::SVp_POK()) ? 1 : 0;
}

sub to_str {
  my ($v) = @_;
  return "" unless defined($v);
  return $v if is_json_str($v);
  if (JSON::PP::is_bool($v)) {
    return $v ? "true" : "false";
  }
  return "" . $v;
}

sub get_home_dir_raw {
  my $home = $ENV{"HOME"};
  if (!defined($home) || $home eq "") {
    $home = eval { (getpwuid($<))[7] } // "";
  }
  $home =~ s{/+$}{} if defined($home) && length($home) > 1;
  return $home // "";
}

sub get_home_dir {
  return decode("UTF-8", get_home_dir_raw());
}

sub get_backup_dir {
  my $env_dir = $ENV{"TGS_BACKUP_DIR"};
  my $raw_bytes;
  if (defined($env_dir) && $env_dir ne "") {
    $raw_bytes = $env_dir;
  } else {
    my $home_raw = get_home_dir_raw();
    $raw_bytes = $home_raw ne "" ? "$home_raw/Downloads" : "Downloads";
  }
  my $abs_bytes = File::Spec->canonpath(File::Spec->rel2abs($raw_bytes));
  return decode("UTF-8", $abs_bytes);
}

sub format_display_path {
  my ($full_path) = @_;
  my $home = get_home_dir();
  if ($home ne "" && ($full_path eq $home || index($full_path, "$home/") == 0)) {
    return "~" . substr($full_path, length($home));
  }
  return $full_path;
}

sub atomic_write_bytes {
  my ($target_dir, $full_path, $bytes) = @_;
  my $fs_dir = fs_path($target_dir);
  my $fs_full = fs_path($full_path);
  make_path($fs_dir) unless -d $fs_dir;
  my $fs_base = basename($fs_full);
  my ($fh, $fs_tmp) = tempfile(".$fs_base.tmp.XXXXXX", DIR => $fs_dir, UNLINK => 0);
  eval {
    binmode($fh, ":raw");
    my $len = length($bytes);
    my $off = 0;
    while ($off < $len) {
      my $w = syswrite($fh, $bytes, $len - $off, $off);
      die "写入失败: $!" unless defined $w;
      $off += $w;
    }
    $fh->flush;
    eval { require POSIX; POSIX::fsync(fileno($fh)); };
    close($fh) or die "关闭失败: $!";
    $fh = undef;
    rename($fs_tmp, $fs_full) or die "替换文件失败: $!";
    1;
  } or do {
    my $err = $@;
    close($fh) if defined $fh;
    unlink($fs_tmp) if defined $fs_tmp && -e $fs_tmp;
    die $err;
  };
  return length($bytes);
}

sub read_file_bytes {
  my ($full_path) = @_;
  my $fs_full = fs_path($full_path);
  open(my $fh, "<:raw", $fs_full) or die "无法打开文件: $!";
  local $/;
  my $raw = <$fh>;
  close($fh);
  return $raw // "";
}

sub indent_json_value {
  my ($val, $indent_spaces) = @_;
  my $s = $json_pretty->encode($val);
  $s =~ s/\n\z//;
  if ($indent_spaces > 0) {
    my $pad = " " x $indent_spaces;
    $s =~ s/\n/\n$pad/g;
  }
  return $s;
}

sub encode_ordered_pairs {
  my ($pairs, $indent_spaces) = @_;
  my $pad = " " x $indent_spaces;
  my $inner_pad = " " x ($indent_spaces + 2);
  my @lines = ("{");
  for (my $i = 0; $i < @$pairs; $i++) {
    my ($k, $v, $is_raw_json) = @{$pairs->[$i]};
    my $k_json = $json_canon->encode($k);
    my $v_json = $is_raw_json ? $v : indent_json_value($v, $indent_spaces + 2);
    my $comma = ($i < @$pairs - 1) ? "," : "";
    push @lines, "${inner_pad}${k_json}: ${v_json}${comma}";
  }
  push @lines, "${pad}}";
  return join("\n", @lines);
}

sub encode_ordered_backup_doc {
  my ($entry, $history_ref) = @_;
  my @hist_blocks = ();
  for my $item (@$history_ref) {
    my $item_pairs = [
      ["exportedAt", $item->{"exportedAt"}, 0],
      ["app", $item->{"app"}, 0],
      ["counts", $item->{"counts"}, 0],
      ["data", $item->{"data"}, 0],
    ];
    push @hist_blocks, ("    " . encode_ordered_pairs($item_pairs, 4));
  }
  my $history_json = @hist_blocks ? ("[\n" . join(",\n", @hist_blocks) . "\n  ]") : "[]";
  my $doc_pairs = [
    ["format", "tgs-backup", 0],
    ["version", 1, 0],
    ["app", $entry->{"app"}, 0],
    ["exportedAt", $entry->{"exportedAt"}, 0],
    ["counts", $entry->{"counts"}, 0],
    ["data", $entry->{"data"}, 0],
    ["history", $history_json, 1],
  ];
  return encode_ordered_pairs($doc_pairs, 0) . "\n";
}

sub handle_backup_append {
  my ($req) = @_;
  my $snap = $req->{"snapshot"};
  if (ref($snap) ne "HASH" || !is_json_str($snap->{"format"}) || $snap->{"format"} ne "tgs-backup" || ref($snap->{"data"}) ne "HASH") {
    return { ok => JSON::PP::false, error => "备份快照格式无效" };
  }

  my $entry = {
    exportedAt => to_str($snap->{"exportedAt"}),
    app => to_str($snap->{"app"}),
    counts => (ref($snap->{"counts"}) eq "HASH") ? $snap->{"counts"} : {},
    data => $snap->{"data"},
  };

  my $backup_dir = get_backup_dir();
  my $full_path = "$backup_dir/$BACKUP_FILENAME";
  my $fs_full = fs_path($full_path);
  my $display_path = format_display_path($full_path);

  my @history = ();
  my $mode = "created";

  if (-e $fs_full) {
    if (!-f $fs_full) {
      return { ok => JSON::PP::false, error => "默认目录下已有非本插件格式的 tab_group_rule_bak.json，已中止写入" };
    }
    my $existing = eval { $json->decode(read_file_bytes($full_path)) };
    if ($@ || ref($existing) ne "HASH" || !is_json_str($existing->{"format"}) || $existing->{"format"} ne "tgs-backup") {
      return { ok => JSON::PP::false, error => "默认目录下已有非本插件格式的 tab_group_rule_bak.json，已中止写入" };
    }

    if (ref($existing->{"history"}) eq "ARRAY") {
      for my $item (@{$existing->{"history"}}) {
        if (ref($item) eq "HASH" && ref($item->{"data"}) eq "HASH") {
          push @history, $item;
        }
      }
    } elsif (ref($existing->{"data"}) eq "HASH") {
      push @history, {
        exportedAt => to_str($existing->{"exportedAt"}),
        app => to_str($existing->{"app"}),
        counts => (ref($existing->{"counts"}) eq "HASH") ? $existing->{"counts"} : {},
        data => $existing->{"data"},
      };
    }

    if (@history && $json_canon->encode($history[-1]->{"data"}) eq $json_canon->encode($entry->{"data"})) {
      $history[-1]->{"exportedAt"} = $entry->{"exportedAt"};
      $history[-1]->{"app"} = $entry->{"app"};
      $history[-1]->{"counts"} = $entry->{"counts"};
      $mode = "updated-latest";
    } else {
      push @history, $entry;
      if (@history > $MAX_HISTORY_ENTRIES) {
        @history = @history[-$MAX_HISTORY_ENTRIES .. -1];
      }
      $mode = "appended";
    }
  } else {
    @history = ($entry);
    $mode = "created";
  }

  my $out_bytes = encode_ordered_backup_doc($entry, \@history);
  $out_bytes .= "\n" unless $out_bytes =~ /\n\z/;

  my $written_bytes = eval { atomic_write_bytes($backup_dir, $full_path, $out_bytes) };
  if ($@) {
    return { ok => JSON::PP::false, error => "写入备份失败: $@" };
  }

  return {
    ok => JSON::PP::true,
    mode => $mode,
    file => $BACKUP_FILENAME,
    path => $display_path,
    fullPath => $full_path,
    totalEntries => scalar(@history),
    bytes => $written_bytes,
  };
}

sub handle_backup_read {
  my $backup_dir = get_backup_dir();
  my $full_path = "$backup_dir/$BACKUP_FILENAME";
  my $fs_full = fs_path($full_path);
  my $display_path = format_display_path($full_path);

  if (!-f $fs_full) {
    return { ok => JSON::PP::false, notFound => JSON::PP::true, error => "默认目录下未找到 tab_group_rule_bak.json" };
  }

  my $size = -s $fs_full;
  if (!defined($size)) {
    return { ok => JSON::PP::false, error => "读取备份失败: 无法获取文件大小" };
  }
  if ($size > $MAX_BACKUP_READ_BYTES) {
    return { ok => JSON::PP::false, error => "备份文件过大，请手动拖入恢复" };
  }

  my $content = eval {
    my $raw = read_file_bytes($full_path);
    decode("UTF-8", $raw, Encode::FB_CROAK());
  };
  if ($@) {
    return { ok => JSON::PP::false, error => "读取备份失败: $@" };
  }

  return {
    ok => JSON::PP::true,
    file => $BACKUP_FILENAME,
    path => $display_path,
    fullPath => $full_path,
    content => $content,
  };
}

sub is_valid_rules_map {
  my ($obj) = @_;
  return 0 unless ref($obj) eq "HASH";
  for my $hosts (values %$obj) {
    return 0 unless ref($hosts) eq "ARRAY";
    for my $h (@$hosts) {
      return 0 unless is_json_str($h);
    }
  }
  return 1;
}

sub handle_rules_append {
  my ($req) = @_;
  my $rules = $req->{"rules"};
  if (!is_valid_rules_map($rules)) {
    return { ok => JSON::PP::false, error => "规则格式无效" };
  }

  my $backup_dir = get_backup_dir();
  my $full_path = "$backup_dir/$RULES_FILENAME";
  my $fs_full = fs_path($full_path);
  my $display_path = format_display_path($full_path);

  my %merged = ();
  my %seen = ();
  my $mode = "created";

  if (-e $fs_full) {
    if (!-f $fs_full) {
      return { ok => JSON::PP::false, error => "默认目录下已有格式无效的 tab-group-rules.json，已中止写入" };
    }
    my $existing = eval { $json->decode(read_file_bytes($full_path)) };
    if ($@ || !is_valid_rules_map($existing)) {
      return { ok => JSON::PP::false, error => "默认目录下已有格式无效的 tab-group-rules.json，已中止写入" };
    }
    for my $group (keys %$existing) {
      my @list = @{$existing->{$group}};
      $merged{$group} = \@list;
      $seen{$group} = { map { lc($_) => 1 } @list };
    }
    $mode = "appended";
  }

  for my $group (keys %$rules) {
    if (!exists $merged{$group}) {
      $merged{$group} = [];
      $seen{$group} = {};
    }
    my $group_seen = $seen{$group};
    my $group_list = $merged{$group};
    for my $h (@{$rules->{$group}}) {
      my $key = lc($h);
      if (!$group_seen->{$key}) {
        $group_seen->{$key} = 1;
        push @$group_list, $h;
      }
    }
  }

  my $out_bytes = $json_pretty_sorted->encode(\%merged);
  $out_bytes .= "\n" unless $out_bytes =~ /\n\z/;

  eval { atomic_write_bytes($backup_dir, $full_path, $out_bytes) };
  if ($@) {
    return { ok => JSON::PP::false, error => "写入规则失败: $@" };
  }

  my $total_hosts = 0;
  $total_hosts += scalar(@$_) for values %merged;

  return {
    ok => JSON::PP::true,
    mode => $mode,
    file => $RULES_FILENAME,
    path => $display_path,
    fullPath => $full_path,
    groups => scalar(keys %merged),
    hosts => $total_hosts,
  };
}

sub read_exact {
  my ($fh, $n) = @_;
  my $buf = "";
  while (length($buf) < $n) {
    my $chunk = "";
    my $got = sysread($fh, $chunk, $n - length($buf));
    if (!defined $got) {
      next if $!{EINTR};
      last;
    }
    last if $got == 0;
    $buf .= $chunk;
  }
  return $buf;
}

sub send_msg {
  my ($obj) = @_;
  my $data = $json->encode($obj);
  syswrite(STDOUT, pack("V", length($data)) . $data);
}

sub run_update_sh {
  my (@args) = @_;
  open(my $devnull, "<", "/dev/null") or return (undef, "无法打开 /dev/null");
  my $err_fh = gensym;
  my ($out_text, $err_text, $rc) = ("", "", 1);
  eval {
    my $pid = open3("<&" . fileno($devnull), my $out_fh, $err_fh, "/usr/bin/env", "bash", $UPDATE_SH_RAW, @args);
    local $/;
    $out_text = <$out_fh> // "";
    $err_text = <$err_fh> // "";
    close($out_fh);
    close($err_fh);
    waitpid($pid, 0);
    $rc = $? >> 8;
    1;
  };
  my $eval_err = $@;
  close($devnull);
  return (undef, "执行更新脚本失败: $eval_err") if $eval_err;

  $out_text =~ s/^\s+|\s+$//g;
  $err_text =~ s/^\s+|\s+$//g;
  if ($out_text ne "") {
    my $parsed = eval { $json->decode($out_text) };
    if (ref($parsed) eq "HASH" && exists $parsed->{"ok"}) {
      return ($parsed, "");
    }
  }
  my $msg = $err_text ne "" ? $err_text : ($out_text ne "" ? $out_text : "update.sh 执行失败 (退出码 $rc)");
  return (undef, $msg);
}

sub handle_request {
  my ($req) = @_;
  return { ok => JSON::PP::false, error => "无效请求" } unless ref($req) eq "HASH";
  return { ok => JSON::PP::false, error => "目标目录缺少 manifest.json" } unless -f $MANIFEST_PATH_RAW;
  return { ok => JSON::PP::false, error => "目标目录缺少 update.sh" } unless -f $UPDATE_SH_RAW;

  my $action = $req->{"action"};
  if (defined $action && $action eq "ping") {
    my ($res, $err) = run_update_sh("--status", "--json", $TARGET_DIR_RAW);
    return { ok => JSON::PP::false, error => $err } unless defined $res;
    return { ok => JSON::PP::false, error => ($res->{"error"} // "获取状态失败") } unless $res->{"ok"};
    return {
      ok => JSON::PP::true,
      bridgeVersion => 1,
      version => "" . ($res->{"version"} // ""),
      targetDir => "" . ($res->{"targetDir"} // $TARGET_DIR),
      isGit => ($res->{"isGit"} ? JSON::PP::true : JSON::PP::false),
      autoEnabled => ($res->{"autoEnabled"} ? JSON::PP::true : JSON::PP::false),
    };
  }

  if (defined $action && $action eq "update") {
    my @args = ("--json");
    if (exists $req->{"force"} && JSON::PP::is_bool($req->{"force"}) && $req->{"force"}) {
      push @args, "--force";
    }
    push @args, $TARGET_DIR_RAW;
    my ($res, $err) = run_update_sh(@args);
    return { ok => JSON::PP::false, error => $err } unless defined $res;
    return { ok => JSON::PP::false, error => ($res->{"error"} // "更新失败") } unless $res->{"ok"};
    return {
      ok => JSON::PP::true,
      updated => ($res->{"updated"} ? JSON::PP::true : JSON::PP::false),
      prevVersion => "" . ($res->{"prevVersion"} // ""),
      newVersion => "" . ($res->{"newVersion"} // ""),
      sha => "" . ($res->{"sha"} // ""),
      message => "" . ($res->{"message"} // ""),
    };
  }

  if (defined $action && $action eq "set-auto") {
    my $enabled = $req->{"enabled"};
    unless (defined $enabled && JSON::PP::is_bool($enabled)) {
      return { ok => JSON::PP::false, error => "无效请求: enabled 必须为布尔值" };
    }
    my $flag = $enabled ? "--auto" : "--unauto";
    my ($res, $err) = run_update_sh($flag, "--json", $TARGET_DIR_RAW);
    return { ok => JSON::PP::false, error => $err } unless defined $res;
    return { ok => JSON::PP::false, error => ($res->{"error"} // "设置自动更新失败") } unless $res->{"ok"};
    my $ae = exists $res->{"autoEnabled"} ? $res->{"autoEnabled"} : $enabled;
    return {
      ok => JSON::PP::true,
      autoEnabled => ($ae ? JSON::PP::true : JSON::PP::false),
      message => "" . ($res->{"message"} // ""),
    };
  }

  if (defined $action && $action eq "backup-append") {
    return handle_backup_append($req);
  }

  if (defined $action && $action eq "backup-read") {
    return handle_backup_read();
  }

  if (defined $action && $action eq "rules-append") {
    return handle_rules_append($req);
  }

  return { ok => JSON::PP::false, error => "不支持的操作" };
}

while (1) {
  my $header = read_exact(*STDIN, 4);
  last if length($header) == 0;
  if (length($header) < 4) {
    send_msg({ ok => JSON::PP::false, error => "无效请求" });
    last;
  }
  my $msg_len = unpack("V", $header);
  if ($msg_len == 0 || $msg_len > $MAX_MSG_BYTES) {
    send_msg({ ok => JSON::PP::false, error => "无效请求" });
    last;
  }
  my $payload = read_exact(*STDIN, $msg_len);
  if (length($payload) < $msg_len) {
    send_msg({ ok => JSON::PP::false, error => "无效请求" });
    last;
  }
  my $req = eval { $json->decode($payload) };
  if ($@ || ref($req) ne "HASH") {
    send_msg({ ok => JSON::PP::false, error => "无效请求" });
    next;
  }
  send_msg(handle_request($req));
}
'
    ;;
esac
