// src/bg/archive-reopen.js — 归档卡「重新打开」事务(ADR-0010)
import {
  GROUP_COLORS,
  enqueueGroupOp,
  getRulesReady,
  manualReady,
  markAutoGrouping,
  releaseAutoGroupingLater,
} from './state.js';
import { createOrMergeGroup } from './groups.js';
import { invalidateSnapshot, refreshSnapshot } from './snapshot.js';

/**
 * 归档卡「重新打开」写操作整包归 worker (ADR-0010):
 * 建标签 -> 归组 -> 焚卡, 并在弹窗失焦关闭时写入 tgsReopenHint 并唤回弹窗。
 */
export async function reopenArchiveCard(msg, sendResponse) {
  try {
    if (!msg?.cardId) {
      sendResponse({ ok: false, error: '归档卡不存在' });
      return;
    }
    const stored = await chrome.storage.local.get('archivedGroups');
    const list = Array.isArray(stored?.archivedGroups) ? stored.archivedGroups : [];
    const item = list.find(x => x && x.id === msg.cardId);
    const validTabs = Array.isArray(item?.tabs) ? item.tabs.filter(t => t && t.url) : [];
    if (!item || !validTabs.length) {
      sendResponse({ ok: false, error: '归档卡不存在' });
      return;
    }

    let targetWinId = msg.windowId > 0 ? msg.windowId : null;
    if (!targetWinId) {
      const wins = await chrome.windows.getAll({ windowTypes: ['normal'] }).catch(() => []);
      const fw = wins.find(w => w.focused) || wins[wins.length - 1];
      targetWinId = fw?.id || null;
    }

    const title = item.title || '未命名分组';
    const safeColor = GROUP_COLORS.includes(item.color) ? item.color : 'grey';

    const outcome = await enqueueGroupOp(async () => {
      await getRulesReady();
      await manualReady;
      const createdTabs = [];
      const failedTabs = [];
      const guardedIds = [];
      try {
        for (const t of validTabs) {
          try {
            const newTab = await chrome.tabs.create({
              url: t.url,
              active: false,
              ...(targetWinId ? { windowId: targetWinId } : {}),
            });
            if (newTab && newTab.id) {
              markAutoGrouping(newTab.id);
              guardedIds.push(newTab.id);
              createdTabs.push({
                id: newTab.id,
                title: t.title || t.url,
                url: t.url,
                favIconUrl: t.favIconUrl || '',
              });
            } else {
              failedTabs.push(t);
            }
          } catch (err) {
            console.error('重新打开标签创建失败:', err);
            failedTabs.push(t);
          }
        }

        let merged = false;
        if (createdTabs.length > 0) {
          const res = await createOrMergeGroup({
            title,
            color: safeColor,
            tabIds: createdTabs.map(x => x.id),
            windowId: targetWinId || undefined,
          });
          merged = !!res?.merged;
        }

        const latestStored = await chrome.storage.local.get('archivedGroups');
        const latestList = Array.isArray(latestStored?.archivedGroups) ? latestStored.archivedGroups : [];
        const failedSet = new Set(failedTabs);
        const remainingTabs = validTabs.filter(t => failedSet.has(t));
        const nextList = remainingTabs.length > 0
          ? latestList.map(x => (x && x.id === item.id ? { ...x, tabs: remainingTabs } : x))
          : latestList.filter(x => x && x.id !== item.id);
        await chrome.storage.local.set({ archivedGroups: nextList });
        invalidateSnapshot();
        refreshSnapshot();

        return {
          ok: true,
          title,
          color: safeColor,
          tabs: createdTabs,
          failed: failedTabs.length,
          merged,
          archiveCount: nextList.length,
        };
      } finally {
        if (guardedIds.length) {
          releaseAutoGroupingLater(guardedIds, 300);
        }
      }
    });

    try {
      sendResponse(outcome);
    } catch (_) {}

    if (msg.fromPopup === true && outcome.tabs.length > 0) {
      await new Promise(r => setTimeout(r, 140));
      try {
        const contexts = chrome.runtime.getContexts
          ? await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType?.POPUP || 'POPUP'] })
          : [];
        if (!contexts.length) {
          await chrome.storage.session.set({
            tgsReopenHint: {
              title: outcome.title,
              color: outcome.color,
              tabs: outcome.tabs,
              failed: outcome.failed,
              merged: outcome.merged,
              ts: Date.now(),
            },
          }).catch(() => {});
          await chrome.action.openPopup().catch(() => {});
        }
      } catch (e) {}
    }
  } catch (err) {
    try {
      sendResponse({ ok: false, error: err?.message || String(err) });
    } catch (_) {}
  }
}
