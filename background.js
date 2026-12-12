// Tab Group Search 的 background:
// 1. worker 保活(QuicKey 原理): tabs/windows 事件持续重置休眠计时器
// 2. 标签快照: popup 即读即渲染
// 3. 自动分组(替代 Tabbiy): 域名规则 → 组,事件驱动 + 启动时批量归组存量
// 4. 分组整理: 同名合并 + 空组清理(唤起时触发)

// ---- 自动分组: 规则 ----
// 匹配逻辑与 popup 侧共用 rules-match.js(classic worker,importScripts 同步可得)
importScripts('rules-match.js');

// 格式: { 组名: [域名...], ... }。默认精确匹配该主机;写 "*.域名"
// 才连同所有子域一起归组,最长的一条优先。通配由用户显式声明或开关指定。
const DEFAULT_RULES = {};

// 规则集 → 匹配器(规则加载时构建,匹配沿标签链查表 O(标签数))
let ruleMatcher = createRuleMatcher(DEFAULT_RULES);
let currentRuleGroupNames = new Set();

function rebuildHostIndex(rules) {
  ruleMatcher = createRuleMatcher(rules);
  currentRuleGroupNames = new Set(Object.keys(rules || {}));
}

async function loadRules() {
  try {
    // 判定"已初始化"看 groupRules 键是否存在,而非规则是否非空——
    // 空规则集是合法状态(用户删光了),不能被默认规则复活。
    // (曾用独立标记位 groupRulesInit 判定,但标记只在首次写默认时落,
    // 升级用户的存量 storage 里没有它 → 升级后第一次 loadRules 把已保存
    // 的规则整个覆盖回 DEFAULT_RULES,"重载插件后删掉的分组全回来了"。
    // 键存在性检查对老用户/新用户/刻意清空三种情况都正确)
    const stored = await chrome.storage.local.get('groupRules');
    if (stored && 'groupRules' in stored) {
      rebuildHostIndex(stored.groupRules || {});
    } else {
      // 全新安装: 写入默认规则(用户的 Tabbiy 配置迁移)
      await chrome.storage.local.set({ groupRules: DEFAULT_RULES });
      rebuildHostIndex(DEFAULT_RULES);
    }
  } catch (e) {
    console.error('加载分组规则失败:', e);
    rebuildHostIndex(DEFAULT_RULES);
  }
}

function matchGroup(url) {
  // ruleHostOfUrl 只做 http(s) 守卫(chrome:// / about: 一律不命中);
  // 匹配器必须吃完整 URL——路径规则需要 pathname,传裸 host 等于废了该维度
  return ruleHostOfUrl(url) ? ruleMatcher.match(url) : null;
}

// 检查某个组名是否属于任何一条自定义域名规则
function isRuleGroupName(title) {
  if (!title) return false;
  return currentRuleGroupNames.has(title);
}

// Chrome 9 色轮转,新组按组名 hash 选色保证同名组颜色稳定
const GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
function colorForGroup(name) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return GROUP_COLORS[hash % GROUP_COLORS.length];
}

// 归组: 找同名现有组 → 有则并入,无则新建(带规则色)。
// 按窗口隔离(组不可跨窗口),在目标 tab 所在窗口找。
// 总开关: storage.autoGroupEnabled(false 时完全不归组,默认开)。
// 状态就绪 Promise: worker 冷启动时 storage 读取是异步的,事件若在读取完成前
// 到达会读到默认值 true(曾导致"关了开关仍归组")——归组前 await 就绪标记
let autoGroupEnabled = true;
// 按网站自动分组开关: 未命中自定义规则时同窗口同站 >=2 个自动成组(默认关闭)
let siteGroupEnabled = false;
// 按子域拆分的根域列表(例如 ['sankuai.com'] → multica.sankuai.com 归 multica)
let siteSplitDomains = [];
// Others 兜底开关: 未命中规则的散标签是否归入 Others 组。
// 关闭时规则只管命中的域名,其余标签保持散着(可选配置,默认开保持旧行为)
let othersEnabled = true;

function normalizeSplitList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const d = normalizeSplitDomain(item);
    if (d && !seen.has(d)) {
      seen.add(d);
      out.push(d);
    }
  }
  return out;
}

function sameSplitList(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

let splitInitInFlight = null;
async function ensureSiteSplitDomainsInitialized() {
  if (splitInitInFlight) return splitInitInFlight;
  splitInitInFlight = (async () => {
    const stored = await chrome.storage.local.get(['siteSplitDomains', 'groupRules']);
    if (stored && 'siteSplitDomains' in stored) {
      siteSplitDomains = normalizeSplitList(stored.siteSplitDomains);
      return siteSplitDomains;
    }
    const inferred = inferSplitDomainsFromRules(stored?.groupRules || {});
    siteSplitDomains = inferred;
    await chrome.storage.local.set({ siteSplitDomains: inferred });
    return siteSplitDomains;
  })().finally(() => {
    splitInitInFlight = null;
  });
  return splitInitInFlight;
}

let reconcileChain = Promise.resolve();
function reconcileSiteSplitChange() {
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

let switchReady = chrome.storage.local.get([
  'autoGroupEnabled', 'othersGroupEnabled', 'siteGroupEnabled', 'siteSplitDomains',
]).then((s) => {
  autoGroupEnabled = s?.autoGroupEnabled !== false;
  othersEnabled = s?.othersGroupEnabled !== false;
  siteGroupEnabled = s?.siteGroupEnabled === true;
  siteSplitDomains = normalizeSplitList(s?.siteSplitDomains);
  if (siteGroupEnabled && !('siteSplitDomains' in (s || {}))) {
    // 不阻塞 switchReady 死锁: 异步初始化完再补跑归组整理
    ensureSiteSplitDomainsInitialized().then(() => {
      if (autoGroupEnabled && siteGroupEnabled) {
        return reconcileSiteSplitChange();
      }
    }).catch(() => {});
  }
}).catch(() => {}); // 读取失败保持默认
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'autoGroupEnabled' in changes) {
    autoGroupEnabled = changes.autoGroupEnabled.newValue !== false;
    switchReady = Promise.resolve(); // onChanged 已是最新的,无需再等
    console.log('[TGS] 自动分组:', autoGroupEnabled ? '开启' : '关闭');
  }
  if (area === 'local' && 'siteGroupEnabled' in changes) {
    const nextEnabled = changes.siteGroupEnabled.newValue === true;
    switchReady = Promise.resolve();
    if (nextEnabled !== siteGroupEnabled) {
      siteGroupEnabled = nextEnabled;
      console.log('[TGS] 按网站自动分组:', siteGroupEnabled ? '开启' : '关闭');
      if (siteGroupEnabled) {
        ensureSiteSplitDomainsInitialized().then(() => {
          if (autoGroupEnabled && siteGroupEnabled) {
            return reconcileSiteSplitChange();
          }
        }).catch(() => {});
      } else {
        dissolveAutoSiteGroups();
      }
    }
  }
  if (area === 'local' && 'siteSplitDomains' in changes) {
    const next = normalizeSplitList(changes.siteSplitDomains.newValue);
    if (!sameSplitList(next, siteSplitDomains)) {
      siteSplitDomains = next;
      switchReady = Promise.resolve();
      if (autoGroupEnabled && siteGroupEnabled) {
        reconcileSiteSplitChange();
      }
    }
  }
  if (area === 'local' && 'othersGroupEnabled' in changes) {
    othersEnabled = changes.othersGroupEnabled.newValue !== false;
    console.log('[TGS] Others 兜底:', othersEnabled ? '开启' : '关闭');
    // 开关即时生效: 开 → 散标签收进 Others;关 → 存量 Others 组解散。
    // 挂 onChanged(浏览器投递,worker 活着必达),不依赖 popup 消息
    if (othersEnabled) {
      groupExistingTabs();
    } else {
      ungroupAllOthersGroups();
    }
  }
});

