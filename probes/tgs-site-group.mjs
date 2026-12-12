// tgs-site-group.mjs — 「按网站自动分组」纯函数单测 + 真实扩展 E2E 探针
// 跑法: node probes/tgs-site-group.mjs
Object.defineProperty(process.versions, 'node', { value: '20.0.0', configurable: true });
const { chromium } = await import('/Users/qianyuchen/.npm/_npx/9833c18b2d85bc59/node_modules/playwright/index.mjs');
const fs = await import('node:fs');
const vm = await import('node:vm');
const http = await import('node:http');

const EXE = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const REPO = '/Users/qianyuchen/tab-group-search';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const chk = (name, ok, extra = '') => {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`);
};

// ── 0. 纯函数单测 (rules-match.js) ───────────────────────────────────────────
console.log('\n[0] 纯函数单测: siteGroupNameOfUrl / siteRootOfUrl / 兼容性');
{
  const src = fs.readFileSync(`${REPO}/rules-match.js`, 'utf8');
  const vmCtx = vm.createContext({ URL, Set, Map, Array, Object, String, RegExp });
  vm.runInContext(src, vmCtx);
  const sharedSuffixes = vm.runInContext('SHARED_RULE_SUFFIXES', vmCtx);
  const { siteGroupNameOfUrl, siteRootOfUrl, wildcardAllowed, siteRootOf } = vmCtx;

  const cases = [
    ['https://mail.google.com/mail/u/0/', 'google', 'google.com'],
    ['https://docs.google.com/document/d/1', 'google', 'google.com'],
    ['https://www.google.com.hk/search?q=1', 'google', 'google.com.hk'],
    ['https://news.bbc.co.uk/world', 'bbc', 'bbc.co.uk'],
    ['https://a.com.cn/x', 'a', 'a.com.cn'],
    ['https://alice.github.io/blog', null, null],
    ['https://demo.vercel.app/', null, null],
    ['https://s3.amazonaws.com/b', null, null],
    ['https://mybucket.s3.amazonaws.com/k', null, null],
    ['http://127.0.0.1:8080/test', null, null],
    ['http://localhost:3000/', null, null],
    ['chrome://extensions/', null, null],
    ['https://www.others.com/a', 'others.com', 'others.com'],
  ];

  for (const [url, expName, expRoot] of cases) {
    const gotName = siteGroupNameOfUrl(url);
    const gotRoot = siteRootOfUrl(url);
    chk(`siteGroupNameOfUrl(${url}) === ${expName}`, gotName === expName, `got=${gotName}`);
    chk(`siteRootOfUrl(${url}) === ${expRoot}`, gotRoot === expRoot, `got=${gotRoot}`);
  }

  chk('SHARED_RULE_SUFFIXES 保持导出且含 ccTLD 与平台域',
    sharedSuffixes instanceof Set && sharedSuffixes.has('co.uk') && sharedSuffixes.has('github.io') && sharedSuffixes.has('s3.amazonaws.com'));
  chk('wildcardAllowed 兼容原有语义',
    wildcardAllowed('google.com') === true && wildcardAllowed('github.io') === false && wildcardAllowed('co.uk') === false);
  chk('siteRootOf 兼容原有语义',
    siteRootOf('a.co.uk') === 'a.co.uk' && siteRootOf('mail.google.com') === 'google.com');

  const { normalizeSplitDomain, inferSplitDomainsFromRules, siteGroupInfoOfUrl } = vmCtx;
  chk('normalizeSplitDomain 归一化有效域并拒绝非法域',
    normalizeSplitDomain('https://Sankuai.com:8443/app/') === 'sankuai.com'
      && normalizeSplitDomain('*.Sankuai.com') === 'sankuai.com'
      && normalizeSplitDomain('awp.sankuai.com') === 'awp.sankuai.com'
      && normalizeSplitDomain('corp.example.co.uk') === 'corp.example.co.uk'
      && normalizeSplitDomain('127.0.0.1') === ''
      && normalizeSplitDomain('[::1]') === ''
      && normalizeSplitDomain('localhost') === ''
      && normalizeSplitDomain('co.uk') === ''
      && normalizeSplitDomain('github.io') === ''
      && normalizeSplitDomain('alice.github.io') === '');

  chk('inferSplitDomainsFromRules: ≥2 组拆子域推断出 sankuai.com',
    JSON.stringify(inferSplitDomainsFromRules({
      codedev: ['dev.sankuai.com'],
      raptor: ['raptor.sankuai.com'],
    })) === JSON.stringify(['sankuai.com']));
  chk('inferSplitDomainsFromRules: 仅 1 组拆子域不推断',
    JSON.stringify(inferSplitDomainsFromRules({ docs: ['docs.google.com'] })) === JSON.stringify([]));
  chk('inferSplitDomainsFromRules: 含 *.sankuai.com 通配不推断',
    JSON.stringify(inferSplitDomainsFromRules({
      all: ['*.sankuai.com'],
      dev: ['dev.sankuai.com'],
      km: ['km.sankuai.com'],
    })) === JSON.stringify([]));

  const info1 = siteGroupInfoOfUrl('https://multica.sankuai.com/board', ['sankuai.com']);
  chk('siteGroupInfoOfUrl(multica.sankuai.com, [sankuai.com])',
    info1?.name === 'multica' && info1?.siteRoot === 'multica.sankuai.com' && info1?.splitBy === 'sankuai.com',
    JSON.stringify(info1));
  const info2 = siteGroupInfoOfUrl('https://x-master.awp.sankuai.com/app', ['sankuai.com']);
  chk('siteGroupInfoOfUrl(x-master.awp.sankuai.com, [sankuai.com])',
    info2?.name === 'awp' && info2?.siteRoot === 'awp.sankuai.com' && info2?.splitBy === 'sankuai.com',
    JSON.stringify(info2));
  const info3 = siteGroupInfoOfUrl('https://x-master.awp.sankuai.com/app', ['sankuai.com', 'awp.sankuai.com']);
  chk('siteGroupInfoOfUrl 最长后缀优先 (x-master.awp.sankuai.com)',
    info3?.name === 'x-master' && info3?.siteRoot === 'x-master.awp.sankuai.com' && info3?.splitBy === 'awp.sankuai.com',
    JSON.stringify(info3));
  const info4 = siteGroupInfoOfUrl('https://www.sankuai.com/', ['sankuai.com']);
  chk('siteGroupInfoOfUrl 裸域 www.sankuai.com 回落 sankuai 且 splitBy=null',
    info4?.name === 'sankuai' && info4?.siteRoot === 'sankuai.com' && info4?.splitBy === null,
    JSON.stringify(info4));
  const info5 = siteGroupInfoOfUrl('https://mail.google.com/', ['sankuai.com']);
  chk('siteGroupInfoOfUrl 不影响非拆分域 mail.google.com',
    info5?.name === 'google' && info5?.siteRoot === 'google.com' && info5?.splitBy === null,
    JSON.stringify(info5));
}

// 本地轻量 HTTP server(供 127.0.0.1 测试页面正常加载)
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><title>Local Test</title><h1>OK</h1>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const localPort = server.address().port;
const LOCAL_URL = `http://127.0.0.1:${localPort}/test`;

// 启动真扩展 Chromium
const UD = `/tmp/tgs-site-group-${Date.now()}`;
const ctx = await chromium.launchPersistentContext(UD, {
  executablePath: EXE,
  viewport: null,
  args: ['--headless=new', `--disable-extensions-except=${REPO}`, `--load-extension=${REPO}`, '--no-first-run'],
});
await ctx.route(/^https:\/\/([^/]+\.)?(sankuai\.com|google\.com|example\.org|example\.com)\//, (route) =>
  route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>Stub</title>' })
);

const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 20000 });
const extId = new URL(sw.url()).host;
const POPUP = `chrome-extension://${extId}/popup.html`;

