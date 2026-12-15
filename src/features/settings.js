// features/settings.js: 设置面板组件(面板骨架 + 主题/开关)
// 与 main 的边界: 通过 initSettings(actions) 注入运行期依赖(render/refreshData/
// focusInput/getSettings/saveSettings/cleanStale)——
// 模块 import 阶段 main 的函数尚未就位,所以元素引用与监听注册全部收进
// initSettings,顶层只留纯函数定义
import { showToast, positionTabSlider } from '../core/dom.js';
import { THEME_ASSETS } from '../core/colors.js';
import { normalizeSplitDomain, inferSplitDomainsFromRules } from '../../rules-match.js';
import { loadRulesForEdit } from './rules.js';
import { refreshBackupStatus } from './backup.js';
import { refreshUpdateStatus } from './updater.js';
import { getEnabledViews, setViewVisible } from './views.js';
import { renderArchivedList, clearArchiveUnread } from './archive.js';

let actions = null;          // initSettings 注入的 main 侧能力
let settingsBtn = null;      // 以下元素引用在 initSettings 内赋值
let settingsPanel = null;
let optAutoGroup = null;
let optSiteGroup = null;
let siteSplitRow = null;
let siteSplitList = null;
let siteSplitInput = null;
let optOthersGroup = null;
let optForceMotion = null;

// ---- 强行动效(忽略系统「减弱动态效果」) ----
// 默认跟随系统(2026-11-12 动效审查 2.5 红线): 系统开了「减弱动态」的用户,
// 默认就该看到动效被压掉 —— 动效默认强制开启属于可访问性违规, 只有用户显式
// 打开开关才算主动选择忽略。显式开过(chrome.storage 写过 true / localStorage '1')
// 的用户不受影响, 仍是强制开。
// CSS 侧处决写成 html:not([data-force-motion="on"]) ⇒ 属性在 = 不处决。
// 必须**同步**落地:chrome.storage 是异步的,等它回来首帧已经画完(会看到"不动的首帧")。
// 所以用 localStorage 镜像做首帧依据;chrome.storage 仍是唯一真源(开面板时对账)。
function applyForceMotion(on, { explicit = false } = {}) {
  if (on) document.documentElement.setAttribute('data-force-motion', 'on');
  else document.documentElement.removeAttribute('data-force-motion');
  // 镜像必须**三态**: 只有用户显式扳过开关才落盘('1'/'0')。
  // ⚠️ 2026-11-14 review P0-1 病例: 旧版每次调用都无条件写镜像, "未表态 ⇒ 跟系统"
  // 推导出的值被写进 localStorage ⇒ 下次启动 '1' 被当成显式表态,
  // 系统之后再开「减弱动态」也永远不跟了 —— 红线("默认跟随系统")被自己架空。
  if (explicit) {
    try { localStorage.setItem('tgs-force-motion', on ? '1' : '0'); } catch (e) {}
  }
}
function prefersReduceMotion() {
  return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}
// 已表态('1'/'0')尊重表态; 未表态跟随系统(没开减弱动态 = 照常演)。启动路径不写镜像。
try {
  const storedLs = localStorage.getItem('tgs-force-motion');
  applyForceMotion(storedLs === '1' || (storedLs == null && !prefersReduceMotion()));
} catch (e) { applyForceMotion(!prefersReduceMotion()); }

async function loadForceMotionSwitch() {
  let on;
  let explicit = false;
  try {
    const stored = await chrome.storage.local.get('forceMotionEnabled');
    if (typeof stored?.forceMotionEnabled === 'boolean') { on = stored.forceMotionEnabled; explicit = true; }
    else on = !prefersReduceMotion(); // 未表态 ⇒ 跟系统(不写镜像)
  } catch (e) { on = !prefersReduceMotion(); }
  applyForceMotion(on, { explicit }); // chrome.storage 是真源, 表态过才同步镜像
  if (optForceMotion) optForceMotion.checked = on;
}

