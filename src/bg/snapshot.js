// src/bg/snapshot.js — 标签快照、MRU 栈与 SW 保活(无 src/bg/ 内部依赖)

let tabSnapshot = null;
let snapTimer = null;
let snapSeq = 0;

/**
 * 100ms 防抖原子刷新快照，通过 snapSeq 消除乱序覆写。
 */
export function refreshSnapshot() {
  if (snapTimer) return; // 已有排队中的刷新,合并
  const seq = ++snapSeq;
  snapTimer = setTimeout(async () => {
    snapTimer = null;
    try {
      const [tabs, groups] = await Promise.all([
        chrome.tabs.query({}),
        chrome.tabGroups.query({}).catch(() => []),
      ]);
      if (seq === snapSeq) {
        tabSnapshot = { tabs, groups, ts: Date.now() };
      }
    } catch (e) {
      // 查询失败保留上次快照
    }
  }, 100);
}

export function getFreshSnapshot(maxAgeMs = 2000) {
  return tabSnapshot && (Date.now() - tabSnapshot.ts < maxAgeMs) ? tabSnapshot : null;
}

export function invalidateSnapshot() {
  tabSnapshot = null;
}

export function setSnapshotTabAudible(tabId, audible) {
  if (tabSnapshot?.tabs) {
    const target = tabSnapshot.tabs.find(t => t.id === tabId);
    if (target) target.audible = !!audible;
  }
}

// ---- 返回上一个标签(MRU 栈) ----
let recentTabIds = [];
const MAX_RECENT = 30;
let trackTimer = null;

// worker 冷启动: 恢复上次会话的 MRU 栈
chrome.storage.session.get('recentTabs').then((s) => {
  if (Array.isArray(s?.recentTabs)) {
    recentTabIds = s.recentTabs.filter(id => Number.isInteger(id));
    console.log(`[TGS] MRU 栈已恢复: ${recentTabIds.length} 条`);
  }
}).catch(() => {});

export function getRecentTabIds() {
  return [...recentTabIds];
}

export function trackRecentTab(tabId) {
  if (trackTimer) clearTimeout(trackTimer);
  trackTimer = setTimeout(() => {
    trackTimer = null;
    recentTabIds = recentTabIds.filter(id => id !== tabId);
    recentTabIds.unshift(tabId);
    if (recentTabIds.length > MAX_RECENT) recentTabIds.length = MAX_RECENT;
    chrome.storage.session.set({ recentTabs: recentTabIds }).catch(() => {});
  }, 150);
}

export function removeRecentTab(tabId) {
  const idx = recentTabIds.indexOf(tabId);
  if (idx > -1) {
    recentTabIds.splice(idx, 1);
    chrome.storage.session.set({ recentTabs: recentTabIds }).catch(() => {});
  }
}

export function replaceRecentTabId(newTabId, oldTabId) {
  const idx = recentTabIds.indexOf(oldTabId);
  if (idx > -1) {
    recentTabIds[idx] = newTabId;
    chrome.storage.session.set({ recentTabs: recentTabIds }).catch(() => {});
  }
}

export async function gotoPreviousTab() {
  let targetIdx = recentTabIds.length > 1 ? 1 : 0;
  while (targetIdx < recentTabIds.length) {
    const targetId = recentTabIds[targetIdx];
    try {
      const tab = await chrome.tabs.get(targetId);
      await chrome.windows.update(tab.windowId, { focused: true });
      await chrome.tabs.update(targetId, { active: true });
      return;
    } catch (e) {
      recentTabIds.splice(targetIdx, 1);
      chrome.storage.session.set({ recentTabs: recentTabIds }).catch(() => {});
    }
  }
}

// ---- SW 保活闹钟与 content script 重注入 ----
export const KEEPALIVE_ALARM = 'tgs-sw-keepalive';

export function ensureKeepaliveAlarm() {
  if (!chrome.alarms) return;
  chrome.alarms.get(KEEPALIVE_ALARM, (existing) => {
    if (chrome.runtime.lastError || existing) return;
    chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  });
}

export async function reinjectActiveContentScripts() {
  if (!chrome.scripting?.executeScript) return;
  try {
    const activeTabs = await chrome.tabs.query({ active: true });
    for (const t of activeTabs) {
      if (!t.id || !/^https?:/.test(t.url || '') || t.discarded) continue;
      chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['content.js'] }).catch(() => {});
    }
  } catch (e) {}
}