const pageErrors = [];
const consoleErrors = [];
const swConsoleErrors = [];
sw.on('console', (msg) => {
  if (msg.type() === 'error') swConsoleErrors.push(msg.text());
});

const p = ctx.pages()[0] || await ctx.newPage();
p.on('pageerror', (e) => pageErrors.push(String(e?.message || e)));
p.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});

await p.goto(POPUP);
await p.waitForSelector('#optSiteGroup', { state: 'attached', timeout: 10000 });
await wait(600);

const popupWinId = await p.evaluate(async () => (await chrome.windows.getCurrent()).id);

async function resetTestWindowsAndStorage(storagePatch = {}) {
  await sw.evaluate(async ({ keepWinId, patch }) => {
    const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
    for (const w of wins) {
      if (w.id === keepWinId) continue;
      await chrome.windows.remove(w.id).catch(() => {});
    }
    await chrome.storage.local.remove(['siteGroupEnabled', 'autoSiteGroupNames', 'siteSplitDomains']);
    await chrome.storage.local.set({
      archivedGroups: [],
      manualTabIds: [],
      groupRules: {},
      autoGroupEnabled: true,
      othersGroupEnabled: true,
      ...patch,
    });
  }, { keepWinId: popupWinId, patch: storagePatch });
  await wait(450);
}

async function getState(winId) {
  return sw.evaluate(async (targetWinId) => {
    const [tabs, groups, store] = await Promise.all([
      chrome.tabs.query(targetWinId ? { windowId: targetWinId } : {}),
      chrome.tabGroups.query(targetWinId ? { windowId: targetWinId } : {}),
      chrome.storage.local.get(['siteGroupEnabled', 'autoSiteGroupNames', 'siteSplitDomains', 'manualTabIds', 'groupRules', 'othersGroupEnabled']),
    ]);
    return {
      tabs: tabs.map(t => ({ id: t.id, url: t.url || t.pendingUrl || '', groupId: t.groupId, windowId: t.windowId })),
      groups: groups.map(g => ({ id: g.id, title: g.title || '', color: g.color, windowId: g.windowId })),
      store,
    };
  }, winId);
}

async function waitUntil(fn, timeout = 9000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const val = await fn();
    if (val) return val;
    await wait(200);
  }
  return await fn();
}

function groupTitleOfTab(st, tabId) {
  const t = st.tabs.find(x => x.id === tabId);
  if (!t || t.groupId === -1) return null;
  const g = st.groups.find(x => x.id === t.groupId);
  return g ? g.title : null;
}

// ── 1. 默认关闭检查 ───────────────────────────────────────────────────────────
console.log('\n[1] 默认关闭状态 & UI 开关存在性');
await resetTestWindowsAndStorage();
await p.reload();
await p.waitForSelector('#optSiteGroup', { state: 'attached', timeout: 10000 });
await p.click('#settingsBtn');
await wait(400);

