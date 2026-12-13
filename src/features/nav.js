// features/nav.js: 键盘光标与滚动原语(组件)
// setActive/navUnits/clearActiveUnit 统一编址,←→/↑↓/Enter 共用。
// setActive 的 idx 仍是**标签行序号**(state.activeIndex 语义不变);navUnits 比它多收
// "折叠的分组头"作为可选中单元 —— 见 navUnits() 注释。
import { resultsEl } from '../core/dom.js';
import { groupKey } from '../core/format.js';
import { state } from '../core/store.js';
import { reduceMotion } from './row-anim.js';

let actions = null; // initNav 注入: { getFiltered, getCurrentWindowId }
export function initNav(injected) { actions = injected; }

// 上下切换选中行时的跟随滑块: 仅在运动窗口内接管显示, 落位后同一帧无缝交还给
// .tab-item.active(静态时仍由行自身承载底色, 彻底免疫删除/折叠/缩放时的位置漂移)
let cursorEl = null;
let glideTimer = 0;
let gliding = false;

function ensureCursor() {
  if (!cursorEl) {
    cursorEl = document.createElement('div');
    cursorEl.className = 'active-cursor';
    cursorEl.setAttribute('aria-hidden', 'true');
  }
  if (cursorEl.parentNode !== resultsEl) {
    resultsEl.appendChild(cursorEl);
  }
  return cursorEl;
}

function clearActiveClasses() {
  resultsEl.querySelectorAll('.tab-item, .group-header').forEach(u => u.classList.remove('active'));
}

export function cancelActiveGlide() {
  if (glideTimer) { clearTimeout(glideTimer); glideTimer = 0; }
  const wasGliding = gliding || resultsEl.classList.contains('cursor-gliding');
  gliding = false;
  if (wasGliding) {
    // 原子交接: 冻结行过渡 → 移除 cursor-gliding 让目标行底色立刻到位 → 强制结算 → 隐藏滑块
    resultsEl.classList.add('cursor-handoff');
    resultsEl.classList.remove('cursor-gliding');
    void resultsEl.offsetWidth;
    if (cursorEl) {
      cursorEl.classList.remove('gliding');
      cursorEl.style.transitionDuration = '';
      cursorEl.style.opacity = '0';
    }
    resultsEl.classList.remove('cursor-handoff');
  } else if (cursorEl) {
    cursorEl.classList.remove('gliding');
    cursorEl.style.transitionDuration = '';
    cursorEl.style.opacity = '0';
  }
}

// 根据 tabId 找到其所在分组的对象及组内第一个可见标签的 id(展开后定位用)
export function findGroupOfTab(tabId) {
  const item = actions.getFiltered().find(f => f.tab.id === tabId);
  if (!item || !item.group) return null;
  // 未分组的标签没有可收起的分组头
  const sameGroup = actions.getFiltered().filter(f => f.group && groupKey(f.group) === groupKey(item.group));
  if (!sameGroup.length) return null;
  return { group: item.group, firstTabId: sameGroup[0].tab.id };
}

// 滚入可视区,自动避开吸顶分组头: scrollIntoView({block:'nearest'})
// 只保证进入容器视口,元素可能停在 sticky 组头底下被盖住——
// 手动计算: 目标行顶部距容器顶部不足组头高度(~23px)时额外下滚
export function scrollPastSticky(el) {
  el.scrollIntoView({ block: 'nearest' });
  const container = resultsEl;
  const stickyH = 30; // 分组头: 8px+6px padding + 16px 内容行高
  // scrollIntoView 后二次校正: 若行顶落在吸顶组头底下,补滚 stickyH
  // (#results 为 position:relative 时 offsetTop 已相对于容器, 无需再减 container.offsetTop)
  const topInContainer = el.offsetParent === container
    ? el.offsetTop
    : (el.offsetTop - container.offsetTop);
  const above = topInContainer - container.scrollTop;
  if (above < stickyH) {
    container.scrollTop -= (stickyH - above);
  }
}

