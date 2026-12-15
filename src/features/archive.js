// features/archive.js: 分组归档 (Stash & Restore) 数据模型、设置面板归档卡列表与归档/恢复动作
// 存储于 chrome.storage.local: archivedGroups 数组
// 结构: [{ id, title, color, archivedAt, tabs: [{ title, url, favIconUrl }] }]
import { showToast } from '../core/dom.js';
import { relativeTime } from '../core/format.js';
import { themeAssets } from '../core/colors.js';
import { recentlyRestoredTabs } from '../core/store.js';

const IS_STANDALONE = new URLSearchParams(location.search).has('win');

let actions = null; // initArchive 注入: { closeSettingsPanel, refreshData, render, getAllTabs, afterRestore, holdAutoClose }
let settingsBtn = null;

export function initArchive(injected) {
  actions = injected;
  settingsBtn = document.getElementById('settingsBtn');
}

function getSettingsBtn() {
  return settingsBtn || document.getElementById('settingsBtn');
}

export function updateSettingsBadge(count, showDot = null) {
  const btn = getSettingsBtn();
  if (!btn) return; // initArchive 前的早到调用防御
  if (showDot !== null) {
    btn.classList.toggle('has-archive', !!showDot);
  }
  const pill = document.getElementById('archivePill');
  if (pill) {
    pill.textContent = count;
    pill.style.display = count > 0 ? 'inline-block' : 'none';
  }
}

export async function markArchiveUnread() {
  const btn = getSettingsBtn();
  if (!btn) return;
  btn.classList.add('has-archive');
  await chrome.storage.local.set({ hasArchiveUnread: true }).catch(() => {});
}

export async function clearArchiveUnread() {
  const btn = getSettingsBtn();
  if (!btn) return;
  btn.classList.remove('has-archive');
  await chrome.storage.local.set({ hasArchiveUnread: false }).catch(() => {});
}

export async function getArchivedGroups() {
  try {
    const data = await chrome.storage.local.get('archivedGroups');
    return Array.isArray(data?.archivedGroups) ? data.archivedGroups : [];
  } catch (e) {
    console.error('读取归档数据失败:', e);
    return [];
  }
}

export async function setArchivedGroups(list) {
  try {
    await chrome.storage.local.set({ archivedGroups: list });
    updateSettingsBadge(list.length);
  } catch (e) {
    console.error('保存归档数据失败:', e);
  }
}

