// features/updater.js: 版本检查、本机更新桥一键更新、原地更新脚本指引与重载扩展
import { showToast } from '../core/dom.js';
import { relativeTime, escapeHtml } from '../core/format.js';
import { IS_MAC } from '../core/platform.js';

const SAFE_VER_RE = /^\d+(?:\.\d+){1,3}(?:-[0-9A-Za-z.-]+)?$/;
function sanitizeVersion(v) {
  const s = String(v || '').trim();
  return SAFE_VER_RE.test(s) ? s : '';
}

export const UPDATE_REPO_URL = 'https://github.com/cheney12138/tab-group-control';
export const UPDATE_MANIFEST_URL = 'https://raw.githubusercontent.com/cheney12138/tab-group-control/main/manifest.json';
export const NATIVE_HOST_NAME = 'com.cheney12138.tab_group_search.updater';

const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const UPDATE_FETCH_TIMEOUT_MS = 5000;
const DISK_POLL_INTERVAL_MS = 2000;
const UNIX_UPDATE_URL = 'https://raw.githubusercontent.com/cheney12138/tab-group-control/main/update.sh';
const WIN_UPDATE_URL = 'https://raw.githubusercontent.com/cheney12138/tab-group-control/main/update.ps1';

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

/**
 * 根据扩展 ID 生成 macOS/Linux 与 Windows 更新/建桥命令（不含目录占位符）。
 * @param {string} [extId]
 */
export function buildUpdateCommands(extId) {
  const rawId = extId === undefined ? (globalThis.chrome?.runtime?.id || '') : extId;
  const cleanId = typeof rawId === 'string'
    ? rawId.trim().replace(/[^a-zA-Z0-9_-]/g, '')
    : '';
  const unixEntry = `curl -fsSL ${UNIX_UPDATE_URL} | bash -s --`;
  const winEntry = `& ([scriptblock]::Create((irm ${WIN_UPDATE_URL})))`;
  const unixIdFlag = cleanId ? ` --id ${cleanId}` : '';
  const winIdFlag = cleanId ? ` -Id ${cleanId}` : '';

  return {
    unix: {
      bridge: `${unixEntry} --install-bridge${unixIdFlag}`,
      remote: cleanId ? `${unixEntry} --id ${cleanId}` : `curl -fsSL ${UNIX_UPDATE_URL} | bash`,
      auto: `${unixEntry}${unixIdFlag} --auto`,
      uninstall: `${unixEntry} --uninstall-bridge`,
      manual: 'bash update.sh',
    },
    win: {
      bridge: `${winEntry} -InstallBridge${winIdFlag}`,
      remote: `${winEntry}${winIdFlag}`,
      auto: `${winEntry}${winIdFlag} -Auto`,
      uninstall: `${winEntry} -UninstallBridge`,
      manual: 'powershell -ExecutionPolicy Bypass -File .\\update.ps1',
    },
  };
}

/**
 * 读取扩展磁盘目录上最新 manifest.json 的版本号（失败静默返回空串）。
 * @returns {Promise<string>}
 */
export async function readDiskVersion() {
  try {
    const url = globalThis.chrome?.runtime?.getURL?.('manifest.json');
    if (!url) return '';
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return '';
    const data = await res.json();
    return typeof data?.version === 'string' ? data.version.trim() : '';
  } catch {
    return '';
  }
}

export async function hasNativePermission() {
  try {
    const perms = globalThis.chrome?.permissions;
    if (perms?.contains) {
      return !!(await perms.contains({ permissions: ['nativeMessaging'] }));
    }
    const manifestPerms = globalThis.chrome?.runtime?.getManifest?.()?.permissions;
    return Array.isArray(manifestPerms) && manifestPerms.includes('nativeMessaging');
  } catch {
    return false;
  }
}

export async function requestNativePermission() {
  try {
    const perms = globalThis.chrome?.permissions;
    if (!perms?.request) return false;
    return !!(await perms.request({ permissions: ['nativeMessaging'] }));
  } catch {
    return false;
  }
}

