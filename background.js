// Tab Group Search Service Worker 协调入口 (ES Module)
import {
  GROUP_COLORS,
  loadRules,
  rebuildHostIndex,
  isRuleGroupName,
  isAutoGroupEnabled,
  isSiteGroupEnabled,
  getSiteSplitDomains,
  setSiteGroupEnabled,
  setSiteSplitDomains,
  switchReady,
  applySwitchChanges,
  applyManualTabChanges,
  markTabsManual,
  unmarkTabsManual,
  clearManualTabIdsOnStartup,
  removeManualTabIdOnClose,
  siteGroupsReady,
  applyAutoSiteChanges,
  hasAutoSiteGroupName,
  removeAutoSiteGroupName,
  enqueueGroupOp,
  isAutoGrouping,
} from './src/bg/state.js';
import {
  queryGroupsByExactTitle,
  createOrMergeGroup,
  renameOrRecolorGroup,
  dissolveGroup,
  autoGroupTab,
  groupExistingTabs,
  dissolveAutoSiteGroups,
  ensureSiteSplitDomainsInitialized,
  reconcileSiteSplitChange,
  cleanupRemovedRules,
  ungroupAllOthersGroups,
  foldOtherGroups,
  tidyGroups,
  mergeDupGroups,
} from './src/bg/groups.js';
import {
  refreshSnapshot,
  getFreshSnapshot,
  setSnapshotTabAudible,
  trackRecentTab,
  removeRecentTab,
  replaceRecentTabId,
  gotoPreviousTab,
  KEEPALIVE_ALARM,
  ensureKeepaliveAlarm,
  reinjectActiveContentScripts,
} from './src/bg/snapshot.js';
import { reopenArchiveCard } from './src/bg/archive-reopen.js';
import {
  openStandalone,
  applyActionMode,
  handleBoundsChanged,
} from './src/bg/standalone.js';
import {
  checkForUpdates,
  scheduleBootUpdateCheck,
} from './src/bg/updater.js';

// 保留 probes/tgs-wakeup-health.mjs 的 sw.evaluate 直接调用兼容
globalThis.applyActionMode = applyActionMode;
globalThis.groupExistingTabs = groupExistingTabs;

// ---- 统一 storage.onChanged 监听 ----
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;

  const effects = applySwitchChanges(changes);
  if (effects.siteGroupToggled === 'on') {
    ensureSiteSplitDomainsInitialized().then(() => {
      if (isAutoGroupEnabled() && isSiteGroupEnabled()) {
        return reconcileSiteSplitChange();
      }
    }).catch(() => {});
  } else if (effects.siteGroupToggled === 'off') {
    dissolveAutoSiteGroups();
  }
  if (effects.splitDomainsChanged && isAutoGroupEnabled() && isSiteGroupEnabled()) {
    reconcileSiteSplitChange();
  }
  if (effects.othersToggled === true) {
    groupExistingTabs();
  } else if (effects.othersToggled === false) {
    ungroupAllOthersGroups();
  }

  applyManualTabChanges(changes);
  applyAutoSiteChanges(changes);

  if (changes.groupRules) {
    const oldRules = changes.groupRules.oldValue || {};
    const newRules = changes.groupRules.newValue || {};
    rebuildHostIndex(newRules);
    console.log('[TGS] 分组规则已更新,触发存量归组');
    cleanupRemovedRules(oldRules, newRules)
      .then(() => groupExistingTabs())
      .then(() => tidyGroups());
  }

  if (changes.openAsWindowEnabled) {
    applyActionMode();
  }
});

// ---- 标签页与分组事件(顶层同步注册) ----
chrome.tabs.onCreated.addListener((tab) => {
  refreshSnapshot();
  autoGroupTab(tab);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.title || changeInfo.url || changeInfo.audible !== undefined
    || changeInfo.mutedInfo !== undefined || changeInfo.groupId !== undefined) {
    refreshSnapshot();
  }
  if (changeInfo.groupId !== undefined && !isAutoGrouping(tabId)) {
    if (changeInfo.groupId > 0) {
      chrome.tabGroups.get(changeInfo.groupId).then((group) => {
        if (group && isRuleGroupName(group.title)) {
          unmarkTabsManual(tabId);
        } else {
          markTabsManual(tabId);
        }
      }).catch(() => {
        markTabsManual(tabId);
      });
    } else {
      markTabsManual(tabId);
    }
  }
  if (changeInfo.url) autoGroupTab(tab);
});