{
  const ui = await p.evaluate(() => {
    const el = document.getElementById('optSiteGroup');
    const othersLabel = document.getElementById('optOthersGroup')?.closest('label');
    return {
      exists: !!el,
      checked: el?.checked,
      labelText: el?.closest('label')?.querySelector('.slabel')?.textContent?.trim() || '',
      othersTitle: othersLabel?.title || '',
    };
  });
  chk('设置面板存在 #optSiteGroup（「按网站自动分组」）', ui.exists && ui.labelText === '按网站自动分组', ui.labelText);
  chk('#optSiteGroup 默认未勾选 (false)', ui.checked === false, String(ui.checked));
  chk('optOthersGroup title 已同步微调', ui.othersTitle.includes('未成组的散标签'));

  // 在新窗口打开 2 个 *.google.com 标签，默认关闭时应进入 Others
  const wInfo = await sw.evaluate(async () => {
    const win = await chrome.windows.create({ url: 'https://mail.google.com/mail/u/0/', type: 'normal', width: 800, height: 600, focused: false });
    const t1 = (await chrome.tabs.query({ windowId: win.id }))[0];
    const t2 = await chrome.tabs.create({ url: 'https://docs.google.com/document/d/1', windowId: win.id, active: true });
    return { winId: win.id, t1Id: t1.id, t2Id: t2.id };
  });

  const st = await waitUntil(async () => {
    const s = await getState(wInfo.winId);
    const g1 = groupTitleOfTab(s, wInfo.t1Id);
    const g2 = groupTitleOfTab(s, wInfo.t2Id);
    return (g1 === 'Others' && g2 === 'Others') ? s : null;
  });
  chk('默认关闭时同站 2 个标签落入 Others 且未建 google 组',
    !!st && groupTitleOfTab(st, wInfo.t1Id) === 'Others' && groupTitleOfTab(st, wInfo.t2Id) === 'Others'
      && !st.groups.some(g => g.title === 'google'),
    JSON.stringify(st?.groups));
  chk('默认关闭时 autoSiteGroupNames 为空', !(st?.store?.autoSiteGroupNames?.length));
}

// ── 2. 开启开关 & ≥2 成组 (方案 1A) + 优先级 + 手动组保护 ───────────────────
console.log('\n[2] 开启 #optSiteGroup & 分层共存 + ≥2 成组 + 手动组保护');
await resetTestWindowsAndStorage({ autoGroupEnabled: false, othersGroupEnabled: true });

const setup = await sw.evaluate(async (localUrl) => {
  // 先在 autoGroupEnabled=false 下精准搭建测试现场
  const win = await chrome.windows.create({ url: 'https://mail.google.com/mail/u/0/', type: 'normal', width: 900, height: 650, focused: false });
  const tMail = (await chrome.tabs.query({ windowId: win.id }))[0];
  const tDocs = await chrome.tabs.create({ url: 'https://docs.google.com/document/d/1', windowId: win.id, active: false });
  const tEx1 = await chrome.tabs.create({ url: 'https://example.org/one', windowId: win.id, active: false });
  const tLocal = await chrome.tabs.create({ url: localUrl, windowId: win.id, active: true });
  const tDev = await chrome.tabs.create({ url: 'https://dev.example.com/app', windowId: win.id, active: false });
  const tDrive = await chrome.tabs.create({ url: 'https://drive.google.com/drive', windowId: win.id, active: false });

  // 手动建一个自定义组「手工项目」包含 drive.google.com
  const manualGid = await chrome.tabs.group({ tabIds: [tDrive.id], createProperties: { windowId: win.id } });
  await chrome.tabGroups.update(manualGid, { title: '手工项目', color: 'purple' });

  // 设规则 MyDev + 打开总开关(siteGroupEnabled 仍为 false)
  await chrome.storage.local.set({
    groupRules: { MyDev: ['dev.example.com'] },
    autoGroupEnabled: true,
    othersGroupEnabled: true,
    siteGroupEnabled: false,
  });
  return {
    winId: win.id,
    tMail: tMail.id,
    tDocs: tDocs.id,
    tEx1: tEx1.id,
    tLocal: tLocal.id,
    tDev: tDev.id,
    tDrive: tDrive.id,
    manualGid,
  };
}, LOCAL_URL);

// 等一下让 groupRules.onChanged 完成(此时 tDev 进 MyDev, 其余散标签进 Others, tDrive 留在手工项目)
await waitUntil(async () => {
  const s = await getState(setup.winId);
  return groupTitleOfTab(s, setup.tDev) === 'MyDev' && groupTitleOfTab(s, setup.tMail) === 'Others' ? s : null;
});

// 通过 popup UI 点击开启 #optSiteGroup
await p.reload();
await p.waitForSelector('#optSiteGroup', { state: 'attached', timeout: 10000 });
await p.click('#settingsBtn');
await wait(400);
await p.click('label:has(#optSiteGroup)');

const st2 = await waitUntil(async () => {
  const s = await getState(setup.winId);
  return (
    groupTitleOfTab(s, setup.tMail) === 'google'
    && groupTitleOfTab(s, setup.tDocs) === 'google'
    && (s.store.autoSiteGroupNames || []).includes('google')
  ) ? s : null;
});

