// tgs-updater.mjs — 设置面板「版本更新」模块专项探针
// 验证:
//   1. compareVersions 边界（1.4.0 vs 1.4.0 / 1.4.1 / 1.10.0 / 2.0.0 / 1.3.9 / 非法段）
//   2. 设置面板「功能」页 DOM（#checkUpdateBtn / #openUpdateBtn / #optAutoCheckUpdate 默认勾选 / #updateStateLabel）
//   3. #optAutoCheckUpdate 开关持久化到 chrome.storage.local.autoCheckUpdateEnabled，且备份导出含该键、不含 updateState
//   4. updateState 有新版（1.9.0）时打开设置面板：#updateDot / #funcUpdateDot 亮起且不误亮 #funcBackupDot，
//      #openUpdateBtn 变为「更新到 v1.9.0」，状态行显示「发现新版本 v1.9.0」
//   5. 点击 #openUpdateBtn 弹出 .update-modal-layer：展示 bash update.sh 与 bash update.sh --auto，
//      切到 Windows 展示 update.ps1；点击复制弹出 toast；存在「重载扩展」按钮；弹窗 480×520 内不溢出；
//      Esc 只关闭弹层、设置面板保持打开
//   6. updateState 变为已是最新（1.4.0, hasUpdate: false）后两处圆点熄灭、#openUpdateBtn 恢复「更新脚本…」
//   7. 零 console error / pageerror
Object.defineProperty(process.versions, 'node', { value: '20.0.0', configurable: true });
const { chromium } = await import('/Users/qianyuchen/.npm/_npx/9833c18b2d85bc59/node_modules/playwright/index.mjs');
const fs = await import('node:fs');
const path = await import('node:path');
const EXE = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const REPO = '/Users/qianyuchen/tab-group-search';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
let fail = 0;
const chk = (name, ok, extra = '') => {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`);
};

const ctx = await chromium.launchPersistentContext(`/tmp/tgs-upd-${Date.now()}`, {
  executablePath: EXE,
  viewport: { width: 480, height: 520 },
  args: [`--disable-extensions-except=${REPO}`, `--load-extension=${REPO}`, '--no-first-run'],
});
const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 20000 });
const id = new URL(sw.url()).host;

// 稳定种子，避免 background 冷启动回填覆盖
await sw.evaluate(async () => {
  for (let i = 0; i < 40; i++) {
    const s = await chrome.storage.local.get('groupRules');
    if ('groupRules' in s) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await new Promise((r) => setTimeout(r, 300));
  await chrome.storage.local.set({
    groupRules: { 'a.example': ['www'] },
    autoGroupEnabled: true,
    othersGroupEnabled: false,
    forceMotionEnabled: false,
    openAsWindowEnabled: false,
  });
  await chrome.storage.local.remove(['updateState', 'autoCheckUpdateEnabled', 'backupState']);
});

const INIT = () => {
  const now = 1730000000000;
  const mk = (tid, url, title, gid, la, active) => ({
    id: tid, url, title, groupId: gid, windowId: 1, active: !!active,
    lastAccessed: la, status: 'complete', audible: false, discarded: false, index: 0,
  });
  const tabs = [
    mk(101, 'https://a.example/1', '测试页一', 11, now - 60000, true),
  ];
  const groups = [{ id: 11, title: '分组一', color: 'blue', windowId: 1 }];
  chrome.tabs.query = async () => tabs;
  chrome.tabGroups.query = async () => groups;
  chrome.windows.getCurrent = async () => ({ id: 1 });
  // 拦截 sendMessage，避免真实访问外网 GitHub
  chrome.runtime.sendMessage = async (msg) => {
    if (msg?.type === 'check-update') {
      return { ok: true, state: null };
    }
    return { ok: true };
  };
};

const p = await ctx.newPage();
const pageErrors = [];
const consoleErrors = [];
p.on('pageerror', (e) => pageErrors.push(String(e?.message || e)));
p.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});

await p.addInitScript(INIT);
await p.goto(`chrome-extension://${id}/popup.html`);
await p.waitForSelector('#updateStateLabel', { state: 'attached', timeout: 10000 });
await p.waitForTimeout(500);

// ── 1. compareVersions 边界测试 ──
console.log('\n[1] compareVersions 边界测试');
{
  const cv = await p.evaluate(async () => {
    const { compareVersions } = await import('./src/features/updater.js');
    return {
      eq: compareVersions('1.4.0', '1.4.0'),
      patch: compareVersions('1.4.1', '1.4.0'),
      minor10: compareVersions('1.10.0', '1.4.0'),
      major: compareVersions('2.0.0', '1.4.0'),
      older: compareVersions('1.3.9', '1.4.0'),
      invalid: compareVersions('1.4.abc', '1.4.0'),
      short: compareVersions('1.4', '1.4.0'),
    };
  });
  chk('1.4.0 == 1.4.0', cv.eq === 0);
  chk('1.4.1 > 1.4.0', cv.patch > 0);
  chk('1.10.0 > 1.4.0', cv.minor10 > 0);
  chk('2.0.0 > 1.4.0', cv.major > 0);
  chk('1.3.9 < 1.4.0', cv.older < 0);
  chk('非法段按 0 处理 (1.4.abc == 1.4.0)', cv.invalid === 0);
  chk('段数不等补 0 (1.4 == 1.4.0)', cv.short === 0);
}

// 拦截 <a download> 捕获备份导出 JSON + mock clipboard
await p.evaluate(() => {
  window.__dlText = '';
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) {
      fetch(this.href).then((r) => r.text()).then((t) => { window.__dlText = t; }).catch(() => {});
    }
  };
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (txt) => { window.__copiedText = txt; },
    },
  });
});

