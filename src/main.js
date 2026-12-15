// 按分组展示的标签页搜索:
// 读取 chrome.tabGroups 中由 Tabbiy 等插件创建的原生分组,
// 搜索结果按分组分区显示,支持模糊匹配与拼音首字母场景下的子串匹配。

// 独立窗口模式(popup.html?win=1, background 经 chrome.windows.create 拉起):
// html.standalone 让 CSS 填满真窗口; currentWindowId 改解析为聚焦的普通窗口
const IS_STANDALONE = new URLSearchParams(location.search).has('win');
if (IS_STANDALONE) document.documentElement.classList.add('standalone');

// core 层
import { groupKey } from './core/format.js';
import { showToast, resultsEl, rowByTabId, indexOfRow, input } from './core/dom.js';
import { recentlyRestoredTabs, mediaTabIds, state, collapsed, searchCollapsed, saveCollapsed, activeCollapsed, tabItemByTabId } from './core/store.js';
import { remapGroupOrder } from './core/group-order.js';
import { IS_MAC, MOD, DEBUG } from './core/platform.js';
// features
import { isGroupPopOpen, closeGroupPop, isRulesImportOpen, closeRulesImport } from './features/rules.js';
import { initSettings, isSettingsOpen, closeSettingsPanel, toggleSettingsPane } from './features/settings.js';
import { initArchive, updateSettingsBadge } from './features/archive.js';
import { initMedia, applyMediaRowState, setMediaBtnState, SVG_MUTE, SVG_UNMUTE, probeMediaTabs, probeOneTab } from './features/media.js';
import { initUndo, isUndoAvailable, doUndo, restoreUndoBatch } from './features/undo.js';
import { initClean, cleanStaleTabs } from './features/clean.js';
import { initNav, setActive, moveActiveTo, focusCurrentTab, navUnits, clearActiveUnit, findGroupOfTab } from './features/nav.js';
import { initDnd } from './features/dnd.js';
import { initCloseBatch } from './features/close-batch.js';
import { initGroupEdit, isGroupEditOpen, closeGroupEdit } from './features/group-edit.js';
import { initBackup, isBackupRestoreOpen, closeBackupRestore, isFilePickerOpen } from './features/backup.js';
import { initUpdater, isUpdateModalOpen, closeUpdateModal } from './features/updater.js';
import { initSearch, search, searchValue, closeOneDuplicate, resetCmd } from './features/search.js';
import { hasMultiSelection, clearMultiSelection, extendMultiSelection, closeMultiSelection } from './features/multi-select.js';
import { initBlockCaret, refreshBlockCaret } from './features/caret.js';
import { initRender, render, closeTab, switchTo, copyTabUrl, endEntrance, collapseGroupAnimated, expandGroupAnimated } from './features/render.js';
import { reduceMotion } from './features/row-anim.js';
import { initViews, getEnabledViews, setView } from './features/views.js';
import { initGroupJump, isGroupJumpOpen, closeGroupJump } from './features/group-jump.js';

// 性能埋点(无条件输出): 脚本开始执行的时刻。

// ---- 设置 ----
const settings = {
  showUrl: localStorage.getItem('tgs-showurl') === '1',  // 显示 URL 行,默认关(需要自己打开)
  // 删除标签的快捷键。历史上默认 ⌘⌫,但 macOS 部分输入法/键盘工具会给
  // 裸退格误置 metaKey,"没按 ⌘ 也删标签"的 bug 反复出现的根源。
  // 判定已改用 e.code(物理键位,不受输入法影响),但仍提供配置:
  //   cmd-bs / ⌘⌫   — 默认,最不容易误触
  //   bs / 裸退格    — 光标在输入框起点时删除选中行(顺手但有误删风险)
  //   dbl-bs / 双击退格 — QuicKey 风格,500ms 内两次裸退格=删除
  deleteKey: localStorage.getItem('tgs-deletekey') || 'cmd-bs',
};
function saveSettings() {
  localStorage.setItem('tgs-showurl', settings.showUrl ? '1' : '0');
  localStorage.setItem('tgs-deletekey', settings.deleteKey);
}

// HTML 里的修饰键占位符填充(mac: ⌘ / Windows: Ctrl+)
document.querySelectorAll('.k-c, .k-cmd').forEach(el => el.textContent = MOD);
// Windows 下 ⌫/⇧/⌘ 等 mac 符号换成文字
if (!IS_MAC) {
  document.querySelectorAll('.shortcut-table td:first-child').forEach(td => {
    td.innerHTML = td.innerHTML
      .replaceAll('⌫', 'Backspace')
      .replaceAll('⇧', 'Shift+')
      .replaceAll('⌘', 'Ctrl+');
  });
}

// 折叠状态已迁至 core/store.js(collapsed/searchCollapsed/saveCollapsed/activeCollapsed)
// 极简模糊匹配: 返回匹配到的字符下标数组,不匹配返回 null
// 拼音匹配(pinyin-data.js 提供 GB2312 全量汉字→无调拼音,29KB):
// 全拼模式——"dingdan" 匹配「订单管理」;首字母 "dd" 也兼容(前缀命中)。
// ---- tabs.onUpdated 事件路由(main 侧) ----
// 媒体状态分支委托 features/media;归组分支做列表新鲜度刷新
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // 外部变化(页面内直接暂停/播完)的同步路径。注意: 弹窗按钮点击已由
  // applyMediaRowState 乐观更新过,这里到达时状态一致,幂等无害
  if (changeInfo.audible !== undefined && tabId > 0) {
    applyMediaRowState(tabId, !!changeInfo.audible);
  }
  if (changeInfo.mutedInfo !== undefined && tabId > 0) {
    const row = rowByTabId(tabId);
    const muteBtn = row?.querySelector('.media-btn[data-action="mute"], .media-btn[title="静音"], .media-btn[title="取消静音"]');
    if (muteBtn) {
      const isMuted = !!changeInfo.mutedInfo.muted;
      setMediaBtnState(muteBtn, isMuted ? SVG_UNMUTE : SVG_MUTE, isMuted ? '取消静音' : '静音');
    }
  }
  // 归组变化(规则保存后的存量迁移/新标签自动归组/标签栏手动拖拽)即时反映。
  // 每个被迁标签一条事件,归组风暴时成串到达——防抖合并成一次刷新;
  // background 快照不含 groupId 变化(它只刷 title/url/audible/muted),
  // 必须 forceFresh 直查;签名比对无变化不渲染,不打断用户正在进行的操作
  if (changeInfo.groupId !== undefined) scheduleGroupRefresh();
  // 页面加载完成单点补探(与 media.js 的 loading 跳过配套): 重启/换机后全量
  // 探针会漏掉当时还在 loading 的 tab, 在这里各自加载完各自补, 一次一个
  if (changeInfo.status === 'complete' && tabId > 0 && tab &&
      !tab.discarded && /^https?:/.test(tab.url || '')) {
    probeOneTab(tabId);
  }
});
let groupRefreshTimer = null;
let refreshGen = 0;
let userNavigated = false;
let autoCloseHoldUntil = 0;
const holdAutoClose = (ms = 2500) => {
  autoCloseHoldUntil = Math.max(autoCloseHoldUntil, Date.now() + ms);
};