// ---- 手动干预标签保护 (Manual Tab IDs) ----
// 记录所有由用户手动移动过的标签 ID (无论是通过弹窗拖拽, 还是在 Chrome 标签栏手动拖动/归组)
// 只要标签被手动干预过, 自动分组引擎就彻底忽略该标签, 绝不自动强拆
let manualTabIds = new Set();
// 就绪标记(与 switchReady 同款): worker 冷启动时这次 storage 读取是异步的,
// 归组事件若在此之前到达, 读到的是空 Set ⇒ 本该被保护的标签被自动引擎搬走/
// 拆散。归组入口(doAutoGroupTab / groupExistingTabs)统一 await 它
let manualReady = chrome.storage.local.get('manualTabIds').then(s => {
  if (Array.isArray(s?.manualTabIds)) {
    manualTabIds = new Set(s.manualTabIds);
  }
}).catch(() => {});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'manualTabIds' in changes) {
    manualTabIds = new Set(Array.isArray(changes.manualTabIds.newValue) ? changes.manualTabIds.newValue : []);
    manualReady = Promise.resolve(); // onChanged 已是最新的, 无需再等冷启动读取
  }
});

// ---- 托管网站组名集合 (Auto Site Group Names) ----
// 记录引擎自动建出来的网站组名(仅在无同名组时新建并标记, 绝不篡夺用户手动建的同名组)
let autoSiteGroupNames = new Set();
let siteGroupsReady = chrome.storage.local.get('autoSiteGroupNames').then((s) => {
  if (Array.isArray(s?.autoSiteGroupNames)) {
    autoSiteGroupNames = new Set(s.autoSiteGroupNames.filter(x => typeof x === 'string' && x));
  }
}).catch(() => {});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'autoSiteGroupNames' in changes) {
    const next = Array.isArray(changes.autoSiteGroupNames.newValue) ? changes.autoSiteGroupNames.newValue : [];
    autoSiteGroupNames = new Set(next.filter(x => typeof x === 'string' && x));
    siteGroupsReady = Promise.resolve();
  }
});

function persistAutoSiteGroupNames() {
  return chrome.storage.local.set({ autoSiteGroupNames: [...autoSiteGroupNames] }).catch(() => {});
}

function addAutoSiteGroupName(name) {
  if (!name || autoSiteGroupNames.has(name)) return Promise.resolve();
  autoSiteGroupNames.add(name);
  return persistAutoSiteGroupNames();
}

function removeAutoSiteGroupName(name) {
  if (!name || !autoSiteGroupNames.has(name)) return Promise.resolve();
  autoSiteGroupNames.delete(name);
  return persistAutoSiteGroupNames();
}

function clearAutoSiteGroupNames() {
  if (!autoSiteGroupNames.size) return Promise.resolve();
  autoSiteGroupNames.clear();
  return persistAutoSiteGroupNames();
}

function isAutoSiteGroupName(title) {
  return !!title && autoSiteGroupNames.has(title) && !isRuleGroupName(title);
}

function isEngineManagedGroupName(title) {
  return title === 'Others' || isRuleGroupName(title) || isAutoSiteGroupName(title);
}

function isCustomManualGroup(group) {
  return !!(group && group.title && !isEngineManagedGroupName(group.title));
}

// 站点组名解析: 若短名已被自定义规则占用, 回退到 siteRoot; 仍冲突则返回 null
function resolveSiteGroupName(url) {
  const name = siteGroupNameOfUrl(url, siteSplitDomains);
  if (!name) return null;
  if (!isRuleGroupName(name)) return name;
  const root = siteRootOfUrl(url, siteSplitDomains);
  if (root && root !== name && !isRuleGroupName(root)) return root;
  return null;
}

function markTabsManual(tabIds) {
  const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
  let changed = false;
  for (const id of ids) {
    if (id && id > 0 && !manualTabIds.has(id)) {
      manualTabIds.add(id);
      changed = true;
    }
  }
  if (changed) {
    chrome.storage.local.set({ manualTabIds: [...manualTabIds] }).catch(() => {});
  }
}

function unmarkTabsManual(tabIds) {
  const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
  let changed = false;
  for (const id of ids) {
    if (id && manualTabIds.has(id)) {
      manualTabIds.delete(id);
      changed = true;
    }
  }
  if (changed) {
    chrome.storage.local.set({ manualTabIds: [...manualTabIds] }).catch(() => {});
  }
}

// tab 关闭时自动清理无效的记录
chrome.tabs.onRemoved.addListener((tabId) => {
  if (manualTabIds.has(tabId)) {
    manualTabIds.delete(tabId);
    chrome.storage.local.set({ manualTabIds: [...manualTabIds] }).catch(() => {});
  }
});

// 归组串行队列: onCreated/onUpdated 触发的 autoGroupTab 是 fire-and-forget
// 并发的,与规则保存触发的 cleanup→groupExisting→tidy 长链路交错时,
// tabGroups.query 查到的组可能在 tabs.group 执行前被并发流程搬空
// (空组即时消亡)或被 tidy 合并删除——"No group with id" 报错的主因。
// 排队执行消除自身并发,也顺带根治"两个标签同时 miss 各建一组"的
// 重复组(重复组正是 tidy 合并竞态的原料)
let groupQueue = Promise.resolve();
function enqueueGroupOp(fn) {
  const run = groupQueue.then(fn);
  groupQueue = run.then(() => {}, () => {}); // 队列永续:吞掉错误继续排
  return run;
}
function autoGroupTab(tab) {
  return enqueueGroupOp(() => doAutoGroupTab(tab));
}

// 精确组名查重: **绝不能**把 title 交给 chrome.tabGroups.query 的过滤条件。
// 真实 Chromium 里 query({title}) 走的是 pattern 匹配, '?' 与 '*' 被当通配符
// (已 E2E 实锤: 新建「任务?」直接并进了「任务1」, 新建「*」并进窗口首个组)。
// 所以只按窗口取全量分组, 再在 JS 侧做 === 比较。windowId 缺省时跨窗口查
async function queryGroupsByExactTitle(title, windowId) {
  const q = windowId ? { windowId } : {};
  const all = await chrome.tabGroups.query(q);
  return all.filter(g => (g.title || '') === title);
}