// ── 2. 设置面板「功能」页 DOM 检查 ──
console.log('\n[2] 设置面板「功能」页 DOM 与默认态');
await p.evaluate(() => {
  document.getElementById('settingsBtn').click();
  document.querySelector('.settings-tab[data-pane="func"]').click();
});
await p.waitForTimeout(350);
{
  const dom = await p.evaluate(() => {
    const opt = document.getElementById('optAutoCheckUpdate');
    return {
      hasCheckBtn: !!document.getElementById('checkUpdateBtn'),
      curVer: chrome.runtime.getManifest().version,
      hasOpenBtn: !!document.getElementById('openUpdateBtn'),
      hasOpt: !!opt,
      optChecked: !!opt?.checked,
      hasLabel: !!document.getElementById('updateStateLabel'),
      label: document.getElementById('updateStateLabel')?.textContent || '',
      hasUpdateDot: !!document.getElementById('updateDot'),
      hasFuncUpdateDot: !!document.getElementById('funcUpdateDot'),
      updateDotShown: document.getElementById('updateDot')?.classList.contains('show'),
      funcUpdateDotShown: document.getElementById('funcUpdateDot')?.classList.contains('show'),
      funcBackupDotShown: document.getElementById('funcBackupDot')?.classList.contains('show'),
    };
  });
  chk('#checkUpdateBtn 存在', dom.hasCheckBtn);
  chk('#openUpdateBtn 存在', dom.hasOpenBtn);
  chk('#optAutoCheckUpdate 存在且默认勾选', dom.hasOpt && dom.optChecked);
  chk('#updateStateLabel 存在且显示当前版本', dom.hasLabel && dom.label.includes(`v${dom.curVer}`), dom.label);
  chk('初始无更新时不亮圆点', !dom.updateDotShown && !dom.funcUpdateDotShown);
  chk('不误亮 #funcBackupDot', !dom.funcBackupDotShown);
}

