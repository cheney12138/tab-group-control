// src/bg/groups.js — 自动分组引擎、手动建组/改名/解散、分组整理与折叠
import {
  GROUP_COLORS,
  colorForGroup,
  rebuildHostIndex,
  matchGroup,
  isRuleGroupName,
  normalizeSplitList,
  isAutoGroupEnabled,
  isSiteGroupEnabled,
  isOthersEnabled,
  setSiteSplitDomains,
  switchReady,
  manualReady,
  markTabsManual,
  unmarkTabsManual,
  hasManualTab,
  siteGroupsReady,
  addAutoSiteGroupName,
  removeAutoSiteGroupName,
  clearAutoSiteGroupNames,
  hasAutoSiteGroupName,
  getAutoSiteGroupNames,
  pruneAutoSiteGroupNamesByLiveTitles,
  isAutoSiteGroupName,
  isCustomManualGroup,
  resolveSiteGroupName,
  enqueueGroupOp,
  markAutoGrouping,
  releaseAutoGroupingLater,
} from './state.js';
import { refreshSnapshot } from './snapshot.js';
import { createRuleMatcher, inferSplitDomainsFromRules } from '../../rules-match.js';

// 精确组名查重: 只按窗口取全量分组, 再在 JS 侧做 === 比较(规避 Chromium query({title}) 的通配符语义)
export async function queryGroupsByExactTitle(title, windowId) {
  const q = windowId ? { windowId } : {};
  const all = await chrome.tabGroups.query(q);
  return all.filter(g => (g.title || '') === title);
}

export async function ungroupTabsByEngine(tabIds) {
  const ids = (Array.isArray(tabIds) ? tabIds : [tabIds]).filter(id => id && id > 0);
  if (!ids.length) return;
  markAutoGrouping(ids);
  try {
    await chrome.tabs.ungroup(ids);
  } finally {
    releaseAutoGroupingLater(ids, 300);
  }
}

export async function attachTabsToGroup(tabs, groupName, windowId, { markAutoSite = false } = {}) {
  const list = (Array.isArray(tabs) ? tabs : [tabs]).filter(t => t && t.id > 0);
  if (!list.length) return;
  const tabIds = list.map(t => t.id);
  const winId = windowId || list[0].windowId;
  markAutoGrouping(tabIds);
  try {
    const existing = await queryGroupsByExactTitle(groupName, winId);
    if (existing.length) {
      const toMove = list.filter(t => t.groupId !== existing[0].id).map(t => t.id);
      if (toMove.length) {
        await chrome.tabs.group({ tabIds: toMove, groupId: existing[0].id });
      }
    } else {
      const newGroupId = await chrome.tabs.group({
        tabIds,
        ...(winId ? { createProperties: { windowId: winId } } : {}),
      });
      await chrome.tabGroups.update(newGroupId, {
        title: groupName, color: colorForGroup(groupName),
      });
      if (markAutoSite) {
        await addAutoSiteGroupName(groupName);
      }
    }
  } finally {
    releaseAutoGroupingLater(tabIds, 300);
  }
}

export async function attachTabToGroup(tab, groupName) {
  await attachTabsToGroup([tab], groupName, tab.windowId, { markAutoSite: false });
}

// 建组/并入后的 manualTabIds 显式对账
export async function syncManualFlagAfterGrouping(tabIds, title) {
  if (isRuleGroupName(title)) await unmarkTabsManual(tabIds);
  else await markTabsManual(tabIds);
  refreshSnapshot();
}

// 手动建组/并入(唯一性在落库层保证, 走 enqueueGroupOp 互斥)
export async function createOrMergeGroup({ title, color, tabIds, windowId }) {
  const safeColor = GROUP_COLORS.includes(color) ? color : colorForGroup(title);
  const dup = await queryGroupsByExactTitle(title, windowId).catch(() => []);
  if (dup.length) {
    await chrome.tabs.group({ tabIds, groupId: dup[0].id });
    await syncManualFlagAfterGrouping(tabIds, title);
    return { merged: true, groupId: dup[0].id };
  }
  const groupId = await chrome.tabs.group({
    tabIds,
    ...(windowId ? { createProperties: { windowId } } : {}),
  });
  await chrome.tabGroups.update(groupId, { title, color: safeColor });
  await syncManualFlagAfterGrouping(tabIds, title);
  return { merged: false, groupId };
}