chk('开启后 2 个未命中规则的 *.google.com 聚合成「google」组',
  !!st2 && groupTitleOfTab(st2, setup.tMail) === 'google' && groupTitleOfTab(st2, setup.tDocs) === 'google',
  JSON.stringify(st2?.groups));
chk('autoSiteGroupNames 记录了 google',
  Array.isArray(st2?.store?.autoSiteGroupNames) && st2.store.autoSiteGroupNames.includes('google'),
  JSON.stringify(st2?.store?.autoSiteGroupNames));
chk('Layer 1 优先: 自定义规则组 MyDev 保持原样',
  groupTitleOfTab(st2, setup.tDev) === 'MyDev');
chk('保护 2 生效: 手动自定义组「手工项目」里的 drive.google.com 未被拆散',
  groupTitleOfTab(st2, setup.tDrive) === '手工项目');
chk('孤立单站 example.org 与 127.0.0.1 留在 Others(未炸单标签组)',
  groupTitleOfTab(st2, setup.tEx1) === 'Others' && groupTitleOfTab(st2, setup.tLocal) === 'Others'
    && !st2.groups.some(g => g.title === 'example'));

// ── 3. 动态新增标签: 同站凑够 2 个自动成组 / 第 3 个并入已有组 / 剩 1 个不拆 ──
console.log('\n[3] 动态增删标签: 第 2 个触发建组 / 第 3 个并入 / 剩 1 个不拆');
const tEx2Id = await sw.evaluate(async (winId) => {
  const t = await chrome.tabs.create({ url: 'https://sub.example.org/two', windowId: winId, active: false });
  return t.id;
}, setup.winId);

const st3a = await waitUntil(async () => {
  const s = await getState(setup.winId);
  return (groupTitleOfTab(s, setup.tEx1) === 'example' && groupTitleOfTab(s, tEx2Id) === 'example') ? s : null;
});
chk('新开第 2 个 example.org 标签后, 两个 example.org 自动拉出新建「example」组',
  !!st3a && groupTitleOfTab(st3a, setup.tEx1) === 'example' && groupTitleOfTab(st3a, tEx2Id) === 'example',
  JSON.stringify(st3a?.groups));

const tCalId = await sw.evaluate(async (winId) => {
  const t = await chrome.tabs.create({ url: 'https://calendar.google.com/calendar/r', windowId: winId, active: false });
  return t.id;
}, setup.winId);

const st3b = await waitUntil(async () => {
  const s = await getState(setup.winId);
  return groupTitleOfTab(s, tCalId) === 'google' ? s : null;
});
chk('新开第 3 个 calendar.google.com 直接并入已有「google」组(无重复组)',
  !!st3b && groupTitleOfTab(st3b, tCalId) === 'google'
    && st3b.groups.filter(g => g.title === 'google').length === 1);

// 关掉 tMail 和 tCal，只剩 tDocs 1 个标签在 google 组中
await sw.evaluate(async (ids) => {
  await chrome.tabs.remove(ids);
}, [setup.tMail, tCalId]);
await wait(900);
const st3c = await getState(setup.winId);
chk('google 组关闭至只剩 1 个标签时仍留在 google 组中不抖动拆组',
  groupTitleOfTab(st3c, setup.tDocs) === 'google',
  groupTitleOfTab(st3c, setup.tDocs));

// ── 4. 新增自定义规则覆盖: 把 docs.google.com 划入「文档」组 ─────────────────
console.log('\n[4] 新增自定义规则覆盖自动网站组');
await sw.evaluate(async () => {
  await chrome.storage.local.set({
    groupRules: { MyDev: ['dev.example.com'], '文档': ['docs.google.com'] },
  });
});
const st4 = await waitUntil(async () => {
  const s = await getState(setup.winId);
  return groupTitleOfTab(s, setup.tDocs) === '文档' ? s : null;
});
chk('新增规则后 docs.google.com 从自动 google 组迁入「文档」规则组',
  !!st4 && groupTitleOfTab(st4, setup.tDocs) === '文档',
  JSON.stringify(st4?.groups));

// 重建 2 个未命中规则的 google 标签，以便测试关闭开关解散
const [tMail2Id, tCal2Id] = await sw.evaluate(async (winId) => {
  const a = await chrome.tabs.create({ url: 'https://mail.google.com/mail/u/0/', windowId: winId, active: false });
  const b = await chrome.tabs.create({ url: 'https://calendar.google.com/', windowId: winId, active: false });
  return [a.id, b.id];
}, setup.winId);
await waitUntil(async () => {
  const s = await getState(setup.winId);
  return (groupTitleOfTab(s, tMail2Id) === 'google' && groupTitleOfTab(s, tCal2Id) === 'google') ? s : null;
});