// ── 3. 自动检查更新开关持久化 & 备份白名单 ──
console.log('\n[3] 自动检查更新开关持久化与备份导出');
{
  await p.click('label:has(#optAutoCheckUpdate)');
  await p.waitForTimeout(250);
  const offState = await p.evaluate(() => chrome.storage.local.get('autoCheckUpdateEnabled'));
  chk('关闭后持久化 autoCheckUpdateEnabled === false', offState.autoCheckUpdateEnabled === false, JSON.stringify(offState));

  await p.click('label:has(#optAutoCheckUpdate)');
  await p.waitForTimeout(250);
  const onState = await p.evaluate(() => chrome.storage.local.get('autoCheckUpdateEnabled'));
  chk('重新开启后持久化 autoCheckUpdateEnabled === true', onState.autoCheckUpdateEnabled === true, JSON.stringify(onState));

  // 写入一条 updateState，验证导出包含 autoCheckUpdateEnabled 且不含 updateState
  await p.evaluate(() => chrome.storage.local.set({
    updateState: { checkedAt: Date.now(), latestVersion: chrome.runtime.getManifest().version, hasUpdate: false },
  }));
  await p.waitForTimeout(250);
  await p.click('#backupExportBtn');
  await p.waitForTimeout(500);
  const exported = await p.evaluate(() => (window.__dlText ? JSON.parse(window.__dlText) : null));
  chk('备份导出包含 autoCheckUpdateEnabled', exported?.data?.local?.autoCheckUpdateEnabled === true, JSON.stringify(exported?.data?.local));
  chk('备份导出不含 updateState', !('updateState' in (exported?.data?.local || {})));
}

// ── 4. 模拟发现新版本 v1.9.0 ──
console.log('\n[4] 模拟发现新版本 v1.9.0');
{
  await p.evaluate(() => {
    document.getElementById('settingsCloseBtn').click();
  });
  await p.waitForTimeout(250);
  await p.evaluate(() => chrome.storage.local.set({
    updateState: { checkedAt: Date.now(), latestVersion: '1.9.0', hasUpdate: true },
  }));
  await p.waitForTimeout(250);
  await p.evaluate(() => {
    document.getElementById('settingsBtn').click();
    document.querySelector('.settings-tab[data-pane="func"]').click();
  });
  await p.waitForTimeout(350);

  const ui = await p.evaluate(() => ({
    updateDot: document.getElementById('updateDot')?.classList.contains('show'),
    funcUpdateDot: document.getElementById('funcUpdateDot')?.classList.contains('show'),
    funcBackupDot: document.getElementById('funcBackupDot')?.classList.contains('show'),
    openBtnText: document.getElementById('openUpdateBtn')?.textContent?.trim() || '',
    label: document.getElementById('updateStateLabel')?.textContent || '',
  }));
  chk('#updateDot 亮起 (.show)', ui.updateDot === true);
  chk('#funcUpdateDot 亮起 (.show)', ui.funcUpdateDot === true);
  chk('不误亮 #funcBackupDot', ui.funcBackupDot === false);
  chk(`#openUpdateBtn 文案变为「更新到 v1.9.0」(${ui.openBtnText})`, ui.openBtnText === '更新到 v1.9.0');
  chk(`状态行显示「发现新版本 v1.9.0」(${ui.label})`, ui.label.includes('发现新版本 v1.9.0'));
}

