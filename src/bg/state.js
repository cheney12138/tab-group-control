// src/bg/state.js — 共享状态、规则索引、功能开关、手动保护集合与串行队列(DAG 叶节点)
import {
  createRuleMatcher,
  ruleHostOfUrl,
  normalizeSplitDomain,
  siteGroupNameOfUrl,
  siteRootOfUrl,
} from '../../rules-match.js';

// 格式: { 组名: [域名...], ... }。默认精确匹配该主机;写 "*.域名"
// 才连同所有子域一起归组,最长的一条优先。通配由用户显式声明或开关指定。
export const DEFAULT_RULES = {};

// Chrome 9 色轮转,新组按组名 hash 选色保证同名组颜色稳定
export const GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];

export function colorForGroup(name) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return GROUP_COLORS[hash % GROUP_COLORS.length];
}

// ---- 规则集与匹配器 ----
let ruleMatcher = createRuleMatcher(DEFAULT_RULES);
let currentRuleGroupNames = new Set();
let currentCustomRules = DEFAULT_RULES;
let rulesReadyPromise = null;

export function rebuildHostIndex(rules) {
  currentCustomRules = rules || {};
  ruleMatcher = createRuleMatcher(currentCustomRules);
  currentRuleGroupNames = new Set(Object.keys(currentCustomRules));
}

export function setRules(rules) {
  rebuildHostIndex(rules);
}

export function getCustomRules() {
  return currentCustomRules;
}

export function loadRules() {
  const run = (async () => {
    try {
      // 判定"已初始化"看 groupRules 键是否存在,而非规则是否非空——
      // 空规则集是合法状态(用户删光了),不能被默认规则复活。
      const stored = await chrome.storage.local.get('groupRules');
      if (stored && 'groupRules' in stored) {
        rebuildHostIndex(stored.groupRules || {});
      } else {
        await chrome.storage.local.set({ groupRules: DEFAULT_RULES });
        rebuildHostIndex(DEFAULT_RULES);
      }
    } catch (e) {
      console.error('加载分组规则失败:', e);
      rebuildHostIndex(DEFAULT_RULES);
    }
  })();
  rulesReadyPromise = run;
  return run;
}

export function getRulesReady() {
  return rulesReadyPromise || loadRules();
}

export function matchGroup(url) {
  // ruleHostOfUrl 只做 http(s) 守卫(chrome:// / about: 一律不命中);
  // 匹配器必须吃完整 URL——路径规则需要 pathname,传裸 host 等于废了该维度
  return ruleHostOfUrl(url) ? ruleMatcher.match(url) : null;
}

export function isRuleGroupName(title) {
  if (!title) return false;
  return currentRuleGroupNames.has(title);
}

// ---- 功能开关(冷启动就绪守卫 + switchTouched 竞态防护) ----
let autoGroupEnabled = true;
let siteGroupEnabled = false;
let siteSplitDomains = [];
let othersEnabled = true;

export function isAutoGroupEnabled() {
  return autoGroupEnabled;
}

export function isSiteGroupEnabled() {
  return siteGroupEnabled;
}

export function getSiteSplitDomains() {
  return siteSplitDomains;
}

export function isOthersEnabled() {
  return othersEnabled;
}