// ── 5. 关闭开关解散自动网站组 (Others 开 & Others 关两种模式) ─────────────────
console.log('\n[5] 关闭 #optSiteGroup 解散自动网站组(不误伤规则组/手动组, 不误标 manualTabIds)');
await p.click('label:has(#optSiteGroup)');
const st5a = await waitUntil(async () => {
  const s = await getState(setup.winId);
  const noAuto = !s.groups.some(g => g.title === 'google' || g.title === 'example');
  const inOthers = groupTitleOfTab(s, tMail2Id) === 'Others' && groupTitleOfTab(s, setup.tEx1) === 'Others';
  return (noAuto && inOthers) ? s : null;
});
chk('关闭开关(others=true): google/example 全部迁回 Others',
  !!st5a && groupTitleOfTab(st5a, tMail2Id) === 'Others' && groupTitleOfTab(st5a, tCal2Id) === 'Others'
    && groupTitleOfTab(st5a, setup.tEx1) === 'Others' && groupTitleOfTab(st5a, tEx2Id) === 'Others');
chk('关闭开关后规则组(MyDev/文档)与手动组(手工项目)丝毫不受影响',
  !!st5a && groupTitleOfTab(st5a, setup.tDev) === 'MyDev'
    && groupTitleOfTab(st5a, setup.tDocs) === '文档'
    && groupTitleOfTab(st5a, setup.tDrive) === '手工项目');
chk('关闭开关后 autoSiteGroupNames 已清空',
  Array.isArray(st5a?.store?.autoSiteGroupNames) && st5a.store.autoSiteGroupNames.length === 0,
  JSON.stringify(st5a?.store?.autoSiteGroupNames));

// 再测 othersGroupEnabled=false 时关闭 siteGroupEnabled → 退回散标签且不写进 manualTabIds
await sw.evaluate(async () => {
  await chrome.storage.local.set({ manualTabIds: [], othersGroupEnabled: false });
});
await wait(500);
await p.click('label:has(#optSiteGroup)'); // 重新开启 → google/example 再次成组
await waitUntil(async () => {
  const s = await getState(setup.winId);
  return (groupTitleOfTab(s, tMail2Id) === 'google' && groupTitleOfTab(s, setup.tEx1) === 'example') ? s : null;
});
await p.click('label:has(#optSiteGroup)'); // 再次关闭(others=false)
const st5b = await waitUntil(async () => {
  const s = await getState(setup.winId);
  const ungrouped = groupTitleOfTab(s, tMail2Id) === null && groupTitleOfTab(s, tCal2Id) === null
    && groupTitleOfTab(s, setup.tEx1) === null && groupTitleOfTab(s, tEx2Id) === null;
  return ungrouped ? s : null;
});
chk('关闭开关(others=false): google/example 退回散标签',
  !!st5b && groupTitleOfTab(st5b, tMail2Id) === null && groupTitleOfTab(st5b, setup.tEx1) === null);
chk('关闭开关解散成散标签后未误标进 manualTabIds',
  !!st5b && ![tMail2Id, tCal2Id, setup.tEx1, tEx2Id].some(id => (st5b.store.manualTabIds || []).includes(id)),
  JSON.stringify(st5b?.store?.manualTabIds));

// ── 6. 冲突回退(短名与自定义规则重名) & 手动改名晋升自定义组 ───────────────────
console.log('\n[6] 短名冲突回退 siteRoot + 改名晋升保护');
await sw.evaluate(async () => {
  await chrome.storage.local.set({
    othersGroupEnabled: true,
    groupRules: { MyDev: ['dev.example.com'], '文档': ['docs.google.com'], google: ['custom-only.invalid'] },
  });
});
await wait(400);
await p.click('label:has(#optSiteGroup)'); // 重新开启 siteGroupEnabled=true
const st6a = await waitUntil(async () => {
  const s = await getState(setup.winId);
  return (groupTitleOfTab(s, tMail2Id) === 'google.com' && groupTitleOfTab(s, tCal2Id) === 'google.com') ? s : null;
});
chk('自定义规则占用短名 google 时, 站点组回退为 google.com',
  !!st6a && groupTitleOfTab(st6a, tMail2Id) === 'google.com' && groupTitleOfTab(st6a, tCal2Id) === 'google.com');

// 把自动建出的 example 组改名为「研究资料」, 应从 autoSiteGroupNames 移除且关开关不拆
const exGroupId = st6a?.groups?.find(g => g.title === 'example')?.id;
if (exGroupId) {
  await p.evaluate(async (gid) => {
    await chrome.runtime.sendMessage({ type: 'edit-group', groupId: gid, title: '研究资料', color: 'cyan', renameRule: false });
  }, exGroupId);
  await wait(400);
  await p.click('label:has(#optSiteGroup)'); // 关闭 siteGroupEnabled
  const st6b = await waitUntil(async () => {
    const s = await getState(setup.winId);
    return !s.groups.some(g => g.title === 'google.com') ? s : null;
  });
  chk('改名后的「研究资料」晋升为受保护自定义组, 关闭开关不被解散',
    !!st6b && groupTitleOfTab(st6b, setup.tEx1) === '研究资料' && groupTitleOfTab(st6b, tEx2Id) === '研究资料');
} else {
  chk('改名测试前置: 找到 example 组', false);
}

