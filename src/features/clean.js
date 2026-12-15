// features/clean.js: 清理工具(组件)
// cleanStaleTabs: 批量关闭 stale/zombie 档标签(可撤销)
import { confirmInPanel, showToast } from '../core/dom.js';
import { timeTier } from '../core/format.js';
import { MOD } from '../core/platform.js';
import { pushUndo, renderUndoBanner } from './undo.js';

let actions = null; // initClean 注入: { getAllTabs, dropTabs, refreshData, render }
export function initClean(injected) { actions = injected; }

// ---- 清理僵尸标签 ----
// 批量关闭 stale(7~30天) + zombie(30天+) 档位的标签。
// 排除当前激活标签(正在用的不杀);全部进入撤销栈,可 ⌘Z 整批救回
// 确认用面板内提示条(系统 confirm 会被设置的覆盖层遮挡,曾导致无声卡死)
export async function cleanStaleTabs() {
  const targets = actions.getAllTabs().filter(x => {
    if (!x.tab.lastAccessed) return false;
    const tier = timeTier(x.tab.lastAccessed);
    return (tier === 'stale' || tier === 'zombie') && !x.tab.active;
  });
  if (!targets.length) {
    showToast('没有 7 天以上未使用的标签');
    return;
  }
  // 面板内确认条: 扫描完成先报数量,用户点确认才执行
  const confirmed = await confirmInPanel(
    `发现 ${targets.length} 个 7 天以上未使用的标签,关闭?(${MOD}Z 可撤销)`);
  if (!confirmed) {
    showToast('已取消清理');
    return;
  }
  let closedCount = 0;
  for (const x of targets) {
    try {
      await chrome.tabs.remove(x.tab.id);
      closedCount += 1;
      // 逐个进撤销栈(与单关路径一致,撤销时整批恢复)
      pushUndo({
        tab: x.tab,
        groupTitle: x.group?.title || null,
        groupColor: x.group?.color || null,
        windowId: x.tab.windowId,
      });
    } catch {}
  }
  // 同步本地数据并刷新
  const closedIds = new Set(targets.map(x => x.tab.id));
  actions.dropTabs(closedIds);
  // 循环里已把每个目标快照 push 进 undoStack,这里只渲染撤销条,
  // 不再调 showUndo(它会重复 push 且需要快照对象——之前传裸 Tab 导致崩溃)
  renderUndoBanner();
  await actions.refreshData();
  actions.render();
  if (closedCount > 0) showToast(`已清理 ${closedCount} 个标签,${MOD}Z 可撤销`);
}