export function normalizeSplitList(raw) {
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

export function sameSplitList(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

const switchTouched = new Set();

export function setAutoGroupEnabled(v) {
  switchTouched.add('autoGroupEnabled');
  autoGroupEnabled = v !== false;
}

export function setSiteGroupEnabled(v) {
  switchTouched.add('siteGroupEnabled');
  siteGroupEnabled = !!v;
}

export function setSiteSplitDomains(raw) {
  switchTouched.add('siteSplitDomains');
  siteSplitDomains = normalizeSplitList(raw);
  return siteSplitDomains;
}

export function setOthersEnabled(v) {
  switchTouched.add('othersGroupEnabled');
  othersEnabled = v !== false;
}

export const switchReady = chrome.storage.local.get([
  'autoGroupEnabled', 'othersGroupEnabled', 'siteGroupEnabled', 'siteSplitDomains',
]).then((s) => {
  if (!switchTouched.has('autoGroupEnabled')) {
    autoGroupEnabled = s?.autoGroupEnabled !== false;
  }
  if (!switchTouched.has('othersGroupEnabled')) {
    othersEnabled = s?.othersGroupEnabled !== false;
  }
  if (!switchTouched.has('siteGroupEnabled')) {
    siteGroupEnabled = s?.siteGroupEnabled === true;
  }
  if (!switchTouched.has('siteSplitDomains')) {
    siteSplitDomains = normalizeSplitList(s?.siteSplitDomains);
  }
  return {
    needsSplitInit: siteGroupEnabled
      && !('siteSplitDomains' in (s || {}))
      && !switchTouched.has('siteSplitDomains'),
  };
}).catch(() => ({ needsSplitInit: false }));

/**
 * 同步更新开关内存态，返回需由协调层派发的副作用标记（避免 state.js 反向依赖 groups.js）。
 */
export function applySwitchChanges(changes) {
  const effects = {
    siteGroupToggled: null,
    splitDomainsChanged: false,
    othersToggled: null,
  };
  if ('autoGroupEnabled' in changes) {
    switchTouched.add('autoGroupEnabled');
    autoGroupEnabled = changes.autoGroupEnabled.newValue !== false;
    console.log('[TGS] 自动分组:', autoGroupEnabled ? '开启' : '关闭');
  }
  if ('siteGroupEnabled' in changes) {
    switchTouched.add('siteGroupEnabled');
    const nextEnabled = changes.siteGroupEnabled.newValue === true;
    if (nextEnabled !== siteGroupEnabled) {
      siteGroupEnabled = nextEnabled;
      console.log('[TGS] 按网站自动分组:', siteGroupEnabled ? '开启' : '关闭');
      effects.siteGroupToggled = siteGroupEnabled ? 'on' : 'off';
    }
  }
  if ('siteSplitDomains' in changes) {
    switchTouched.add('siteSplitDomains');
    const next = normalizeSplitList(changes.siteSplitDomains.newValue);
    if (!sameSplitList(next, siteSplitDomains)) {
      siteSplitDomains = next;
      effects.splitDomainsChanged = true;
    }
  }
  if ('othersGroupEnabled' in changes) {
    switchTouched.add('othersGroupEnabled');
    othersEnabled = changes.othersGroupEnabled.newValue !== false;
    console.log('[TGS] Others 兜底:', othersEnabled ? '开启' : '关闭');
    effects.othersToggled = othersEnabled;
  }
  return effects;
}

// ---- 手动干预标签保护 (Manual Tab IDs) ----
let manualTabIds = new Set();
let manualLoadedFromChange = false;

export let manualReady = chrome.storage.local.get('manualTabIds').then((s) => {
  if (!manualLoadedFromChange && Array.isArray(s?.manualTabIds)) {
    manualTabIds = new Set(s.manualTabIds);
  }
}).catch(() => {});

export function applyManualTabChanges(changes) {
  if ('manualTabIds' in changes) {
    manualLoadedFromChange = true;
    manualTabIds = new Set(Array.isArray(changes.manualTabIds.newValue) ? changes.manualTabIds.newValue : []);
    manualReady = Promise.resolve();
  }
}

export function hasManualTab(tabId) {
  return manualTabIds.has(tabId);
}

let manualOpChain = Promise.resolve();
export function enqueueManualOp(fn) {
  const run = manualOpChain.then(async () => {
    await manualReady;
    return fn();
  });
  manualOpChain = run.then(() => {}, () => {});
  return run;
}

export function markTabsManual(tabIds) {
  const ids = Array.isArray(tabIds) ? [...tabIds] : [tabIds];
  return enqueueManualOp(async () => {
    let changed = false;
    for (const id of ids) {
      if (id && id > 0 && !manualTabIds.has(id)) {
        manualTabIds.add(id);
        changed = true;
      }
    }
    if (changed) {
      await chrome.storage.local.set({ manualTabIds: [...manualTabIds] }).catch(() => {});
    }
  });
}

export function unmarkTabsManual(tabIds) {
  const ids = Array.isArray(tabIds) ? [...tabIds] : [tabIds];
  return enqueueManualOp(async () => {
    let changed = false;
    for (const id of ids) {
      if (id && manualTabIds.has(id)) {
        manualTabIds.delete(id);
        changed = true;
      }
    }
    if (changed) {
      await chrome.storage.local.set({ manualTabIds: [...manualTabIds] }).catch(() => {});
    }
  });
}

export function removeManualTabIdOnClose(tabId) {
  return enqueueManualOp(async () => {
    if (manualTabIds.has(tabId)) {
      manualTabIds.delete(tabId);
      await chrome.storage.local.set({ manualTabIds: [...manualTabIds] }).catch(() => {});
    }
  });
}

export function clearManualTabIdsOnStartup() {
  return enqueueManualOp(async () => {
    manualTabIds = new Set();
    await chrome.storage.local.set({ manualTabIds: [] }).catch(() => {});
  });
}

// ---- 托管网站组名集合 (Auto Site Group Names) ----
let autoSiteGroupNames = new Set();
let siteGroupsLoadedFromChange = false;

export let siteGroupsReady = chrome.storage.local.get('autoSiteGroupNames').then((s) => {
  if (!siteGroupsLoadedFromChange && Array.isArray(s?.autoSiteGroupNames)) {
    autoSiteGroupNames = new Set(s.autoSiteGroupNames.filter(x => typeof x === 'string' && x));
  }
}).catch(() => {});

export function applyAutoSiteChanges(changes) {
  if ('autoSiteGroupNames' in changes) {
    siteGroupsLoadedFromChange = true;
    const next = Array.isArray(changes.autoSiteGroupNames.newValue) ? changes.autoSiteGroupNames.newValue : [];
    autoSiteGroupNames = new Set(next.filter(x => typeof x === 'string' && x));
    siteGroupsReady = Promise.resolve();
  }
}

export function hasAutoSiteGroupName(name) {
  return !!name && autoSiteGroupNames.has(name);
}

export function getAutoSiteGroupNames() {
  return autoSiteGroupNames;
}

export function persistAutoSiteGroupNames() {
  return chrome.storage.local.set({ autoSiteGroupNames: [...autoSiteGroupNames] }).catch(() => {});
}

export function addAutoSiteGroupName(name) {
  if (!name || autoSiteGroupNames.has(name)) return Promise.resolve();
  autoSiteGroupNames.add(name);
  return persistAutoSiteGroupNames();
}

export function removeAutoSiteGroupName(name) {
  if (!name || !autoSiteGroupNames.has(name)) return Promise.resolve();
  autoSiteGroupNames.delete(name);
  return persistAutoSiteGroupNames();
}

export function clearAutoSiteGroupNames() {
  if (!autoSiteGroupNames.size) return Promise.resolve();
  autoSiteGroupNames.clear();
  return persistAutoSiteGroupNames();
}

export function pruneAutoSiteGroupNamesByLiveTitles(liveTitles) {
  let changed = false;
  for (const name of [...autoSiteGroupNames]) {
    if (!liveTitles.has(name)) {
      autoSiteGroupNames.delete(name);
      changed = true;
    }
  }
  return changed ? persistAutoSiteGroupNames() : Promise.resolve();
}

export function isAutoSiteGroupName(title) {
  return !!title && autoSiteGroupNames.has(title) && !isRuleGroupName(title);
}

export function isEngineManagedGroupName(title) {
  return title === 'Others' || isRuleGroupName(title) || isAutoSiteGroupName(title);
}

export function isCustomManualGroup(group) {
  return !!(group && group.title && !isEngineManagedGroupName(group.title));
}

// 站点组名解析: 若短名已被自定义规则占用, 回退到 siteRoot; 仍冲突则返回 null
export function resolveSiteGroupName(url) {
  const name = siteGroupNameOfUrl(url, siteSplitDomains);
  if (!name) return null;
  if (!isRuleGroupName(name)) return name;
  const root = siteRootOfUrl(url, siteSplitDomains);
  if (root && root !== name && !isRuleGroupName(root)) return root;
  return null;
}

// ---- 归组串行队列与自动移出护卫 ----
let groupQueue = Promise.resolve();
export function enqueueGroupOp(fn) {
  const run = groupQueue.then(fn);
  groupQueue = run.then(() => {}, () => {}); // 队列永续:吞掉错误继续排
  return run;
}

const autoGroupingTabIds = new Set();

export function markAutoGrouping(tabIds) {
  const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
  for (const id of ids) {
    if (id && id > 0) autoGroupingTabIds.add(id);
  }
}

export function releaseAutoGroupingLater(tabIds, delayMs = 300) {
  const ids = (Array.isArray(tabIds) ? [...tabIds] : [tabIds]).filter(id => id && id > 0);
  if (!ids.length) return;
  setTimeout(() => {
    for (const id of ids) autoGroupingTabIds.delete(id);
  }, delayMs);
}

export function isAutoGrouping(tabId) {
  return autoGroupingTabIds.has(tabId);
}
