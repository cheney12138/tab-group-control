// features/views.js: 视图切换(组件) grouped / recent / current
// render() 通过 initViews({ render }) 注入, 避免 views <-> render 循环依赖
import { positionTabSlider, input } from '../core/dom.js';
import { state } from '../core/store.js';
import { search, searchValue } from './search.js';
import { setActive, focusCurrentTab } from './nav.js';

let onRender = () => {};
let viewTabs = [];

export const VIEWS = ['grouped', 'recent', 'current'];
const ENABLED_VIEWS_KEY = 'tgs-enabled-views';

function loadEnabledViews() {
  try {
    const raw = localStorage.getItem(ENABLED_VIEWS_KEY);
    if (!raw) return [...VIEWS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...VIEWS];
    const filtered = VIEWS.filter(v => parsed.includes(v));
    return filtered.length ? filtered : [...VIEWS];
  } catch {
    return [...VIEWS];
  }
}

let enabledViews = loadEnabledViews();

export function getEnabledViews() {
  return [...enabledViews];
}

export function setViewVisible(view, visible) {
  if (!VIEWS.includes(view)) return false;
  const nextSet = new Set(enabledViews);
  if (visible) nextSet.add(view);
  else nextSet.delete(view);
  const next = VIEWS.filter(v => nextSet.has(v));
  // 至少保留一个视图
  if (next.length === 0) return false;
  enabledViews = next;
  try {
    localStorage.setItem(ENABLED_VIEWS_KEY, JSON.stringify(next));
  } catch (e) {}
  viewTabs.forEach(b => { b.hidden = !enabledViews.includes(b.dataset.view); });
  if (!enabledViews.includes(state.view)) {
    setView(enabledViews[0]);
  } else {
    requestAnimationFrame(() => positionTabSlider(document.querySelector('.view-tabs')));
  }
  return true;
}

// 滑块定位: 让共享指示条平滑滑到当前激活 tab 的位置(两种 Tab 栏共用)。
export function setView(v) {
  if (!enabledViews.includes(v)) return;
  if (v === state.view) return;
  state.view = v;
  localStorage.setItem('tgs-view', v);
  viewTabs.forEach(b => b.classList.toggle('active', b.dataset.view === v));
  state.activeIndex = -1;
  search(searchValue());
  onRender();
  // 延后一帧再量算: 避免在 render() 重建列表的同一任务里强制同步布局,
  // 那会把长任务压在滑块过渡起始帧上(表现为开头顿一下)
  requestAnimationFrame(() => positionTabSlider(document.querySelector('.view-tabs')));
  // 空查询时定位当前标签,搜索时选第一条
  if (state.filtered.length) {
    if (state.searching) setActive(0);
    else focusCurrentTab();
  }
}

export function initViews({ render } = {}) {
  if (typeof render === 'function') onRender = render;
  viewTabs = [...document.querySelectorAll('.view-tab')];
  viewTabs.forEach(b => b.addEventListener('click', () => {
    setView(b.dataset.view);
    input.focus();
  }));
  // 模块初始化(首帧同步,零闪烁): 显隐 → 视图校验 → 激活态与滑块对齐
  viewTabs.forEach(b => { b.hidden = !enabledViews.includes(b.dataset.view); });
  const savedView = localStorage.getItem('tgs-view');
  state.view = enabledViews.includes(savedView) ? savedView : enabledViews[0];
  viewTabs.forEach(b => b.classList.toggle('active', b.dataset.view === state.view));
  positionTabSlider(document.querySelector('.view-tabs'));
}
