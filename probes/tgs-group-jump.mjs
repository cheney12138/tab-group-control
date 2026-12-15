// tgs-group-jump.mjs — 方案 A+C 分组快捷目录浮层与全部收起/展开端到端验证
// 覆盖：
//   1. 分组浏览态显示 #groupQuickTools、#groupJumpCount 显示「24 组」、#groupJumpPop 初始隐藏
//   2. 切到 recent / 输入搜索词时隐藏 #groupQuickTools(并关闭已开浮层)，切回/清空后恢复
//   3. 点击 #groupJumpBtn 打开 3 列目录浮层，完整落入 480x520 视口，三套主题底色不透明，页脚含「左键仅展开此组」
//   4. 左键默认独占展开第 20 组：仅第 20 组展开、其余 23 组收起并持久化到 tgs-collapsed、组头滚入视口、首行激活
//   5. 右键备选保留展开第 5 组：第 5 组与第 20 组同时展开、其余 22 组保持收起、第 5 组滚入视口
//   6. 方案 C 全部收起/全部展开按钮状态、标题与列表行数闭环
//   7. Escape 与点击外部 #results 关闭浮层
//   8. 单分组时渐进式隐藏 #groupQuickTools
//   9. 全程 0 pageerror
import { launchExtension } from './_lib/harness.mjs';

let pass = 0, fail = 0;
const chk = (n, ok, extra = '') => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${n}${extra ? ' — ' + extra : ''}`); };

const { ctx, id, cleanup } = await launchExtension({
  prefix: 'tgs-gj',
  headless: true,
  viewport: { width: 480, height: 520 },
});

try {

const INIT = () => {
  const singleMode = localStorage.getItem('tgs-test-single-group') === '1';
  const now = 1730000000000;
  const titles = [
    '工作台', '需求评审', '设计稿', 'Frontend', 'GitHub PRs', '文档中心',
    '1024', '线上监控', 'Playwright', 'API Docs', '数据库运维', '性能调优',
    'Code Review', '周报整理', '安全巡检', 'CI/CD 流水线', '产品规划', '测试回归',
    'Architecture', '用户反馈', '灰度发布', '日志排查', 'Design Tokens', '知识库',
  ];
  const colors = ['blue', 'green', 'red', 'yellow', 'purple', 'cyan', 'orange', 'pink', 'grey'];
  const count = singleMode ? 1 : 24;
  const groups = [];
  const tabs = [];
  let tid = 1001;
  for (let i = 0; i < count; i++) {
    const gid = 101 + i;
    groups.push({
      id: gid,
      title: titles[i],
      color: colors[i % colors.length],
      windowId: 1,
    });
    for (let j = 0; j < 3; j++) {
      tabs.push({
        id: tid++,
        url: `https://g${i + 1}.example.com/page-${j + 1}`,
        title: `${titles[i]} - 标签 ${j + 1}`,
        groupId: gid,
        windowId: 1,
        active: i === 0 && j === 0,
        lastAccessed: now - (i * 60000 + j * 1000),
        status: 'complete',
        audible: false,
        discarded: false,
        index: tabs.length,
      });
    }
  }
  chrome.tabs.query = async () => tabs;
  chrome.tabGroups.query = async () => groups;
  chrome.windows.getCurrent = async () => ({ id: 1 });
  chrome.runtime.sendMessage = async () => null;
};

const p = await ctx.newPage();
await p.setViewportSize({ width: 480, height: 520 });
const pageErrors = [];
p.on('pageerror', (e) => pageErrors.push(String(e && e.message ? e.message : e)));
await p.addInitScript(INIT);
await p.goto(`chrome-extension://${id}/popup.html`);
await p.waitForSelector('.group-header', { state: 'attached', timeout: 10000 });
await p.waitForTimeout(550);

// ── 1. 分组浏览态初始可见 ──
console.log('\n[1] 分组浏览态初始状态');
{
  const s = await p.evaluate(() => {
    const tools = document.getElementById('groupQuickTools');
    const count = document.getElementById('groupJumpCount');
    const pop = document.getElementById('groupJumpPop');
    return {
      toolsHidden: tools?.hidden,
      toolsWidth: tools?.offsetWidth || 0,
      countText: count?.textContent?.trim(),
      popHidden: pop?.hidden,
    };
  });
  chk('grouped 模式下 #groupQuickTools 可见', s.toolsHidden === false && s.toolsWidth > 0, JSON.stringify(s));
  chk('#groupJumpCount 显示「24 组」', s.countText === '24 组', String(s.countText));
  chk('#groupJumpPop 初始隐藏', s.popHidden === true, String(s.popHidden));
}

