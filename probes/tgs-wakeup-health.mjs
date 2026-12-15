// tgs-wakeup-health.mjs — MV3 Service Worker 冷启性能、保活与弹窗抗阻塞回归探针
// 覆盖：
//   1. manifest 含 alarms 权限且不含 downloads；SW 已注册 0.5min 保活闹钟
//   2. applyActionMode 幂等：当前 popup 已一致时 0 次 setPopup；切换独立窗口开关时精确更新
//   3. groupExistingTabs 在 150 个已归组标签下 0 次无谓 tabs.get IPC
//   4. 弹窗首帧抗 SW 悬挂：get-snapshot 永不返回时 120ms 超时直查渲染，且首帧 0 次 sendNativeMessage / check-update
//   5. 打开设置面板时仍正常触发 probeBridge (sendNativeMessage)
//   6. openAsWindowEnabled=true 且 open-standalone 失败时，不盲目 window.close()，降级就地渲染
//   7. content.js 重复注入幂等 + 切回可见时立即发 keepalive + 过期鼠标坐标(>30s)返回 stale
import fs from 'node:fs';
import { REPO, launchExtension } from './_lib/harness.mjs';

let pass = 0, fail = 0;
const chk = (name, ok, extra = '') => {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`);
};

const manifest = JSON.parse(fs.readFileSync(`${REPO}/manifest.json`, 'utf8'));
console.log('\n[1] Manifest 与保活闹钟');
chk('manifest.permissions 包含 alarms', Array.isArray(manifest.permissions) && manifest.permissions.includes('alarms'));
chk('manifest.permissions 不含 downloads', !(manifest.permissions || []).includes('downloads'));

const { ctx, sw, id, cleanup } = await launchExtension({
  prefix: 'tgs-wakeup',
  headless: true,
  viewport: { width: 480, height: 520 },
});

try {

await new Promise((r) => setTimeout(r, 300));
{
  const alarm = await sw.evaluate(() => new Promise((res) => chrome.alarms.get('tgs-sw-keepalive', res)));
  chk('SW 已注册 tgs-sw-keepalive 闹钟 (periodInMinutes=0.5)',
    alarm && alarm.name === 'tgs-sw-keepalive' && alarm.periodInMinutes === 0.5,
    JSON.stringify(alarm));
}

// ── 2. applyActionMode 幂等性 ──
console.log('\n[2] applyActionMode 避免冷启动冗余 setPopup');
{
  const res = await sw.evaluate(async () => {
    const calls = [];
    const origSet = chrome.action.setPopup.bind(chrome.action);
    chrome.action.setPopup = async (details) => {
      calls.push(details);
      return origSet(details);
    };
    try {
      await chrome.storage.local.set({ openAsWindowEnabled: false });
      await new Promise((r) => setTimeout(r, 80));
      calls.length = 0;
      await applyActionMode();
      const sameModeCalls = calls.length;

      await chrome.storage.local.set({ openAsWindowEnabled: true });
      await new Promise((r) => setTimeout(r, 120));
      const curWhenStandalone = await chrome.action.getPopup({});
      const callsAfterEnable = calls.length;

      await applyActionMode();
      const callsAfterRepeatEnable = calls.length;

      await chrome.storage.local.set({ openAsWindowEnabled: false });
      await new Promise((r) => setTimeout(r, 120));
      const curWhenRestored = await chrome.action.getPopup({});

      return { sameModeCalls, curWhenStandalone, callsAfterEnable, callsAfterRepeatEnable, curWhenRestored };
    } finally {
      chrome.action.setPopup = origSet;
    }
  });
  chk('默认弹窗态重复调 applyActionMode 触发 0 次 setPopup', res.sameModeCalls === 0, JSON.stringify(res));
  chk('开启独立窗口后 popup 置空，重复调 applyActionMode 不再重复 setPopup',
    res.curWhenStandalone === '' && res.callsAfterEnable === 1 && res.callsAfterRepeatEnable === 1,
    JSON.stringify(res));
  chk('关闭独立窗口后恢复 popup.html', res.curWhenRestored.endsWith('/popup.html'), res.curWhenRestored);
}

// ── 3. groupExistingTabs 在 150 个已归组标签下 0 次 tabs.get ──
console.log('\n[3] groupExistingTabs 跳过已在目标组的标签');
{
  const bench = await sw.evaluate(async () => {
    const rules = {};
    for (let i = 0; i < 25; i++) rules[`group-${i}`] = [`g${i}.example.com`];
    await chrome.storage.local.set({ groupRules: rules, autoGroupEnabled: true });
    await new Promise((r) => setTimeout(r, 450));

    let tabsGetCount = 0;
    let tabsQueryCount = 0;
    const origTabsGet = chrome.tabs.get;
    const origTabsQuery = chrome.tabs.query;
    const origGroupsQuery = chrome.tabGroups.query;

    const mockGroups = Array.from({ length: 25 }, (_, i) => ({ id: 100 + i, title: `group-${i}`, color: 'blue', windowId: 1 }));
    const mockTabs = [];
    for (let i = 0; i < 150; i++) {
      const g = i % 25;
      mockTabs.push({ id: 1000 + i, url: `https://g${g}.example.com/p/${i}`, title: `P${i}`, groupId: 100 + g, windowId: 1 });
    }
    chrome.tabs.query = async () => { tabsQueryCount++; return mockTabs; };
    chrome.tabGroups.query = async () => mockGroups;
    chrome.tabs.get = async (tid) => { tabsGetCount++; return mockTabs.find((t) => t.id === tid); };
    try {
      await groupExistingTabs();
      return { tabsGetCount, tabsQueryCount };
    } finally {
      chrome.tabs.get = origTabsGet;
      chrome.tabs.query = origTabsQuery;
      chrome.tabGroups.query = origGroupsQuery;
    }
  });
  chk('150 个已归组标签下 0 次 tabs.get 串行 IPC', bench.tabsGetCount === 0, JSON.stringify(bench));
  chk('Pass 1 无迁移时复用首轮 query（tabsQueryCount === 1）', bench.tabsQueryCount === 1, JSON.stringify(bench));
}