// ── 7. 备份包含校验 ───────────────────────────────────────────────────────────
console.log('\n[7] 备份包含 siteGroupEnabled 且不含 autoSiteGroupNames');
await p.click('label:has(#optSiteGroup)'); // 开回 true
await wait(300);
await p.evaluate(() => {
  document.querySelector('.settings-tab[data-pane="func"]')?.click();
  window.__bkText = '';
  const orig = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) {
      fetch(this.href).then(r => r.text()).then(t => { window.__bkText = t; }).catch(() => {});
      return;
    }
    return orig.call(this);
  };
  document.getElementById('backupExportBtn').click();
});
await wait(600);
{
  const bkText = await p.evaluate(() => window.__bkText);
  const parsed = bkText ? JSON.parse(bkText) : null;
  chk('导出备份 JSON 包含 data.local.siteGroupEnabled === true',
    parsed?.data?.local?.siteGroupEnabled === true,
    JSON.stringify(parsed?.data?.local?.siteGroupEnabled));
  chk('导出备份 JSON 包含 data.local.siteSplitDomains',
    Array.isArray(parsed?.data?.local?.siteSplitDomains),
    JSON.stringify(parsed?.data?.local?.siteSplitDomains));
  chk('导出备份 JSON 不包含 autoSiteGroupNames',
    !('autoSiteGroupNames' in (parsed?.data?.local || {})));
}

// ── 8. 按子域拆分根域: 首次推断预填 + 分层归组 ────────────────────────────────
console.log('\n[8] 按子域拆分根域: 首次开启自动推断预填 + 分层归组');
await resetTestWindowsAndStorage({ autoGroupEnabled: false, othersGroupEnabled: true });

const splitSetup = await sw.evaluate(async () => {
  const win = await chrome.windows.create({ url: 'https://multica.sankuai.com/1', type: 'normal', width: 920, height: 650, focused: false });
  const tM1 = (await chrome.tabs.query({ windowId: win.id }))[0];
  const tM2 = await chrome.tabs.create({ url: 'https://multica.sankuai.com/2', windowId: win.id, active: false });
  const tM3 = await chrome.tabs.create({ url: 'https://multica.sankuai.com/3', windowId: win.id, active: false });
  const tDev = await chrome.tabs.create({ url: 'https://codedev-mock.sankuai.com/repo', windowId: win.id, active: false });
  const tG1 = await chrome.tabs.create({ url: 'https://mail.google.com/mail/u/0/', windowId: win.id, active: false });
  const tG2 = await chrome.tabs.create({ url: 'https://docs.google.com/document/d/1', windowId: win.id, active: false });

  await chrome.storage.local.set({
    groupRules: {
      codedev: ['codedev-mock.sankuai.com'],
      raptor: ['raptor-mock.sankuai.com'],
    },
    autoGroupEnabled: true,
    othersGroupEnabled: true,
    siteGroupEnabled: false,
  });
  return {
    winId: win.id,
    tM1: tM1.id, tM2: tM2.id, tM3: tM3.id,
    tDev: tDev.id, tG1: tG1.id, tG2: tG2.id,
  };
});

await waitUntil(async () => {
  const s = await getState(splitSetup.winId);
  return groupTitleOfTab(s, splitSetup.tDev) === 'codedev' && groupTitleOfTab(s, splitSetup.tM1) === 'Others' ? s : null;
});

await p.reload();
await p.waitForSelector('#optSiteGroup', { state: 'attached', timeout: 10000 });
await p.click('#settingsBtn');
await wait(400);
chk('开关关闭时 #siteSplitRow 处于隐藏态',
  await p.evaluate(() => document.getElementById('siteSplitRow')?.hidden === true));

await p.click('label:has(#optSiteGroup)');

const st8 = await waitUntil(async () => {
  const s = await getState(splitSetup.winId);
  return (
    groupTitleOfTab(s, splitSetup.tM1) === 'multica'
    && groupTitleOfTab(s, splitSetup.tM2) === 'multica'
    && groupTitleOfTab(s, splitSetup.tM3) === 'multica'
    && groupTitleOfTab(s, splitSetup.tG1) === 'google'
    && groupTitleOfTab(s, splitSetup.tG2) === 'google'
  ) ? s : null;
});

chk('首次开启按网站自动分组后自动推断并预填 siteSplitDomains = [sankuai.com]',
  JSON.stringify(st8?.store?.siteSplitDomains) === JSON.stringify(['sankuai.com']),
  JSON.stringify(st8?.store?.siteSplitDomains));
chk('3 个 multica.sankuai.com 自动归入 multica（不归入 sankuai）',
  !!st8 && groupTitleOfTab(st8, splitSetup.tM1) === 'multica'
    && groupTitleOfTab(st8, splitSetup.tM2) === 'multica'
    && groupTitleOfTab(st8, splitSetup.tM3) === 'multica'
    && !st8.groups.some(g => g.title === 'sankuai'));
chk('Layer 1 优先: codedev-mock.sankuai.com 留在 codedev',
  !!st8 && groupTitleOfTab(st8, splitSetup.tDev) === 'codedev',
  `got=${groupTitleOfTab(st8, splitSetup.tDev)} tab=${JSON.stringify(st8?.tabs?.find(t => t.id === splitSetup.tDev))} groups=${JSON.stringify(st8?.groups)}`);
chk('非拆分域 *.google.com 仍归入 google',
  !!st8 && groupTitleOfTab(st8, splitSetup.tG1) === 'google' && groupTitleOfTab(st8, splitSetup.tG2) === 'google');

const splitUi8 = await p.evaluate(() => {
  const row = document.getElementById('siteSplitRow');
  const chips = [...document.querySelectorAll('#siteSplitList .host-chip span')].map(el => el.textContent.trim());
  return { hidden: row?.hidden, chips };
});
chk('设置页 #siteSplitRow 显示且渲染出 sankuai.com 芯片',
  splitUi8.hidden === false && JSON.stringify(splitUi8.chips) === JSON.stringify(['sankuai.com']),
  JSON.stringify(splitUi8));