function scheduleGroupRefresh() {
  clearTimeout(groupRefreshTimer);
  groupRefreshTimer = setTimeout(async () => {
    if (document.querySelector('.tab-item.closing, .group-header.closing')) return;
    const sig = (list) => JSON.stringify(list.map(x =>
      [x.tab.id, x.tab.url, x.duplicates?.length || 0, x.group?.title || '', !!x.tab.audible]));
    const before = sig(state.allTabs);
    const gen = refreshGen + 1;
    await loadTabs({ forceFresh: true });
    if (gen !== refreshGen) return;
    if (document.querySelector('.tab-item.closing, .group-header.closing')) return;
    if (sig(state.allTabs) !== before) {
      search(searchValue());
      render();
    }
  }, 400);
}

const SNAPSHOT_TIMEOUT_MS = 120;
function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
  ]);
}

async function loadTabs(opts = {}) {
  const gen = ++refreshGen;
  const t0 = performance.now();
  // 优先用 background 维护的快照(worker 常驻,数据即时)——省掉三连查询。
  // 快照陈旧/不可用时回退直接查询。
  // opts.forceFresh: 标签增删/归档/恢复后强制实时直查, 绝不读旧快照缓存
  let tabs, groups;
  let fromSnapshot = false;
  const currentWinPromise = chrome.windows.getCurrent().catch(() => null);
  if (!opts.forceFresh) {
    try {
      const resp = await withTimeout(
        chrome.runtime.sendMessage({ type: 'get-snapshot' }), SNAPSHOT_TIMEOUT_MS
      );
      if (resp?.snapshot) {
        tabs = resp.snapshot.tabs;
        groups = resp.snapshot.groups || [];
        fromSnapshot = true;
      }
    } catch (e) { /* worker 未就绪或超时,走正常查询 */ }
  }
  if (!fromSnapshot) {
    // 分组查询失败不应拖垮整个列表(例如权限缺失时仍可搜索,只是无分组头)
    [tabs, groups] = await Promise.all([
      chrome.tabs.query({}),
      chrome.tabGroups.query({}).catch(err => {
        console.error('查询分组失败:', err);
        return [];
      }),
    ]);
  }
  let nextCurrentWindowId = null;
  if (IS_STANDALONE) {
    // 独立窗口里 getCurrent 是面板自己(无标签页) —— "当前窗口"取最后聚焦的
    // 普通浏览器窗口(QuicKey 的 getLastWindow 同款语义), 否则当前窗口视图为空
    const wins = await chrome.windows.getAll({ windowTypes: ['normal'] }).catch(() => []);
    nextCurrentWindowId = (wins.find(w => w.focused) || wins[wins.length - 1])?.id ?? null;
  } else {
    nextCurrentWindowId = (await currentWinPromise)?.id ?? null;
  }
  if (gen !== refreshGen) return false;
  state.currentWindowId = nextCurrentWindowId;
  if (DEBUG) console.log(`[TGS] loadTabs 耗时: ${(performance.now() - t0).toFixed(1)}ms, 标签数: ${tabs.length}${fromSnapshot ? '(快照)' : '(直查)'}`);
  const groupById = new Map(groups.map(g => [g.id, g]));
  // 收集窗口序号映射(过滤发生在收集之后,保证编号连续且与实际窗口一致)
  state.windowIds = [...new Set(tabs.map(t => t.windowId))].sort((a, b) => a - b);
  // 按最近使用时间倒排: 分组区顺序由组内最新标签决定,组内同样按最近使用排序
  const sorted = tabs
    .map(t => {
      if (!t.url && t.pendingUrl) t.url = t.pendingUrl;
      const restored = recentlyRestoredTabs.get(t.id);
      if (restored) {
        if (!t.url || t.url === 'about:blank') t.url = restored.url;
        if (!t.title || t.title === 'Loading...' || t.title === t.url) t.title = restored.title;
        if (!t.favIconUrl && restored.favIconUrl) t.favIconUrl = restored.favIconUrl;
        if (restored.lastAccessed != null) t.lastAccessed = restored.lastAccessed;
      }
      return t;
    })
    .filter(t => t.url && !t.url.startsWith('chrome-extension://'))
    // tie-break: 重启/换机后恢复的 tab lastAccessed 全部近似相等, 排序退化为
    // 任意序 —— 当前活动 tab 必须赢平局(代表行、组序都靠它)
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0) ||
                    Number(!!b.active) - Number(!!a.active))
    .map(t => ({ tab: t, group: groupById.get(t.groupId) || null }));
  // 重复合并(QuicKey 同款): 同 URL 多个标签合成一条,保留最近使用的代表,
  // duplicates 记全部副本 id(右上角角标显示份数)。tabs 已按 lastAccessed
  // 倒排,先见的即代表。
  // 合并限定同一窗口内: 跨窗口的同 URL 各自保留——窗口是独立工作区,
  // 跨窗口合并会让另一窗口的标签"消失"(只归属到代表所在的窗口)
  state.allTabs = [];
  const byUrl = new Map();
  for (const item of sorted) {
    const key = `${item.tab.windowId}|${item.tab.url}`;
    const prev = byUrl.get(key);
    if (prev) {
      prev.duplicates.push(item.tab.id);
      if (item.tab.audible) prev.tab.audible = true;
    } else {
      item.duplicates = []; // 初始化副本数组
      byUrl.set(key, item);
      state.allTabs.push(item);
    }
  }
}