// ── 4 & 5. 弹窗首帧抗 SW 悬挂 + 0 原生进程拉起 + 设置页按需探测 ──
console.log('\n[4] 弹窗首帧抗 SW 悬挂与启动开销验证');
{
  const p = await ctx.newPage();
  const pageErrors = [];
  p.on('pageerror', (e) => pageErrors.push(String(e?.message || e)));
  await p.addInitScript(() => {
    window.__bootCalls = [];
    const now = 1730000000000;
    chrome.tabs.query = async () => [
      { id: 11, url: 'https://a.example/1', title: '测试页一', groupId: 1, windowId: 1, active: true, lastAccessed: now, status: 'complete', audible: false, discarded: false, index: 0 },
      { id: 12, url: 'https://b.example/2', title: '测试页二', groupId: 2, windowId: 1, active: false, lastAccessed: now - 1000, status: 'complete', audible: false, discarded: false, index: 1 },
    ];
    chrome.tabGroups.query = async () => [
      { id: 1, title: '组A', color: 'blue', windowId: 1 },
      { id: 2, title: '组B', color: 'green', windowId: 1 },
    ];
    chrome.windows.getCurrent = async () => ({ id: 1 });
    chrome.storage.local.get = async (keys) => {
      if (keys === 'openAsWindowEnabled') return { openAsWindowEnabled: false };
      return {};
    };
    // 模拟休眠/卡死的 SW：get-snapshot 永不 resolve
    chrome.runtime.sendMessage = (msg) => {
      window.__bootCalls.push({ api: 'sendMessage', type: msg?.type, t: Math.round(performance.now()) });
      if (msg?.type === 'get-snapshot') return new Promise(() => {});
      return Promise.resolve({ ok: true });
    };
    chrome.runtime.sendNativeMessage = (host, payload) => {
      window.__bootCalls.push({ api: 'sendNativeMessage', host, action: payload?.action, t: Math.round(performance.now()) });
      return Promise.resolve({ ok: false });
    };
  });
  const t0 = Date.now();
  await p.goto(`chrome-extension://${id}/popup.html`);
  await p.waitForSelector('.tab-item', { timeout: 2000 });
  const renderMs = Date.now() - t0;
  await p.waitForTimeout(350);

  const bootState = await p.evaluate(() => ({
    rows: document.querySelectorAll('.tab-item').length,
    calls: window.__bootCalls,
  }));
  chk(`get-snapshot 永不返回时仍能快速降级直查并渲染 (${renderMs}ms, rows=${bootState.rows})`,
    bootState.rows === 2 && renderMs < 1500, JSON.stringify({ renderMs, rows: bootState.rows }));
  chk('弹窗首帧不触发 sendNativeMessage (0 次子进程拉起)',
    bootState.calls.filter((c) => c.api === 'sendNativeMessage').length === 0,
    JSON.stringify(bootState.calls));
  chk('弹窗首帧不立即触发 check-update',
    bootState.calls.filter((c) => c.type === 'check-update').length === 0,
    JSON.stringify(bootState.calls));

  // 打开设置面板后应按需探测本地助手
  await p.click('#settingsBtn');
  await p.waitForTimeout(250);
  const afterSettings = await p.evaluate(() =>
    window.__bootCalls.filter((c) => c.api === 'sendNativeMessage').length);
  chk('打开设置面板时按需触发 probeBridge (sendNativeMessage)', afterSettings >= 1, String(afterSettings));
  chk('无 JS 报错', pageErrors.length === 0, pageErrors.join(' | '));
  await p.close();
}