// ── 9. 组头右键一键「合并回主域」&「按子域拆分」& 边界保护 ──────────────────
console.log('\n[9] 组头右键一键合并/拆分 & 非自动网站组不显示');
await p.click('#settingsCloseBtn');
await wait(700); // 越过 scheduleGroupRefresh 400ms 防抖窗口

async function openMenuOnGroup(title) {
  await p.evaluate((t) => {
    const hdr = [...document.querySelectorAll('.group-header')].find(
      h => h.querySelector('.group-title')?.textContent?.trim() === t
    );
    if (!hdr) throw new Error('missing header: ' + t);
    hdr.scrollIntoView({ block: 'center' });
  }, title);
  await wait(150);
  await p.evaluate((t) => {
    const hdr = [...document.querySelectorAll('.group-header')].find(
      h => h.querySelector('.group-title')?.textContent?.trim() === t
    );
    const r = hdr.getBoundingClientRect();
    hdr.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 10,
    }));
  }, title);
  await p.waitForSelector('.ctx-menu', { state: 'visible', timeout: 5000 });
}

await openMenuOnGroup('multica');
const menuLabels1 = await p.evaluate(() => [...document.querySelectorAll('.ctx-menu .ctx-item')].map(el => el.textContent.trim()));
chk('右键 multica 组头菜单出现「合并回主域 (sankuai.com)」',
  menuLabels1.includes('合并回主域 (sankuai.com)'),
  JSON.stringify(menuLabels1));
await p.click('.ctx-menu .ctx-item:has-text("合并回主域 (sankuai.com)")');

const st9a = await waitUntil(async () => {
  const s = await getState(splitSetup.winId);
  return (
    Array.isArray(s.store.siteSplitDomains) && s.store.siteSplitDomains.length === 0
    && groupTitleOfTab(s, splitSetup.tM1) === 'sankuai'
    && groupTitleOfTab(s, splitSetup.tM2) === 'sankuai'
    && groupTitleOfTab(s, splitSetup.tM3) === 'sankuai'
  ) ? s : null;
});
chk('点击「合并回主域 (sankuai.com)」后 siteSplitDomains 清空且 3 个标签并入 sankuai',
  !!st9a && st9a.store.siteSplitDomains.length === 0
    && groupTitleOfTab(st9a, splitSetup.tM1) === 'sankuai'
    && !st9a.groups.some(g => g.title === 'multica'));

await waitUntil(async () => p.evaluate(() => [...document.querySelectorAll('.group-header .group-title')].some(el => el.textContent.trim() === 'sankuai')));
await wait(600);
await openMenuOnGroup('sankuai');
const menuLabels2 = await p.evaluate(() => [...document.querySelectorAll('.ctx-menu .ctx-item')].map(el => el.textContent.trim()));
chk('右键 sankuai 组头菜单出现「按子域拆分 (sankuai.com)」',
  menuLabels2.includes('按子域拆分 (sankuai.com)'),
  JSON.stringify(menuLabels2));
await p.click('.ctx-menu .ctx-item:has-text("按子域拆分 (sankuai.com)")');

const st9b = await waitUntil(async () => {
  const s = await getState(splitSetup.winId);
  return (
    JSON.stringify(s.store.siteSplitDomains) === JSON.stringify(['sankuai.com'])
    && groupTitleOfTab(s, splitSetup.tM1) === 'multica'
    && groupTitleOfTab(s, splitSetup.tM2) === 'multica'
    && groupTitleOfTab(s, splitSetup.tM3) === 'multica'
  ) ? s : null;
});
chk('点击「按子域拆分 (sankuai.com)」后恢复 sankuai.com 且 3 个标签回到 multica',
  !!st9b && JSON.stringify(st9b.store.siteSplitDomains) === JSON.stringify(['sankuai.com'])
    && groupTitleOfTab(st9b, splitSetup.tM1) === 'multica');

await waitUntil(async () => p.evaluate(() => [...document.querySelectorAll('.group-header .group-title')].some(el => el.textContent.trim() === 'codedev')));
await wait(600);
await openMenuOnGroup('codedev');
const menuLabelsRule = await p.evaluate(() => [...document.querySelectorAll('.ctx-menu .ctx-item')].map(el => el.textContent.trim()));
chk('右键自定义规则组 codedev 不出现拆/合菜单项',
  !menuLabelsRule.some(x => x.includes('按子域拆分') || x.includes('合并回主域')),
  JSON.stringify(menuLabelsRule));
await p.keyboard.press('Escape');
await wait(150);

// 创建 Others 组测试(放一个孤立标签)
const tOtherId = await sw.evaluate(async (winId) => {
  const t = await chrome.tabs.create({ url: 'https://single.example.org/only', windowId: winId, active: false });
  return t.id;
}, splitSetup.winId);
await waitUntil(async () => {
  const s = await getState(splitSetup.winId);
  return groupTitleOfTab(s, tOtherId) === 'Others' ? s : null;
});
await p.evaluate(() => document.querySelector('.settings-close-btn')?.click()); // ensure closed
await waitUntil(async () => p.evaluate(() => [...document.querySelectorAll('.group-header .group-title')].some(el => el.textContent.trim() === 'Others')));
await wait(600);
await openMenuOnGroup('Others');
const menuLabelsOthers = await p.evaluate(() => [...document.querySelectorAll('.ctx-menu .ctx-item')].map(el => el.textContent.trim()));
chk('右键 Others 组头不出现拆/合菜单项',
  !menuLabelsOthers.some(x => x.includes('按子域拆分') || x.includes('合并回主域')),
  JSON.stringify(menuLabelsOthers));