// 定位当前标签: 清空搜索回到全量视图,展开其所在分组,平滑滚到该行并闪烁高亮
let locateTimer = null;
function locateCurrentTab() {
  // 搜索/命令态会过滤掉当前标签,先复位到全量分组视图
  if (state.searching || input.value.trim()) {
    input.value = '';
    resetCmd();
    state.searching = false;
    search('');
  }
  const cur = state.filtered.find(f => f.tab.active
    && (state.currentWindowId == null || f.tab.windowId === state.currentWindowId));
  if (!cur) { showToast('当前标签不在视图中'); return; }

  // 所在分组折叠则展开
  const gk = cur.group ? groupKey(cur.group) : '__ungrouped__';
  if (cur.group && collapsed.has(gk)) {
    // 带动画展开(review P1-3: 5 个展开入口之一, 原先硬切)
    expandGroupAnimated(gk, collapsed);
  }
  // render 后 DOM 重建,重新找行
  const row = rowByTabId(cur.tab.id);
  if (!row) { showToast('找不到该标签行'); return; }

  // 显式定位操作: 键盘光标同步移到当前 tab(随后 Enter 即切回、↑↓ 从它
  // 开始导航)——归档恢复后光标曾在恢复组首个 tab 上,定位应把它带回来,
  // 而不是只播放一次性脉冲后光标留在原地
  const idx = indexOfRow(row);
  if (idx !== -1) setActive(idx);

  row.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
  row.classList.remove('locating');
  void row.offsetWidth; // 强制 reflow,重启动画
  row.classList.add('locating');
  clearTimeout(locateTimer);
  locateTimer = setTimeout(() => row.classList.remove('locating'), 1400);
}

document.getElementById('locateBtn').addEventListener('click', locateCurrentTab);




// (规则加载已合并进上方 settingsBtn 主监听器——展开即刷新,
// 独立监听器的时序判断曾与主监听器的 toggle 竞态导致永远不加载)

// 全局键盘路由: 监听 document 而非 input,任何元素拿走焦点后快捷键依然有效。
// 仅当焦点在其他真实输入控件(设置面板的 checkbox 等)时放行原生行为
document.addEventListener('keydown', async (e) => {
  // 中文输入法组合输入(拼音未上屏)期间,按键全部让位给输入法:
  // composing 中按回车是"确认拼音串上屏",不是"选中结果"——不拦的话
  // 拼音打一半回车,标签瞬间被切走,输入内容全丢。上下键同理(选候选词),
  // 退格是删拼音字母。e.isComposing 是标准属性;keyCode 229 是 Safari
  // 及部分输入法 composition 期间 keydown 的通用标记,双保险
  if (e.isComposing || e.keyCode === 229) return;
  // 诊断: 所有退格按键的真实修饰键状态(排查"没按 cmd 却触发关闭"的键位映射问题)
  // 仅 DEBUG 下输出——生产里这是每次退格都打的高频日志
  if (DEBUG && e.key === 'Backspace') {
    console.log('[TGS] Backspace 按下:', {
      meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey,
      key: e.key, code: e.code,
      focusIn: document.activeElement === input,
    });
  }
  // ⌘C 复制 URL: 提到 isOtherInput 之前,保证在设置面板(焦点在控件上)也能用。
  // 若输入框里有选中文本则放行原生复制。
  // 只认**选中行**: 没有选中行时连 preventDefault 都不做(把 ⌘C 还给浏览器原生复制),
  // 也不用"当前窗口的激活标签"兜底 —— 那会让"复制"的对象与屏幕上的光标无关
  if ((e.key === 'c' || e.key === 'C') && (e.metaKey || e.ctrlKey)) {
    const sel = window.getSelection();
    if (!(sel && sel.toString())) {
      // focusedUnit 是 handleShortcuts 内部变量,这里用 navUnits() 找 active 行
      const anyActiveUnit = navUnits().find(u => u.classList.contains('active'));
      const target = anyActiveUnit && anyActiveUnit.classList.contains('tab-item')
        ? state.filtered.find(f => f.tab.id === Number(anyActiveUnit.dataset.tabId))
        : null;
      if (target) { e.preventDefault(); copyTabUrl(target.tab); }
    }
  }
  // ESC: 提前到 isOtherInput 之前处理, 否则焦点在设置控件(select 等)上时,
  // 浏览器默认行为会把 popup 窗口关掉。设置打开→关设置;分组弹层打开→关弹层。
  if (e.key === 'Escape') {
    if (isGroupJumpOpen()) {
      e.preventDefault();
      closeGroupJump();
      input.focus();
      return;
    }
    if (isGroupPopOpen()) {
      e.preventDefault();
      closeGroupPop();
      return;
    }
    // 分组编辑卡: 与分组弹层同理提前于 isOtherInput —— 否则焦点在卡片输入框上时
    // 这一下 Esc 会落到浏览器默认行为上(popup 直接被关掉)。卡片自己也会吃掉 Esc,
    // 这里是焦点跑出卡片时的兼底
    if (isGroupEditOpen()) {
      e.preventDefault();
      closeGroupEdit();
      return;
    }
    // 更新脚本弹层优先于设置面板: 弹层叠在面板上, 这一下 Esc 只该关弹层
    if (isUpdateModalOpen()) {
      e.preventDefault();
      closeUpdateModal();
      return;
    }
    // 恢复备份弹层优先于设置面板: 弹层是叠在面板上的, 这一下 Esc 只该关弹层
    if (isBackupRestoreOpen()) {
      e.preventDefault();
      closeBackupRestore();
      return;
    }
    if (isRulesImportOpen()) {
      e.preventDefault();
      closeRulesImport();
      return;
    }
    if (isSettingsOpen()) {
      e.preventDefault();
      closeSettingsPanel();
      return;
    }
  }
  // 设置面板快捷键: 当设置面板打开时, 按 Tab 键绑死在「分组」与「功能」两个 Tab 之间切换 (两主题通用)
  if (e.key === 'Tab' && isSettingsOpen()
    && !isUpdateModalOpen() && !isBackupRestoreOpen()
    && !isRulesImportOpen() && !isGroupPopOpen()) {
    const activeEl = document.activeElement;
    const isEditingText = activeEl && (
      (activeEl.tagName === 'INPUT' && activeEl.type === 'text') ||
      activeEl.tagName === 'TEXTAREA' ||
      activeEl.isContentEditable
    );
    if (!isEditingText) {
      e.preventDefault();
      toggleSettingsPane();
      return;
    }
  }
  const activeEl = document.activeElement;
  // 任何覆盖层/面板/弹层打开时阻断背景列表快捷键, 防止穿透触发隐藏列表的导航/切标签/删除
  if (isSettingsOpen() || isGroupPopOpen() || isGroupEditOpen()
    || isUpdateModalOpen() || isBackupRestoreOpen()
    || isRulesImportOpen() || isGroupJumpOpen()) return;
  const isOtherInput = activeEl && activeEl !== input
    && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'SELECT'
      || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable);
  if (isOtherInput) return;
  handleShortcuts(e).catch(err => console.error('[TGS] 快捷键处理异常:', err)); // async 化后错误不再同步抛, 必须显式兜住
});