// ── 2. 切换视图与搜索时隐藏，恢复后重现 ──
console.log('\n[2] 视图切换与搜索过滤显隐');
await p.click('.view-tab[data-view="recent"]');
await p.waitForTimeout(200);
{
  const hiddenInRecent = await p.evaluate(() => document.getElementById('groupQuickTools')?.hidden);
  chk('切到 recent 视图后隐藏 #groupQuickTools', hiddenInRecent === true, String(hiddenInRecent));
}
await p.click('.view-tab[data-view="grouped"]');
await p.waitForTimeout(200);
{
  const shownInGrouped = await p.evaluate(() => !document.getElementById('groupQuickTools')?.hidden);
  chk('切回 grouped 后恢复显示 #groupQuickTools', shownInGrouped === true, String(shownInGrouped));
}
await p.click('#groupJumpBtn');
await p.waitForTimeout(150);
await p.fill('#search', '工作');
await p.waitForTimeout(200);
{
  const s = await p.evaluate(() => ({
    toolsHidden: document.getElementById('groupQuickTools')?.hidden,
    popHidden: document.getElementById('groupJumpPop')?.hidden,
  }));
  chk('输入搜索词后隐藏 #groupQuickTools 且自动关闭浮层', s.toolsHidden === true && s.popHidden === true, JSON.stringify(s));
}
await p.fill('#search', '');
await p.waitForTimeout(200);
{
  const toolsHidden = await p.evaluate(() => document.getElementById('groupQuickTools')?.hidden);
  chk('清空搜索词后恢复显示 #groupQuickTools', toolsHidden === false, String(toolsHidden));
}

// ── 3. 打开浮层：3 列网格、480x520 视口、三主题不透明底色、页脚文案 ──
console.log('\n[3] 浮层网格布局、视口边界与三套主题不透明底色');
await p.click('#groupJumpBtn');
await p.waitForTimeout(200);
{
  const s = await p.evaluate(() => {
    const pop = document.getElementById('groupJumpPop');
    const tiles = [...document.querySelectorAll('#gjGrid .gj-tile')];
    const r = pop.getBoundingClientRect();
    const t0 = tiles[0]?.getBoundingClientRect();
    const t1 = tiles[1]?.getBoundingClientRect();
    const t2 = tiles[2]?.getBoundingClientRect();
    const t3 = tiles[3]?.getBoundingClientRect();
    const foot = document.getElementById('gjFoot')?.textContent || '';
    return {
      popHidden: pop?.hidden,
      tileCount: tiles.length,
      rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
      threeCols: Boolean(t0 && t1 && t2 && t3
        && t0.left < t1.left && t1.left < t2.left
        && Math.abs(t0.top - t1.top) < 2 && Math.abs(t1.top - t2.top) < 2
        && t3.top > t0.top + 4),
      foot,
    };
  });
  chk('浮层打开并渲染 24 个 .gj-tile', s.popHidden === false && s.tileCount === 24, JSON.stringify(s));
  chk('浮层采用 3 列网格排布', s.threeCols === true, JSON.stringify(s));
  chk('浮层完整落入 480x520 视口且 top >= 28',
    s.rect.left >= 0 && s.rect.right <= 480 && s.rect.bottom <= 520 && s.rect.top >= 28,
    JSON.stringify(s.rect));
  chk('页脚提示含「左键仅展开此组」', s.foot.includes('左键仅展开此组'), s.foot);
}