// ── 6. 独立窗口转发失败时不盲目 window.close() ──
console.log('\n[5] open-standalone 失败时不盲目自关窗');
{
  const p = await ctx.newPage();
  await p.addInitScript(() => {
    window.__closed = 0;
    window.close = () => { window.__closed++; };
    const now = 1730000000000;
    chrome.tabs.query = async () => [
      { id: 21, url: 'https://a.example/1', title: '降级页', groupId: -1, windowId: 1, active: true, lastAccessed: now, status: 'complete', audible: false, discarded: false, index: 0 },
    ];
    chrome.tabGroups.query = async () => [];
    chrome.windows.getCurrent = async () => ({ id: 1 });
    const origGet = chrome.storage.local.get.bind(chrome.storage.local);
    chrome.storage.local.get = async (keys) => {
      if (keys === 'openAsWindowEnabled') return { openAsWindowEnabled: true };
      return origGet(keys);
    };
    chrome.runtime.sendMessage = async (msg) => {
      if (msg?.type === 'open-standalone') return { ok: false, error: 'mock-fail' };
      return { ok: true };
    };
  });
  await p.goto(`chrome-extension://${id}/popup.html`);
  await p.waitForSelector('.tab-item', { timeout: 3000 });
  const res = await p.evaluate(() => ({
    closed: window.__closed,
    rows: document.querySelectorAll('.tab-item').length,
  }));
  chk('open-standalone 返回失败时不调用 window.close() 且就地渲染',
    res.closed === 0 && res.rows === 1, JSON.stringify(res));
  await p.close();
}

// ── 7. content.js 幂等性、focus/visibility 预唤醒与过期鼠标坐标 ──
console.log('\n[6] content.js 幂等性与预唤醒');
{
  const contentSrc = fs.readFileSync(`${REPO}/content.js`, 'utf8');
  chk('content.js 包含重复注入幂等护栏 (__tgsContentLoaded)', contentSrc.includes('__tgsContentLoaded'));
  chk('content.js 监听 visibilitychange 与 focus 提前预唤醒 SW',
    contentSrc.includes("'visibilitychange'") && contentSrc.includes("'focus'"));
  chk('content.js 对超过 30s 的鼠标坐标返回 stale', contentSrc.includes("reason: 'stale'"));
}

console.log(`\n  ${pass} passed, ${fail} failed`);
} finally {
  await cleanup();
}
process.exit(fail ? 1 : 0);