// 未表态期间系统偏好实时跟随(弹窗存活期内改系统设置也生效); 显式表态后不再跟
try {
  window.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => {
    let explicit = false;
    try { explicit = localStorage.getItem('tgs-force-motion') != null; } catch (e) {}
    if (!explicit) applyForceMotion(!prefersReduceMotion());
  });
} catch (e) {}

export function isSettingsOpen() {
  return !!(settingsPanel && settingsPanel.classList.contains('open'));
}

function syncViewToggleSwitches() {
  const enabled = getEnabledViews();
  document.querySelectorAll('[data-view-toggle]').forEach(el => {
    el.checked = enabled.includes(el.dataset.viewToggle);
  });
}

function openSettingsPanel() {
  if (settingsPanel.classList.contains('open')) return;
  settingsPanel.classList.add('open');
  if (document.activeElement && !settingsPanel.contains(document.activeElement)) {
    document.activeElement.blur?.();
  }
  if (!settingsPanel.hasAttribute('tabindex')) settingsPanel.setAttribute('tabindex', '-1');
  requestAnimationFrame(() => {
    if (settingsPanel.classList.contains('open') && !settingsPanel.contains(document.activeElement)) {
      settingsPanel.focus({ preventScroll: true });
    }
  });
  // 打开过一次设置面板后，齿轮小圆点立即消失，持久化已读，不常驻
  clearArchiveUnread();
  loadRulesForEdit();
  loadAutoGroupSwitch();
  loadSiteGroupSwitch();
  loadOthersGroupSwitch();
  loadForceMotionSwitch();
  syncViewToggleSwitches();
  const activePane = document.querySelector('.settings-tab.active')?.dataset.pane;
  if (activePane === 'archive') {
    renderArchivedList();
  } else {
    requestAnimationFrame(() => renderArchivedList());
  }
  // 每次点开设置面板都重算一次「上次导出 / 有未导出变更」——
  // 配置可能在面板关着时被自动分组 / 右键菜单改过
  refreshBackupStatus({ checkBridge: true }).catch(() => {});
  refreshUpdateStatus().catch(() => {});
  requestAnimationFrame(() => positionTabSlider(document.querySelector('.settings-tabs')));
}

export function closeSettingsPanel() {
  if (!settingsPanel.classList.contains('open')) return;
  settingsPanel.classList.remove('open');
  actions.focusInput();
}

function toggleSettingsPanel() {
  if (settingsPanel.classList.contains('open')) {
    closeSettingsPanel();
  } else {
    openSettingsPanel();
  }
}

// 设置面板选择 Tab: 分组(规则编辑) / 已归档 / 功能(偏好+快捷键+清理)。
function setSettingsPane(pane) {
  const groupPane = document.getElementById('pane-group');
  const archivePane = document.getElementById('pane-archive');
  const funcPane = document.getElementById('pane-func');
  const settingsActions = document.querySelector('.settings-actions');
  const isGroup = pane === 'group';
  document.querySelectorAll('.settings-tab').forEach(b => b.classList.toggle('active', b.dataset.pane === pane));
  if (groupPane) groupPane.classList.toggle('active', isGroup);
  if (archivePane) archivePane.classList.toggle('active', pane === 'archive');
  if (funcPane) funcPane.classList.toggle('active', pane === 'func');
  if (settingsActions) settingsActions.style.display = isGroup ? 'flex' : 'none';
  if (pane === 'archive') renderArchivedList();
  positionTabSlider(document.querySelector('.settings-tabs'));
}

export function toggleSettingsPane() {
  const panes = ['group', 'archive', 'func'];
  const activeTab = document.querySelector('.settings-tab.active');
  const cur = activeTab?.dataset.pane || 'group';
  const idx = panes.indexOf(cur);
  const next = panes[(idx + 1) % panes.length];
  setSettingsPane(next);
}

// 突出色: 每个主题独立维护突出色,切换主题时两套主色互不干扰
function markActiveSwatch(el) {
  document.querySelectorAll('.accent-swatch').forEach(x => x.classList.toggle('active', x === el));
}