// 点击文档任意位置后焦点还给搜索框(行/气泡/空白处的点击都会把焦点带走,
// 带 shortcode 的按钮各自已 focus(),这里兜住其余所有情况)
document.addEventListener('click', (e) => {
  // 设置面板内的交互(checkbox/链接)保持自身焦点
  if (e.target.closest('#settingsPanel')) return;
  // 导入 JSON 弹层同理(textarea 要能正常点击定位/输入,
  // 弹层挂在 body 下不在 #settingsPanel 内,须单独豁免)
  if (e.target.closest('.rules-import-layer')) return;
  // 恢复备份弹层同理(textarea 要能点击定位/粘贴)
  if (e.target.closest('.backup-restore-layer')) return;
  if (e.target.closest('.update-modal-layer')) return;
  // 添加域名弹层: 新建分组输入框需要保持焦点,否则点击就丢焦点无法输入
  if (e.target.closest('.group-pop')) return;
  // 分组编辑卡: 名字输入框同理(卡片自己也在 mousedown 上挡了一层)
  if (e.target.closest('.ge-layer')) return;
  // 分组快捷目录浮层: 内部按钮(如全部收起/展开)不抢焦, 点击具体组块时会显式聚焦输入框
  if (e.target.closest('#groupJumpPop')) return;
  input.focus();
});

// 双击退格删除模式的上次按下时间(顶层: 跨按键持久,函数内声明会每次清零)
let lastBsTime = 0;

// 展开一个被 ↑↓ 选中的折叠分组头, 并把光标送进组内**第一行**。
// 分组头只是展开的触发器, 不驻留光标 —— 展开后用户能立刻在组内继续 ↑↓,
// 而不是停在一个已经没动作的分组 cell 上。
// 返回是否处理了这次移动(false = 调用方当普通单元处理)
function expandCollapsedGroupHeader(headerEl) {
  const key = headerEl.dataset.groupKey;
  const set = activeCollapsed();
  if (!set.has(key)) return false; // 已经展开: 交给调用方按普通单元处理
  // 带动画展开(2026-11-14 review P1-3: 这是键盘用户展开分组的主入口, 原先是硬切)
  expandGroupAnimated(key, set);
  // 展开后这个分组的行才存在 —— 按身份(key)找它下面的第一行
  const rows = [...resultsEl.querySelectorAll('.tab-item')];
  const firstRow = rows.find(r => {
    const f = state.filtered.find(x => x.tab.id === Number(r.dataset.tabId));
    return f && (f.group ? groupKey(f.group) : '__ungrouped__') === key;
  });
  if (firstRow) {
    setActive(rows.indexOf(firstRow));
  } else {
    clearActiveUnit();
    state.activeIndex = -1;
  }
  return true;
}

