// tgs-view-tabs-toggle.mjs — 顶部主视图 Tab 显隐开关端到端验证
// 覆盖：
//   1. 默认 3 个 tab 可见、3 个开关全开
//   2. 关闭「最近使用」：tab 隐藏、localStorage 同步、Tab / Shift+Tab 仅在剩余可见视图间循环
//   3. 切到 current 后关闭「当前窗口」：自动回退到 grouped 并对齐滑块
//   4. 仅剩 grouped 时尝试关闭：开关回弹、弹出「至少保留一个视图」toast、按 Tab 无报错
//   5. 重载后恢复仅显示 grouped，且 ink / sky / linear 主题下隐藏 tab 均为 display: none
//   6. 重新打开「最近使用」与「当前窗口」：按规范顺序恢复显示且滑块对齐
//   7. 导出备份 JSON 包含 tgs-enabled-views
Object.defineProperty(process.versions, 'node', { value: '20.0.0', configurable: true });
const { chromium } = await import('/Users/qianyuchen/.npm/_npx/9833c18b2d85bc59/node_modules/playwright/index.mjs');
const EXE = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const REPO = '/Users/qianyuchen/tab-group-search';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const chk = (n, ok, extra = '') => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${n}${extra ? ' — ' + extra : ''}`); };

const ctx = await chromium.launchPersistentContext(`/tmp/tgs-vt-${Date.now()}`, {
  executablePath: EXE,
  viewport: null,
  args: [
    '--headless=new',
    `--disable-extensions-except=${REPO}`,
    `--load-extension=${REPO}`,
    '--no-first-run',
  ],
});
const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 20000 });
const id = new URL(sw.url()).host;

const INIT = () => {
  const now = 1730000000000;
  const mk = (tid, url, title, gid, la, active, winId = 1) => ({
    id: tid, url, title, groupId: gid, windowId: winId, active: !!active,
    lastAccessed: la, status: 'complete', audible: false, discarded: false, index: 0,
  });
  const tabs = [
    mk(101, 'https://a.example/1', '分组页一', 11, now - 60000, false, 1),
    mk(102, 'https://a.example/2', '分组页二', 11, now - 20000, true, 1),
    mk(201, 'https://b.example/1', '其他页一', 22, now - 120000, false, 2),
  ];
  const groups = [
    { id: 11, title: '工作', color: 'blue', windowId: 1 },
    { id: 22, title: '参考', color: 'green', windowId: 2 },
  ];
  chrome.tabs.query = async () => tabs;
  chrome.tabGroups.query = async () => groups;
  chrome.windows.getCurrent = async () => ({ id: 1 });
  chrome.runtime.sendMessage = async () => null;
};

const p = await ctx.newPage();
const pageErrors = [];
p.on('pageerror', (e) => pageErrors.push(String(e && e.message ? e.message : e)));
await p.addInitScript(INIT);
await p.goto(`chrome-extension://${id}/popup.html`);
await p.waitForSelector('.view-tabs .view-tab', { state: 'attached', timeout: 10000 });
await p.waitForTimeout(600);

const getTabStates = () => p.evaluate(() => {
  const tabs = [...document.querySelectorAll('.view-tab')].map((b) => ({
    view: b.dataset.view,
    hidden: b.hidden,
    display: getComputedStyle(b).display,
    width: b.offsetWidth,
    active: b.classList.contains('active'),
    left: b.offsetLeft,
  }));
  const toggles = {
    grouped: document.getElementById('optViewGrouped')?.checked,
    recent: document.getElementById('optViewRecent')?.checked,
    current: document.getElementById('optViewCurrent')?.checked,
  };
  const slider = document.querySelector('.view-tabs .tab-slider');
  const activeTab = document.querySelector('.view-tab.active');
  const sliderRect = slider?.getBoundingClientRect();
  const activeRect = activeTab?.getBoundingClientRect();
  return {
    tabs,
    toggles,
    lsEnabled: localStorage.getItem('tgs-enabled-views'),
    lsView: localStorage.getItem('tgs-view'),
    sliderTransform: slider?.style.transform || '',
    sliderDeltaLeft: sliderRect && activeRect ? Math.abs(sliderRect.left - activeRect.left) : 999,
    sliderDeltaWidth: sliderRect && activeRect ? Math.abs(sliderRect.width - activeRect.width) : 999,
  };
});

const openFuncPane = async () => {
  await p.evaluate(() => {
    const panel = document.getElementById('settingsPanel');
    if (!panel.classList.contains('open')) document.getElementById('settingsBtn').click();
    document.querySelector('.settings-tab[data-pane="func"]').click();
  });
  await p.waitForTimeout(250);
};

const closeSettings = async () => {
  await p.evaluate(() => {
    const panel = document.getElementById('settingsPanel');
    if (panel.classList.contains('open')) document.getElementById('settingsCloseBtn').click();
    document.getElementById('search').focus();
  });
  await p.waitForTimeout(200);
};