function applyThemeAccent(theme) {
  const row = document.getElementById('accentRow');
  const fixed = (THEME_ASSETS[theme] || THEME_ASSETS.linear).fixedAccent;
  if (fixed) {
    // 主题资产表声明了 fixedAccent: 锁死设计色 + 隐藏整行"突出色"设置(本身只有一个色, 没有可选项)
    if (row) row.style.display = 'none';
    document.documentElement.dataset.accent = fixed;
    markActiveSwatch(null);
    return;
  }
  if (row) row.style.display = '';
  // 未锁突出色(如 linear): 保留用户自选(回落全局旧键再回落 blue)
  const savedAccent = localStorage.getItem('tgs-accent-linear') ||
                      localStorage.getItem('tgs-accent') || 'blue';
  document.documentElement.dataset.accent = savedAccent;
  const sw = [...document.querySelectorAll('.accent-swatch')].find(x => x.dataset.accent === savedAccent);
  if (sw) markActiveSwatch(sw);
}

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

function renderSiteSplitChips(domains) {
  if (!siteSplitList) return;
  siteSplitList.querySelectorAll('.host-chip').forEach(el => el.remove());
  const list = normalizeSplitList(domains);
  for (const domain of list) {
    const chip = document.createElement('span');
    chip.className = 'host-chip';
    chip.dataset.domain = domain;
    const label = document.createElement('span');
    label.textContent = domain;
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.title = '移除';
    delBtn.textContent = '×';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const next = list.filter(d => d !== domain);
      updateSiteSplitDomains(next, { toast: `已将 ${domain} 合并回主域` });
    });
    chip.appendChild(label);
    chip.appendChild(delBtn);
    siteSplitList.insertBefore(chip, siteSplitInput || null);
  }
}

function syncSiteSplitSection(enabled, domains) {
  if (!siteSplitRow) return;
  siteSplitRow.hidden = !enabled;
  if (enabled) renderSiteSplitChips(domains);
}

async function updateSiteSplitDomains(nextDomains, { toast = '' } = {}) {
  const domains = normalizeSplitList(nextDomains);
  let finalDomains = domains;
  const resp = await chrome.runtime.sendMessage({
    type: 'set-site-split-domains',
    domains,
  }).catch(() => null);
  if (resp?.ok && Array.isArray(resp.domains)) {
    finalDomains = resp.domains;
  } else {
    await chrome.storage.local.set({ siteSplitDomains: domains }).catch(() => {});
  }
  syncSiteSplitSection(optSiteGroup?.checked === true, finalDomains);
  if (toast) showToast(toast);
  await actions.refreshData({ forceFresh: true });
  actions.render();
  return finalDomains;
}

export async function toggleSiteSplitDomainAction(domain, shouldSplit) {
  const norm = normalizeSplitDomain(domain);
  if (!norm) return;
  const stored = await chrome.storage.local.get('siteSplitDomains').catch(() => ({}));
  const current = normalizeSplitList(stored?.siteSplitDomains);
  const next = shouldSplit
    ? (current.includes(norm) ? current : [...current, norm])
    : current.filter(d => d !== norm);
  const toast = shouldSplit ? `已按子域拆分 ${norm}` : `已将 ${norm} 合并回主域`;
  await updateSiteSplitDomains(next, { toast });
}

async function loadAutoGroupSwitch() {
  try {
    const stored = await chrome.storage.local.get('autoGroupEnabled');
    // 默认开启(undefined = 未设置过)
    optAutoGroup.checked = stored?.autoGroupEnabled !== false;
  } catch (e) {
    optAutoGroup.checked = true;
  }
}
async function loadSiteGroupSwitch() {
  try {
    const stored = await chrome.storage.local.get(['siteGroupEnabled', 'siteSplitDomains', 'groupRules']);
    // 默认关闭
    const enabled = stored?.siteGroupEnabled === true;
    if (optSiteGroup) optSiteGroup.checked = enabled;
    let domains = normalizeSplitList(stored?.siteSplitDomains);
    if (enabled && !('siteSplitDomains' in (stored || {}))) {
      domains = inferSplitDomainsFromRules(stored?.groupRules || {});
    }
    syncSiteSplitSection(enabled, domains);
  } catch (e) {
    if (optSiteGroup) optSiteGroup.checked = false;
    syncSiteSplitSection(false, []);
  }
}
async function loadOthersGroupSwitch() {
  try {
    const stored = await chrome.storage.local.get('othersGroupEnabled');
    // 默认开启(undefined = 未设置过),保持旧行为
    optOthersGroup.checked = stored?.othersGroupEnabled !== false;
  } catch (e) {
    optOthersGroup.checked = true;
  }
}