async function handleShortcuts(e) {
  if (e.key === 'Escape') {
    e.preventDefault();
    // 多选优先: 有选择时 Esc 只取消选择 —— 不清搜索词, 更不关窗
    if (hasMultiSelection()) {
      clearMultiSelection();
      return;
    }
    if (isSettingsOpen()) {
      closeSettingsPanel();
      return;
    }
    if (input.value) {
      input.value = '';
      input.dispatchEvent(new Event('input'));
    } else if (state.activeCmd) {
      resetCmd();
      input.dispatchEvent(new Event('input'));
    } else {
      window.close();
    }
    return;
  }
  // Tab / Shift+Tab: 设置面板打开时切换设置Tab, 否则在已启用的视图间循环切换
  if (e.key === 'Tab') {
    e.preventDefault();
    userNavigated = true;
    if (isSettingsOpen()) {
      toggleSettingsPane();
      return;
    }
    const enabled = getEnabledViews();
    if (enabled.length > 1) {
      const idx = Math.max(0, enabled.indexOf(state.view));
      const next = e.shiftKey
        ? enabled[(idx - 1 + enabled.length) % enabled.length]
        : enabled[(idx + 1) % enabled.length];
      setView(next);
    }
    return;
  }
  const units = navUnits();
  if (!units.length) return;
  // 当前焦点单元: 优先取带 active 的标签行(分组头只是触发器, 不驻留焦点)
  const focusedUnit = units.find(u => u.classList.contains('active')) || units[0];
  const focusIdx = units.indexOf(focusedUnit);

  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    userNavigated = true;
    // ⚠️ 必须先于任何 .active 增删: 入场窗口内换选中, 旧行会重播 row-enter 而闪烁
    // (病例与机理见 render.js endEntrance 注释); flush=冲掉窗口内排队的追帧补渲染
    endEntrance(true);
    // ⇧↑↓: 多选区间。光标自己跟着区间端点走(见 multi-select.extendMultiSelection),
    // 区间从锚点重算 —— 往回走会收窄, 而不是一路叠加
    if (e.shiftKey) {
      extendMultiSelection(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    const next = focusIdx + (e.key === 'ArrowDown' ? 1 : -1);
    if (next < 0 || next >= units.length) return;
    const el = units[next];
    // 折叠的分组头: 选中即展开, 光标下沉到组内第一行(头只是触发器, 不驻留)
    if (el.classList.contains('group-header') && expandCollapsedGroupHeader(el)) {
      return;
    }
    moveActiveTo(el, { glide: true });
    state.activeIndex = indexOfRow(el);
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    userNavigated = true;
    // → 收起 / ← 展开焦点所在的分组; 焦点在标签行上时取该行所属分组
    // recent / current 视图没有分组头,收起无处展示,不响应
    if (state.view !== 'grouped') return;
    const found = findGroupOfTab(Number(focusedUnit.dataset.tabId));
    if (!found) return; // 未分组的标签,无组可收
    const key = groupKey(found.group);
    const set = activeCollapsed();
    if (DEBUG) console.log('[TGS] 分组键:', key, '已收起:', set.has(key));
    if (e.key === 'ArrowRight' && !set.has(key)) {
      // 收起带动画(与点组头同一套语言)。焦点交接已在 collapseGroupAnimated 内
      // 同步完成(光标离开被收的组), 这里的收尾只在「本趟拥有重绘权」时做。
      // ⚠️ 旧版用 focusIdx(navUnits 坐标系, 含折叠头)索引 remainingRows(只有
      // .tab-item)—— 收起的组越多出一个折叠头, 两套下标就错一格, 动画把错位
      // 从不可见放大成"等 340ms 后光标怪跳"(2026-11-14 review P1-1); 且晚到的
      // setActive 会抢走用户在动画窗口内自己按 ↓ 做的移动
      const focusTabId = Number(focusedUnit.dataset?.tabId) || null;
      const owned = await collapseGroupAnimated(key, set);
      if (!owned) return; // 等待期间别人重绘过(⌘Z/连点反向), 焦点归那一次所有
      // 按**行身份**落位: 光标行还在就跟着它; 不在(它就在被收的组里)落到最近可见行
      const remainingRows = [...resultsEl.querySelectorAll('.tab-item:not(.closing)')];
      if (!remainingRows.length) { clearActiveUnit(); state.activeIndex = -1; return; }
      const stayIdx = remainingRows.findIndex(r => Number(r.dataset.tabId) === focusTabId);
      if (stayIdx >= 0) setActive(stayIdx);
      else setActive(Math.min(focusIdx, remainingRows.length - 1)); // 行身份失配时的位置兜底
    } else if (e.key === 'ArrowLeft' && set.has(key)) {
      // 展开带动画(不阻塞: 行展开与焦点落位并行)
      expandGroupAnimated(key, set);
      // 展开后选中该分组下第一行
      const rows = [...resultsEl.querySelectorAll('.tab-item')];
      const firstRow = rows.find(r => {
        const f = findGroupOfTab(Number(r.dataset.tabId));
        return f && groupKey(f.group) === key;
      });
      if (firstRow) {
        setActive(rows.indexOf(firstRow));
      }
    }
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (focusedUnit && focusedUnit.classList.contains('tab-item')) {
      const tabId = Number(focusedUnit.dataset.tabId);
      const target = state.filtered.find(f => f.tab.id === tabId);
      if (target) switchTo(target.tab);
    }
  } else if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey) && e.shiftKey) {
    // ⌘⇧K / Ctrl+Shift+K 清理 7 天以上未使用的标签
    e.preventDefault();
    cleanStaleTabs();
  } else if ((e.key === 'z' || e.key === 'Z') && (e.metaKey || e.ctrlKey)) {
    // ⌘Z / Ctrl+Z 撤销最近关闭的标签
    e.preventDefault();
    if (isUndoAvailable()) {
      doUndo();
    }
  } else if (e.code === 'Backspace') {
    // 删除当前选中行,键位由设置决定(见 settings.deleteKey 注释)。
    // 判定用 e.code(物理键位)+ 修饰键,不受输入法给 e.key/metaKey
    // 塞脏值影响——"裸退格误删"反复出现的根因
    // 有重复副本 → 只删一份副本(逐个清理,代表永不动,按一次少一份);
    // 无副本 → 删除标签本身。
    const inDeleteTarget = focusedUnit && focusedUnit.classList.contains('tab-item');
    const withCmd = e.metaKey || e.ctrlKey;
    let shouldDelete = false;
    if (settings.deleteKey === 'cmd-bs') {
      // ⌘⌫ / Ctrl+Backspace: 显式修饰键才删(alt/shift 排除,防组合冲突)
      shouldDelete = withCmd && !e.altKey && !e.shiftKey;
    } else if (settings.deleteKey === 'bs') {
      // 裸退格: 仅当光标在输入框起点(或输入框空)时删——否则是删字
      shouldDelete = !withCmd && !e.altKey && !e.shiftKey
        && (input.value === '' || (input.selectionStart === 0 && input.selectionEnd === 0));
    } else if (settings.deleteKey === 'dbl-bs') {
      // 双击裸退格(500ms 内两次): 第一次不动作,第二次删
      shouldDelete = !withCmd && !e.altKey && !e.shiftKey;
      if (shouldDelete) {
        const now = Date.now();
        if (now - lastBsTime > 500) {
          lastBsTime = now;
          shouldDelete = false; // 第一次,只记时间
        } else {
          lastBsTime = 0;
        }
      }
    }
    if (shouldDelete && hasMultiSelection()) {
      // 多选态: ⌘⌫ 关掉所有选中行(70ms 错峰收起 + 撤销)。
      // 不要求光标停在标签行上 —— 选择集自己就是靶子
      e.preventDefault();
      closeMultiSelection();
    } else if (shouldDelete && inDeleteTarget) {
      e.preventDefault();
      const target = state.filtered.find(f => f.tab.id === Number(focusedUnit.dataset.tabId));
      if (!target) return; // 行数据已失效(重渲染竞态下旧行还在 DOM), 不动作避免误关
      if (target.duplicates && target.duplicates.length) {
        closeOneDuplicate(target);
      } else if (target.tab.id > 0) {
        // 用 state 里的权威 id, 而非再解析一次 dataset;
        // 虚拟条目(负 id)无关闭语义, 直接跳过
        closeTab(target.tab.id);
      }
    }
  }
  // ⌘C 复制 URL 已在顶层 keydown 处理(设置面板内也可用)
}