for (const th of ['linear', 'ink', 'sky']) {
  await p.evaluate((theme) => {
    const sel = document.getElementById('optTheme');
    if (sel) {
      sel.value = theme;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      document.documentElement.dataset.theme = theme;
    }
  }, th);
  await p.waitForTimeout(120);
  const bgInfo = await p.evaluate(() => {
    const pop = document.getElementById('groupJumpPop');
    const cs = getComputedStyle(pop);
    const bg = cs.backgroundColor;
    const m = bg.match(/rgba?\(([^)]+)\)/);
    let alpha = 1;
    if (m) {
      const parts = m[1].split(',').map(x => x.trim());
      if (parts.length === 4) alpha = parseFloat(parts[3]);
    } else if (bg === 'transparent') {
      alpha = 0;
    }
    return { hidden: pop.hidden, bg, alpha, opacity: cs.opacity };
  });
  chk(`主题 ${th}: 浮层背景不透明`, !bgInfo.hidden && bgInfo.alpha >= 0.85 && bgInfo.opacity === '1', JSON.stringify(bgInfo));
}
await p.evaluate(() => {
  const sel = document.getElementById('optTheme');
  if (sel) {
    sel.value = 'linear';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }
});
await p.waitForTimeout(100);

// ── 4. 左键默认独占展开第 20 组 ──
console.log('\n[4] 左键默认独占展开第 20 组');
await p.click('#gjGrid .gj-tile[data-section-index="19"]');
await p.waitForTimeout(550);
{
  const s = await p.evaluate(() => {
    const pop = document.getElementById('groupJumpPop');
    const headers = [...document.querySelectorAll('#results .group-header')];
    const expanded = headers.filter(h => !h.classList.contains('collapsed')).map(h => h.dataset.sectionIndex);
    const collapsedHeaders = headers.filter(h => h.classList.contains('collapsed'));
    const h20 = document.querySelector('#results .group-header[data-section-index="19"]');
    const resRect = document.getElementById('results').getBoundingClientRect();
    const hRect = h20?.getBoundingClientRect();
    let firstTabActive = false;
    let sib = h20?.nextElementSibling;
    while (sib && !sib.classList.contains('group-header')) {
      if (sib.classList.contains('tab-item')) {
        firstTabActive = sib.classList.contains('active');
        break;
      }
      sib = sib.nextElementSibling;
    }
    const stored = JSON.parse(localStorage.getItem('tgs-collapsed') || '[]');
    return {
      popHidden: pop?.hidden,
      totalHeaders: headers.length,
      expanded,
      collapsedCount: collapsedHeaders.length,
      storedCount: stored.length,
      inViewport: Boolean(hRect && hRect.top >= resRect.top - 2 && hRect.bottom <= resRect.bottom + 2),
      hRect: hRect ? { top: hRect.top, bottom: hRect.bottom } : null,
      resRect: { top: resRect.top, bottom: resRect.bottom },
      firstTabActive,
    };
  });
  chk('左键点击第 20 组后浮层关闭', s.popHidden === true);
  chk('仅第 20 组(index=19)展开、其余 23 组全部收起',
    s.totalHeaders === 24 && JSON.stringify(s.expanded) === '["19"]' && s.collapsedCount === 23,
    JSON.stringify({ expanded: s.expanded, collapsedCount: s.collapsedCount }));
  chk('localStorage[tgs-collapsed] 持久化 23 个收起键', s.storedCount === 23, String(s.storedCount));
  chk('第 20 组组头滚入 #results 可视区', s.inViewport === true, JSON.stringify({ hRect: s.hRect, resRect: s.resRect }));
  chk('第 20 组首个标签获得 .active 焦点', s.firstTabActive === true);
}

// ── 5. 右键备选保留展开第 5 组 ──
console.log('\n[5] 右键备选保留展开第 5 组');
await p.click('#groupJumpBtn');
await p.waitForTimeout(180);
await p.click('#gjGrid .gj-tile[data-section-index="4"]', { button: 'right' });
await p.waitForTimeout(550);
{
  const s = await p.evaluate(() => {
    const pop = document.getElementById('groupJumpPop');
    const headers = [...document.querySelectorAll('#results .group-header')];
    const expanded = headers.filter(h => !h.classList.contains('collapsed')).map(h => h.dataset.sectionIndex);
    const collapsedCount = headers.filter(h => h.classList.contains('collapsed')).length;
    const h5 = document.querySelector('#results .group-header[data-section-index="4"]');
    const resRect = document.getElementById('results').getBoundingClientRect();
    const hRect = h5?.getBoundingClientRect();
    return {
      popHidden: pop?.hidden,
      expanded,
      collapsedCount,
      inViewport: Boolean(hRect && hRect.top >= resRect.top - 2 && hRect.bottom <= resRect.bottom + 2),
      hRect: hRect ? { top: hRect.top, bottom: hRect.bottom } : null,
      resRect: { top: resRect.top, bottom: resRect.bottom },
    };
  });
  chk('右键第 5 组后浮层关闭', s.popHidden === true);
  chk('第 5 组(index=4)与第 20 组(index=19)同时展开、其余 22 组保持收起',
    JSON.stringify(s.expanded) === '["4","19"]' && s.collapsedCount === 22,
    JSON.stringify({ expanded: s.expanded, collapsedCount: s.collapsedCount }));
  chk('第 5 组组头滚入 #results 可视区', s.inViewport === true, JSON.stringify({ hRect: s.hRect, resRect: s.resRect }));
}