/**
 * 安全发送 Native Messaging 请求，确保超时与异常下不产生 unhandled rejection 或 console.error。
 * @param {object} payload
 * @param {number} [timeoutMs]
 */
export async function sendNative(payload, timeoutMs = 4000) {
  const fn = globalThis.chrome?.runtime?.sendNativeMessage;
  if (typeof fn !== 'function') {
    return { ok: false, unavailable: true, error: '当前环境不支持本机通信' };
  }
  let timer = null;
  try {
    const nativePromise = Promise.resolve(fn.call(chrome.runtime, NATIVE_HOST_NAME, payload));
    // 防止超时先返回后底层 Promise 延迟 reject 触发 unhandledrejection
    nativePromise.catch(() => {});
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => {
        resolve({ ok: false, error: '连接本地更新桥超时' });
      }, timeoutMs);
    });
    const res = await Promise.race([nativePromise, timeoutPromise]);
    if (!res || typeof res !== 'object') {
      return { ok: false, error: '本地更新桥返回格式异常' };
    }
    return res;
  } catch (e) {
    const msg = String(e?.message || e || '本机通信失败');
    const unavailable = /not found|forbidden|exited|disconnected|permission/i.test(msg);
    return { ok: false, unavailable, error: msg };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function probeBridge() {
  const permissionGranted = await hasNativePermission();
  if (!permissionGranted) {
    return { connected: false, permissionGranted: false };
  }
  const res = await sendNative({ action: 'ping' }, 2500);
  if (res?.ok) {
    return { ...res, connected: true, permissionGranted: true };
  }
  return {
    connected: false,
    permissionGranted: true,
    error: res?.error || '',
    unavailable: !!res?.unavailable,
  };
}

function formatCompactPath(p) {
  if (!p || typeof p !== 'string') return '';
  return p
    .replace(/^\/Users\/[^/]+(?=\/|$)/, '~')
    .replace(/^\/home\/[^/]+(?=\/|$)/, '~')
    .replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~');
}

async function fetchRemoteManifestUpdate() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPDATE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(UPDATE_MANIFEST_URL, { cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const remote = await res.json();
    const latestVersion = sanitizeVersion(remote?.version);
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
 * 读取本地缓存的更新状态与磁盘版本号并刷新设置面板 UI；
 * 若开启自动检查且超过 24 小时（或尚未检查），静默发一次检查消息。
 */
export async function refreshUpdateStatus({ allowSilentCheck = true } = {}) {
  const dot = document.getElementById('updateDot');
  const tabDot = document.getElementById('funcUpdateDot');
  const gearBtn = document.getElementById('settingsBtn');
  const openBtn = document.getElementById('openUpdateBtn');
  const label = document.getElementById('updateStateLabel');

  const curVer = sanitizeVersion(chrome.runtime.getManifest().version);
  const [stored, rawDiskVer] = await Promise.all([
    chrome.storage.local.get(['updateState', 'autoCheckUpdateEnabled']).catch(() => ({})),
    readDiskVersion(),
  ]);

  const autoEnabled = stored?.autoCheckUpdateEnabled !== false;
  const state = stored?.updateState && typeof stored.updateState === 'object' ? stored.updateState : null;
  const diskVer = sanitizeVersion(rawDiskVer);
  const latestVer = sanitizeVersion(state?.latestVersion);
  const diskReady = !!(diskVer && compareVersions(diskVer, curVer) > 0);
  const hasNew = !!(latestVer && state?.hasUpdate && compareVersions(latestVer, curVer) > 0);
  const showDot = diskReady || hasNew;

  dot?.classList.toggle('show', showDot);
  tabDot?.classList.toggle('show', showDot);
  if (gearBtn) {
    gearBtn.classList.toggle('has-update', showDot);
    const gearTitle = diskReady
      ? `设置 · 本地已更新至 v${diskVer}，点击重载生效`
      : (hasNew ? `设置 · 发现新版本 v${latestVer}` : '设置');
    gearBtn.title = gearTitle;
    gearBtn.setAttribute('aria-label', gearTitle);
  }

  if (openBtn) {
    if (diskReady) {
      openBtn.textContent = `重载到 v${diskVer}`;
      openBtn.classList.toggle('is-primary', true);
    } else if (hasNew) {
      openBtn.textContent = `更新到 v${latestVer}`;
      openBtn.classList.toggle('is-primary', true);
    } else {
      openBtn.textContent = '一键更新…';
      openBtn.classList.toggle('is-primary', false);
    }
  }
  if (label) {
    if (diskReady) {
      label.textContent = `当前 v${curVer} · 磁盘已就绪 v${diskVer}（待重载）`;
    } else if (hasNew) {
      label.textContent = `当前 v${curVer} · 发现新版本 v${latestVer}`;
    } else if (state?.checkedAt && latestVer) {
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

  return { curVer, state, hasNew, diskVer, diskReady, autoEnabled };
}

// ---------------------------------------------------------------------------
// 面板内就地更新弹层（单例）
// ---------------------------------------------------------------------------
let updateLayer = null;
let updateModalOpening = false;
let diskPollTimer = null;

export function isUpdateModalOpen() {
  return !!updateLayer;
}

export function closeUpdateModal() {
  if (diskPollTimer) {
    clearInterval(diskPollTimer);
    diskPollTimer = null;
  }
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

function cmdBoxHtml(kind) {
  return `
    <div class="update-cmd-box">
      <code class="update-cmd-code" data-cmd="${kind}"></code>
      <button type="button" class="update-copy-btn" data-copy="${kind}">复制</button>
    </div>
  `;
}

export async function openUpdateModal() {
  if (updateLayer || updateModalOpening) return;
  updateModalOpening = true;
  try {
  const curVer = sanitizeVersion(chrome.runtime.getManifest().version);
  const [stored, initialDiskVer, permGranted] = await Promise.all([
    chrome.storage.local.get('updateState').catch(() => ({})),
    readDiskVersion(),
    hasNativePermission(),
  ]);
  // 已授权本机通信时做 220ms 快速预探测，绝大多数情况首帧即直出「一键更新」态，避免先闪引导态再跳动
  let pendingBridgePromise = null;
  let initialBridge = { connected: false, permissionGranted: permGranted };
  if (permGranted) {
    pendingBridgePromise = probeBridge().catch(() => ({ connected: false, permissionGranted: true }));
    const fastBridge = await Promise.race([
      pendingBridgePromise,
      new Promise((resolve) => setTimeout(() => resolve(null), 220)),
    ]);
    if (fastBridge) {
      initialBridge = fastBridge;
      pendingBridgePromise = null;
    }
  }
  const state = stored?.updateState && typeof stored.updateState === 'object' ? stored.updateState : null;
  const latestVer = sanitizeVersion(state?.latestVersion);
  const hasNew = !!(latestVer && state?.hasUpdate && compareVersions(latestVer, curVer) > 0);
  let diskVer = sanitizeVersion(initialDiskVer);
  let diskReady = !!(diskVer && compareVersions(diskVer, curVer) > 0);
  const targetVer = diskReady ? diskVer : (hasNew ? latestVer : '');
  const verBadge = targetVer ? `v${curVer} → v${targetVer}` : `v${curVer}`;
  const cmds = buildUpdateCommands(chrome.runtime?.id);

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
        <span class="update-ver-pill">${escapeHtml(verBadge)}</span>
      </div>
      <div class="update-modal-head-right">
        <div class="update-os-tabs" role="tablist" aria-label="系统命令切换">
          <button type="button" class="update-os-tab" data-os="unix">macOS / Linux</button>
          <button type="button" class="update-os-tab" data-os="win">Windows</button>
        </div>
        <button type="button" class="update-modal-close" title="关闭 (Esc)" aria-label="关闭">✕</button>
      </div>
    </div>
    <div class="update-disk-banner"${diskReady ? '' : ' hidden'}>
      <span class="update-disk-text">${diskReady ? `本地文件已更新至 v${escapeHtml(diskVer)}` : ''}</span>
      <button type="button" class="update-btn-primary update-disk-reload-btn">立即重载生效</button>
    </div>
    <div class="update-bridge-box"></div>
    <div data-setup-extra></div>
    <div class="update-modal-actions">
      <button type="button" class="update-btn-ghost update-repo-btn">GitHub 仓库</button>
      <span style="flex:1"></span>
      <button type="button" class="update-btn-ghost update-close-btn">关闭</button>
      <button type="button" class="update-btn-primary update-reload-btn">重载扩展</button>
    </div>
  `;

  layer.appendChild(card);
  document.body.appendChild(layer);
  updateLayer = layer;

  let currentOs = IS_MAC ? 'unix' : 'win';
  let bridgeConnected = false;

  const verPill = card.querySelector('.update-ver-pill');
  const diskBanner = card.querySelector('.update-disk-banner');
  const diskBannerText = card.querySelector('.update-disk-text');
  const bridgeBox = card.querySelector('.update-bridge-box');
  const setupExtra = card.querySelector('[data-setup-extra]');
  const reloadBtn = card.querySelector('.update-reload-btn');
  const osBtns = [...card.querySelectorAll('.update-os-tab')];

  const syncReloadBtnPriority = () => {
    const demote = bridgeConnected && !diskReady;
    reloadBtn.classList.toggle('update-btn-primary', !demote);
    reloadBtn.classList.toggle('update-btn-ghost', demote);
  };

  const syncDiskBanner = (nextDiskVer) => {
    const safeDiskVer = sanitizeVersion(nextDiskVer);
    if (!safeDiskVer || compareVersions(safeDiskVer, curVer) <= 0) return;
    diskVer = safeDiskVer;
    diskReady = true;
    diskBanner.hidden = false;
    diskBannerText.textContent = `本地文件已更新至 v${safeDiskVer}`;
    verPill.textContent = `v${curVer} → v${safeDiskVer}`;
    syncReloadBtnPriority();
  };

  const renderOs = (os) => {
    currentOs = os === 'win' ? 'win' : 'unix';
    const spec = cmds[currentOs];
    card.querySelectorAll('[data-cmd]').forEach((el) => {
      const kind = el.dataset.cmd;
      el.textContent = spec?.[kind] || '';
    });
    osBtns.forEach((btn) => btn.classList.toggle('active', btn.dataset.os === currentOs));
  };

  const renderBridge = (bridge) => {
    bridgeConnected = !!bridge?.connected;
    if (bridgeConnected) {
      const idleLabel = hasNew ? `一键更新到 v${latestVer}` : '检查并同步最新版本';
      bridgeBox.innerHTML = `
        <div class="update-bridge-head">
          <span class="update-bridge-dot ready"></span>
          <span class="update-bridge-title">本地更新桥已连接</span>
          <span class="update-bridge-path"></span>
        </div>
        <div class="update-bridge-actions">
          <button type="button" class="update-oneclick-btn update-btn-primary">${escapeHtml(idleLabel)}</button>
        </div>
        <div class="update-bridge-msg" role="status"></div>
        <label class="update-bridge-auto">
          <input type="checkbox" class="update-auto-chk">
          <span>每 6 小时后台静默自动更新</span>
        </label>
        <div class="update-bridge-perks">已解锁：弹窗内一键更新 · 导出备份原地追加历史不产生副本</div>
        <details class="update-more-details">
          <summary>终端命令与桥管理</summary>
          <div class="update-more-body">
            <div class="update-more-label">单次自动寻址更新：</div>
            ${cmdBoxHtml('remote')}
            <div class="update-more-label">卸载本地更新桥：</div>
            ${cmdBoxHtml('uninstall')}
            <div class="update-more-label">已在扩展目录时本地运行：</div>
            ${cmdBoxHtml('manual')}
          </div>
        </details>
      `;
      setupExtra.hidden = true;
      setupExtra.innerHTML = '';

      const pathEl = bridgeBox.querySelector('.update-bridge-path');
      const fullPath = typeof bridge.targetDir === 'string' ? bridge.targetDir : '';
      pathEl.textContent = formatCompactPath(fullPath);
      if (fullPath) pathEl.title = fullPath;

      const oneClickBtn = bridgeBox.querySelector('.update-oneclick-btn');
      const msgEl = bridgeBox.querySelector('.update-bridge-msg');
      const autoChk = bridgeBox.querySelector('.update-auto-chk');
      autoChk.checked = Boolean(bridge.autoEnabled);

      oneClickBtn.addEventListener('click', async () => {
        oneClickBtn.disabled = true;
        oneClickBtn.textContent = '正在拉取更新…';
        msgEl.textContent = '';
        msgEl.className = 'update-bridge-msg';
        const res = await sendNative({ action: 'update', force: false }, 65000);
        if (updateLayer !== layer) return;
        if (res?.ok && res?.updated) {
          const safeNewVer = sanitizeVersion(res.newVersion);
          const nextVer = safeNewVer ? `v${safeNewVer}` : '最新版本';
          msgEl.textContent = `已更新至 ${nextVer}，正在重载…`;
          msgEl.className = 'update-bridge-msg is-ok';
          setTimeout(() => {
            try { chrome.runtime.reload(); } catch {}
          }, 700);
        } else if (res?.ok) {
          msgEl.textContent = '当前已是最新版本';
          msgEl.className = 'update-bridge-msg is-ok';
          oneClickBtn.disabled = false;
          oneClickBtn.textContent = idleLabel;
        } else {
          msgEl.textContent = res?.error || '更新失败，请稍后重试';
          msgEl.className = 'update-bridge-msg is-error';
          oneClickBtn.disabled = false;
          oneClickBtn.textContent = idleLabel;
        }
      });

      autoChk.addEventListener('change', async () => {
        const nextEnabled = autoChk.checked;
        autoChk.disabled = true;
        const res = await sendNative({ action: 'set-auto', enabled: nextEnabled }, 8000);
        if (updateLayer !== layer) return;
        autoChk.disabled = false;
        if (res?.ok) {
          const finalEnabled = res.autoEnabled !== undefined ? Boolean(res.autoEnabled) : nextEnabled;
          autoChk.checked = finalEnabled;
          showToast(finalEnabled ? '已开启后台自动更新' : '已关闭后台自动更新');
        } else {
          autoChk.checked = !nextEnabled;
          msgEl.textContent = res?.error || '设置自动更新失败';
          msgEl.className = 'update-bridge-msg is-error';
          showToast(res?.error || '设置自动更新失败');
        }
      });
    } else {
      bridgeBox.innerHTML = `
        <div class="update-bridge-head">
          <span class="update-bridge-dot"></span>
          <span class="update-bridge-title">开启本地助手（一键更新 &amp; 原地追加备份）</span>
          <span class="update-bridge-badge">首次仅需 1 次</span>
        </div>
        <div class="update-bridge-desc">自动识别扩展安装位置，任意终端运行后点「检测并连接」，即可弹窗内一键更新并支持备份原地追加不产生副本：</div>
        ${cmdBoxHtml('bridge')}
        <div class="update-bridge-actions">
          <button type="button" class="update-btn-ghost update-connect-btn">检测并连接</button>
          <span class="update-bridge-msg" role="status"></span>
        </div>
      `;
      setupExtra.hidden = false;
      setupExtra.innerHTML = `
        <div class="update-step-label">或仅单次命令行更新（自动找目录）</div>
        ${cmdBoxHtml('remote')}
        <details class="update-more-details">
          <summary>后台定时更新（--auto）与更多命令</summary>
          <div class="update-more-body">
            <div class="update-more-label">每 6 小时后台静默自动更新：</div>
            ${cmdBoxHtml('auto')}
            <div class="update-more-label">已在扩展目录时本地运行：</div>
            ${cmdBoxHtml('manual')}
          </div>
        </details>
      `;

      const connectBtn = bridgeBox.querySelector('.update-connect-btn');
      const msgEl = bridgeBox.querySelector('.update-bridge-msg');

      connectBtn.addEventListener('click', async () => {
        connectBtn.disabled = true;
        connectBtn.textContent = '检测中…';
        msgEl.textContent = '';
        msgEl.className = 'update-bridge-msg';

        let granted = await hasNativePermission();
        if (!granted) {
          granted = await requestNativePermission();
        }
        if (updateLayer !== layer) return;
        if (!granted) {
          msgEl.textContent = '未授予本机通信权限，无法连接本地桥';
          msgEl.className = 'update-bridge-msg is-error';
          connectBtn.disabled = false;
          connectBtn.textContent = '检测并连接';
          return;
        }

        const pingRes = await sendNative({ action: 'ping' }, 2500);
        if (updateLayer !== layer) return;
        if (pingRes?.ok) {
          renderBridge({ ...pingRes, connected: true, permissionGranted: true });
          const guideBtn = document.getElementById('backupBridgeGuideBtn');
          if (guideBtn) guideBtn.hidden = true;
          const dv = await readDiskVersion();
          if (updateLayer !== layer) return;
          syncDiskBanner(dv);
          refreshUpdateStatus({ allowSilentCheck: false }).catch(() => {});
        } else {
          msgEl.textContent = '未检测到本地桥，请先在终端运行上方命令后再试';
          msgEl.className = 'update-bridge-msg is-error';
          connectBtn.disabled = false;
          connectBtn.textContent = '检测并连接';
        }
      });
    }

    renderOs(currentOs);
    syncReloadBtnPriority();
  };

  renderBridge(initialBridge);

  if (pendingBridgePromise) {
    pendingBridgePromise
      .then((bridge) => {
        if (updateLayer !== layer) return;
        if (bridge?.connected) {
          renderBridge(bridge);
        }
      })
      .catch(() => {});
  }

  osBtns.forEach((btn) => {
    btn.addEventListener('click', () => renderOs(btn.dataset.os));
  });

  card.addEventListener('click', async (e) => {
    const copyBtn = e.target.closest('.update-copy-btn');
    if (!copyBtn) return;
    const kind = copyBtn.dataset.copy;
    const text = cmds[currentOs]?.[kind] || '';
    if (!text) return;
    await copyText(text);
    showToast('已复制更新命令');
  });

  card.querySelector('.update-disk-reload-btn').addEventListener('click', () => {
    chrome.runtime.reload();
  });
  card.querySelector('.update-repo-btn').addEventListener('click', () => {
    chrome.tabs.create({ url: UPDATE_REPO_URL }).catch(() => {});
  });
  card.querySelector('.update-close-btn').addEventListener('click', closeUpdateModal);
  card.querySelector('.update-modal-close').addEventListener('click', closeUpdateModal);
  reloadBtn.addEventListener('click', () => {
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

  let diskPolling = false;
  diskPollTimer = setInterval(async () => {
    if (updateLayer !== layer || diskPolling) return;
    diskPolling = true;
    try {
      const dv = await readDiskVersion();
      if (updateLayer !== layer) return;
      if (dv && compareVersions(dv, curVer) > 0 && dv !== diskVer) {
        syncDiskBanner(dv);
        refreshUpdateStatus({ allowSilentCheck: false }).catch(() => {});
      }
    } finally {
      diskPolling = false;
    }
  }, DISK_POLL_INTERVAL_MS);

  card.focus();
  } finally {
    updateModalOpening = false;
  }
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
  setTimeout(() => {
    refreshUpdateStatus({ allowSilentCheck: true }).catch(() => {});
  }, 1500);
}