// 归组原子操作: 同窗口找同名组 → 并入;没有则新建并命名上色。
// 支持批量归组(同窗口多标签)与自动移出护卫(防止 tabs.onUpdated 误判为手动操作)
const autoGroupingTabIds = new Set();

async function ungroupTabsByEngine(tabIds) {
  const ids = (Array.isArray(tabIds) ? tabIds : [tabIds]).filter(id => id && id > 0);
  if (!ids.length) return;
  for (const id of ids) autoGroupingTabIds.add(id);
  try {
    await chrome.tabs.ungroup(ids);
  } finally {
    setTimeout(() => {
      for (const id of ids) autoGroupingTabIds.delete(id);
    }, 300);
  }
}

async function attachTabsToGroup(tabs, groupName, windowId, { markAutoSite = false } = {}) {
  const list = (Array.isArray(tabs) ? tabs : [tabs]).filter(t => t && t.id > 0);
  if (!list.length) return;
  const tabIds = list.map(t => t.id);
  const winId = windowId || list[0].windowId;
  for (const id of tabIds) autoGroupingTabIds.add(id);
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
    setTimeout(() => {
      for (const id of tabIds) autoGroupingTabIds.delete(id);
    }, 300);
  }
}

async function attachTabToGroup(tab, groupName) {
  await attachTabsToGroup([tab], groupName, tab.windowId, { markAutoSite: false });
}

// ---- 手动建组/并入: 唯一性只在"落库"层保证 (docs/group-uniqueness.md) ----
// Chrome 允许同窗口并存同名组(没有删组 API, 重复组只能靠 tidy 兜底), 所以任何
// "新建组"的动作都必须先查同窗口同名组: 有则并入, 无则新建。建组动作一律走
// enqueueGroupOp 串行队列 —— 与事件驱动的 autoGroupTab 互斥, 消除
// "双 query 双 miss 各建一个" 的竞态(重复组正是 tidy 合并竞态的原料)。
// 返回值: { merged, groupId }。merged = 命中已有同名组(颜色保持原样, 不打扰用户
// 正在用的组), 与 restore-group 恢复归档时同一口径。
async function createOrMergeGroup({ title, color, tabIds, windowId }) {
  const safeColor = GROUP_COLORS.includes(color) ? color : colorForGroup(title);
  const dup = await queryGroupsByExactTitle(title, windowId).catch(() => []);
  if (dup.length) {
    await chrome.tabs.group({ tabIds, groupId: dup[0].id });
    syncManualFlagAfterGrouping(tabIds, title);
    return { merged: true, groupId: dup[0].id };
  }
  const groupId = await chrome.tabs.group({
    tabIds,
    ...(windowId ? { createProperties: { windowId } } : {}),
  });
  await chrome.tabGroups.update(groupId, { title, color: safeColor });
  syncManualFlagAfterGrouping(tabIds, title);
  return { merged: false, groupId };
}

// 建组/并入后的 manualTabIds 显式对账(与 tabs.onUpdated 的 groupId 分支同一口径):
// 进了规则组 ⇒ 解除手动保护, 否则这个组从此再受不到规则变更管理;
// 进了普通/自定义组 ⇒ 记入手动保护。顺带刷新快照, 免得 popup 读到建组前的结构
function syncManualFlagAfterGrouping(tabIds, title) {
  if (isRuleGroupName(title)) unmarkTabsManual(tabIds);
  else markTabsManual(tabIds);
  refreshSnapshot();
}

// 改名/改色 (ADR-0007)。两条边界:
//   ① 目标名在本窗口已有**别的**同名组 ⇒ 拒绝(抛 code='dup')。改名不是合并: 静默并组
//      会让用户以为只换了个名字, 实际整组标签被搬去别处。唯一性靠"拒绝"保住,
//      而不是靠 tidy 事后兜底。
//   ② 规则组的名字是规则键 ⇒ renameRule 时同步改键。不改的后果不是"组不受管", 而是
//      规则与新名脱钩: 下一次自动分组照旧建一个旧名组(重复组的经典来源,
//      正是 docs/group-uniqueness.md 全篇在防的东西)。写 storage 即够了 ——
//      onChanged 会重建匹配索引并跑存量归组, 这里不再自己动一遍。
async function renameOrRecolorGroup({ groupId, title, color, renameRule }) {
  await siteGroupsReady;
  const group = await chrome.tabGroups.get(groupId);
  const oldTitle = group.title || '';
  // 精确比对: query({title}) 的通配符语义会把 '任务?'/'*' 当成同名(见 queryGroupsByExactTitle)
  const dup = await queryGroupsByExactTitle(title, group.windowId).catch(() => []);
  if (dup.some(g => g.id !== groupId)) {
    const err = new Error('同名分组已存在');
    err.code = 'dup';
    throw err;
  }

  const patch = { title };
  if (GROUP_COLORS.includes(color)) patch.color = color;
  await chrome.tabGroups.update(groupId, patch);

  if (oldTitle && oldTitle !== title && autoSiteGroupNames.has(oldTitle)) {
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
        if (k === oldTitle) next[title] = v;        // 键换新名, 域名原样搬过去
        else if (k !== title) next[k] = v;          // 新名已是别人的键: 不该发生(上面已拒), 保险丢弃
      }
      await chrome.storage.local.set({ groupRules: next });
      ruleRenamed = true;
    }
  }
  return { ruleRenamed };
}

// 解散: 成员退回未分组, 空组由 Chrome 回收(没有删组 API)。Chrome 的 onUpdated
// 会把它们计入手动白名单(changeInfo.groupId === -1 分支) ⇒ 规则组解散后不会被
// 自动分组立刻重组, 这正是"解散"该有的语义: 用户的显式动作优先于引擎
async function dissolveGroup(groupId) {
  const members = await chrome.tabs.query({ groupId });
  if (members.length) await chrome.tabs.ungroup(members.map(t => t.id));
  return { count: members.length };
}