chrome.tabs.onActivated.addListener((activeInfo) => {
  refreshSnapshot();
  trackRecentTab(activeInfo.tabId);
  foldOtherGroups(activeInfo.tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  refreshSnapshot();
  removeRecentTab(tabId);
  removeManualTabIdOnClose(tabId);
});

chrome.tabs.onReplaced.addListener((newTabId, oldTabId) => {
  replaceRecentTabId(newTabId, oldTabId);
});

if (chrome.tabGroups?.onCreated) chrome.tabGroups.onCreated.addListener(() => refreshSnapshot());
if (chrome.tabGroups?.onUpdated) chrome.tabGroups.onUpdated.addListener(() => refreshSnapshot());
if (chrome.tabGroups?.onRemoved) {
  chrome.tabGroups.onRemoved.addListener((group) => {
    refreshSnapshot();
    if (group?.title && hasAutoSiteGroupName(group.title)) {
      enqueueGroupOp(async () => {
        await siteGroupsReady;
        if (!hasAutoSiteGroupName(group.title)) return;
        const remaining = await queryGroupsByExactTitle(group.title).catch(() => []);
        if (!remaining.length) await removeAutoSiteGroupName(group.title);
      });
    }
  });
}

// ---- 窗口、快捷键、保活闹钟与图标点击 ----
chrome.windows.onFocusChanged.addListener((windowId) => {
  refreshSnapshot();
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  chrome.tabs.query({ active: true, windowId }, (tabs) => {
    if (!chrome.runtime.lastError && tabs?.length) trackRecentTab(tabs[0].id);
  });
});

chrome.windows.onBoundsChanged.addListener(handleBoundsChanged);

chrome.commands.onCommand.addListener((command) => {
  if (command === 'previous-tab') {
    gotoPreviousTab().catch(e => console.error('返回上一标签失败:', e));
  }
});

if (chrome.alarms?.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm?.name === KEEPALIVE_ALARM) {
      refreshSnapshot();
    }
  });
}

chrome.action.onClicked.addListener(() => {
  openStandalone().catch(e => console.error('独立窗口打开失败:', e));
});

// ---- 生命周期 ----
chrome.runtime.onStartup.addListener(() => {
  ensureKeepaliveAlarm();
  clearManualTabIdsOnStartup();
  setTimeout(refreshSnapshot, 2000);
  setTimeout(() => loadRules().then(groupExistingTabs), 2500);
});

chrome.runtime.onInstalled.addListener(() => {
  ensureKeepaliveAlarm();
  loadRules().then(groupExistingTabs);
  reinjectActiveContentScripts();
});