export function moveActiveTo(nextEl, { glide = true } = {}) {
  if (!nextEl) return;
  const prevEl = resultsEl.querySelector('.tab-item.active, .group-header.active');
  const canGlide = glide
    && prevEl
    && prevEl !== nextEl
    && prevEl.isConnected
    && nextEl.isConnected
    && !reduceMotion()
    && !document.body.classList.contains('entrance')
    && !nextEl.classList.contains('multi-selected')
    && !nextEl.classList.contains('closing')
    && !nextEl.classList.contains('expanding')
    && !resultsEl.querySelector('.closing, .expanding');

  if (!canGlide) {
    cancelActiveGlide();
    clearActiveClasses();
    nextEl.classList.add('active');
    scrollPastSticky(nextEl);
    return;
  }

  // ① 在滚动前捕获起点坐标; 若上一段滑行尚未结束(连按 ↑↓), 直接从当前中段视觉位置续接
  const cur = ensureCursor();
  let sx, sy, sw, sh;
  if (gliding) {
    const cRect = cur.getBoundingClientRect();
    const rRect = resultsEl.getBoundingClientRect();
    sx = cRect.left - rRect.left + resultsEl.scrollLeft;
    sy = cRect.top - rRect.top + resultsEl.scrollTop;
    sw = cRect.width;
    sh = cRect.height;
  } else {
    sx = prevEl.offsetLeft;
    sy = prevEl.offsetTop;
    sw = prevEl.offsetWidth;
    sh = prevEl.offsetHeight;
  }

  // ② 切换选中态并滚入可视区(cursor-gliding 期间抑制行过渡, 避免旧行留残影/新行双层叠影)
  if (glideTimer) { clearTimeout(glideTimer); glideTimer = 0; }
  resultsEl.classList.add('cursor-gliding');
  clearActiveClasses();
  nextEl.classList.add('active');
  scrollPastSticky(nextEl);

  // ③ 目标坐标与按距离自适应的克制时长(155~220ms)
  const tx = nextEl.offsetLeft;
  const ty = nextEl.offsetTop;
  const tw = nextEl.offsetWidth;
  const th = nextEl.offsetHeight;
  const dist = Math.hypot(tx - sx, ty - sy);
  if (dist < 1 && Math.abs(th - sh) < 1) {
    cancelActiveGlide();
    return;
  }
  const dur = Math.min(220, Math.max(155, Math.round(145 + dist * 0.14)));

  // ④ 归起点 → 强制结算 → 写终点开滑
  cur.classList.remove('gliding');
  cur.style.transitionDuration = '';
  cur.style.width = `${sw}px`;
  cur.style.height = `${sh}px`;
  cur.style.transform = `translate3d(${sx}px, ${sy}px, 0)`;
  cur.style.opacity = '1';
  void cur.offsetWidth;

  gliding = true;
  cur.style.transitionDuration = `${dur}ms`;
  cur.classList.add('gliding');
  cur.style.width = `${tw}px`;
  cur.style.height = `${th}px`;
  cur.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;

  glideTimer = setTimeout(() => {
    glideTimer = 0;
    cancelActiveGlide();
  }, dur + 24);
}

export function setActive(idx, { glide = false } = {}) {
  const rows = resultsEl.querySelectorAll('.tab-item');
  if (!rows.length) return;
  state.activeIndex = Math.max(0, Math.min(idx, rows.length - 1));
  const el = rows[state.activeIndex];
  if (el) {
    moveActiveTo(el, { glide });
  }
}

// 定位当前标签: 只认 active 且属于弹窗所在窗口的行。
// 多窗口时每个窗口各有一个 active 标签,不加窗口条件会定位到别的窗口去
export function focusCurrentTab() {
  const rows = [...resultsEl.querySelectorAll('.tab-item')];
  const currentRow = rows.find(r => {
    const f = actions.getFiltered().find(x => x.tab.id === Number(r.dataset.tabId));
    return f && f.tab.active
      && (actions.getCurrentWindowId() == null || f.tab.windowId === actions.getCurrentWindowId());
  });
  setActive(currentRow ? rows.indexOf(currentRow) : 0);
}

// 可聚焦单元 = 标签行 + 折叠的分组头。
// 为什么把折叠头放进来: 折叠组内的行根本不渲染, 分组头就是该组**唯一**的键盘入口;
// 只收标签行的话, 光标永远落在别的组上, 折叠的组再也展不开(真实踩到)。
// 分组头只是**触发器**: 被 ↑↓ 选中就展开, 光标随即下沉到组内第一行 —— 头不驻留光标,
// 所以展开的分组头(含刚展开的)永远不会出现在这个序列里(旧的"分组 cell 不允许选中"约定不变)。
export function navUnits() {
  // 过滤 .closing: 收起中的行正塌向 0 高(肉眼不可见且 pointer-events 失效),
  // 不过滤的话 ↑↓ 能停在幽灵行上, ⌘⌫/Enter/⌘C 全打到看不见的行
  // (2026-11-14 review P1-2; extendMultiSelection 已同口径过滤)
  return [...resultsEl.querySelectorAll('.tab-item:not(.closing), .group-header.collapsed')];
}
export function clearActiveUnit() {
  cancelActiveGlide();
  clearActiveClasses();
}