async function doAutoGroupTabOnce(tab) {
  await switchReady; // 确保 storage 状态已加载(worker 冷启动竞态)
  await manualReady; // 同上: 手动保护白名单未就绪时不能做"是否受保护"的判断
  await siteGroupsReady;
  if (!autoGroupEnabled || !tab || !tab.id) return;
  const liveTab = await chrome.tabs.get(tab.id).catch(() => null);
  if (!liveTab) return;
  tab = liveTab;
  if (!tab.url || tab.url.startsWith('chrome')) return;
  // 保护 1: 手动干预移动过的标签(Chrome标签栏手动移动/弹窗拖拽/恢复)，自动规则一律忽略
  if (manualTabIds.has(tab.id)) return;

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
  if (siteGroupEnabled) {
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
        if (manualTabIds.has(t.id)) return false;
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
  if (othersEnabled) {
    if (current?.title === 'Others') return;
    await attachTabToGroup(tab, 'Others');
    return;
  }
  if (current && isAutoSiteGroupName(current.title)) {
    await ungroupTabsByEngine([tab.id]);
  }
}

async function doAutoGroupTab(tab) {
  try {
    await doAutoGroupTabOnce(tab);
  } catch (e) {
    // 竞态兜底: "No group with id" = 查到的组在归组调用前已被删(空组消亡
    // /同名组被 tidy 合并/窗口关闭)。重查一次,没有就重建——组只是壳,
    // 标签才是数据,重建无损。队列化后此路径已罕见,属最后防线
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
    // 标签本身已关闭(批量关闭/清理与 onUpdated 归组赛跑): 无物可归, 直接跳过
    if (/No tab with id/i.test(String(e?.message || ''))) return;
    console.error('归组失败:', e);
  }
}

// 启动/安装/规则保存时: 批量归组存量标签。
// 第一遍先处理 Layer 1 自定义规则; 第二遍处理未命中规则的标签(按网站分桶 / Others 兜底)
async function groupExistingTabs() {
  await switchReady;
  await manualReady; // 白名单就绪后再扫存量, 否则冷启动会把受保护标签全搬一遍
  await siteGroupsReady;
  if (!autoGroupEnabled) return;
  try {
    // 先从 storage 重读规则重建索引——归组消息可能与 storage.onChanged
    // (重建索引)竞态:消息先到时用的还是旧索引,新保存的规则对存量不生效。
    // 这里自读自建,不依赖外部时序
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
      if (manualTabIds.has(tab.id)) continue;
      const curGroup = (tab.groupId && tab.groupId !== -1) ? groupById.get(tab.groupId) : null;
      if (isCustomManualGroup(curGroup)) continue;
      const hit = matchGroup(tab.url);
      if (hit) {
        await autoGroupTab(tab);
        grouped += 1;
      }
    }

    // 第二遍: 未命中自定义规则的标签
    const [freshTabs, freshGroups] = await Promise.all([
      chrome.tabs.query({}),
      chrome.tabGroups.query({}),
    ]);
    const freshGroupById = new Map(freshGroups.map(g => [g.id, g]));

    if (siteGroupEnabled) {
      const buckets = new Map(); // `${windowId}\0${siteName}` -> { windowId, siteName, tabs }
      const unmatched = [];
      for (const tab of freshTabs) {
        if (!tab.url || tab.url.startsWith('chrome')) continue;
        if (manualTabIds.has(tab.id)) continue;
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

      for (const tab of unmatched) {
        const curGroup = (tab.groupId && tab.groupId !== -1) ? freshGroupById.get(tab.groupId) : null;
        if (tab.groupId === -1 || !tab.groupId) {
          if (othersEnabled) {
            await autoGroupTab(tab);
            grouped += 1;
          }
        } else if (curGroup && isAutoSiteGroupName(curGroup.title)) {
          if (othersEnabled) {
            await enqueueGroupOp(() => attachTabToGroup(tab, 'Others'));
          } else {
            await enqueueGroupOp(() => ungroupTabsByEngine([tab.id]));
          }
          grouped += 1;
        }
      }
    } else {
      for (const tab of freshTabs) {
        if (!tab.url || tab.url.startsWith('chrome')) continue;
        if (manualTabIds.has(tab.id)) continue;
        const curGroup = (tab.groupId && tab.groupId !== -1) ? freshGroupById.get(tab.groupId) : null;
        if (isCustomManualGroup(curGroup)) continue;
        if (matchGroup(tab.url)) continue;
        if ((tab.groupId === -1 || !tab.groupId) && othersEnabled) {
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

// 清理已不在任何窗口存在的失效自动网站组名
async function pruneStaleAutoSiteNames() {
  await siteGroupsReady;
  if (!autoSiteGroupNames.size) return;
  try {
    const groups = await chrome.tabGroups.query({});
    const liveTitles = new Set(groups.map(g => g.title || '').filter(Boolean));
    let changed = false;
    for (const name of [...autoSiteGroupNames]) {
      if (!liveTitles.has(name)) {
        autoSiteGroupNames.delete(name);
        changed = true;
      }
    }
    if (changed) await persistAutoSiteGroupNames();
  } catch (e) {
    console.error('清理无效自动网站组名失败:', e);
  }
}

// 关闭「按网站自动分组」时: 把引擎托管的网站组迁回 Others 或解散为散标签
function dissolveAutoSiteGroups() {
  return enqueueGroupOp(() => doDissolveAutoSiteGroups());
}

async function doDissolveAutoSiteGroups() {
  await switchReady;
  await manualReady;
  await siteGroupsReady;
  if (autoSiteGroupNames.size === 0) return;
  try {
    const [groups, tabs] = await Promise.all([
      chrome.tabGroups.query({}),
      chrome.tabs.query({}),
    ]);
    const targetGroupIds = new Set(
      groups.filter(g => isAutoSiteGroupName(g.title)).map(g => g.id)
    );
    if (targetGroupIds.size) {
      const targetTabs = tabs.filter(t => targetGroupIds.has(t.groupId) && !manualTabIds.has(t.id));
      if (othersEnabled) {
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

// ---- worker 保活 + 快照(原有) ----
let tabSnapshot = null;

// 快照刷新防抖: onCreated/onUpdated/onActivated/onRemoved 高频触发,
// 每次都是 tabs+tabGroups 两次全量跨进程 query——页面加载风暴期
// (一个标签连发 loading/title/favicon 多次 onUpdated)会放大成几十次。
// 100ms 窗口合并突发,快照最多旧 100ms,远小于 popup 的 2s 新鲜度窗口
let snapTimer = null;
function refreshSnapshot() {
  if (snapTimer) return; // 已有排队中的刷新,合并
  snapTimer = setTimeout(() => {
    snapTimer = null;
    chrome.tabs.query({}, (tabs) => {
      if (chrome.runtime.lastError) return;
      tabSnapshot = { tabs, ts: Date.now() };
      chrome.tabGroups.query({}, (groups) => {
        if (chrome.runtime.lastError) return;
        tabSnapshot.groups = groups;
      });
    });
  }, 100);
}

chrome.tabs.onActivated.addListener((activeInfo) => {
  refreshSnapshot();
  trackRecentTab(activeInfo.tabId);
  foldOtherGroups(activeInfo.tabId);
});

// ---- Chrome 标签栏分组自动折叠 ----
// 切换标签时: 当前标签所在的组保持展开,同窗口其他组全部折叠。
// 标签栏不再"全部展开太乱"——永远只有正在用的组是开的。
// 检查 tabGroups.onUpdated 用户手动展开的时序成本高,不做冲突处理:
// 用户手动展开某组 → 切走标签时会被再次折叠(这是"自动管理"的语义,
// Tabbiy 同类功能亦如此)。要临时看别的组就点开,切走自动收
let foldingBusy = false;
async function foldOtherGroups(activeTabId) {
  if (foldingBusy) return; // onActivated 高频触发,防重入
  foldingBusy = true;
  try {
    const tab = await chrome.tabs.get(activeTabId).catch(() => null);
    if (!tab) return;
    // 仅折叠当前窗口的组(其他窗口不动)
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

// ---- 返回上一个标签(MRU 栈) ----
// onActivated 每次标签切换时压栈;快捷键触发时跳到栈顶(上一个使用的标签)。
// 跳转本身也会触发 onActivated(新条目入栈),所以 A→B→快捷键→A→快捷键→B
// 天然形成互跳循环——与 Tabbiy 的 "recent tab" 行为一致
let recentTabIds = []; // 最近使用的 tabId 序列,[0] 是上一个(最新的已切走)
const MAX_RECENT = 30;

// 防抖: 一次跨窗口跳转会连发两个事件——onFocusChanged(此时 tabs.update
// 可能尚未生效,query 到的是目标窗口的旧 active)和 onActivated(时序最准)。
// 只认最后一次,避免旧 active 被错误提升到栈顶污染 MRU 顺序
let trackTimer = null;
function trackRecentTab(tabId) {
  if (trackTimer) clearTimeout(trackTimer);
  trackTimer = setTimeout(() => {
    trackTimer = null;
    // 从栈中移除该 id(避免重复),再压到已活跃端
    recentTabIds = recentTabIds.filter(id => id !== tabId);
    recentTabIds.unshift(tabId);
    if (recentTabIds.length > MAX_RECENT) recentTabIds.length = MAX_RECENT;
    // 持久化到 storage.session(worker 被杀后 MRU 不丢,
    // 否则重启空栈→⌥E 空转——两台机器都复现的根因)
    chrome.storage.session.set({ recentTabs: recentTabIds }).catch(() => {});
  }, 150);
}

// worker 冷启动: 恢复上次会话的 MRU 栈
chrome.storage.session.get('recentTabs').then((s) => {
  if (Array.isArray(s?.recentTabs)) {
    recentTabIds = s.recentTabs.filter(id => Number.isInteger(id));
    console.log(`[TGS] MRU 栈已恢复: ${recentTabIds.length} 条`);
  }
}).catch(() => {});

async function gotoPreviousTab() {
  // 栈顶(最新)是当前标签,跳到 [1];若 [1] 不存在(刚启动只有一次切换)则跳 [0]
  let targetIdx = recentTabIds.length > 1 ? 1 : 0;
  // 目标标签可能已被关闭,循环往后找第一个还活着的
  while (targetIdx < recentTabIds.length) {
    const targetId = recentTabIds[targetIdx];
    try {
      const tab = await chrome.tabs.get(targetId);
      await chrome.windows.update(tab.windowId, { focused: true });
      await chrome.tabs.update(targetId, { active: true });
      return; // 激活成功(trackRecentTab 会被 onActivated 重新压栈)
    } catch (e) {
      // 标签已关闭,从栈里移除,继续往后找(同步持久化,防死 id 复活)
      recentTabIds.splice(targetIdx, 1);
      chrome.storage.session.set({ recentTabs: recentTabIds }).catch(() => {});
    }
  }
}
chrome.tabs.onRemoved.addListener(refreshSnapshot);
// 分组结构自身的变更(建组/命名/解散/收空壳)也会让 tabSnapshot 变旧: 只靠
// tabs 事件的话, 建组后 ~1s 内 popup 拿到的快照仍有旧 tabs[].groupId 与缺组。
// 存在性判断: 老环境/受限环境可能没有这些事件, 缺了也不该让 worker 挂掉
if (chrome.tabGroups?.onCreated) chrome.tabGroups.onCreated.addListener(() => refreshSnapshot());
if (chrome.tabGroups?.onUpdated) chrome.tabGroups.onUpdated.addListener(() => refreshSnapshot());
if (chrome.tabGroups?.onRemoved) chrome.tabGroups.onRemoved.addListener((group) => {
  refreshSnapshot();
  if (group?.title && autoSiteGroupNames.has(group.title)) {
    enqueueGroupOp(async () => {
      await siteGroupsReady;
      if (!autoSiteGroupNames.has(group.title)) return;
      const remaining = await queryGroupsByExactTitle(group.title).catch(() => []);
      if (!remaining.length) await removeAutoSiteGroupName(group.title);
    });
  }
});
// 切换窗口不触发 tabs.onActivated——这里补压 MRU 栈,否则窗口间的
// 来回切换全不进栈,⌥E 互跳会跳过它们(多窗口下"失灵"的主因)。
// WINDOW_ID_NONE = 所有窗口失焦(切去了别的 app),不压
chrome.windows.onFocusChanged.addListener((windowId) => {
  refreshSnapshot();
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  chrome.tabs.query({ active: true, windowId }, (tabs) => {
    if (!chrome.runtime.lastError && tabs?.length) trackRecentTab(tabs[0].id);
  });
});
// tab 被 Chrome 自动丢弃(discard,内存紧张时后台 tab 会发生)时 id 会
// 重新分配——栈里原位换新 id,否则留死 id,⌥E 会跳到比预期更早的标签
chrome.tabs.onReplaced.addListener((newTabId, oldTabId) => {
  const idx = recentTabIds.indexOf(oldTabId);
  if (idx > -1) {
    recentTabIds[idx] = newTabId;
    chrome.storage.session.set({ recentTabs: recentTabIds }).catch(() => {});
  }
});

// onCreated/onUpdated: 保活 + 自动归组(新标签/页面跳转到规则域名)
chrome.tabs.onCreated.addListener((tab) => {
  refreshSnapshot();
  autoGroupTab(tab); // 新建时 url 可能还未就绪,onUpdated 的 url 变化会兜底
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.title || changeInfo.url || changeInfo.audible !== undefined
    || changeInfo.mutedInfo !== undefined || changeInfo.groupId !== undefined) {
    refreshSnapshot();
  }
  // 感知用户在 Chrome 原生标签栏手动移动/归组: 非插件自身自动归组触发时
  if (changeInfo.groupId !== undefined && !autoGroupingTabIds.has(tabId)) {
    if (changeInfo.groupId > 0) {
      chrome.tabGroups.get(changeInfo.groupId).then((group) => {
        if (group && isRuleGroupName(group.title)) {
          // 移动之后在已有规则的分组下: 不计入白名单, 自动分组照常操作它(若此前在白名单中则解除保护)
          unmarkTabsManual(tabId);
        } else {
          // 移动之后在非规则分组下(如自定义项目组): 计入白名单保护
          markTabsManual(tabId);
        }
      }).catch(() => {
        markTabsManual(tabId);
      });
    } else {
      // 移出到散标签未分组: 计入白名单保护
      markTabsManual(tabId);
    }
  }
  if (changeInfo.url) autoGroupTab(tab); // 导航到新域名时归组
});

// worker 冷启动: 加载规则 → 快照 → 存量归组(跳过已在组里的)
loadRules().then(() => {
  refreshSnapshot();
  groupExistingTabs();
});
// Chrome 启动: 预热快照(MRU 栈在下方冷启动恢复)。
// worker 本身随 Chrome 拉起,不需要"唤醒";但启动期磁盘忙,
// 首次 tabs.query 可能拿到"恢复中"的中间态(标题/图标未定型)。
// 延迟 2s 再刷一次快照,等会话恢复基本完成后用最终态覆盖,
// 弹窗首唤起时快照即新鲜
chrome.runtime.onStartup.addListener(() => {
  setTimeout(refreshSnapshot, 2000);
});
// 安装/更新: 规则重载(用户可能在设置面板改过 storage,storage 变化自动生效)
chrome.runtime.onInstalled.addListener(() => {
  loadRules().then(groupExistingTabs);
});
// 规则变更(popup 设置面板写入 storage)时: 重建索引 + 立即存量归组。
// 之前只重建索引、依赖 popup 发 group-existing 消息触发归组——但 worker
// 休眠时消息会直接丢失(receiving end not exist),且 storage 写入不依赖
// worker,导致"规则保存成功但存量永远不归"。onChanged 由浏览器投递,
// worker 活着时必达,归组挂在这里才是可靠路径
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.groupRules) {
    const oldRules = changes.groupRules.oldValue || {};
    const newRules = changes.groupRules.newValue || {};
    rebuildHostIndex(newRules);
    console.log('[TGS] 分组规则已更新,触发存量归组');
    // 串行链: 清理规则删除的遗留(被删的组、被移出的域名 → Others)
    // → 存量归组(新规则命中的迁入) → 整理(收掉搬空的旧组)。
    // 清理与归组处理的集合不相交,但整理必须等清理完成才能看到空组
    cleanupRemovedRules(oldRules, newRules)
      .then(() => groupExistingTabs())
      .then(() => tidyGroups());
  }
});

// ---- 规则删除的遗留清理 ----
// "编辑完分组之后,规则和分组没有消失"的核心根因: 归组逻辑单向(只拉进
// 不踢出),删掉规则后旧 Chrome 组原封不动。这里用变更前后差集反向清理:
//   1. 组名被删(old 有 new 无)→ 组内标签全部迁入 Others
//   2. 域名被移出某组(组还在)→ 该域名的标签不再命中任何规则,
//      若当前组名是被编辑过的规则组名 → 迁入 Others
// 保护: 只清理"当前组名在 old 规则组名集合里"的标签——用户手动建的组
// (组名不在规则里)不动。且只挂在规则变更路径,不进启动路径,避免每次
// 重启都拆手动组
async function cleanupRemovedRules(oldRules, newRules) {
  await switchReady;
  if (!autoGroupEnabled) return;
  try {
    // 差集算在"覆盖"上而不是"规则字符串"上: 规则通配后删掉 bilibili.com,
    // 遗留在组里的标签主机名是 www.bilibili.com,拿字符串比对永远差不出来
    const oldMatcher = createRuleMatcher(oldRules);
    const newMatcher = createRuleMatcher(newRules);
    if (!oldMatcher.index.size) return;
    // 旧规则组名集合(重命名也算"删旧组":旧名组里的标签若域名仍命中
    // 新规则会被 groupExistingTabs 迁走,这里只负责没被迁走的部分)
    const oldGroupNames = new Set(Object.keys(oldRules));

    const tabs = await chrome.tabs.query({});
    let moved = 0;
    for (const tab of tabs) {
      if (!tab.url || tab.url.startsWith('chrome')) continue;
      if (tab.groupId === -1 || !tab.groupId) continue; // 散标签没有遗留
      // 差分必须吃完整 URL(与 matchGroup 同一理由): 路径规则删除后,
      // 传裸 host 会让"该路径也不再覆盖"永远检测不到,标签赖在死规则组里
      if (oldMatcher.match(tab.url) == null) continue;
      // 当前组名须是被编辑过的规则组(手动组不动)
      const current = await chrome.tabGroups.get(tab.groupId).catch(() => null);
      if (!current || !oldGroupNames.has(current.title)) continue;
      // 仍命中新规则(同域另一条兜底,如删掉路径规则后落回裸域名):
      // 当场迁去新命中的组——不能指望 groupExistingTabs,旧组此刻已脱离规则名册,
      // 会被它的"自定义手动组不拆"保护当成手动组永远冻结(保护条款打架的缝)
      const newHit = newMatcher.match(tab.url);
      if (newHit) {
        if (newHit !== current.title) {
          await enqueueGroupOp(() => attachTabToGroup(tab, newHit));
          moved += 1;
        }
        continue;
      }
      // 走归组串行队列,与事件驱动的 autoGroupTab 互斥
      // (query→group 两步竞态与归组同源)
      await enqueueGroupOp(() => moveTabFromRemovedRule(tab, current.title));
      moved += 1;
    }
    if (moved > 0) console.log(`[TGS] 规则删除清理: ${moved} 个标签迁入 Others`);
  } catch (e) {
    console.error('规则删除清理失败:', e);
  }
}

// 规则删除后标签去向: Others 兜底开 → 迁入所在窗口的 Others 组(没有则新建);
// 关 → 解散成散标签。旧组搬空后由 tidyGroups 收尸
async function moveTabFromRemovedRule(tab, fromTitle) {
  try {
    if (!othersEnabled) {
      await ungroupTabsByEngine([tab.id]);
      return;
    }
    await attachTabToGroup(tab, 'Others');
  } catch (e) {
    console.error(`规则删除后迁移失败(${fromTitle}):`, e);
  }
}

// 解散所有窗口的 Others 兜底组(兜底开关关闭时): 组内标签退回未分组,
// 组随最后一个标签移出自动删除。"Others"是扩展保留组名(不支持自定义),
// 解散不会碰用户手动建的规则组
async function ungroupAllOthersGroups() {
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

// ---------------------------------------------------------------------------
// 独立搜索窗口(2026-10-14, 用户参考 QuicKey 的窗口模式):
// popup.html?win=1 以 chrome.windows.create({type:'popup'}) 拉起 —— 无边框
// 普通窗口, 可拖拽缩放, 位置尺寸记忆。两个入口一份代码, 功能样式天然对齐。
//   · 重复唤起 → 聚焦已有窗口, 不再开新的;
//   · 面板 URL 会进历史, 开后 1s 删掉(QuicKey 同款, 不污染历史);
//   · SW 随时回收 ⇒ 窗口 id 只做缓存, 查找走 runtime.getContexts 重校真。
// ---------------------------------------------------------------------------
const STANDALONE_URL = chrome.runtime.getURL('popup.html') + '?win=1';
let standaloneWinId = null;

async function findStandaloneWindow() {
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

// 问活动标签页的 content.js 要指针屏幕坐标(面板锚点只是兜底 —— 面板永远
// 开在图标附近, 而"跟随指针"要的是真鼠标位置; chrome:// 页没脚本 → 150ms 超时)
async function queryMousePos() {
  try {
    const actives = await chrome.tabs.query({ active: true });
    // 弹出面板可能算 lastFocusedWindow(无标签页), 挑普通窗口里的活动 tab
    const tab = actives.find(t => t.windowId > 0 && /^https?:/.test(t.url || ''));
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

async function openStandalone() {
  const mouse = await queryMousePos();
  const existing = await findStandaloneWindow();
  if (existing) {
    standaloneWinId = existing.id;
    try {
      await chrome.windows.update(existing.id, { focused: true });
      return;
    } catch (e) {
      // 病例: 关窗后立刻唤起, getContexts 可能撞上正在关闭的窗口 ——
      // update 抛错时落回新建, 不能就此返回(用户按了没反应)
      standaloneWinId = null;
    }
  }
  const { standaloneBounds: b = {} } = await chrome.storage.local.get('standaloneBounds');
  const w = Math.max(480, b.width || 480);   // 尺寸 = 弹窗固有 480×520, 尊重拖拽记忆
  const h = Math.max(520, b.height || 520);
  // 2026-10-14 用户口径: "尺寸跟插件唤起的窗口期望一样"、"跟随指针位置唤起,
  // 更方便选中"、"拿不到鼠标就默认放居中, 至少离两边都近"。
  // 位置优先级: 真指针(content.js 查询) > 聚焦普通窗口的几何中心 > Chrome 默认。
  // 位置不再记忆 —— 指针/居中都是动态的, 只有宽高值得记。
  let left, top;
  if (mouse) {
    left = Math.round(mouse.x);
    top = Math.round(mouse.y);
  } else {
    try {
      const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
      const fw = wins.find(x => x.focused) || wins[wins.length - 1];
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
    // 病例: 锚点贴屏幕边缘 + 窗口较大时超出可见区 50%, create 直接报错
    // (= ⌘E 又"没反应")。去掉位置重试, 让 Chrome 自己安排落点。
    if (createOpts.left === undefined) throw e;
    delete createOpts.left;
    delete createOpts.top;
    win = await chrome.windows.create(createOpts);
  }
  standaloneWinId = win.id;
  // 立即删可能早于历史落库, 等 1s(QuicKey 同款注释)
  setTimeout(() => chrome.history.deleteUrl({ url: STANDALONE_URL }).catch(() => {}), 1000);
}

// 快捷键命令: A/B 互跳
// (2026-11-03 用户口径: "我现在不是有这个配置吗, 如果做不了全局的, 就别多此一举
//  用 cmd shift e 绑定快捷键了. 没必要" —— open-window 命令撤掉: 设置里"唤起为
//  独立窗口"开关 + ⌘E 已经覆盖同一个需求, 再挂一个 ⌘⇧E 只是多一个键位要记)
chrome.commands.onCommand.addListener((command) => {
  if (command === 'previous-tab') {
    gotoPreviousTab().catch(e => console.error('返回上一标签失败:', e));
  }
});

// "唤起为独立窗口"⇒ 弹出面板整个不创建(2026-10-14 用户录屏: ⌘E 先在图标
// 位置闪一下面板再开窗 —— 面板转发流程的固有闪现; 且面板锚点已弃用,
// 面板在链路里已无作用)。setPopup('') 后图标点击与 ⌘E(_execute_action)
// 直接触发 action.onClicked → 直接开窗, 无中间页。main.js 的转发路径保留
// 作兜底(setPopup 未及应用的边角)。
async function applyActionMode() {
  try {
    const { openAsWindowEnabled } = await chrome.storage.local.get('openAsWindowEnabled');
    await chrome.action.setPopup({ popup: openAsWindowEnabled ? '' : 'popup.html' });
  } catch (e) {}
}
applyActionMode(); // setPopup 是持久态, SW 每次启动重设一次确保与设置一致
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.openAsWindowEnabled) applyActionMode();
});
chrome.action.onClicked.addListener(() =>
  openStandalone().catch(e => console.error('独立窗口打开失败:', e)));

// 拖拽缩放后记住位置尺寸(下限限制在 create 时做, 这里照单全收)
chrome.windows.onBoundsChanged.addListener(async (win) => {
  if (win.type !== 'popup') return;
  if (standaloneWinId !== win.id) {
    const found = await findStandaloneWindow();
    if (!found || found.id !== win.id) return;
    standaloneWinId = win.id;
  }
  await chrome.storage.local.set({ standaloneBounds: {
    left: win.left, top: win.top, width: win.width, height: win.height } });
});

// ---- 版本检查（静默每日最多一次，不阻塞 worker） ----
const UPDATE_MANIFEST_URL = 'https://raw.githubusercontent.com/cheney12138/tab-group-control/main/manifest.json';
const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const UPDATE_FETCH_TIMEOUT_MS = 5000;

function compareVersions(a, b) {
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

async function checkForUpdates({ force = false } = {}) {
  let prevState = null;
  try {
    const stored = await chrome.storage.local.get(['autoCheckUpdateEnabled', 'updateState']);
    prevState = stored?.updateState || null;
    if (!force) {
      if (stored?.autoCheckUpdateEnabled === false) {
        return { ok: true, skipped: true, state: prevState };
      }
      if (prevState?.checkedAt && (Date.now() - prevState.checkedAt < UPDATE_CHECK_INTERVAL_MS)) {
        return { ok: true, cached: true, state: prevState };
      }
    }
  } catch (e) {
    if (!force) return null;
  }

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
    const error = e?.name === 'AbortError' ? '请求超时' : String(e?.message || e);
    if (force) return { ok: false, error };
    return null;
  } finally {
    clearTimeout(timer);
  }
}

setTimeout(() => {
  checkForUpdates({ force: false }).catch(() => {});
}, 4000);

// popup 消息: 快照 / 整理触发
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const reply = (result) => sendResponse({ ok: true, ...result });
  const fail = (err) => sendResponse({ ok: false, error: err?.code || String(err?.message || err) });
  // content script 心跳: 消息到达本身已重置休眠计时器,显式应答让
  // sendMessage 正常收尾(不应答会让 content 侧 promise 悬挂到超时)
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
    // ⌘E 转发(设置"唤起为独立窗口"): 弹出面板自关前请我们开窗;
    // 位置由 openStandalone 自行决定(真指针 > 居中), 面板锚点已弃用
    openStandalone().then(() => sendResponse({ ok: true })).catch((e) => fail(e));
    return true; // 异步应答, 保持通道(等应答再自关, 消息不会丢)
  }
  if (msg?.type === 'get-snapshot') {
    const fresh = tabSnapshot && (Date.now() - tabSnapshot.ts < 2000)
      ? tabSnapshot : null;
    sendResponse({ snapshot: fresh });
    return;
  }
  if (msg?.type === 'set-tab-audible' && msg.tabId > 0) {
    if (tabSnapshot?.tabs) {
      const target = tabSnapshot.tabs.find(t => t.id === msg.tabId);
      if (target) target.audible = !!msg.audible;
    }
    sendResponse({ ok: true });
    return;
  }
  if (msg?.type === 'tidy-groups') {
    tidyGroups();
    sendResponse({ ok: true });
  }
  if (msg?.type === 'group-existing') {
    // 存量归组(把未分组的散标签按规则+Others兜底收进组),
    // 完成后顺带跑一次整理(合并可能产生的同名组)
    groupExistingTabs().then(() => tidyGroups());
    sendResponse({ ok: true });
  }
  // 恢复归档建组: 与自动归组同一串行队列。popup 直调 Chrome API 时,
  // query→group 两步间隙 autoGroupTab 可能也在为同名组建组——
  // 双 query 双 miss 各建一个(Chrome 无删组 API,重复组只能靠 tidy 兜底),
  // 建组动作收拢到这条队列后,双方对同名组的检查互斥
  if (msg?.type === 'restore-group') {
    const { title, color, tabIds, windowId } = msg || {};
    if (!title || !Array.isArray(tabIds) || !tabIds.length) {
      sendResponse({ ok: false, error: '参数无效' });
      return;
    }
    // 归档卡的颜色不可信(历史数据/导入), 认不出就退回 grey —— 旧行为不变
    enqueueGroupOp(() => createOrMergeGroup({
      title, color: GROUP_COLORS.includes(color) ? color : 'grey', tabIds, windowId,
    })).then(reply, fail);
    return true; // 队列异步完成后再 sendResponse,保持消息通道开放
  }

  // 手动建组: 与 restore-group 同一条队列、同一唯一性口径(见 createOrMergeGroup)
  if (msg?.type === 'create-group') {
    const { title, color, tabIds, windowId } = msg || {};
    if (!title || !Array.isArray(tabIds) || !tabIds.length) {
      sendResponse({ ok: false, error: '参数无效' });
      return;
    }
    enqueueGroupOp(() => createOrMergeGroup({ title, color, tabIds, windowId })).then(reply, fail);
    return true;
  }

  // 手动改名/改色(分组编辑, ADR-0007): 实现与两条边界见 renameOrRecolorGroup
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

  // 解散分组: 成员全部移出, 空组由 Chrome 回收(没有删组 API)
  if (msg?.type === 'dissolve-group') {
    const { groupId } = msg || {};
    if (!(groupId > 0)) {
      sendResponse({ ok: false, error: '参数无效' });
      return;
    }
    enqueueGroupOp(() => dissolveGroup(groupId)).then(reply, fail);
    return true;
  }

  // 合并同窗口同名分组(组头右键, 见 render 的 dup 标记): 用户看见异常态后的显式
  // 修复动作, 与 tidyGroups 的自动兜底是同一套动作、同一套竞态纪律 —— 走队列,
  // 与 autoGroupTab 对同名组的 query→group 互斥
  if (msg?.type === 'merge-dup-groups') {
    const { windowId, title } = msg || {};
    if (!title || !(windowId > 0)) {
      sendResponse({ ok: false, error: '参数无效' });
      return;
    }
    enqueueGroupOp(() => mergeDupGroups({ windowId, title })).then(reply, fail);
    return true;
  }

  // 设置「按子域拆分的根域」并立即完成存量迁移 + 清理 + 整理
  if (msg?.type === 'set-site-split-domains') {
    (async () => {
      await switchReady;
      const domains = normalizeSplitList(msg.domains);
      siteSplitDomains = domains;
      await chrome.storage.local.set({ siteSplitDomains: domains });
      if (autoGroupEnabled && siteGroupEnabled) {
        await reconcileSiteSplitChange();
      }
      return { domains };
    })().then(reply, fail);
    return true;
  }

  // 切换「按网站自动分组」开关: 开启时先完成首次推断与存量迁移, 返回最新 splitDomains
  if (msg?.type === 'set-site-group-enabled') {
    (async () => {
      await switchReady;
      const enabled = !!msg.enabled;
      siteGroupEnabled = enabled;
      await chrome.storage.local.set({ siteGroupEnabled: enabled });
      if (enabled) {
        await ensureSiteSplitDomainsInitialized();
        if (autoGroupEnabled) {
          await reconcileSiteSplitChange();
        }
      } else {
        await dissolveAutoSiteGroups();
        refreshSnapshot();
      }
      return { enabled: siteGroupEnabled, splitDomains: siteSplitDomains };
    })().then(reply, fail);
    return true;
  }
});

// ---- 分组整理: 同名合并 + 空组清理 ----
// 单例化 + 串行化: 唤起时的 tidy-groups 与规则保存链可能同时触发。后来者拿到
// 的是**正在跑**的那个 Promise。
// 必须进 enqueueGroupOp 的原因: tidy 会 tabs.group 搬标签、tabs.create 收空壳,
// 而 createOrMergeGroup 是"先 tabs.group 再 tabGroups.update"两步——tidy 若在两步
// 中间把刚建的空组当空壳收掉, 后续 update 就是 "No group with id"。队列互斥后两者
// 不可能交错。
// ⚠️ 也因此 mergeDupGroups 不得 await tidyInFlight: 两者现在由同一条队列
// 互斥执行, 再 await 就变成自己等自己 —— 永久死锁。
let tidyInFlight = null;
function tidyGroups() {
  if (tidyInFlight) return tidyInFlight;
  tidyInFlight = enqueueGroupOp(() => doTidyGroups())
    .finally(() => { tidyInFlight = null; });
  return tidyInFlight;
}

// 空组收尸: Chrome 没有删组 API, 只能往里塞一个一次性临时标签再关掉, 组随之被回收。
// tidyGroups 与 mergeDupGroups 共用(重复组合并后留下的空壳也走这条路)
async function collapseEmptyGroup(group) {
  // chrome.tabs.create 返回的是单个 Tab 对象(不可迭代): 曾写成 `const [tmp] = await ...`,
  // 必抛 TypeError 且被下面的 catch 吞掉, 则建出来的 about:blank 无人关闭 ——
  // 每合并一次就泄漏一根幽灵标签(E2E 实测 4→5)。用普通变量 + catch 里兜底关闭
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
    // 组可能已被合并顺带删除; 临时标签建出来了就必须关掉, 不能留在窗口里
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

    for (const [windowId, winGroups] of byWindow) {
      const sameName = new Map();
      for (const g of winGroups) {
        // 未命名组(只点"新建组"没命名, title 为空串)不参与同名合并:
        // 空串相等不代表"同一个组", 多个未命名组是合法并存状态,
        // 当成重复组暴力合并会把用户刚拉好的几个组全搬进一个壳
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

// ---- 同窗口同名分组: 显式合并(组头右键「合并同名分组」) ----
// tidyGroups 是唤起时的自动兜底, 这条是用户看见 dup 标记后的手动修复。口径与 tidy
// 一致: 同一窗口内所有同名组 → 第一个为 keeper, 其余组的标签搬进去, 搬空的壳用
// 临时标签法收尸。**只按窗口隔离**: 跨窗口的同名组是合法的, 一根标签都不动。
async function mergeDupGroups({ windowId, title }) {
  // 不 await tidyInFlight: tidyGroups 与 mergeDupGroups 都在 enqueueGroupOp 队列里,
  // 已由队列互斥; 再等 tidyInFlight 就是自己等自己(队列里等一个排队中的任务) ⇒ 死锁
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
  // 搬完重查存活标签: 只剩真·空壳才收尸(已经被 Chrome 回收的组, 临时标签法会失败)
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
