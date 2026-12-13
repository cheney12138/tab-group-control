// features/updater.js: 版本检查、原地更新脚本指引与一键重载扩展
import { showToast } from '../core/dom.js';
import { relativeTime } from '../core/format.js';
import { IS_MAC } from '../core/platform.js';

export const UPDATE_REPO_URL = 'https://github.com/cheney12138/tab-group-control';
export const UPDATE_MANIFEST_URL = 'https://raw.githubusercontent.com/cheney12138/tab-group-control/main/manifest.json';
const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const UPDATE_FETCH_TIMEOUT_MS = 5000;
const REMOTE_UPDATE_CMD = `curl -fsSL https://raw.githubusercontent.com/cheney12138/tab-group-control/main/update.sh | bash -s -- <扩展目录>`;

/**
 * 逐段比较点分版本号（非法段按 0 处理）。
 * @param {string} a
 * @param {string} b
 * @returns {number} 1 | 0 | -1
 */
export function compareVersions(a, b) {
  const segs = (v) => String(v ?? '')
    .trim()
    .replace(/^v/i, '')
    .split('.')
    .map((p) => (/^\d+$/.test(p.trim()) ? Number(p.trim()) : 0));
  const pa = segs(a);
  const pb = segs(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

async function fetchRemoteManifestUpdate() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPDATE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(UPDATE_MANIFEST_URL, { cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const remote = await res.json();
    const latestVersion = typeof remote?.version === 'string' ? remote.version.trim() : '';
    if (!latestVersion) throw new Error('无效版本号');
    const curVersion = chrome.runtime.getManifest().version;
    const state = {
      checkedAt: Date.now(),
      latestVersion,
      hasUpdate: compareVersions(latestVersion, curVersion) > 0,
    };
    await chrome.storage.local.set({ updateState: state });
    return { ok: true, state };
  } catch (e) {
    return {
      ok: false,
      error: e?.name === 'AbortError' ? '请求超时' : String(e?.message || e),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function triggerUpdateCheck({ force = false } = {}) {
  let resp = null;
  try {
    resp = await chrome.runtime.sendMessage({ type: 'check-update', force });
  } catch {
    resp = null;
  }
  if (resp && typeof resp.ok === 'boolean') {
    return resp;
  }
  if (force) {
    return fetchRemoteManifestUpdate();
  }
  return null;
}

function formatCheckedTime(ts) {
  const rel = relativeTime(ts);
  if (!rel) return '';
  return ` · ${rel}检查`;
}

let lastSilentCheckAt = 0;

/**
 * 读取本地缓存的更新状态并刷新设置面板 UI；
 * 若开启自动检查且超过 24 小时（或尚未检查），静默发一次检查消息。
 */
export async function refreshUpdateStatus({ allowSilentCheck = true } = {}) {
  const dot = document.getElementById('updateDot');
  const tabDot = document.getElementById('funcUpdateDot');
  const openBtn = document.getElementById('openUpdateBtn');
  const label = document.getElementById('updateStateLabel');

  const curVer = chrome.runtime.getManifest().version;
  let stored = {};
  try {
    stored = await chrome.storage.local.get(['updateState', 'autoCheckUpdateEnabled']);
  } catch {
    stored = {};
  }

  const autoEnabled = stored?.autoCheckUpdateEnabled !== false;
  const state = stored?.updateState && typeof stored.updateState === 'object' ? stored.updateState : null;
  const hasNew = !!(state?.latestVersion && state?.hasUpdate && compareVersions(state.latestVersion, curVer) > 0);

  dot?.classList.toggle('show', hasNew);
  tabDot?.classList.toggle('show', hasNew);

  if (openBtn) {
    openBtn.textContent = hasNew ? `更新到 v${state.latestVersion}` : '更新脚本…';
    openBtn.classList.toggle('is-primary', hasNew);
  }
  if (label) {
    if (hasNew) {
      label.textContent = `当前 v${curVer} · 发现新版本 v${state.latestVersion}`;
    } else if (state?.checkedAt && state?.latestVersion) {
      label.textContent = `当前 v${curVer} · 已是最新${formatCheckedTime(state.checkedAt)}`;
    } else {
      label.textContent = `当前 v${curVer} · 尚未检查`;
    }
  }

  const stale = !state?.checkedAt || (Date.now() - state.checkedAt >= UPDATE_CHECK_INTERVAL_MS);
  if (allowSilentCheck && autoEnabled && stale && Date.now() - lastSilentCheckAt > 60 * 1000) {
    lastSilentCheckAt = Date.now();
    chrome.runtime.sendMessage({ type: 'check-update', force: false }).catch(() => {});
  }

  return { curVer, state, hasNew, autoEnabled };
}

// ---------------------------------------------------------------------------
// 面板内就地更新弹层（单例）
// ---------------------------------------------------------------------------
let updateLayer = null;

export function isUpdateModalOpen() {
  return !!updateLayer;
}

export function closeUpdateModal() {
  if (!updateLayer) return;
  updateLayer.remove();
  updateLayer = null;
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 降级 execCommand
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

const OS_COMMANDS = {
  unix: {
    manual: 'bash update.sh',
    remote: REMOTE_UPDATE_CMD,
    auto: 'bash update.sh --auto',
    manualNote: '若不在扩展目录可先 cd <扩展目录>，或一键远程执行：',
    autoNote: '每 6 小时后台静默检查并原地覆盖（--unauto 取消）：',
  },
  win: {
    manual: 'powershell -ExecutionPolicy Bypass -File .\\update.ps1',
    remote: '',
    auto: 'powershell -ExecutionPolicy Bypass -File .\\update.ps1 -Auto',
    manualNote: '在扩展目录终端中运行上述命令即可原地拉取覆盖。',
    autoNote: '每 6 小时后台静默检查并原地覆盖（-Unauto 取消）：',
  },
};

export async function openUpdateModal() {
  if (updateLayer) return;

  const curVer = chrome.runtime.getManifest().version;
  let state = null;
  try {
    const stored = await chrome.storage.local.get('updateState');
    state = stored?.updateState || null;
  } catch {
    state = null;
  }
  const hasNew = !!(state?.latestVersion && state?.hasUpdate && compareVersions(state.latestVersion, curVer) > 0);
  const verBadge = hasNew ? `v${curVer} → v${state.latestVersion}` : `v${curVer}`;

  const layer = document.createElement('div');
  layer.className = 'update-modal-layer';
  layer.setAttribute('role', 'dialog');
  layer.setAttribute('aria-modal', 'true');
  layer.setAttribute('aria-label', '版本更新与重载');

  const card = document.createElement('div');
  card.className = 'update-modal-card';
  card.setAttribute('tabindex', '-1');
  card.innerHTML = `
    <div class="update-modal-head">
      <div class="update-modal-title-wrap">
        <span class="update-modal-title">更新扩展</span>
        <span class="update-ver-pill">${verBadge}</span>
      </div>
      <div class="update-modal-head-right">
        <div class="update-os-tabs" role="tablist" aria-label="系统命令切换">
          <button type="button" class="update-os-tab" data-os="unix">macOS / Linux</button>
          <button type="button" class="update-os-tab" data-os="win">Windows</button>
        </div>
        <button type="button" class="update-modal-close" title="关闭 (Esc)" aria-label="关闭">✕</button>
      </div>
    </div>
    <div class="update-step-label">1. 复制并在扩展目录终端运行原地更新脚本</div>
    <div class="update-cmd-box">
      <code class="update-cmd-code" data-cmd="manual"></code>
      <button type="button" class="update-copy-btn" data-copy="manual">复制</button>
    </div>
    <div class="update-cmd-sub" data-note="manual"></div>
    <div class="update-cmd-box update-cmd-box-sub" data-remote-wrap>
      <code class="update-cmd-code" data-cmd="remote"></code>
      <button type="button" class="update-copy-btn" data-copy="remote">复制</button>
    </div>
    <div class="update-auto-section">
      <div class="update-auto-head">
        <span class="update-auto-title">开启本机自动定时更新（<code>--auto</code>）</span>
        <span class="update-auto-sub" data-note="auto"></span>
      </div>
      <div class="update-cmd-box">
        <code class="update-cmd-code" data-cmd="auto"></code>
        <button type="button" class="update-copy-btn" data-copy="auto">复制</button>
      </div>
    </div>
    <div class="update-step-label update-step-reload">2. 脚本更新完成后，点击下方「重载扩展」立即生效</div>
    <div class="update-modal-actions">
      <button type="button" class="update-btn-ghost update-repo-btn">GitHub 仓库</button>
      <span style="flex:1"></span>
      <button type="button" class="update-btn-ghost update-close-btn">关闭</button>
      <button type="button" class="update-btn-primary update-reload-btn">重载扩展</button>
    </div>
  `;

  layer.appendChild(card);
  const host = document.getElementById('settingsPanel') || document.body;
  host.appendChild(layer);
  updateLayer = layer;

  let currentOs = IS_MAC ? 'unix' : 'win';
  const manualCode = card.querySelector('[data-cmd="manual"]');
  const remoteCode = card.querySelector('[data-cmd="remote"]');
  const remoteWrap = card.querySelector('[data-remote-wrap]');
  const autoCode = card.querySelector('[data-cmd="auto"]');
  const manualNote = card.querySelector('[data-note="manual"]');
  const autoNote = card.querySelector('[data-note="auto"]');
  const osBtns = [...card.querySelectorAll('.update-os-tab')];

  const renderOs = (os) => {
    currentOs = os === 'win' ? 'win' : 'unix';
    const spec = OS_COMMANDS[currentOs];
    manualCode.textContent = spec.manual;
    autoCode.textContent = spec.auto;
    manualNote.textContent = spec.manualNote;
    autoNote.textContent = spec.autoNote;
    if (spec.remote) {
      remoteWrap.hidden = false;
      remoteCode.textContent = spec.remote;
    } else {
      remoteWrap.hidden = true;
      remoteCode.textContent = '';
    }
    osBtns.forEach((btn) => btn.classList.toggle('active', btn.dataset.os === currentOs));
  };
  renderOs(currentOs);

  osBtns.forEach((btn) => {
    btn.addEventListener('click', () => renderOs(btn.dataset.os));
  });

  card.querySelectorAll('.update-copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const kind = btn.dataset.copy;
      const text = OS_COMMANDS[currentOs]?.[kind] || '';
      if (!text) return;
      await copyText(text);
      showToast('已复制更新命令');
    });
  });

  card.querySelector('.update-repo-btn').addEventListener('click', () => {
    chrome.tabs.create({ url: UPDATE_REPO_URL }).catch(() => {});
  });
  card.querySelector('.update-close-btn').addEventListener('click', closeUpdateModal);
  card.querySelector('.update-modal-close').addEventListener('click', closeUpdateModal);
  card.querySelector('.update-reload-btn').addEventListener('click', () => {
    chrome.runtime.reload();
  });

  layer.addEventListener('click', (e) => {
    if (e.target === layer) closeUpdateModal();
  });
  layer.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeUpdateModal();
    }
  });

  card.focus();
}