// ---- 初始化: 元素引用 + 全部监听注册(main 启动时调用一次) ----
export function initSettings(injected) {
  actions = injected;
  settingsBtn = document.getElementById('settingsBtn');
  settingsPanel = document.getElementById('settingsPanel');
// 同步 body.settings-open: 设置面板打开时把 toast 定位到设置空白区(顶部),
// 主视图(分组窗口)保持从底部弹起。
new MutationObserver(() => {
  document.body.classList.toggle('settings-open', settingsPanel.classList.contains('open'));
}).observe(settingsPanel, { attributes: true, attributeFilter: ['class'] });
settingsBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleSettingsPanel();
});
// 覆盖层的关闭按钮
document.getElementById('settingsCloseBtn').addEventListener('click', () => {
  closeSettingsPanel();
});

try {
  document.querySelectorAll('.settings-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      setSettingsPane(btn.dataset.pane);
    });
  });
} catch (e) { console.error('设置 Tab 初始化失败', e); }
positionTabSlider(document.querySelector('.settings-tabs'));
try {
  document.querySelectorAll('.accent-swatch').forEach(b => {
    b.addEventListener('click', () => {
      // 突出色只对 linear 开放(其余主题该行已隐藏), 因此只写 linear 的键
      document.documentElement.dataset.accent = b.dataset.accent;
      markActiveSwatch(b);
      try {
        localStorage.setItem('tgs-accent-linear', b.dataset.accent);
        localStorage.setItem('tgs-accent', b.dataset.accent);
      } catch (e) {}
      actions.render();
    });
  });
} catch (e) { console.error('突出色初始化失败', e); }
// 多主题风格切换: 原有 Linear(极简现代) / 新增 ink(水墨古风新中式)
const optTheme = document.getElementById('optTheme');
try {
  // 只认下拉里现存的 option: 已删主题(如已下线的终端蓝 herdr)的旧存档一律降级到 linear,
  // 否则会落在一个没有 CSS 命名空间支撑的裸 data-theme 上(选择框空白 + 主题块全失效)
  const KNOWN_THEMES = optTheme ? [...optTheme.options].map(o => o.value) : ['linear'];
  const pickTheme = (t) => (KNOWN_THEMES.includes(t) ? t : null);
  const currentTheme = pickTheme(localStorage.getItem('tgs-theme')) ||
                       pickTheme(document.documentElement.dataset.theme) || 'linear';
  document.documentElement.dataset.theme = currentTheme;
  if (optTheme) {
    optTheme.value = currentTheme;
    optTheme.addEventListener('change', () => {
      const selected = optTheme.value;
      document.documentElement.dataset.theme = selected;
      try {
        localStorage.setItem('tgs-theme', selected);
      } catch (e) {}
      applyThemeAccent(selected);
      actions.render(); // 重新渲染列表, 使新主题分组色号与竖线样式即刻生效
      // 切换主题改动字体/间距, 等布局稳定后重算滑块位置
      requestAnimationFrame(() => {
        positionTabSlider(document.querySelector('.view-tabs'));
        positionTabSlider(document.querySelector('.settings-tabs'));
      });
    });
  }
  applyThemeAccent(currentTheme);
  // 初始化量取滑块用的是旧主题几何(此时 data-theme 尚为 linear),
  // 主题真正应用后再重算一次,否则保存的 ink 主题会因字体/间距不同而错位
  requestAnimationFrame(() => positionTabSlider(document.querySelector('.view-tabs')));
} catch (e) {
  console.error('主题切换初始化失败', e);
}

// 自动分组总开关: 存 chrome.storage.local(background 读同一 key 判定是否归组)。
  optAutoGroup = document.getElementById('optAutoGroup');
