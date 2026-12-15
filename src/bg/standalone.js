// src/bg/standalone.js — 独立搜索窗口与 action 模式管理(无 src/bg/ 内部依赖)

const STANDALONE_URL = chrome.runtime.getURL('popup.html') + '?win=1';
let standaloneWinId = null;
let standaloneOpening = null;

export async function findStandaloneWindow() {
  try {
    if (!chrome.runtime.getContexts) return null; // Chrome < 116 无此 API, 直查必活窗口
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType?.TAB || 'TAB'],
    });
    const hit = contexts.find(c => (c.documentUrl || '') === STANDALONE_URL);
    if (!hit) return null;
    const win = await chrome.windows.get(hit.windowId).catch(() => null);
    return (win && win.type === 'popup') ? win : null;
  } catch (e) {
    return null;
  }
}

// 问活动标签页的 content.js 要指针屏幕坐标(chrome:// 页没脚本 → 150ms 超时)
export async function queryMousePos() {
  try {
    let actives = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    let tab = actives.find(t => t.windowId > 0 && /^https?:/.test(t.url || ''));
    if (!tab) {
      actives = await chrome.tabs.query({ active: true });
      tab = actives.find(t => t.windowId > 0 && /^https?:/.test(t.url || ''));
    }
    if (!tab) return null;
    return await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 150);
      chrome.tabs.sendMessage(tab.id, { type: 'get-mouse-pos' }, (r) => {
        clearTimeout(timer);
        if (chrome.runtime.lastError || !r?.ok) return resolve(null);
        resolve({ x: r.x, y: r.y });
      });
    });
  } catch (e) {
    return null;
  }
}

async function openStandaloneImpl() {
  const mouse = await queryMousePos();
  const existing = await findStandaloneWindow();
  if (existing) {
    standaloneWinId = existing.id;
    try {
      await chrome.windows.update(existing.id, {
        focused: true,
        ...(existing.state === 'minimized' ? { state: 'normal' } : {}),
      });
      return;
    } catch (e) {
      standaloneWinId = null;
    }
  }
  const { standaloneBounds: b = {} } = await chrome.storage.local.get('standaloneBounds');
  const w = Math.max(480, b.width || 480);
  const h = Math.max(520, b.height || 520);
  let left;
  let top;
  if (mouse) {
    left = Math.round(mouse.x);
    top = Math.round(mouse.y);
  } else {
    try {
      let fw = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
      if (!fw || fw.type !== 'normal') {
        const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
        fw = wins.find(x => x.focused) || wins[wins.length - 1];
      }
      if (fw) {
        left = Math.round(fw.left + (fw.width - w) / 2);
        top = Math.round(fw.top + (fw.height - h) / 2);
      }
    } catch (e) {}
  }
  const createOpts = {
    url: STANDALONE_URL,
    type: 'popup',
    focused: true,
    width: w,
    height: h,
    ...(Number.isFinite(left) && Number.isFinite(top) ? { left, top } : {}),
  };
  let win;
  try {
    win = await chrome.windows.create(createOpts);
  } catch (e) {
    if (createOpts.left === undefined) throw e;
    delete createOpts.left;
    delete createOpts.top;
    win = await chrome.windows.create(createOpts);
  }
  standaloneWinId = win.id;
  setTimeout(() => chrome.history.deleteUrl({ url: STANDALONE_URL }).catch(() => {}), 1000);
}

export function openStandalone() {
  if (standaloneOpening) return standaloneOpening;
  standaloneOpening = openStandaloneImpl().finally(() => {
    standaloneOpening = null;
  });
  return standaloneOpening;
}

export async function applyActionMode() {
  try {
    const { openAsWindowEnabled } = await chrome.storage.local.get('openAsWindowEnabled');
    const wantPopup = openAsWindowEnabled ? '' : 'popup.html';
    const wantUrl = openAsWindowEnabled ? '' : chrome.runtime.getURL('popup.html');
    const curPopup = await chrome.action.getPopup({}).catch(() => null);
    if (curPopup === wantUrl) return;
    await chrome.action.setPopup({ popup: wantPopup });
  } catch (e) {}
}

// 拖拽缩放后记住位置尺寸(防抖 + 窗口态及数值有效性校验)
let boundsTimer = null;
let pendingBoundsWin = null;

export function handleBoundsChanged(win) {
  if (!win || win.type !== 'popup') return;
  if (win.state === 'minimized' || win.state === 'maximized' || win.state === 'fullscreen') return;
  if (!Number.isFinite(win.left) || !Number.isFinite(win.top)
    || !Number.isFinite(win.width) || !Number.isFinite(win.height)) return;
  pendingBoundsWin = {
    id: win.id, left: win.left, top: win.top, width: win.width, height: win.height,
  };
  if (boundsTimer) clearTimeout(boundsTimer);
  boundsTimer = setTimeout(async () => {
    boundsTimer = null;
    const target = pendingBoundsWin;
    pendingBoundsWin = null;
    if (!target) return;
    try {
      if (standaloneWinId !== target.id) {
        const found = await findStandaloneWindow();
        if (!found || found.id !== target.id) return;
        standaloneWinId = target.id;
      }
      await chrome.storage.local.set({
        standaloneBounds: {
          left: target.left, top: target.top, width: target.width, height: target.height,
        },
      });
    } catch (e) {}
  }, 350);
}