// 恢复归档后的收尾(折叠状态/列表光标是 main 侧状态,由 settings.js 注入回调):
// 展开目标分组 → 渲染 → 定位高亮第一个恢复的标签
function afterRestore(group, tabIds) {
  if (group) {
    const rKey = groupKey(group);
    if (collapsed.has(rKey)) {
      collapsed.delete(rKey);
      saveCollapsed();
    }
    if (searchCollapsed.has(rKey)) searchCollapsed.delete(rKey);
  }
  render();
  if (tabIds.length) {
    const rows = [...resultsEl.querySelectorAll('.tab-item')];
    const firstRowIndex = rows.findIndex(r => tabIds.includes(Number(r.dataset.tabId)));
    if (firstRowIndex !== -1) setActive(firstRowIndex);
  }
}

// 分组身份(key = 组名|颜色)改了 —— 收起记忆挂在身份上, 键要跟着搬。不搬的后果:
// 用户已经收起来的分组, 改个名字就自己弹开了(group-edit.js 经 initGroupEdit 注入)
function remapGroupKey(oldKey, newKey) {
  let changed = false;
  for (const set of [collapsed, searchCollapsed]) {
    if (set.has(oldKey)) {
      set.delete(oldKey);
      set.add(newKey);
      changed = true;
    }
  }
  if (changed) saveCollapsed();
  // 分区座次同样挂在身份上: 不搬的话, 改个组名会让这个组按"新组"重新插位
  remapGroupOrder(oldKey, newKey);
}

// 点按回弹: 快点点按(mousedown/mouseup 落在同一帧)时 :active 还没被画出来就没了 ——
// 逐帧实测: 点按 0 帧出现缩小, 按住 39 帧都有。所以点按这一步交给 click 事件来补一次显式动画。
// 只挂一个委派监听, 不在每个控件上接线: 与"公共交互层"同一口径, 以后新增按钮自动就有。
// 选 closest 而不是 target: 点到的常是按钮里的 svg/span; label.srow 那种整行开关则弹它的道轨。
const TAP_TARGETS = 'button, [role="menuitem"], .accent-swatch, .ge-swatch, label.srow';
document.addEventListener('click', (e) => {
  if (reduceMotion()) return;
  const hit = e.target instanceof Element ? e.target.closest(TAP_TARGETS) : null;
  if (!hit || hit.disabled) return;
  const el = hit.matches('label.srow') ? hit.querySelector('.toggle-track') : hit;
  if (!el) return;
  if (el.classList.contains('tapped')) {
    el.classList.remove('tapped');
    void el.offsetWidth;                    // 强制回流: 连点两次也要能重播
  }
  el.classList.add('tapped');
  el.addEventListener('animationend', () => el.classList.remove('tapped'), { once: true });
}, true);

// 设置面板组件初始化: 注入 main 侧能力(refreshData=数据层刷新,render=渲染层)
//
// ★ 接线义务: features/ 下每个导出了 initXxx 的模块都**必须**在这里被调用一次。
// 漏了不会报语法错, 只是功能做一半就静默收工 —— 真实踩过: initCloseBatch 漏接线, 
// 表现是"右键批量关闭把标签关了, 却不弹撤销条也不刷新列表"。
// 自检(两条命令的输出应当完全一致):
//   grep -rho 'export function init[A-Za-z]*' src/features | sort -u
//   grep -o 'init[A-Za-z]*(' src/main.js | tr -d '(' | sort -u
const refreshData = async (opts) => { await loadTabs(opts); search(searchValue()); };

initViews({ render });

initSettings({
  refreshData,
  render,
  focusInput: () => input.focus(),
  getSettings: () => settings,
  saveSettings,
  cleanStale: cleanStaleTabs,
});

initArchive({
  closeSettingsPanel,
  refreshData,
  render,
  getAllTabs: () => state.allTabs,
  afterRestore,
  holdAutoClose,
});

// 媒体/撤销/清理组件初始化(同一组注入件,各取所需)
initMedia({ getAllTabs: () => state.allTabs, getTabItem: tabItemByTabId });
initUndo({ refreshData, render, focusCurrentTab });
initClean({
  getAllTabs: () => state.allTabs,
  dropTabs: (ids) => { state.allTabs = state.allTabs.filter(x => !ids.has(x.tab.id)); },
  refreshData,
  render,
});
initNav({ getFiltered: () => state.filtered, getCurrentWindowId: () => state.currentWindowId });
initDnd({ refreshData, render, isGroupedView: () => state.view === 'grouped' });
initCloseBatch({
  refreshData,
  render,
  dropTabs: (ids) => { state.allTabs = state.allTabs.filter(x => !ids.has(x.tab.id)); },
});
// 分组编辑(建组/改名改色/解散): 菜单只放入口, 输入收进卡片(见 group-edit.js 文件头)
initGroupEdit({
  refreshData,
  render,
  focusInput: () => input.focus(),
  getAllTabs: () => state.allTabs,
  remapGroupKey,
});
// 配置备份: 写在弹窗侧而不是 background —— service worker 里没有 localStorage(见 backup.js 文件头)
initBackup();
initUpdater();
initSearch({ render });
// 方块光标: 终端那种实心插入点(2026-11-03 用户口径), 输入链路不变, 只换视觉
initBlockCaret();
window.__tgsRefreshCaret = refreshBlockCaret;
initRender({ refreshData, getSettings: () => settings });
initGroupJump({ render, endEntrance, focusCurrentTab });

resultsEl.addEventListener('click', () => { userNavigated = true; }, { capture: true });

// 入场动效**允许打断**(2026-10-14 用户口径: "不要强迫用户看完"): 任何主动输入
// (按键/滚轮/按下/触摸)第一次出现就立即收场入场并冲掉排队的补渲染。
// mousemove 不算 —— 手搭在鼠标上的微动不该杀掉动画。endEntrance 幂等, 重复触发无害。
for (const ev of ['keydown', 'wheel', 'mousedown', 'touchstart']) {
  document.addEventListener(ev, () => endEntrance(true), { capture: true, passive: true });
}