// ── 1. 默认 3 个 tab 都可见、3 个开关全开 ──
console.log('\n[1] 默认状态: 3 个 tab 可见且 3 个开关全开');
{
  const s = await getTabStates();
  chk('默认 3 个 view-tab 全部可见 (hidden=false, width>0)',
    s.tabs.length === 3 && s.tabs.every((t) => !t.hidden && t.width > 0),
    JSON.stringify(s.tabs));
  chk('默认 3 个开关全部开启',
    s.toggles.grouped === true && s.toggles.recent === true && s.toggles.current === true,
    JSON.stringify(s.toggles));
  chk('默认激活 grouped',
    s.tabs.find((t) => t.view === 'grouped')?.active === true);
}

// ── 2. 关闭「最近使用」 ──
console.log('\n[2] 关闭「最近使用」并验证 Tab / Shift+Tab 循环');
await openFuncPane();
await p.click('label:has(#optViewRecent)');
await p.waitForTimeout(250);
{
  const s = await getTabStates();
  const recent = s.tabs.find((t) => t.view === 'recent');
  chk('recent 对应的 .view-tab 已隐藏 (hidden=true, offsetWidth=0)',
    recent?.hidden === true && recent?.width === 0, JSON.stringify(recent));
  chk('localStorage[tgs-enabled-views] === \'["grouped","current"]\'',
    s.lsEnabled === '["grouped","current"]', String(s.lsEnabled));
}

await closeSettings();
{
  const seq = [];
  for (let i = 0; i < 4; i++) {
    await p.keyboard.press('Tab');
    await p.waitForTimeout(100);
    seq.push(await p.evaluate(() => document.querySelector('.view-tab.active')?.dataset.view));
  }
  chk('按 Tab 只在 grouped ↔ current 间循环，绝不落到 recent',
    JSON.stringify(seq) === '["current","grouped","current","grouped"]', JSON.stringify(seq));

  const rev = [];
  for (let i = 0; i < 4; i++) {
    await p.keyboard.press('Shift+Tab');
    await p.waitForTimeout(100);
    rev.push(await p.evaluate(() => document.querySelector('.view-tab.active')?.dataset.view));
  }
  chk('按 Shift+Tab 只在 grouped ↔ current 间逆向循环，绝不落到 recent',
    JSON.stringify(rev) === '["current","grouped","current","grouped"]', JSON.stringify(rev));
}

// ── 3. 切到 current 后关闭「当前窗口」：自动回退到 grouped + 滑块对齐 ──
console.log('\n[3] 切到 current 后关闭「当前窗口」');
await p.click('.view-tab[data-view="current"]');
await p.waitForTimeout(180);
{
  const active = await p.evaluate(() => document.querySelector('.view-tab.active')?.dataset.view);
  chk('已切换到 current 视图', active === 'current', String(active));
}
await openFuncPane();
await p.click('label:has(#optViewCurrent)');
await p.waitForTimeout(300);
{
  const s = await getTabStates();
  const grouped = s.tabs.find((t) => t.view === 'grouped');
  const current = s.tabs.find((t) => t.view === 'current');
  chk('current 已隐藏', current?.hidden === true && current?.width === 0, JSON.stringify(current));
  chk('自动回退激活 grouped', grouped?.active === true && s.lsView === 'grouped', JSON.stringify({ grouped, lsView: s.lsView }));
  chk('localStorage[tgs-enabled-views] === \'["grouped"]\'',
    s.lsEnabled === '["grouped"]', String(s.lsEnabled));
  chk(`滑块对齐 grouped (Δleft=${s.sliderDeltaLeft.toFixed(1)}px, Δwidth=${s.sliderDeltaWidth.toFixed(1)}px)`,
    s.sliderDeltaLeft <= 2 && s.sliderDeltaWidth <= 2);
}

// ── 4. 仅剩「分组」时尝试关闭「分组」 ──
console.log('\n[4] 仅剩 grouped 时尝试关闭「分组」');
await p.click('label:has(#optViewGrouped)');
await p.waitForTimeout(250);
{
  const s = await getTabStates();
  const toasts = await p.evaluate(() => [...document.querySelectorAll('.push-msg')].map((e) => e.textContent));
  const grouped = s.tabs.find((t) => t.view === 'grouped');
  chk('开关回弹保持 checked=true', s.toggles.grouped === true, JSON.stringify(s.toggles));
  chk('弹出「至少保留一个视图」toast', toasts.some((t) => t.includes('至少保留一个视图')), JSON.stringify(toasts));
  chk('grouped 依然可见且激活', !grouped?.hidden && grouped?.width > 0 && grouped?.active, JSON.stringify(grouped));
}
await closeSettings();
await p.keyboard.press('Tab');
await p.waitForTimeout(120);
await p.keyboard.press('Shift+Tab');
await p.waitForTimeout(120);
{
  const active = await p.evaluate(() => document.querySelector('.view-tab.active')?.dataset.view);
  chk('仅剩 1 个视图时按 Tab / Shift+Tab 保持 grouped 且无报错',
    active === 'grouped' && pageErrors.length === 0, `active=${active} errs=${pageErrors.length}`);
}