export async function addArchivedGroup({ title, color, tabs }) {
  const list = await getArchivedGroups();
  const newArchive = {
    id: `arch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    title: title || '未命名分组',
    color: color || 'grey',
    archivedAt: Date.now(),
    tabs: (tabs || []).map(t => ({
      title: t.title || t.url || '未命名页面',
      url: t.url,
      favIconUrl: t.favIconUrl || '',
    })),
  };
  const updated = [newArchive, ...list];
  await setArchivedGroups(updated);
  return newArchive;
}

export async function deleteArchivedGroup(id) {
  const list = await getArchivedGroups();
  const updated = list.filter(item => item.id !== id);
  await setArchivedGroups(updated);
  return updated;
}

// 渲染设置面板中的归档卡列表
export async function renderArchivedList() {
  const container = document.getElementById('archivedList');
  if (!container) return;
  const list = await getArchivedGroups();
  container.innerHTML = '';
  if (!list.length) {
    container.innerHTML = '<div style="padding:24px 0;text-align:center;font-size:12px;color:var(--text-3)">暂无已归档分组</div>';
    return;
  }

  const assets = themeAssets();

  list.forEach(item => {
    const card = document.createElement('div');
    card.className = 'archive-card';
    card.dataset.id = item.id;

    const groupColor = assets.groupColors[item.color] || assets.groupColors.grey;

    // 头部行
    const header = document.createElement('div');
    header.className = 'archive-card-header';
    header.title = '点击展开/折叠标签详情';

    const left = document.createElement('div');
    left.className = 'archive-card-left';

    const dot = document.createElement('span');
    dot.className = 'archive-dot';
    // 左侧点的"晕染"由主题自备(ink 墨点 / sky 晴空光晕); 没备的主题就是纯色圆点
    if (assets.blotSvg) {
      dot.style.setProperty('--archive-blot', `url("${assets.blotSvg(groupColor)}")`);
    } else {
      dot.style.background = groupColor;
    }

    const name = document.createElement('span');
    name.className = 'archive-card-name';
    name.textContent = item.title;

    const meta = document.createElement('span');
    meta.className = 'archive-card-meta';
    const timeStr = relativeTime(item.archivedAt) || '刚刚';
    meta.textContent = `${item.tabs?.length || 0} 个标签 · ${timeStr}归档`;

    left.appendChild(dot);
    left.appendChild(name);
    left.appendChild(meta);

    const cardActions = document.createElement('div');
    cardActions.className = 'archive-card-actions';

    const delBtn = document.createElement('button');
    delBtn.className = 'btn-archive-del';
    delBtn.title = '删除此存档';
    delBtn.textContent = '×';
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await deleteArchivedGroup(item.id);
      showToast(`已删除归档「${item.title}」`);
      renderArchivedList();
    });

    const restoreBtn = document.createElement('button');
    restoreBtn.className = 'btn-restore-archive';
    restoreBtn.textContent = '重新打开';
    restoreBtn.title = `重新打开「${item.title}」的标签并归组`;
    restoreBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await restoreArchivedGroupAction(item);
    });

    cardActions.appendChild(restoreBtn);
    cardActions.appendChild(delBtn);
    header.appendChild(left);
    header.appendChild(cardActions);

    // 展开预览区
    const preview = document.createElement('div');
    preview.className = 'archive-tabs-preview';
    (item.tabs || []).forEach(t => {
      const line = document.createElement('div');
      line.className = 'archive-tab-line';
      line.title = `${t.title}\n${t.url}`;
      line.textContent = t.title || t.url;
      preview.appendChild(line);
    });

    header.addEventListener('click', () => {
      card.classList.toggle('expanded');
    });

    card.appendChild(header);
    card.appendChild(preview);
    container.appendChild(card);
  });
}

// 重新打开归档卡: 委托 background worker 执行建标签/归组/焚卡(ADR-0010), 弹窗侧收场
export async function restoreArchivedGroupAction(item) {
  if (!item || !Array.isArray(item.tabs) || !item.tabs.length) {
    showToast('该归档卡没有可打开的标签');
    return;
  }

  let windowId;
  if (IS_STANDALONE) {
    const wins = await chrome.windows.getAll({ windowTypes: ['normal'] }).catch(() => []);
    windowId = (wins.find(w => w.focused) || wins[wins.length - 1])?.id;
  } else {
    const win = await chrome.windows.getCurrent().catch(() => null);
    windowId = win?.id;
  }

  actions?.holdAutoClose?.(4500);

  const resp = await chrome.runtime.sendMessage({
    type: 'reopen-archive',
    cardId: item.id,
    windowId,
    fromPopup: !IS_STANDALONE,
  }).catch(() => null);

  if (!resp?.ok) {
    showToast(resp?.error || '重新打开归档失败');
    return;
  }

  const restoredTabs = Array.isArray(resp.tabs) ? resp.tabs : [];
  const newTabIds = [];
  for (const t of restoredTabs) {
    if (t?.id) {
      newTabIds.push(t.id);
      recentlyRestoredTabs.set(t.id, {
        title: t.title || t.url || '',
        url: t.url || '',
        favIconUrl: t.favIconUrl || '',
      });
    }
  }

  updateSettingsBadge(resp.archiveCount ?? 0, false);

  if (IS_STANDALONE) {
    actions?.holdAutoClose?.(2500);
    if (!document.hasFocus()) {
      const selfWin = await chrome.windows.getCurrent().catch(() => null);
      if (selfWin?.id) await chrome.windows.update(selfWin.id, { focused: true }).catch(() => {});
    }
  }

  // 关闭设置面板
  actions?.closeSettingsPanel?.();

  showToast(resp.failed
    ? `已重新打开 ${newTabIds.length} 个标签,${resp.failed} 个失败保留在归档卡中`
    : `已重新打开「${resp.title || item.title}」(${newTabIds.length} 个标签)${resp.merged ? ',已并入现有同名组' : ''}`);
  await actions?.refreshData?.({ forceFresh: true });

  // 展开目标分组 + 渲染 + 定位高亮(折叠状态/列表光标是 main 侧状态,交回 main)
  const allTabs = actions?.getAllTabs?.() || [];
  const restoredGroup = allTabs.find(x => newTabIds.includes(x.tab.id))?.group
    || (item.title ? { title: item.title, color: item.color || 'grey' } : null);
  actions?.afterRestore?.(restoredGroup, newTabIds);

  // 页面加载定型后清理临时内存映射
  setTimeout(() => {
    for (const id of newTabIds) recentlyRestoredTabs.delete(id);
  }, 8000);
}

// 触发归档动作: 存入 storage -> 关闭标签栏中的对应标签 -> 提示并刷新列表
export async function archiveGroupAction(group) {
  if (!group || !group.id) return;

  // **实时查 Chrome, 不信面板快照**: actions.getAllTabs() 是 1s 追帧的派生数据,
  // 刚拖进/刚新建的标签可能还不在里面 ⇒ 归档卡会漏标签(标签被关掉却没人记得它)。
  // 归档的承诺是"留存", 漏一条就是真的丢一条。
  let live = null;
  try {
    live = await chrome.tabs.query({ groupId: group.id });
  } catch (e) {
    live = null; // 回退到快照(见下)
  }

  let tabsToSave;
  let tabIdsToRemove = [];

  if (Array.isArray(live)) {
    // lastAccessed 倒序(= 最近用过的排前, 与行内"代表标签"同一把尺子);
    // 同 URL 副本拍平成一条 —— 归档卡是"这一类页面"的清单, 不是份数台账
    const ordered = live
      .filter(t => !!t.url)
      .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
    const seenUrl = new Set();
    tabsToSave = [];
    for (const t of ordered) {
      if (seenUrl.has(t.url)) continue;
      seenUrl.add(t.url);
      tabsToSave.push({
        title: t.title || t.url || '未命名页面',
        url: t.url,
        favIconUrl: t.favIconUrl || '',
      });
    }
    // 关闭靶子 = 该组**全部**实时成员(不只快照里那几条), 否则会留下一篇没被归档的散标签
    tabIdsToRemove = live.map(t => t.id).filter(id => id > 0);
  } else {
    // worker/API 异常时的快照兜底: 保持旧语义(代表标签 + 同组副本)
    const allTabs = actions?.getAllTabs?.() || [];
    const targetTabs = allTabs.filter(x => x.group && x.group.id === group.id);
    if (!targetTabs.length) return;
    tabsToSave = targetTabs.map(x => ({
      title: x.tab.title || x.tab.url || '未命名页面',
      url: x.tab.url,
      favIconUrl: x.tab.favIconUrl || '',
    }));
    for (const x of targetTabs) {
      if (x.tab && x.tab.id > 0) tabIdsToRemove.push(x.tab.id);
      if (x.duplicates && x.duplicates.length) {
        tabIdsToRemove.push(...x.duplicates.filter(id => id > 0));
      }
    }
  }

  if (!tabsToSave.length) return;

  await addArchivedGroup({
    title: group.title || '未命名分组',
    color: group.color || 'grey',
    tabs: tabsToSave,
  });

  // 必须在关闭标签之前写入未读标记: 若当前激活标签在被关列表中,
  // chrome.tabs.remove 会导致 Chrome 瞬间关闭 popup 进程, 延后写入会导致未读标记丢失
  await markArchiveUnread();

  if (tabIdsToRemove.length) {
    await chrome.tabs.remove(tabIdsToRemove).catch(e => console.error('关闭已归档标签失败:', e));
    const stored = await chrome.storage.local.get('manualTabIds');
    if (Array.isArray(stored?.manualTabIds)) {
      const set = new Set(stored.manualTabIds);
      for (const id of tabIdsToRemove) set.delete(id);
      await chrome.storage.local.set({ manualTabIds: [...set] });
    }
  }

  showToast(`已归档「${group.title || '分组'}」（${tabsToSave.length} 个标签），可在设置「已归档」中重新打开`);
  await actions?.refreshData?.({ forceFresh: true });
  actions?.render?.();
}