// 统一失焦自关控制器(覆盖默认贴图标弹出泡 POPUP 与独立窗口 ?win=1):
// macOS Chrome 切到其他 App(⌘Tab / 点外部窗口 / 切桌面)时:
//   ① 默认弹出泡(POPUP)常卡在后台 Chrome 上不关(且父窗口 focused 恒为 false,
//      onFocusChanged 偶发不派发 WINDOW_ID_NONE);
//   ② 独立窗口(?win=1)此前 600ms 宽限内失焦被直接丢弃不再补检, 且 #groupJumpPop /
//      #settingsPanel 会把离开 Chrome 的失焦全部拦死。
// 普通标签页(如自动化探针直接 goto popup.html)既非 POPUP 也非 ?win=1, 绝不启用。
function installAutoCloseController({ isStandalone }) {
  const openedAt = Date.now();
  let selfWinId = null;
  let everFocused = document.hasFocus();
  let closeTimer = null;
  let pendingReason = null;
  let pollTimer = null;

  if (isStandalone) {
    chrome.windows.getCurrent().then(w => { if (w?.id != null) selfWinId = w.id; }).catch(() => {});
  }

  const cancelPendingClose = () => {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
      pendingReason = null;
    }
  };

  const onFocus = () => {
    everFocused = true;
    cancelPendingClose();
  };

  const shouldCloseNow = async (reason) => {
    // 浏览器级明确上报离开 Chrome(WINDOW_ID_NONE) 或页面已隐藏(hidden)时,
    // 不让 macOS NSPanel/Blink 偶发残留的 document.hasFocus()===true 否决关闭
    const chromeAppLostFocus = reason === 'app-blur' || reason === 'hidden';
    if (!chromeAppLostFocus && document.hasFocus()) return false;
    if (Date.now() < autoCloseHoldUntil) return false;
    if (isFilePickerOpen()) return false;

    const wins = await chrome.windows.getAll({ populate: false }).catch(() => null);
    if (chromeAppLostFocus && Array.isArray(wins) && wins.some(w => w.focused)) {
      // 100ms 内焦点又切回了某个 Chrome 窗口, 取消此次 app-blur 关闭
      return false;
    }
    // 焦点已离开 Chrome(所有 Chrome 窗口均未聚焦, 或浏览器上报 WINDOW_ID_NONE / 页面隐藏):
    // 默认弹出泡一律关闭; 独立窗口仅在开着「备份恢复 / 规则导入」等待外部复制粘贴时保留
    const leftChrome = chromeAppLostFocus
      || (Array.isArray(wins) && !wins.some(w => w.focused));

    if (leftChrome) {
      if (isStandalone && (isBackupRestoreOpen() || isRulesImportOpen())) return false;
      return true;
    }

    // 焦点仍在 Chrome 内(切到其他 Chrome 窗口/网页):
    // 独立窗口保留设置/编辑/更新等操作面板, 但不再让轻量分组目录(#groupJumpPop)阻塞自关
    if (isStandalone) {
      if (isSettingsOpen() || isGroupPopOpen() || isGroupEditOpen()
        || isUpdateModalOpen() || isBackupRestoreOpen() || isRulesImportOpen()) {
        return false;
      }
      return true;
    }
    return true;
  };

  const startupGraceMs = isStandalone ? 600 : 180;
  const scheduleClose = (reason, delay = 120) => {
    cancelPendingClose();
    pendingReason = reason;
    // 刚打开宽限期内的焦点抖动不直接丢弃: 推迟到宽限期满后补检一次
    const minWait = reason === 'app-blur' || reason === 'hidden'
      ? Math.max(80, delay)
      : Math.max(delay, (openedAt + startupGraceMs) - Date.now());
    closeTimer = setTimeout(async () => {
      closeTimer = null;
      pendingReason = null;
      if (await shouldCloseNow(reason)) {
        window.close();
      }
    }, minWait);
  };

  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', () => {
    scheduleClose('blur', 120);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) scheduleClose('hidden', 80);
  });

  const onWinFocusChanged = (winId) => {
    if (winId === chrome.windows.WINDOW_ID_NONE) {
      scheduleClose('app-blur', 100);
    } else if (isStandalone && selfWinId != null && winId !== selfWinId) {
      scheduleClose('win-switch', 120);
    } else if (isStandalone && selfWinId != null && winId === selfWinId) {
      onFocus();
    } else if (!isStandalone && pendingReason === 'app-blur') {
      cancelPendingClose();
    }
  };
  chrome.windows?.onFocusChanged?.addListener(onWinFocusChanged);

  // macOS NSPanel 兜底巡检: 切出 Chrome 时 Chromium 偶发既不发 blur 也不发 WINDOW_ID_NONE,
  // 仅 document.hasFocus() 变为 false。仅在拿过焦点(everFocused)后才按 350ms 轻量复核。
  pollTimer = setInterval(() => {
    if (document.hasFocus()) {
      everFocused = true;
      return;
    }
    if (!everFocused || closeTimer) return;
    if (Date.now() - openedAt < startupGraceMs) return;
    if (Date.now() < autoCloseHoldUntil) return;
    scheduleClose('poll', 80);
  }, 350);

  window.addEventListener('pagehide', () => {
    cancelPendingClose();
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    try { chrome.windows?.onFocusChanged?.removeListener(onWinFocusChanged); } catch (e) {}
  }, { once: true });
}

if (IS_STANDALONE) {
  // 标题栏卫生(2026-10-14 用户: "窗口上面这个黑边有点丑, 影响我主题了"):
  // ① macOS 弹窗标题栏显示一长串 chrome-extension:// URL → 改成干净标题;
  // ② 标题栏颜色跟系统深色模式(ink 米色主题配黑条很突兀), color-scheme
  //    它不认, 试 meta theme-color(桌面 Chrome 会拿它染浏览器框) → 跟主题
  //    纸色走; 若 macOS 不生效, 标题栏仍随系统, 这是扩展窗口的硬边界。
  document.title = '标签搜索';
  const themeMeta = document.createElement('meta');
  themeMeta.name = 'theme-color';
  document.head.appendChild(themeMeta);
  const syncThemeColor = () => {
    themeMeta.content = getComputedStyle(document.body).backgroundColor || '#ffffff';
  };
  syncThemeColor();
  new MutationObserver(syncThemeColor) // 主题切换即时跟色
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncThemeColor);

  installAutoCloseController({ isStandalone: true });
} else {
  // 默认贴图标弹出泡: 仅当确认处于真实 Chrome POPUP 上下文时挂载失焦自关,
  // 不误伤普通标签页里打开的 popup.html(如调试页/回归探针)
  const wantBaseUrl = location.href.split('#')[0];
  chrome.runtime.getContexts?.({ contextTypes: ['POPUP'] })
    .then((ctxs) => {
      if (Array.isArray(ctxs) && ctxs.some(c => (c.documentUrl || '').split('#')[0] === wantBaseUrl)) {
        installAutoCloseController({ isStandalone: false });
      }
    })
    .catch(() => {});
}