// ── 5. 更新脚本弹层 + 复制 + OS 切换 + Esc 分层关闭 ──
console.log('\n[5] 更新脚本弹层与交互');
{
  await p.click('#openUpdateBtn');
  await p.waitForTimeout(250);

  const macModal = await p.evaluate(() => {
    const layer = document.querySelector('.update-modal-layer');
    const card = layer?.querySelector('.update-modal-card');
    const rect = card?.getBoundingClientRect();
    const text = card?.innerText || '';
    return {
      exists: !!layer,
      hasManualCmd: text.includes('bash update.sh'),
      hasAutoCmd: text.includes('bash update.sh --auto'),
      hasReloadBtn: !!layer?.querySelector('.update-reload-btn') && layer.querySelector('.update-reload-btn').textContent.includes('重载扩展'),
      fitsViewport: !!rect && rect.left >= 0 && rect.top >= 0 && rect.right <= 480 && rect.bottom <= 520,
      rect: rect ? { w: Math.round(rect.width), h: Math.round(rect.height), bottom: Math.round(rect.bottom) } : null,
    };
  });
  chk('弹出 .update-modal-layer', macModal.exists);
  chk('展示 macOS 手动更新命令 (bash update.sh)', macModal.hasManualCmd);
  chk('展示 macOS 自动定时命令 (bash update.sh --auto)', macModal.hasAutoCmd);
  chk('存在「重载扩展」按钮', macModal.hasReloadBtn);
  chk(`弹层在 480×520 弹窗内完整展示不溢出 (${JSON.stringify(macModal.rect)})`, macModal.fitsViewport);

  // 点击复制按钮 -> toast
  await p.click('.update-copy-btn[data-copy="manual"]');
  await p.waitForTimeout(250);
  const copyInfo = await p.evaluate(() => ({
    copied: window.__copiedText || '',
    toasts: [...document.querySelectorAll('.push-msg')].map((el) => el.textContent),
  }));
  chk('点击复制写入剪贴板 bash update.sh', copyInfo.copied === 'bash update.sh', copyInfo.copied);
  chk('点击复制弹出 toast「已复制更新命令」', copyInfo.toasts.some((t) => t.includes('已复制更新命令')), copyInfo.toasts.join(' | '));

  // 切换到 Windows -> 展示 update.ps1
  await p.click('.update-os-tab[data-os="win"]');
  await p.waitForTimeout(150);
  const winModal = await p.evaluate(() => {
    const card = document.querySelector('.update-modal-card');
    const manual = card?.querySelector('[data-cmd="manual"]')?.textContent || '';
    const auto = card?.querySelector('[data-cmd="auto"]')?.textContent || '';
    const remoteHidden = card?.querySelector('[data-remote-wrap]')?.hidden === true;
    return { manual, auto, remoteHidden };
  });
  chk('切到 Windows 展示 update.ps1 手动命令', winModal.manual.includes('update.ps1'), winModal.manual);
  chk('切到 Windows 展示 update.ps1 -Auto 定时命令', winModal.auto.includes('update.ps1 -Auto'), winModal.auto);
  chk('切到 Windows 隐藏 Unix 远程 curl 行', winModal.remoteHidden);

  // 三套主题下弹层不报错、背景不透明
  for (const th of ['linear', 'ink', 'sky']) {
    await p.evaluate((theme) => {
      const sel = document.getElementById('optTheme');
      sel.value = theme;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }, th);
    await p.waitForTimeout(120);
    const bg = await p.evaluate(() => getComputedStyle(document.querySelector('.update-modal-card')).backgroundColor);
    chk(`${th} 主题弹层卡片正常渲染 (${bg})`, !!bg && bg !== 'rgba(0, 0, 0, 0)');
  }

  // Esc 只关闭弹层，设置面板仍保持打开
  await p.keyboard.press('Escape');
  await p.waitForTimeout(250);
  const afterEsc = await p.evaluate(() => ({
    modalOpen: !!document.querySelector('.update-modal-layer'),
    settingsOpen: document.getElementById('settingsPanel')?.classList.contains('open'),
  }));
  chk('Esc 关闭更新弹层', afterEsc.modalOpen === false);
  chk('Esc 后设置面板仍保持打开', afterEsc.settingsOpen === true);
}

// ── 6. 模拟 updateState 变为已是最新 ──
console.log('\n[6] 模拟恢复为已是最新');
{
  await p.evaluate(() => chrome.storage.local.set({
    updateState: { checkedAt: Date.now(), latestVersion: chrome.runtime.getManifest().version, hasUpdate: false },
  }));
  await p.waitForTimeout(300);
  const ui = await p.evaluate(() => ({
    updateDot: document.getElementById('updateDot')?.classList.contains('show'),
    funcUpdateDot: document.getElementById('funcUpdateDot')?.classList.contains('show'),
    openBtnText: document.getElementById('openUpdateBtn')?.textContent?.trim() || '',
    label: document.getElementById('updateStateLabel')?.textContent || '',
  }));
  chk('#updateDot 熄灭', ui.updateDot === false);
  chk('#funcUpdateDot 熄灭', ui.funcUpdateDot === false);
  chk(`#openUpdateBtn 恢复「更新脚本…」(${ui.openBtnText})`, ui.openBtnText === '更新脚本…');
  chk(`状态行显示「已是最新」(${ui.label})`, ui.label.includes('已是最新'));
}

// ── 7. 零 console error / uncaught exception ──
console.log('\n[7] 异常统计');
chk('零 pageerror', pageErrors.length === 0, pageErrors.join(' | '));
chk('零 console.error', consoleErrors.length === 0, consoleErrors.join(' | '));

console.log(`\n  ${pass} passed, ${fail} failed`);
await ctx.close();
process.exit(fail ? 1 : 0);