optAutoGroup.addEventListener('change', async () => {
  await chrome.storage.local.set({ autoGroupEnabled: optAutoGroup.checked });
  if (optAutoGroup.checked) {
    // 开启时立即触发存量归组(散标签按规则+Others兜底收组),归完顺带整理
    showToast('自动分组已开启,正在归组存量标签…');
    try {
      await chrome.runtime.sendMessage({ type: 'group-existing' });
      setTimeout(async () => {
        await actions.refreshData();
        actions.render();
      }, 1500);
    } catch (e) { /* worker 未就绪时静默,规则已在 worker 生效 */ }
  } else {
    showToast('自动分组已关闭');
  }
});
// 按网站自动分组开关: 未命中自定义规则时同窗口同站 >=2 个自动成组(默认关闭)。
optSiteGroup = document.getElementById('optSiteGroup');
siteSplitRow = document.getElementById('siteSplitRow');
siteSplitList = document.getElementById('siteSplitList');
siteSplitInput = document.getElementById('siteSplitInput');
loadSiteGroupSwitch();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !optSiteGroup) return;
  if ('siteSplitDomains' in changes) {
    syncSiteSplitSection(optSiteGroup.checked === true, normalizeSplitList(changes.siteSplitDomains.newValue));
  }
});
optSiteGroup.addEventListener('change', async () => {
  const enabled = optSiteGroup.checked;
  const resp = await chrome.runtime.sendMessage({
    type: 'set-site-group-enabled',
    enabled,
  }).catch(() => null);
  let domains = [];
  if (resp?.ok) {
    domains = normalizeSplitList(resp.splitDomains);
  } else {
    await chrome.storage.local.set({ siteGroupEnabled: enabled }).catch(() => {});
    const stored = await chrome.storage.local.get(['siteSplitDomains', 'groupRules']).catch(() => ({}));
    if (stored && 'siteSplitDomains' in stored) {
      domains = normalizeSplitList(stored.siteSplitDomains);
    } else if (enabled) {
      domains = inferSplitDomainsFromRules(stored?.groupRules || {});
      await chrome.storage.local.set({ siteSplitDomains: domains }).catch(() => {});
    }
  }
  syncSiteSplitSection(enabled, domains);
  showToast(enabled
    ? '按网站自动分组已开启（同站 ≥2 个自动成组）'
    : '按网站自动分组已关闭');
  await actions.refreshData({ forceFresh: true });
  actions.render();
});
if (siteSplitInput) {
  let invalidAnimTimer = null;
  siteSplitInput.addEventListener('animationend', (e) => {
    if (e.animationName === 'invalid-flash') {
      clearTimeout(invalidAnimTimer);
      siteSplitInput.classList.remove('invalid-flash');
    }
  });
  const commitSplitInput = async ({ fromBlur = false } = {}) => {
    const raw = siteSplitInput.value.trim();
    if (!raw) return;
    clearTimeout(invalidAnimTimer);
    siteSplitInput.classList.remove('invalid-flash');
    const domain = normalizeSplitDomain(raw);
    if (!domain) {
      void siteSplitInput.offsetWidth;
      siteSplitInput.classList.add('invalid-flash');
      invalidAnimTimer = setTimeout(() => siteSplitInput.classList.remove('invalid-flash'), 1400);
      showToast('请输入有效的根域名（如 sankuai.com）');
      if (!fromBlur) siteSplitInput.focus();
      return;
    }
    const stored = await chrome.storage.local.get('siteSplitDomains').catch(() => ({}));
    const current = normalizeSplitList(stored?.siteSplitDomains);
    if (current.includes(domain)) {
      siteSplitInput.value = '';
      const existingChip = [...(siteSplitList?.querySelectorAll('.host-chip') || [])]
        .find(c => c.dataset.domain === domain);
      if (existingChip) {
        existingChip.classList.remove('dup-flash');
        void existingChip.offsetWidth;
        existingChip.classList.add('dup-flash');
        setTimeout(() => existingChip.classList.remove('dup-flash'), 1300);
      }
      showToast(`${domain} 已在拆分列表中`);
      return;
    }
    siteSplitInput.value = '';
    await updateSiteSplitDomains([...current, domain], { toast: `已按子域拆分 ${domain}` });
  };
  siteSplitInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      commitSplitInput({ fromBlur: false });
    } else if (e.key === 'Escape') {
      siteSplitInput.value = '';
      siteSplitInput.blur();
    }
  });
  siteSplitInput.addEventListener('blur', () => {
    commitSplitInput({ fromBlur: true });
  });
}
// Others 兜底开关: 未命中规则的散标签是否归入 Others 组。
// 关闭时"未分组保持散着"——规则只管命中的域名,清空规则 + 关兜底
// 即完全不做任何归组。存量迁移(开→收散标签 / 关→解散 Others 组)
  optOthersGroup = document.getElementById('optOthersGroup');
