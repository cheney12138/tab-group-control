// features/group-jump.js: 方案 A+C 分组快捷目录浮层与全部收起/展开控制
// 仅在分组浏览态(state.view === 'grouped' && !state.searching && !state.activeCmd)
// 且分组数 >= 2 时显示；严格遵守 ADR-0003 Q6(经 themeAssets() 读主题色)与纯 DOM 构建(无 innerHTML)。
import { groupKey } from '../core/format.js';
import { resultsEl, input, indexOfRow } from '../core/dom.js';
import { themeAssets } from '../core/colors.js';
import { state, collapsed, saveCollapsed } from '../core/store.js';
import { setActive } from './nav.js';
import { reduceMotion } from './row-anim.js';

let actions = null; // { render, endEntrance, focusCurrentTab }
let initialized = false;
let popOpen = false;
let lastSections = [];
let jumpHitTimer = 0;
let jumpHitEl = null;

function getEls() {
  return {
    toolsEl: document.getElementById('groupQuickTools'),
    jumpBtn: document.getElementById('groupJumpBtn'),
    jumpCountEl: document.getElementById('groupJumpCount'),
    toggleAllBtn: document.getElementById('toggleAllGroupsBtn'),
    popEl: document.getElementById('groupJumpPop'),
    totalEl: document.getElementById('gjTotal'),
    popToggleAllBtn: document.getElementById('gjToggleAllBtn'),
    gridEl: document.getElementById('gjGrid'),
    footEl: document.getElementById('gjFoot'),
  };
}

export function isGroupJumpOpen() {
  return popOpen;
}

export function closeGroupJump() {
  const { jumpBtn, popEl } = getEls();
  popOpen = false;
  if (popEl) popEl.hidden = true;
  if (jumpBtn) {
    jumpBtn.classList.remove('open');
    jumpBtn.setAttribute('aria-expanded', 'false');
  }
}

function renderPopGrid() {
  const { totalEl, popToggleAllBtn, gridEl, footEl } = getEls();
  if (!gridEl) return;

  const assets = themeAssets();
  const allCollapsed = lastSections.length > 0
    && lastSections.every(s => collapsed.has(groupKey(s.group)));

  if (totalEl) totalEl.textContent = `${lastSections.length} 组`;
  if (popToggleAllBtn) popToggleAllBtn.textContent = allCollapsed ? '全部展开' : '全部收起';
  if (footEl) footEl.textContent = '左键仅展开此组 · 右键展开并保留其余';

  gridEl.textContent = '';
  const frag = document.createDocumentFragment();

  lastSections.forEach((section, idx) => {
    const key = groupKey(section.group);
    const title = section.group ? (section.group.title || '(未命名分组)') : '未分组';
    const count = section.items.length;
    const color = assets.groupColors[(section.group && section.group.color) || 'grey'] || assets.groupColors.grey;
    const isCurrent = section.items.some(it =>
      it.tab.active && (state.currentWindowId == null || it.tab.windowId === state.currentWindowId));
    const isCollapsed = collapsed.has(key);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'gj-tile';
    if (isCurrent) btn.classList.add('is-current');
    if (isCollapsed) btn.classList.add('is-collapsed');
    btn.dataset.groupKey = key;
    btn.dataset.sectionIndex = String(idx);
    btn.style.setProperty('--group-c', color);
    btn.title = `${title}（${count} 个标签）· 左键仅展开此组 / 右键展开并保留其余`;

    const dot = document.createElement('span');
    dot.className = 'gj-dot';

    const name = document.createElement('span');
    name.className = 'gj-name';
    name.textContent = title;

    const countEl = document.createElement('span');
    countEl.className = 'gj-count';
    countEl.textContent = String(count);

    btn.appendChild(dot);
    btn.appendChild(name);
    btn.appendChild(countEl);

    btn.addEventListener('mousedown', (e) => {
      if (e.button === 2) e.preventDefault();
    });
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      jumpToSection(idx, true);
    });
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      jumpToSection(idx, false);
    });

    frag.appendChild(btn);
  });

  gridEl.appendChild(frag);
}

function openGroupJump() {
  if (!lastSections.length) return;
  const { jumpBtn, popEl } = getEls();
  if (!popEl || !jumpBtn) return;

  const rect = jumpBtn.getBoundingClientRect();
  if (rect.bottom > 0) {
    popEl.style.top = `${Math.round(rect.bottom + 6)}px`;
  }

  popOpen = true;
  renderPopGrid();
  popEl.hidden = false;
  if (document.activeElement && !popEl.contains(document.activeElement)) {
    document.activeElement.blur?.();
  }
  if (!popEl.hasAttribute('tabindex')) popEl.setAttribute('tabindex', '-1');
  popEl.focus({ preventScroll: true });
  jumpBtn.classList.add('open');
  jumpBtn.setAttribute('aria-expanded', 'true');
}