// ── 5. 重新加载弹窗 + 4 套主题下隐藏 tab 保持 display: none ──
console.log('\n[5] 重载弹窗恢复与三套主题显隐检查');
await p.reload();
await p.waitForSelector('.view-tabs .view-tab', { state: 'attached', timeout: 10000 });
await p.waitForTimeout(500);
{
  const s = await getTabStates();
  const g = s.tabs.find((t) => t.view === 'grouped');
  const r = s.tabs.find((t) => t.view === 'recent');
  const c = s.tabs.find((t) => t.view === 'current');
  chk('重载后仅 grouped 可见且激活',
    !g?.hidden && g?.width > 0 && g?.active && r?.hidden && r?.width === 0 && c?.hidden && c?.width === 0,
    JSON.stringify(s.tabs));
  chk('重载后设置开关状态与存储同步',
    s.toggles.grouped === true && s.toggles.recent === false && s.toggles.current === false,
    JSON.stringify(s.toggles));
}
await openFuncPane();
for (const th of ['ink', 'sky', 'linear']) {
  await p.evaluate((theme) => {
    const sel = document.getElementById('optTheme');
    sel.value = theme;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }, th);
  await p.waitForTimeout(200);
  const s = await getTabStates();
  const hiddenOk = ['recent', 'current'].every((v) => {
    const t = s.tabs.find((x) => x.view === v);
    return t?.hidden === true && t?.display === 'none' && t?.width === 0;
  });
  chk(`主题 ${th}: 隐藏 tab 保持 display: none 且宽为 0`, hiddenOk, JSON.stringify(s.tabs));
}

// ── 6. 重新打开「最近使用」与「当前窗口」：规范顺序恢复 + 滑块对齐 ──
console.log('\n[6] 重新打开「最近使用」与「当前窗口」');
// 先开 current 再开 recent，验证仍按规范顺序 ['grouped', 'recent', 'current'] 保存与显示
await p.click('label:has(#optViewCurrent)');
await p.waitForTimeout(150);
await p.click('label:has(#optViewRecent)');
await p.waitForTimeout(250);
{
  const s = await getTabStates();
  chk('全部 3 个 tab 恢复可见且顺序规范',
    s.tabs.map((t) => t.view).join(',') === 'grouped,recent,current'
      && s.tabs.every((t) => !t.hidden && t.width > 0)
      && s.tabs[0].left < s.tabs[1].left && s.tabs[1].left < s.tabs[2].left,
    JSON.stringify(s.tabs));
  chk('localStorage[tgs-enabled-views] 恢复规范顺序 ["grouped","recent","current"]',
    s.lsEnabled === '["grouped","recent","current"]', String(s.lsEnabled));
}
await closeSettings();
await p.click('.view-tab[data-view="recent"]');
await p.waitForTimeout(350);
{
  const s = await getTabStates();
  chk(`切到 recent 后滑块对齐 (Δleft=${s.sliderDeltaLeft.toFixed(1)}px, Δwidth=${s.sliderDeltaWidth.toFixed(1)}px)`,
    s.tabs.find((t) => t.view === 'recent')?.active === true && s.sliderDeltaLeft <= 2 && s.sliderDeltaWidth <= 2);
}

// ── 7. 导出备份 JSON 包含 tgs-enabled-views ──
console.log('\n[7] 导出备份 JSON 包含 tgs-enabled-views');
await openFuncPane();
await p.click('label:has(#optViewRecent)'); // 设为非全量，验证精确备份值
await p.waitForTimeout(200);
await p.evaluate(() => {
  window.__dlText = '';
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) {
      fetch(this.href).then((r) => r.text()).then((t) => { window.__dlText = t; }).catch(() => {});
    }
  };
  document.getElementById('backupExportBtn').click();
});
await p.waitForTimeout(600);
{
  const raw = await p.evaluate(() => window.__dlText);
  const parsed = raw ? JSON.parse(raw) : null;
  const savedPref = parsed?.data?.prefs?.['tgs-enabled-views'];
  chk('导出备份 JSON 中 prefs 包含 tgs-enabled-views 且值准确',
    savedPref === '["grouped","current"]', String(savedPref));
}

chk('全流程无 JS 报错', pageErrors.length === 0, pageErrors.join(' | '));
console.log(`\n  ${pass} passed, ${fail} failed`);
await ctx.close();
process.exit(fail ? 1 : 0);