optOthersGroup.addEventListener('change', async () => {
  await chrome.storage.local.set({ othersGroupEnabled: optOthersGroup.checked });
  showToast(optOthersGroup.checked
    ? '未分组标签将归入 Others'
    : 'Others 组已解散,未分组标签保持散着');
  // 存量迁移在后台异步跑,稍后刷新列表显示新分组状态
  setTimeout(async () => {
    await actions.refreshData();
    actions.render();
  }, 1500);
});
// 快捷键速查已改为 hover 气泡(纯 CSS),无需 JS
// 强行动效开关(唯一出口 applyForceMotion —— 属性不许在别处被漏改)
optForceMotion = document.getElementById('optForceMotion');
optForceMotion.addEventListener('change', async () => {
  applyForceMotion(optForceMotion.checked, { explicit: true }); // 用户扳开关 = 显式表态
  try { await chrome.storage.local.set({ forceMotionEnabled: optForceMotion.checked }); } catch (e) {}
  showToast(optForceMotion.checked ? '动效已强制开启(忽略系统设置)' : '动效跟随系统设置');
});
const optOpenAsWindow = document.getElementById('optOpenAsWindow');
(async () => { // 初值(默认关: 未写过 = 贴图标弹出)
  try {
    const { openAsWindowEnabled } = await chrome.storage.local.get('openAsWindowEnabled');
    if (optOpenAsWindow) optOpenAsWindow.checked = !!openAsWindowEnabled;
  } catch (e) {}
})();
optOpenAsWindow.addEventListener('change', async () => {
  try { await chrome.storage.local.set({ openAsWindowEnabled: optOpenAsWindow.checked }); } catch (e) {}
  // onChanged 会即时 setPopup, 立刻生效
  showToast(optOpenAsWindow.checked ? '⌘E 已切换为唤起独立窗口' : '⌘E 已切换为贴图标弹出面板');
});
const optShowUrl = document.getElementById('optShowUrl');
// (模糊匹配开关已删: 功能保留、永远开启,不再暴露配置)
optShowUrl.checked = actions.getSettings().showUrl;
optShowUrl.addEventListener('change', () => {
  actions.getSettings().showUrl = optShowUrl.checked;
  actions.saveSettings();
  actions.render();
});
// 删除键位配置(见 settings.deleteKey 注释)
const optDeleteKey = document.getElementById('optDeleteKey');
optDeleteKey.value = actions.getSettings().deleteKey;
optDeleteKey.addEventListener('change', () => {
  actions.getSettings().deleteKey = optDeleteKey.value;
  actions.saveSettings();
  showToast('删除键已切换为: ' + optDeleteKey.selectedOptions[0].textContent);
});
// chrome:// 链接在扩展弹窗里不能直接打开,交由后台页处理
document.getElementById('shortcutLink').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

// 清理僵尸标签按钮
document.getElementById('cleanBtn').addEventListener('click', () => {
  actions.focusInput();
  actions.cleanStale();
});

syncViewToggleSwitches();
document.querySelectorAll('[data-view-toggle]').forEach(el => {
  el.addEventListener('change', () => {
    const ok = setViewVisible(el.dataset.viewToggle, el.checked);
    if (!ok) {
      el.checked = true;
      showToast('至少保留一个视图');
      return;
    }
    syncViewToggleSwitches();
  });
});
}