// 唤起时请 background 整理分组(同名合并+空组清理)。此前是纯 fire-and-forget:
// MV3 worker 休眠 / 冷启动时的 sendMessage 可能没有任何应答方, 消息就静默丢了 ——
// 整理没跑, 重复组就一直留在下次唤起之后的列表里(用户看到的就是“同窗口两个同名组”)。
// 现在等应答(3s 超时)确认真的送到了; 超时/报错静默补发一次。仍然不阻塞渲染:
// 整段是异步的, 首帧早就画完了。
const TIDY_TIMEOUT_MS = 3000;
async function requestTidyGroups() {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await withTimeout(
        chrome.runtime.sendMessage({ type: 'tidy-groups' }), TIDY_TIMEOUT_MS);
      if (resp?.ok) return;
    } catch (e) { /* worker 冷启动/通道未就绪: 补发一次 */ }
  }
}

// 消费 worker 在弹窗失焦关闭后写入的归档恢复结果(ADR-0010)
async function consumeReopenHint() {
  try {
    const stored = await chrome.storage.session?.get?.('tgsReopenHint');
    const hint = stored?.tgsReopenHint;
    if (!hint) return false;
    await chrome.storage.session?.remove?.('tgsReopenHint').catch(() => {});
    if (Date.now() - (hint.ts || 0) >= 15000) return false;

    const hintTabs = Array.isArray(hint.tabs) ? hint.tabs : [];
    const hintTabIds = [];
    for (const t of hintTabs) {
      if (t?.id) {
        hintTabIds.push(t.id);
        recentlyRestoredTabs.set(t.id, {
          title: t.title || t.url || '',
          url: t.url || '',
          favIconUrl: t.favIconUrl || '',
        });
      }
    }

    await loadTabs({ forceFresh: true });
    search('');
    const restoredGroup = state.allTabs.find(x => hintTabIds.includes(x.tab.id))?.group
      || (hint.title ? { title: hint.title, color: hint.color || 'grey' } : null);
    afterRestore(restoredGroup, hintTabIds);
    showToast(`已重新打开「${hint.title || '未命名分组'}」(${hintTabs.length} 个标签)${hint.merged ? ',已并入现有同名组' : ''}`);
    setTimeout(() => {
      for (const id of hintTabIds) recentlyRestoredTabs.delete(id);
    }, 8000);
    return true;
  } catch (e) {
    console.error('消费归档恢复提示失败:', e);
    return false;
  }
}

(async () => {
  const bootT0 = performance.now();
  // ⌘E 唤起为独立窗口(设置"唤起为独立窗口"): 弹出面板只当"转发器" ——
  // 请 background 开窗(位置由那边定: 真指针 > 居中)后自关。
  // await 应答确保消息送达(此前"秒发秒关"丢消息+窗口不到台前);
  // 转发失败则退回正常弹窗渲染。独立窗口自身(?win=1)不转发, 防自开死循环。
  if (!IS_STANDALONE) {
    try {
      const { openAsWindowEnabled } = await chrome.storage.local.get('openAsWindowEnabled');
      if (openAsWindowEnabled) {
        const resp = await withTimeout(
          chrome.runtime.sendMessage({ type: 'open-standalone' }), 1500
        ).catch(() => null);
        if (resp?.ok) {
          window.close();
          return;
        }
      }
    } catch (e) {}
  }
  await loadTabs();
  const consumedReopen = await consumeReopenHint();
  if (!consumedReopen) {
    search('');
    render();
    // 初始光标落在当前激活标签, Enter 直接回去
    focusCurrentTab();
  }
  input.focus();
  // 上一次若是"靶子含激活标签"的批量关闭(关完 popup 就死了), 撤销承诺在 session 里 ——
  // 这里把它接回来, 让 ⌘Z 跨 popup 生死依然有效
  restoreUndoBatch();
  // 帮助卡里的版本号从 manifest 现读 —— 之前是手抄在 popup.html 里的字符串,
  // 升了 manifest 忘了改它, 面板就会一直显示旧版本(1.2.0 就是这么攒下来的)
  const appVersionEl = document.getElementById('appVersion');
  if (appVersionEl) appVersionEl.textContent = 'v' + chrome.runtime.getManifest().version;
  console.log(`[TGS] 首帧完成, JS 侧总耗时 ${(performance.now() - bootT0).toFixed(1)}ms`);
  // 首帧不阻塞: 媒体 tab 探测异步跑,命中一个补一个按钮
  probeMediaTabs();
  // 快照追帧: 首帧可能拿到 Tabbiy 归组/新标签 URL 定型前的中间态
  // (新开标签暂在未分组、重复未合并),1s 后静默复核,有变化才重渲染
  setTimeout(async () => {
    if (document.querySelector('.tab-item.closing, .group-header.closing')) return;
    const sig = (list) => JSON.stringify(list.map(x =>
      [x.tab.id, x.tab.url, x.duplicates?.length || 0, x.group?.title || '', !!x.tab.audible]));
    const before = sig(state.allTabs);
    const gen = refreshGen + 1;
    await loadTabs();
    if (gen !== refreshGen) return;
    if (document.querySelector('.tab-item.closing, .group-header.closing')) return;
    if (sig(state.allTabs) !== before) {
      search(searchValue());
      render();
      if (!state.searching && !userNavigated && !consumedReopen && !isSettingsOpen() && !isGroupJumpOpen()) {
        focusCurrentTab();
      }
    }
  }, 1000);
  // 唤起时异步触发分组整理(同名合并+空组清理), 在 background 静默执行,
  // 不阻塞弹窗; 整理结果由下一次唤起自然看到(重发次数上限已封顶在 requestTidyGroups)
  requestTidyGroups();
  // 初始化设置按钮的归档未读小圆点(仅在有未读时亮起, 不常驻)
  chrome.storage.local.get(['archivedGroups', 'hasArchiveUnread']).then(s => {
    const count = Array.isArray(s?.archivedGroups) ? s.archivedGroups.length : 0;
    updateSettingsBadge(count, !!s?.hasArchiveUnread && count > 0);
  }).catch(() => {});

})();