// ── 6. 方案 C：全部收起 / 全部展开 ──
console.log('\n[6] 方案 C 全部收起与全部展开');
await p.click('#toggleAllGroupsBtn');
await p.waitForTimeout(220);
{
  const s = await p.evaluate(() => {
    const btn = document.getElementById('toggleAllGroupsBtn');
    return {
      tabItems: document.querySelectorAll('#results .tab-item').length,
      collapsedHeaders: document.querySelectorAll('#results .group-header.collapsed').length,
      isAllCollapsed: btn?.classList.contains('is-all-collapsed'),
      title: btn?.title,
    };
  });
  chk('点击全部收起后：0 行标签、24 个折叠组头、按钮切为「展开全部分组」',
    s.tabItems === 0 && s.collapsedHeaders === 24 && s.isAllCollapsed === true && s.title === '展开全部分组',
    JSON.stringify(s));
}
await p.click('#toggleAllGroupsBtn');
await p.waitForTimeout(220);
{
  const s = await p.evaluate(() => {
    const btn = document.getElementById('toggleAllGroupsBtn');
    return {
      tabItems: document.querySelectorAll('#results .tab-item').length,
      collapsedHeaders: document.querySelectorAll('#results .group-header.collapsed').length,
      isAllCollapsed: btn?.classList.contains('is-all-collapsed'),
      title: btn?.title,
    };
  });
  chk('再次点击后全部展开：72 行标签、0 个折叠组头、按钮恢复「收起全部分组」',
    s.tabItems === 72 && s.collapsedHeaders === 0 && s.isAllCollapsed === false && s.title === '收起全部分组',
    JSON.stringify(s));
}

// ── 7. Escape 与点击外部关闭浮层 ──
console.log('\n[7] Escape 与点击外部关闭浮层');
await p.click('#groupJumpBtn');
await p.waitForTimeout(150);
await p.keyboard.press('Escape');
await p.waitForTimeout(150);
{
  const popHidden = await p.evaluate(() => document.getElementById('groupJumpPop')?.hidden);
  chk('按 Escape 关闭目录浮层', popHidden === true, String(popHidden));
}
await p.click('#groupJumpBtn');
await p.waitForTimeout(150);
await p.mouse.click(240, 480);
await p.waitForTimeout(150);
{
  const popHidden = await p.evaluate(() => document.getElementById('groupJumpPop')?.hidden);
  chk('点击 #results 外部区域关闭目录浮层', popHidden === true, String(popHidden));
}

// ── 8. 单分组渐进式隐藏 ──
console.log('\n[8] 单分组时隐藏 #groupQuickTools');
await p.evaluate(() => {
  localStorage.setItem('tgs-test-single-group', '1');
  localStorage.removeItem('tgs-collapsed');
});
await p.reload();
await p.waitForSelector('.group-header', { state: 'attached', timeout: 10000 });
await p.waitForTimeout(450);
{
  const s = await p.evaluate(() => ({
    headers: document.querySelectorAll('#results .group-header').length,
    toolsHidden: document.getElementById('groupQuickTools')?.hidden,
  }));
  chk('仅 1 个分组时 #groupQuickTools 保持 hidden', s.headers === 1 && s.toolsHidden === true, JSON.stringify(s));
}

chk('全流程无 JS 报错', pageErrors.length === 0, pageErrors.join(' | '));
console.log(`\n  ${pass} passed, ${fail} failed`);
} finally {
  await cleanup();
}
process.exit(fail ? 1 : 0);