export function initUpdater() {
  const optAuto = document.getElementById('optAutoCheckUpdate');
  const checkBtn = document.getElementById('checkUpdateBtn');
  const openBtn = document.getElementById('openUpdateBtn');
  if (!optAuto && !checkBtn && !openBtn) return;

  if (optAuto) {
    chrome.storage.local.get('autoCheckUpdateEnabled')
      .then((stored) => {
        optAuto.checked = stored?.autoCheckUpdateEnabled !== false;
      })
      .catch(() => {
        optAuto.checked = true;
      });

    optAuto.addEventListener('change', async () => {
      const enabled = optAuto.checked;
      await chrome.storage.local.set({ autoCheckUpdateEnabled: enabled }).catch(() => {});
      showToast(enabled ? '已开启自动检查更新' : '已关闭自动检查更新');
      if (enabled) {
        try {
          const stored = await chrome.storage.local.get('updateState');
          const checkedAt = stored?.updateState?.checkedAt || 0;
          if (!checkedAt || (Date.now() - checkedAt >= UPDATE_CHECK_INTERVAL_MS)) {
            chrome.runtime.sendMessage({ type: 'check-update', force: false }).catch(() => {});
          }
        } catch {
          // 静默忽略
        }
      }
    });
  }

  if (checkBtn) {
    checkBtn.addEventListener('click', async () => {
      const prevText = checkBtn.textContent;
      checkBtn.disabled = true;
      checkBtn.textContent = '检查中…';
      try {
        const res = await triggerUpdateCheck({ force: true });
        await refreshUpdateStatus({ allowSilentCheck: false });
        if (res?.ok && res.state?.latestVersion) {
          const curVer = chrome.runtime.getManifest().version;
          if (res.state.hasUpdate && compareVersions(res.state.latestVersion, curVer) > 0) {
            showToast(`发现新版本 v${res.state.latestVersion}`);
          } else {
            showToast(`当前已是最新版本 v${curVer}`);
          }
        } else {
          showToast('检查失败，请检查网络');
        }
      } catch {
        showToast('检查失败，请检查网络');
      } finally {
        checkBtn.disabled = false;
        checkBtn.textContent = prevText;
      }
    });
  }

  if (openBtn) {
    openBtn.addEventListener('click', () => {
      openUpdateModal().catch(() => {});
    });
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if ('autoCheckUpdateEnabled' in changes && optAuto) {
      optAuto.checked = changes.autoCheckUpdateEnabled.newValue !== false;
    }
    if ('updateState' in changes) {
      refreshUpdateStatus({ allowSilentCheck: false }).catch(() => {});
    }
  });

  refreshUpdateStatus({ allowSilentCheck: false }).catch(() => {});
}