await p.keyboard.press('Escape');

// ── 10. 设置页芯片增删 & 4 段域名二级拆分 & 删空不复活 ────────────────────────
console.log('\n[10] 设置页芯片增删 + 4段二级拆分 + 删空不复活 + 备份验证');
const [tA1Id, tA2Id] = await sw.evaluate(async (winId) => {
  const a = await chrome.tabs.create({ url: 'https://a.awp-mock.sankuai.com/1', windowId: winId, active: false });
  const b = await chrome.tabs.create({ url: 'https://a.awp-mock.sankuai.com/2', windowId: winId, active: false });
  return [a.id, b.id];
}, splitSetup.winId);
await waitUntil(async () => {
  const s = await getState(splitSetup.winId);
  return (groupTitleOfTab(s, tA1Id) === 'awp-mock' && groupTitleOfTab(s, tA2Id) === 'awp-mock') ? s : null;
});

await p.click('#settingsBtn');
await wait(400);
await p.fill('#siteSplitInput', 'awp-mock.sankuai.com');
await p.press('#siteSplitInput', 'Enter');

const st10a = await waitUntil(async () => {
  const s = await getState(splitSetup.winId);
  return (groupTitleOfTab(s, tA1Id) === 'a' && groupTitleOfTab(s, tA2Id) === 'a') ? s : null;
});
chk('添加 awp-mock.sankuai.com 后 2 个 a.awp-mock.sankuai.com 最长后缀优先归入 a 组',
  !!st10a && groupTitleOfTab(st10a, tA1Id) === 'a' && groupTitleOfTab(st10a, tA2Id) === 'a');

// 删除所有芯片变成 []
while (await p.locator('#siteSplitList .host-chip button').count() > 0) {
  await p.locator('#siteSplitList .host-chip button').first().click({ force: true });
  await wait(350);
}
const st10b = await waitUntil(async () => {
  const s = await getState(splitSetup.winId);
  return Array.isArray(s.store.siteSplitDomains) && s.store.siteSplitDomains.length === 0 ? s : null;
});
chk('删除全部芯片后 siteSplitDomains 为空数组 []',
  !!st10b && st10b.store.siteSplitDomains.length === 0);

// 导出备份 JSON 应含 data.local.siteSplitDomains (即使为 [])
await p.evaluate(() => {
  document.querySelector('.settings-tab[data-pane="func"]')?.click();
  window.__bkText2 = '';
  document.getElementById('backupExportBtn').click();
});
await wait(500);
// 用拦截的 click hook 或再设一次:
await p.evaluate(() => {
  window.__bkText2 = '';
  const orig = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) {
      fetch(this.href).then(r => r.text()).then(t => { window.__bkText2 = t; }).catch(() => {});
      return;
    }
    return orig.call(this);
  };
  document.getElementById('backupExportBtn').click();
});
await wait(600);
{
  const bk2 = await p.evaluate(() => window.__bkText2);
  const parsed2 = bk2 ? JSON.parse(bk2) : null;
  chk('导出备份 JSON 包含 data.local.siteSplitDomains === []',
    Array.isArray(parsed2?.data?.local?.siteSplitDomains) && parsed2.data.local.siteSplitDomains.length === 0,
    JSON.stringify(parsed2?.data?.local?.siteSplitDomains));
}

// 切回分组 tab，关闭再重开 #optSiteGroup，验证删空不复活
await p.click('.settings-tab[data-pane="group"]');
await wait(200);
await p.click('label:has(#optSiteGroup)');
await waitUntil(async () => {
  const s = await getState(splitSetup.winId);
  return s.store.siteGroupEnabled === false ? s : null;
});
await p.click('label:has(#optSiteGroup)');
const st10c = await waitUntil(async () => {
  const s = await getState(splitSetup.winId);
  return s.store.siteGroupEnabled === true && groupTitleOfTab(s, splitSetup.tM1) === 'sankuai' ? s : null;
});
chk('用户删空 siteSplitDomains 后关闭再重开开关，[] 保持不复活且 multica 归入 sankuai',
  !!st10c && Array.isArray(st10c.store.siteSplitDomains) && st10c.store.siteSplitDomains.length === 0
    && groupTitleOfTab(st10c, splitSetup.tM1) === 'sankuai',
  JSON.stringify(st10c?.store));

chk('全流程零 pageerror / console.error',
  pageErrors.length === 0 && consoleErrors.length === 0 && swConsoleErrors.length === 0,
  `pageErrors=${JSON.stringify(pageErrors)} consoleErrors=${JSON.stringify(consoleErrors)} swErrors=${JSON.stringify(swConsoleErrors)}`);

console.log(`\n  ${pass} passed, ${fail} failed`);
await ctx.close();
server.close();
process.exit(fail ? 1 : 0);