// 改名/改色 (ADR-0007)
export async function renameOrRecolorGroup({ groupId, title, color, renameRule }) {
  await siteGroupsReady;
  const group = await chrome.tabGroups.get(groupId);
  const oldTitle = group.title || '';
  const dup = await queryGroupsByExactTitle(title, group.windowId).catch(() => []);
  if (dup.some(g => g.id !== groupId)) {
    const err = new Error('同名分组已存在');
    err.code = 'dup';
    throw err;
  }

  const patch = { title };
  if (GROUP_COLORS.includes(color)) patch.color = color;
  await chrome.tabGroups.update(groupId, patch);

  if (oldTitle && oldTitle !== title && hasAutoSiteGroupName(oldTitle)) {
    const remaining = await queryGroupsByExactTitle(oldTitle).catch(() => []);
    if (!remaining.length) {
      await removeAutoSiteGroupName(oldTitle);
    }
  }

  let ruleRenamed = false;
  if (renameRule && oldTitle && oldTitle !== title) {
    const stored = await chrome.storage.local.get('groupRules');
    const rules = stored?.groupRules;
    if (rules && Object.prototype.hasOwnProperty.call(rules, oldTitle)) {
      const next = {};
      for (const [k, v] of Object.entries(rules)) {
        if (k === oldTitle) next[title] = v;
        else if (k !== title) next[k] = v;
      }
      await chrome.storage.local.set({ groupRules: next });
      ruleRenamed = true;
    }
  }
  return { ruleRenamed };
}

// 解散: 成员退回未分组, 空组由 Chrome 回收
export async function dissolveGroup(groupId) {
  const members = await chrome.tabs.query({ groupId });
  if (members.length) await chrome.tabs.ungroup(members.map(t => t.id));
  return { count: members.length };
}

async function doAutoGroupTabOnce(tab) {
  await switchReady;
  await manualReady;
  await siteGroupsReady;
  if (!isAutoGroupEnabled() || !tab || !tab.id) return;
  const liveTab = await chrome.tabs.get(tab.id).catch(() => null);
  if (!liveTab) return;
  tab = liveTab;
  if (!tab.url || tab.url.startsWith('chrome')) return;
  // 保护 1: 手动干预移动过的标签, 自动规则一律忽略
  if (hasManualTab(tab.id)) return;

  const current = (tab.groupId && tab.groupId !== -1)
    ? await chrome.tabGroups.get(tab.groupId).catch(() => null)
    : null;
  // 保护 2: 若标签当前已在非规则/非引擎托管的手动组中, 不被自动规则拆散
  if (isCustomManualGroup(current)) return;

  // Layer 1 · 自定义规则
  const ruleHit = matchGroup(tab.url);
  if (ruleHit) {
    if (current?.title === ruleHit) return;
    await attachTabToGroup(tab, ruleHit);
    return;
  }

  // Layer 2 · 按网站自动分组(同窗口同站 >= 2 才建组)
  if (isSiteGroupEnabled()) {
    const siteName = resolveSiteGroupName(tab.url);
    if (siteName) {
      if (current?.title === siteName) return;
      const existing = await queryGroupsByExactTitle(siteName, tab.windowId);
      if (existing.length) {
        await attachTabsToGroup([tab], siteName, tab.windowId, { markAutoSite: false });
        return;
      }
      const [winTabs, winGroups] = await Promise.all([
        chrome.tabs.query({ windowId: tab.windowId }),
        chrome.tabGroups.query({ windowId: tab.windowId }),
      ]);
      const groupById = new Map(winGroups.map(g => [g.id, g]));
      const peers = winTabs.filter((t) => {
        if (!t.url || t.url.startsWith('chrome')) return false;
        if (hasManualTab(t.id)) return false;
        if (matchGroup(t.url)) return false;
        if (resolveSiteGroupName(t.url) !== siteName) return false;
        const g = (t.groupId && t.groupId !== -1) ? groupById.get(t.groupId) : null;
        if (isCustomManualGroup(g)) return false;
        return true;
      });
      if (peers.length >= 2) {
        await attachTabsToGroup(peers, siteName, tab.windowId, { markAutoSite: true });
        return;
      }
    }
  }

  // Layer 3 · Others 兜底 / 保持散标签
  if (isOthersEnabled()) {
    if (current?.title === 'Others') return;
    await attachTabToGroup(tab, 'Others');
    return;
  }
  if (current && isAutoSiteGroupName(current.title)) {
    await ungroupTabsByEngine([tab.id]);
  }
}