function jumpToSection(sectionIdx, solo) {
  const target = lastSections[sectionIdx];
  if (!target) return;

  const targetKey = groupKey(target.group);
  closeGroupJump();
  actions?.endEntrance(true);

  if (solo) {
    for (const s of lastSections) {
      const k = groupKey(s.group);
      if (k === targetKey) collapsed.delete(k);
      else collapsed.add(k);
    }
  } else {
    collapsed.delete(targetKey);
  }
  saveCollapsed();

  const prevScrollTop = resultsEl.scrollTop;
  actions?.render();

  const escapedKey = CSS.escape(targetKey);
  const hdr = resultsEl.querySelector(`.group-header[data-group-key="${escapedKey}"][data-section-index="${sectionIdx}"]`)
    || resultsEl.querySelector(`.group-header[data-group-key="${escapedKey}"]`)
    || resultsEl.querySelector(`.group-header[data-section-index="${sectionIdx}"]`);

  if (hdr) {
    let sib = hdr.nextElementSibling;
    while (sib && !sib.classList.contains('group-header')) {
      if (sib.classList.contains('tab-item')) {
        const rowIdx = indexOfRow(sib);
        if (rowIdx !== -1) setActive(rowIdx);
        break;
      }
      sib = sib.nextElementSibling;
    }

    // position: sticky 元素在已吸顶态下 offsetTop 返回当前粘附位置而非文档流原位,
    // 同帧切一次 static 量取真实流坐标再还原(零重绘),确保从列表下方回跳也精准落顶
    hdr.style.position = 'static';
    const hdrTop = hdr.offsetParent === resultsEl
      ? hdr.offsetTop
      : (hdr.offsetTop - resultsEl.offsetTop);
    hdr.style.position = '';
    const targetTop = Math.max(0, hdrTop - 6);

    if (!reduceMotion()) {
      resultsEl.scrollTop = prevScrollTop;
      resultsEl.scrollTo({ top: targetTop, behavior: 'smooth' });
    } else {
      resultsEl.scrollTop = targetTop;
    }

    if (jumpHitTimer) {
      clearTimeout(jumpHitTimer);
      jumpHitTimer = 0;
    }
    if (jumpHitEl && jumpHitEl !== hdr) {
      jumpHitEl.classList.remove('group-jump-hit');
    }
    jumpHitEl = hdr;
    hdr.classList.remove('group-jump-hit');
    void hdr.offsetWidth;
    hdr.classList.add('group-jump-hit');
    jumpHitTimer = setTimeout(() => {
      jumpHitTimer = 0;
      if (jumpHitEl) {
        jumpHitEl.classList.remove('group-jump-hit');
        jumpHitEl = null;
      }
    }, 820);
  }

  input.focus();
}

export function toggleAllGroups({ closePop = false } = {}) {
  if (!lastSections.length) return;
  if (closePop && popOpen) closeGroupJump();

  actions?.endEntrance(true);
  const allCollapsed = lastSections.every(s => collapsed.has(groupKey(s.group)));
  if (allCollapsed) {
    for (const s of lastSections) {
      collapsed.delete(groupKey(s.group));
    }
    saveCollapsed();
    actions?.render();
    actions?.focusCurrentTab?.();
  } else {
    for (const s of lastSections) {
      collapsed.add(groupKey(s.group));
    }
    saveCollapsed();
    actions?.render();
    resultsEl.scrollTop = 0;
  }
}

export function syncGroupJumpBar(sections) {
  const { toolsEl, jumpBtn, jumpCountEl, toggleAllBtn, popToggleAllBtn } = getEls();
  if (!Array.isArray(sections) || sections.length < 2
      || state.view !== 'grouped' || state.searching || state.activeCmd) {
    lastSections = [];
    if (toolsEl) toolsEl.hidden = true;
    if (popOpen) closeGroupJump();
    return;
  }

  lastSections = sections;
  if (toolsEl) toolsEl.hidden = false;
  if (jumpCountEl) jumpCountEl.textContent = `${sections.length} 组`;

  const allCollapsed = sections.every(s => collapsed.has(groupKey(s.group)));
  if (toggleAllBtn) {
    toggleAllBtn.classList.toggle('is-all-collapsed', allCollapsed);
    const label = allCollapsed ? '展开全部分组' : '收起全部分组';
    toggleAllBtn.title = label;
    toggleAllBtn.setAttribute('aria-label', label);
  }
  if (popToggleAllBtn) {
    popToggleAllBtn.textContent = allCollapsed ? '全部展开' : '全部收起';
  }
  if (jumpBtn) {
    jumpBtn.classList.toggle('open', popOpen);
    jumpBtn.setAttribute('aria-expanded', String(popOpen));
  }
  if (popOpen) {
    renderPopGrid();
  }
}

export function initGroupJump(injected) {
  actions = injected;
  if (initialized) return;
  initialized = true;

  const { jumpBtn, toggleAllBtn, popToggleAllBtn } = getEls();

  jumpBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (popOpen) closeGroupJump();
    else openGroupJump();
  });

  toggleAllBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleAllGroups({ closePop: true });
    input.focus();
  });

  popToggleAllBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleAllGroups({ closePop: false });
  });

  document.addEventListener('click', (e) => {
    if (!popOpen) return;
    if (e.target instanceof Element
        && (e.target.closest('#groupJumpPop') || e.target.closest('#groupQuickTools'))) {
      return;
    }
    // 捕获阶段先收起浮层；若点在下方列表/空白区则拦截穿透，防止误点底下的标签行直接切页关窗；
    // 若用户明确点向顶部视图、搜索框或工具按钮，则收起浮层同时放行原操作
    closeGroupJump();
    const allowPassThrough = e.target instanceof Element
      && e.target.closest('.view-tab, #search, #bmBtn, #histBtn, #locateBtn, #settingsBtn');
    if (!allowPassThrough) {
      e.preventDefault();
      e.stopPropagation();
      input.focus();
    }
  }, true);

  input?.addEventListener('input', () => {
    if (popOpen) closeGroupJump();
  });
}