// ---- 消息路由 ----
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const reply = (result) => sendResponse({ ok: true, ...result });
  const fail = (err) => sendResponse({ ok: false, error: err?.code || String(err?.message || err) });

  if (msg?.type === 'keepalive') {
    sendResponse({ ok: true });
    return;
  }
  if (msg?.type === 'check-update') {
    checkForUpdates({ force: !!msg.force })
      .then((res) => {
        if (res && res.ok === false) {
          sendResponse({ ok: false, error: res.error || '检查更新失败' });
        } else {
          sendResponse({ ok: true, state: res?.state || null });
        }
      })
      .catch((e) => fail(e));
    return true;
  }
  if (msg?.type === 'open-standalone') {
    openStandalone().then(() => sendResponse({ ok: true })).catch((e) => fail(e));
    return true;
  }
  if (msg?.type === 'get-snapshot') {
    sendResponse({ snapshot: getFreshSnapshot() });
    return;
  }
  if (msg?.type === 'set-tab-audible' && msg.tabId > 0) {
    setSnapshotTabAudible(msg.tabId, msg.audible);
    sendResponse({ ok: true });
    return;
  }
  if (msg?.type === 'tidy-groups') {
    tidyGroups().then(
      () => sendResponse({ ok: true }),
      (err) => sendResponse({ ok: false, error: err?.message || String(err) })
    );
    return true;
  }
  if (msg?.type === 'group-existing') {
    groupExistingTabs().then(() => tidyGroups()).then(
      () => sendResponse({ ok: true }),
      (err) => sendResponse({ ok: false, error: err?.message || String(err) })
    );
    return true;
  }
  if (msg?.type === 'reopen-archive') {
    reopenArchiveCard(msg, sendResponse);
    return true;
  }
  if (msg?.type === 'restore-group') {
    const { title, color, tabIds, windowId } = msg || {};
    if (!title || !Array.isArray(tabIds) || !tabIds.length) {
      sendResponse({ ok: false, error: '参数无效' });
      return;
    }
    enqueueGroupOp(() => createOrMergeGroup({
      title, color: GROUP_COLORS.includes(color) ? color : 'grey', tabIds, windowId,
    })).then(reply, fail);
    return true;
  }
  if (msg?.type === 'create-group') {
    const { title, color, tabIds, windowId } = msg || {};
    if (!title || !Array.isArray(tabIds) || !tabIds.length) {
      sendResponse({ ok: false, error: '参数无效' });
      return;
    }
    enqueueGroupOp(() => createOrMergeGroup({ title, color, tabIds, windowId })).then(reply, fail);
    return true;
  }
  if (msg?.type === 'edit-group') {
    const { groupId, title, color, renameRule } = msg || {};
    if (!(groupId > 0) || !title) {
      sendResponse({ ok: false, error: '参数无效' });
      return;
    }
    enqueueGroupOp(() =>
      renameOrRecolorGroup({ groupId, title, color, renameRule })).then(reply, fail);
    return true;
  }
  if (msg?.type === 'dissolve-group') {
    const { groupId } = msg || {};
    if (!(groupId > 0)) {
      sendResponse({ ok: false, error: '参数无效' });
      return;
    }
    enqueueGroupOp(() => dissolveGroup(groupId)).then(reply, fail);
    return true;
  }
  if (msg?.type === 'merge-dup-groups') {
    const { windowId, title } = msg || {};
    if (!title || !(windowId > 0)) {
      sendResponse({ ok: false, error: '参数无效' });
      return;
    }
    enqueueGroupOp(() => mergeDupGroups({ windowId, title })).then(reply, fail);
    return true;
  }
  if (msg?.type === 'set-site-split-domains') {
    (async () => {
      await switchReady;
      const domains = setSiteSplitDomains(msg.domains);
      await chrome.storage.local.set({ siteSplitDomains: domains });
      if (isAutoGroupEnabled() && isSiteGroupEnabled()) {
        await reconcileSiteSplitChange();
      }
      return { domains };
    })().then(reply, fail);
    return true;
  }
  if (msg?.type === 'set-site-group-enabled') {
    (async () => {
      await switchReady;
      const enabled = !!msg.enabled;
      setSiteGroupEnabled(enabled);
      await chrome.storage.local.set({ siteGroupEnabled: enabled });
      if (enabled) {
        await ensureSiteSplitDomainsInitialized();
        if (isAutoGroupEnabled()) {
          await reconcileSiteSplitChange();
        }
      } else {
        await dissolveAutoSiteGroups();
        refreshSnapshot();
      }
      return { enabled: isSiteGroupEnabled(), splitDomains: getSiteSplitDomains() };
    })().then(reply, fail);
    return true;
  }
});

// ---- 冷启动引导 ----
loadRules().then(() => {
  refreshSnapshot();
});
switchReady.then((info) => {
  if (info?.needsSplitInit) {
    ensureSiteSplitDomainsInitialized().then(() => {
      if (isAutoGroupEnabled() && isSiteGroupEnabled()) {
        return reconcileSiteSplitChange();
      }
    }).catch(() => {});
  }
}).catch(() => {});
ensureKeepaliveAlarm();
applyActionMode();
scheduleBootUpdateCheck();