export async function doAutoGroupTab(tab) {
  try {
    await doAutoGroupTabOnce(tab);
  } catch (e) {
    if (/No group with id/i.test(String(e?.message || ''))) {
      try {
        await doAutoGroupTabOnce(tab);
        return;
      } catch (e2) {
        if (/No tab with id/i.test(String(e2?.message || ''))) return;
        console.error('归组重试失败:', e2);
        return;
      }
    }
    if (/No tab with id/i.test(String(e?.message || ''))) return;
    console.error('归组失败:', e);
  }
}

export function autoGroupTab(tab) {
  return enqueueGroupOp(() => doAutoGroupTab(tab));
}

// 批量归组存量标签(保留 Pass 1 curGroup?.title === hit 跳过优化与单轮 query 复用)
export async function groupExistingTabs() {
  await switchReady;
  await manualReady;
  await siteGroupsReady;
  if (!isAutoGroupEnabled()) return;
  try {
    const stored = await chrome.storage.local.get('groupRules');
    if (stored?.groupRules) rebuildHostIndex(stored.groupRules);
    const [tabs, groups] = await Promise.all([
      chrome.tabs.query({}),
      chrome.tabGroups.query({}),
    ]);
    const groupById = new Map(groups.map(g => [g.id, g]));
    let grouped = 0;

    // 第一遍: Layer 1 自定义规则
    for (const tab of tabs) {
      if (!tab.url || tab.url.startsWith('chrome')) continue;
      if (hasManualTab(tab.id)) continue;
      const curGroup = (tab.groupId && tab.groupId !== -1) ? groupById.get(tab.groupId) : null;
      if (isCustomManualGroup(curGroup)) continue;
      const hit = matchGroup(tab.url);
      if (hit) {
        if (curGroup?.title === hit) continue;
        await autoGroupTab(tab);
        grouped += 1;
      }
    }

    // 第二遍: 未命中自定义规则的标签
    const [freshTabs, freshGroups] = grouped > 0
      ? await Promise.all([
          chrome.tabs.query({}),
          chrome.tabGroups.query({}),
        ])
      : [tabs, groups];
    const freshGroupById = grouped > 0
      ? new Map(freshGroups.map(g => [g.id, g]))
      : groupById;

    if (isSiteGroupEnabled()) {
      const buckets = new Map();
      const unmatched = [];
      for (const tab of freshTabs) {
        if (!tab.url || tab.url.startsWith('chrome')) continue;
        if (hasManualTab(tab.id)) continue;
        const curGroup = (tab.groupId && tab.groupId !== -1) ? freshGroupById.get(tab.groupId) : null;
        if (isCustomManualGroup(curGroup)) continue;
        if (matchGroup(tab.url)) continue;
        const siteName = resolveSiteGroupName(tab.url);
        if (!siteName) {
          unmatched.push(tab);
          continue;
        }
        const key = `${tab.windowId}\0${siteName}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = { windowId: tab.windowId, siteName, tabs: [] };
          buckets.set(key, bucket);
        }
        bucket.tabs.push(tab);
      }

      for (const { windowId, siteName, tabs: bucketTabs } of buckets.values()) {
        const existingGroup = freshGroups.find(
          g => g.windowId === windowId && (g.title || '') === siteName
        );
        if (existingGroup || bucketTabs.length >= 2) {
          const toMove = existingGroup
            ? bucketTabs.filter(t => t.groupId !== existingGroup.id)
            : bucketTabs;
          if (toMove.length) {
            await enqueueGroupOp(() => attachTabsToGroup(toMove, siteName, windowId, { markAutoSite: true }));
            grouped += toMove.length;
          }
        } else {
          unmatched.push(...bucketTabs);
        }
      }

      const othersOn = isOthersEnabled();
      for (const tab of unmatched) {
        const curGroup = (tab.groupId && tab.groupId !== -1) ? freshGroupById.get(tab.groupId) : null;
        if (tab.groupId === -1 || !tab.groupId) {
          if (othersOn) {
            await autoGroupTab(tab);
            grouped += 1;
          }
        } else if (curGroup && isAutoSiteGroupName(curGroup.title)) {
          if (othersOn) {
            await enqueueGroupOp(() => attachTabToGroup(tab, 'Others'));
          } else {
            await enqueueGroupOp(() => ungroupTabsByEngine([tab.id]));
          }
          grouped += 1;
        }
      }
    } else {
      const othersOn = isOthersEnabled();
      for (const tab of freshTabs) {
        if (!tab.url || tab.url.startsWith('chrome')) continue;
        if (hasManualTab(tab.id)) continue;
        const curGroup = (tab.groupId && tab.groupId !== -1) ? freshGroupById.get(tab.groupId) : null;
        if (isCustomManualGroup(curGroup)) continue;
        if (matchGroup(tab.url)) continue;
        if ((tab.groupId === -1 || !tab.groupId) && othersOn) {
          await autoGroupTab(tab);
          grouped += 1;
        }
      }
    }

    if (grouped > 0) console.log(`[TGS] 存量归组: ${grouped} 个标签`);
    refreshSnapshot();
  } catch (e) {
    console.error('存量归组失败:', e);
  }
}

export async function pruneStaleAutoSiteNames() {
  await siteGroupsReady;
  if (!getAutoSiteGroupNames().size) return;
  try {
    const groups = await chrome.tabGroups.query({});
    const liveTitles = new Set(groups.map(g => g.title || '').filter(Boolean));
    await pruneAutoSiteGroupNamesByLiveTitles(liveTitles);
  } catch (e) {
    console.error('清理无效自动网站组名失败:', e);
  }
}

async function doDissolveAutoSiteGroups() {
  await switchReady;
  await manualReady;
  await siteGroupsReady;
  if (getAutoSiteGroupNames().size === 0) return;
  try {
    const [groups, tabs] = await Promise.all([
      chrome.tabGroups.query({}),
      chrome.tabs.query({}),
    ]);
    const targetGroupIds = new Set(
      groups.filter(g => isAutoSiteGroupName(g.title)).map(g => g.id)
    );
    if (targetGroupIds.size) {
      const targetTabs = tabs.filter(t => targetGroupIds.has(t.groupId) && !hasManualTab(t.id));
      if (isOthersEnabled()) {
        const byWin = new Map();
        for (const t of targetTabs) {
          if (!byWin.has(t.windowId)) byWin.set(t.windowId, []);
          byWin.get(t.windowId).push(t);
        }
        for (const [windowId, winTabs] of byWin) {
          await attachTabsToGroup(winTabs, 'Others', windowId);
        }
      } else {
        const tabIds = targetTabs.map(t => t.id);
        if (tabIds.length) await ungroupTabsByEngine(tabIds);
      }
    }
    await clearAutoSiteGroupNames();
    refreshSnapshot();
  } catch (e) {
    console.error('解散自动网站组失败:', e);
  }
}

export function dissolveAutoSiteGroups() {
  return enqueueGroupOp(() => doDissolveAutoSiteGroups());
}

let splitInitInFlight = null;
export async function ensureSiteSplitDomainsInitialized() {
  if (splitInitInFlight) return splitInitInFlight;
  splitInitInFlight = (async () => {
    const stored = await chrome.storage.local.get(['siteSplitDomains', 'groupRules']);
    if (stored && 'siteSplitDomains' in stored) {
      return setSiteSplitDomains(stored.siteSplitDomains);
    }
    const inferred = inferSplitDomainsFromRules(stored?.groupRules || {});
    const saved = setSiteSplitDomains(normalizeSplitList(inferred));
    await chrome.storage.local.set({ siteSplitDomains: saved });
    return saved;
  })().finally(() => {
    splitInitInFlight = null;
  });
  return splitInitInFlight;
}

let reconcileChain = Promise.resolve();
export function reconcileSiteSplitChange() {
  const run = reconcileChain.then(async () => {
    await groupExistingTabs();
    await pruneStaleAutoSiteNames();
    await tidyGroups();
    await pruneStaleAutoSiteNames();
    refreshSnapshot();
  });
  reconcileChain = run.then(() => {}, () => {});
  return run;
}

async function moveTabFromRemovedRule(tab, fromTitle) {
  try {
    if (!isOthersEnabled()) {
      await ungroupTabsByEngine([tab.id]);
      return;
    }
    await attachTabToGroup(tab, 'Others');
  } catch (e) {
    console.error(`规则删除后迁移失败(${fromTitle}):`, e);
  }
}

export async function cleanupRemovedRules(oldRules, newRules) {
  await switchReady;
  if (!isAutoGroupEnabled()) return;
  try {
    const oldMatcher = createRuleMatcher(oldRules);
    const newMatcher = createRuleMatcher(newRules);
    if (!oldMatcher.index.size) return;
    const oldGroupNames = new Set(Object.keys(oldRules));

    const tabs = await chrome.tabs.query({});
    let moved = 0;
    for (const tab of tabs) {
      if (!tab.url || tab.url.startsWith('chrome')) continue;
      if (tab.groupId === -1 || !tab.groupId) continue;
      if (oldMatcher.match(tab.url) == null) continue;
      const current = await chrome.tabGroups.get(tab.groupId).catch(() => null);
      if (!current || !oldGroupNames.has(current.title)) continue;
      const newHit = newMatcher.match(tab.url);
      if (newHit) {
        if (newHit !== current.title) {
          await enqueueGroupOp(() => attachTabToGroup(tab, newHit));
          moved += 1;
        }
        continue;
      }
      await enqueueGroupOp(() => moveTabFromRemovedRule(tab, current.title));
      moved += 1;
    }
    if (moved > 0) console.log(`[TGS] 规则删除清理: ${moved} 个标签迁入 Others`);
  } catch (e) {
    console.error('规则删除清理失败:', e);
  }
}

export async function ungroupAllOthersGroups() {
  try {
    const groups = await queryGroupsByExactTitle('Others');
    if (!groups.length) return;
    const groupIds = new Set(groups.map(g => g.id));
    const tabs = await chrome.tabs.query({});
    const memberIds = tabs.filter(t => groupIds.has(t.groupId)).map(t => t.id);
    if (memberIds.length) {
      await ungroupTabsByEngine(memberIds);
      console.log(`[TGS] Others 兜底关闭: 解散 ${memberIds.length} 个标签`);
    }
    refreshSnapshot();
  } catch (e) {
    console.error('解散 Others 组失败:', e);
  }
}

// ---- Chrome 标签栏分组自动折叠 ----
let foldingBusy = false;
export async function foldOtherGroups(activeTabId) {
  if (foldingBusy) return;
  foldingBusy = true;
  try {
    const tab = await chrome.tabs.get(activeTabId).catch(() => null);
    if (!tab) return;
    const groups = await chrome.tabGroups.query({ windowId: tab.windowId });
    const activeGroupId = tab.groupId !== -1 ? tab.groupId : null;
    for (const g of groups) {
      if (g.id === activeGroupId) continue;
      if (!g.collapsed) {
        await chrome.tabGroups.update(g.id, { collapsed: true }).catch(() => {});
      }
    }
  } catch (e) {
    // 静默: 折叠失败不影响任何功能
  } finally {
    foldingBusy = false;
  }
}

// ---- 分组整理: 同名合并 + 空组清理 ----
let tidyInFlight = null;
export function tidyGroups() {
  if (tidyInFlight) return tidyInFlight;
  tidyInFlight = enqueueGroupOp(() => doTidyGroups())
    .finally(() => { tidyInFlight = null; });
  return tidyInFlight;
}

export async function collapseEmptyGroup(group) {
  let tmp = null;
  try {
    tmp = await chrome.tabs.create({
      url: 'about:blank', active: false, windowId: group.windowId,
    });
    await chrome.tabs.group({ tabIds: [tmp.id], groupId: group.id });
    await chrome.tabs.remove(tmp.id);
    tmp = null;
    return true;
  } catch (e) {
    if (tmp?.id) await chrome.tabs.remove(tmp.id).catch(() => {});
    return false;
  }
}

async function doTidyGroups() {
  try {
    const [groups, tabs] = await Promise.all([
      chrome.tabGroups.query({}),
      chrome.tabs.query({}),
    ]);
    if (!groups.length) return;

    const byWindow = new Map();
    for (const g of groups) {
      if (!byWindow.has(g.windowId)) byWindow.set(g.windowId, []);
      byWindow.get(g.windowId).push(g);
    }

    let tabsMoved = 0;
    const emptyGroups = [];

    for (const [, winGroups] of byWindow) {
      const sameName = new Map();
      for (const g of winGroups) {
        if (!g.title) continue;
        const key = g.title;
        if (!sameName.has(key)) {
          sameName.set(key, g);
        } else {
          const members = tabs.filter(t => t.groupId === g.id);
          if (members.length) {
            try {
              await chrome.tabs.group({
                tabIds: members.map(t => t.id),
                groupId: sameName.get(key).id,
              });
              tabsMoved += members.length;
            } catch (e) {
              console.error('合并分组失败:', g.title, e);
            }
          }
          emptyGroups.push(g);
        }
      }
      for (const g of winGroups) {
        const has = tabs.some(t => t.groupId === g.id);
        if (!has && !emptyGroups.find(x => x.id === g.id)) {
          emptyGroups.push(g);
        }
      }
    }

    let removed = 0;
    for (const g of emptyGroups) {
      if (await collapseEmptyGroup(g)) removed += 1;
    }

    if (tabsMoved > 0 || removed > 0) {
      console.log(`[TGS] 分组整理: 合并 ${tabsMoved} 个标签, 删除 ${removed} 个空组`);
      refreshSnapshot();
    }
  } catch (e) {
    console.error('分组整理失败:', e);
  }
}

export async function mergeDupGroups({ windowId, title }) {
  const groups = await queryGroupsByExactTitle(title, windowId);
  if (groups.length < 2) return { merged: 0, tabs: 0, removed: 0 };
  const keeper = groups[0];
  const others = groups.slice(1);
  const tabs = await chrome.tabs.query({ windowId });
  let moved = 0;
  for (const g of others) {
    const members = tabs.filter(t => t.groupId === g.id);
    if (!members.length) continue;
    try {
      await chrome.tabs.group({ tabIds: members.map(t => t.id), groupId: keeper.id });
      moved += members.length;
    } catch (e) {
      console.error('合并同名分组失败:', g.title, e);
    }
  }
  const left = await chrome.tabs.query({ windowId });
  let removed = 0;
  for (const g of others) {
    if (left.some(t => t.groupId === g.id)) continue;
    if (await collapseEmptyGroup(g)) removed += 1;
  }
  if (moved || removed) {
    console.log(`[TGS] 合并同名分组「${title}」: 并入 ${moved} 个标签, 删除 ${removed} 个空组`);
    refreshSnapshot();
  }
  return { merged: others.length, tabs: moved, removed };
}
