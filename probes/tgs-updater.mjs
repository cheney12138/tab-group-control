// tgs-updater.mjs — 设置面板「版本更新」模块专项探针
// 验证:
//   1. compareVersions 与 buildUpdateCommands 边界（带 ID / 无 ID 均不含 <扩展目录> 占位符）
//   2. 设置面板「功能」页 DOM（#checkUpdateBtn / #openUpdateBtn / #optAutoCheckUpdate 默认勾选 / #updateStateLabel）
//   3. #optAutoCheckUpdate 开关持久化到 chrome.storage.local.autoCheckUpdateEnabled，且备份导出含该键、不含 updateState
//   4. updateState 有新版（1.9.0）时：#updateDot / #funcUpdateDot 亮起且不误亮 #funcBackupDot，
//      #openUpdateBtn 变为「更新到 v1.9.0」，状态行显示「发现新版本 v1.9.0」
//   5. 弹层形态 B（未连接本地桥）：
//      - 自动带真实 chrome.runtime.id，绝不含 <扩展目录>
//      - 支持 macOS/Linux 与 Windows 切换、复制建桥命令弹 toast、480×520 无溢出
//      - 点击「检测并连接」：权限拒绝报错 → 授权通过但桥未装提示 → 桥就绪无缝切到形态 A
//   6. 弹层形态 A（已连接本地桥）：
//      - 展示缩写目录路径与主 CTA「一键更新到 v1.9.0」，底部「重载扩展」自动降级为次级按钮
//      - 后台自动更新开关切换成功 & 失败回滚
//      - 一键更新返回 updated:false 提示已是最新；返回 error 显示错误信息；返回 updated:true 触发 reload
//      - 三套主题（linear / ink / sky）下均正常渲染且 480×520 内不溢出
//      - Esc 只关闭弹层、设置面板保持打开
//   7. 磁盘 manifest.json 版本高于运行时版本时：自动识别 diskReady，亮圆点、按钮变「重载到 v…」、弹层展示就绪横幅
//   8. 恢复为已是最新后圆点熄灭、#openUpdateBtn 恢复「一键更新…」，零 pageerror / console.error
Object.defineProperty(process.versions, 'node', { value: '20.0.0', configurable: true });
const { chromium } = await import('/Users/qianyuchen/.npm/_npx/9833c18b2d85bc59/node_modules/playwright/index.mjs');
const EXE = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const REPO = '/Users/qianyuchen/tab-group-search';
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
  chrome.runtime.sendMessage = async (msg) => {
    if (msg?.type === 'check-update') {
      return { ok: true, state: null };
    }
    return { ok: true };
  };

  // 可控 Native Messaging + optional permissions + reload mock
  window.__nativeMock = {
    hasPerm: false,
    grantNext: false,
    bridgeReady: false,
    autoEnabled: false,
    autoFail: false,
    updateMode: 'up-to-date', // 'up-to-date' | 'error' | 'updated'
    reloadCount: 0,
    diskManifestVer: null,
  };

  chrome.permissions = {
    contains: async () => !!window.__nativeMock.hasPerm,
    request: async () => {
      if (window.__nativeMock.grantNext) {
        window.__nativeMock.hasPerm = true;
        return true;
      }
      return false;
    },
  };

  chrome.runtime.sendNativeMessage = async (_host, payload) => {
    const m = window.__nativeMock;
    if (!m.bridgeReady) {
      throw new Error('Specified native messaging host not found.');
    }
    if (payload?.action === 'ping') {
      return {
        ok: true,
        bridgeVersion: 1,
        version: chrome.runtime.getManifest().version,
        targetDir: '/Users/alice/extensions/tab-group-search',
        isGit: true,
        autoEnabled: m.autoEnabled,
      };
    }
    if (payload?.action === 'set-auto') {
      if (m.autoFail) {
        return { ok: false, error: '定时任务写入被拒绝' };
      }
      m.autoEnabled = !!payload.enabled;
      return { ok: true, autoEnabled: m.autoEnabled, message: 'ok' };
    }
    if (payload?.action === 'update') {
      if (m.updateMode === 'error') {
        return { ok: false, error: '检测到 Git 工作区存在未提交改动' };
      }
      if (m.updateMode === 'updated') {
        return {
          ok: true,
          updated: true,
          prevVersion: chrome.runtime.getManifest().version,
          newVersion: '1.9.0',
          sha: 'abc1234',
          message: '更新完成',
        };
      }
      return {
        ok: true,
        updated: false,
        prevVersion: chrome.runtime.getManifest().version,
        newVersion: chrome.runtime.getManifest().version,
        sha: 'abc1234',
        message: '已是最新版本',
      };
    }
    return { ok: false, error: '不支持的操作' };
  };

  chrome.runtime.reload = () => {
    window.__nativeMock.reloadCount += 1;
  };

  const origFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : (input?.url || '');
    if (window.__nativeMock.diskManifestVer && url.includes('/manifest.json')) {
      return new Response(JSON.stringify({ version: window.__nativeMock.diskManifestVer }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return origFetch(input, init);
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

// ── 1. compareVersions 与 buildUpdateCommands 边界测试 ──
console.log('\n[1] compareVersions 与 buildUpdateCommands 边界测试');
{
  const res = await p.evaluate(async () => {
    const { compareVersions, buildUpdateCommands, NATIVE_HOST_NAME } = await import('./src/features/updater.js');
    const withId = buildUpdateCommands('abcdefghijklmnopabcdefghijklmnop');
    const noId = buildUpdateCommands('');
    return {
      hostName: NATIVE_HOST_NAME,
      cv: {
        eq: compareVersions('1.5.0', '1.5.0'),
        patch: compareVersions('1.5.1', '1.5.0'),
        minor10: compareVersions('1.10.0', '1.5.0'),
        major: compareVersions('2.0.0', '1.5.0'),
        older: compareVersions('1.4.9', '1.5.0'),
        invalid: compareVersions('1.5.abc', '1.5.0'),
        short: compareVersions('1.5', '1.5.0'),
      },
      withId,
      noId,
    };
  });
  chk('NATIVE_HOST_NAME 合法且无连字符', /^[a-z0-9_]+(\.[a-z0-9_]+)*$/.test(res.hostName), res.hostName);
  chk('1.5.0 == 1.5.0', res.cv.eq === 0);
  chk('1.5.1 > 1.5.0', res.cv.patch > 0);
  chk('1.10.0 > 1.5.0', res.cv.minor10 > 0);
  chk('2.0.0 > 1.5.0', res.cv.major > 0);
  chk('1.4.9 < 1.5.0', res.cv.older < 0);
  chk('非法段按 0 处理 (1.5.abc == 1.5.0)', res.cv.invalid === 0);
  chk('段数不等补 0 (1.5 == 1.5.0)', res.cv.short === 0);
  chk('Unix 建桥命令含 --install-bridge --id', res.withId.unix.bridge.includes('--install-bridge --id abcdefghijklmnopabcdefghijklmnop'));
  chk('Unix 单次更新含 --id 且无 <扩展目录>', res.withId.unix.remote.includes('--id abcdefghijklmnopabcdefghijklmnop') && !res.withId.unix.remote.includes('<扩展目录>'));
  chk('Windows 建桥命令含 -InstallBridge -Id', res.withId.win.bridge.includes('-InstallBridge -Id abcdefghijklmnopabcdefghijklmnop'));
  chk('无 ID 时不输出 --id 且无 <扩展目录>', !res.noId.unix.remote.includes('--id') && !res.noId.unix.remote.includes('<扩展目录>'));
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
      openBtnText: document.getElementById('openUpdateBtn')?.textContent?.trim() || '',
      hasOpt: !!opt,
      optChecked: !!opt?.checked,
      hasLabel: !!document.getElementById('updateStateLabel'),
      label: document.getElementById('updateStateLabel')?.textContent || '',
      updateDotShown: document.getElementById('updateDot')?.classList.contains('show'),
      funcUpdateDotShown: document.getElementById('funcUpdateDot')?.classList.contains('show'),
      gearHasUpdate: document.getElementById('settingsBtn')?.classList.contains('has-update'),
      funcBackupDotShown: document.getElementById('funcBackupDot')?.classList.contains('show'),
      topImgs: document.querySelectorAll('.search-wrap img').length,
      topTgsIcos: document.querySelectorAll('.search-wrap svg.tgs-ico').length,
      topIcoThemesOk: [...document.querySelectorAll('.search-wrap svg.tgs-ico')].every(
        (s) => s.querySelector('.ico-linear') && s.querySelector('.ico-ink') && s.querySelector('.ico-sky'),
      ),
    };
  });
  chk('#checkUpdateBtn 存在', dom.hasCheckBtn);
  chk('#openUpdateBtn 存在且默认文案为「一键更新…」', dom.hasOpenBtn && dom.openBtnText === '一键更新…', dom.openBtnText);
  chk('#optAutoCheckUpdate 存在且默认勾选', dom.hasOpt && dom.optChecked);
  chk('#updateStateLabel 存在且显示当前版本', dom.hasLabel && dom.label.includes(`v${dom.curVer}`), dom.label);
  chk('初始无更新时不亮圆点（含右上角设置齿轮）', !dom.updateDotShown && !dom.funcUpdateDotShown && !dom.gearHasUpdate);
  chk('不误亮 #funcBackupDot', !dom.funcBackupDotShown);
  chk('顶部 4 枚工具图标均为三主题手绘 SVG（无旧 PNG）', dom.topImgs === 0 && dom.topTgsIcos === 4 && dom.topIcoThemesOk);
}

// ── 3. 自动检查更新开关持久化 & 备份白名单 ──
console.log('\n[3] 自动检查更新开关持久化与备份导出');
{
  await p.click('label:has(#optAutoCheckUpdate)');
  await p.waitForTimeout(250);
  const offState = await p.evaluate(() => chrome.storage.local.get('autoCheckUpdateEnabled'));
  chk('关闭后持久化 autoCheckUpdateEnabled === false', offState.autoCheckUpdateEnabled === false);

  await p.click('label:has(#optAutoCheckUpdate)');
  await p.waitForTimeout(250);
  const onState = await p.evaluate(() => chrome.storage.local.get('autoCheckUpdateEnabled'));
  chk('重新开启后持久化 autoCheckUpdateEnabled === true', onState.autoCheckUpdateEnabled === true);

  await p.evaluate(() => chrome.storage.local.set({
    updateState: { checkedAt: Date.now(), latestVersion: chrome.runtime.getManifest().version, hasUpdate: false },
  }));
  await p.waitForTimeout(250);
  await p.click('#backupExportBtn');
  await p.waitForTimeout(500);
  const exported = await p.evaluate(() => (window.__dlText ? JSON.parse(window.__dlText) : null));
  chk('备份导出包含 autoCheckUpdateEnabled', exported?.data?.local?.autoCheckUpdateEnabled === true);
  chk('备份导出不含 updateState', !('updateState' in (exported?.data?.local || {})));
}

// ── 4. 模拟发现新版本 v1.9.0 ──
console.log('\n[4] 模拟发现新版本 v1.9.0');
{
  await p.evaluate(() => document.getElementById('settingsCloseBtn').click());
  await p.waitForTimeout(200);
  await p.evaluate(() => chrome.storage.local.set({
    updateState: { checkedAt: Date.now(), latestVersion: '1.9.0', hasUpdate: true },
  }));
  await p.waitForTimeout(200);
  await p.evaluate(() => {
    document.getElementById('settingsBtn').click();
    document.querySelector('.settings-tab[data-pane="func"]').click();
  });
  await p.waitForTimeout(300);

  const ui = await p.evaluate(() => ({
    updateDot: document.getElementById('updateDot')?.classList.contains('show'),
    funcUpdateDot: document.getElementById('funcUpdateDot')?.classList.contains('show'),
    gearHasUpdate: document.getElementById('settingsBtn')?.classList.contains('has-update'),
    gearTitle: document.getElementById('settingsBtn')?.title || '',
    funcBackupDot: document.getElementById('funcBackupDot')?.classList.contains('show'),
    openBtnText: document.getElementById('openUpdateBtn')?.textContent?.trim() || '',
    label: document.getElementById('updateStateLabel')?.textContent || '',
  }));
  chk('#updateDot 亮起 (.show)', ui.updateDot === true);
  chk('#funcUpdateDot 亮起 (.show)', ui.funcUpdateDot === true);
  chk('右上角设置齿轮 #settingsBtn 亮起 .has-update 且更新 tooltip', ui.gearHasUpdate === true && ui.gearTitle.includes('1.9.0'), ui.gearTitle);
  chk('不误亮 #funcBackupDot', ui.funcBackupDot === false);
  chk(`#openUpdateBtn 文案变为「更新到 v1.9.0」`, ui.openBtnText === '更新到 v1.9.0', ui.openBtnText);
  chk(`状态行显示「发现新版本 v1.9.0」`, ui.label.includes('发现新版本 v1.9.0'), ui.label);
}

// ── 5. 弹层形态 B（未连接本地桥）+ 建桥引导 + OS 切换 + 检测并连接 ──
console.log('\n[5] 弹层形态 B（未建桥引导与按需权限连接）');
{
  await p.click('#openUpdateBtn');
  await p.waitForTimeout(250);

  const formB = await p.evaluate((extId) => {
    const layer = document.querySelector('.update-modal-layer');
    const card = layer?.querySelector('.update-modal-card');
    const rect = card?.getBoundingClientRect();
    const bridgeCmd = card?.querySelector('[data-cmd="bridge"]')?.textContent || '';
    const remoteCmd = card?.querySelector('[data-cmd="remote"]')?.textContent || '';
    const text = card?.innerText || '';
    return {
      exists: !!layer,
      bridgeCmd,
      remoteCmd,
      hasNoPlaceholder: !text.includes('<扩展目录>') && !bridgeCmd.includes('<扩展目录>') && !remoteCmd.includes('<扩展目录>'),
      hasRealId: bridgeCmd.includes(`--id ${extId}`) && remoteCmd.includes(`--id ${extId}`),
      fitsViewport: !!rect && rect.left >= 0 && rect.top >= 0 && rect.right <= 480 && rect.bottom <= 520,
      rect: rect ? { w: Math.round(rect.width), h: Math.round(rect.height) } : null,
    };
  }, id);
  chk('弹出 .update-modal-layer', formB.exists);
  chk('命令自动带入真实 chrome.runtime.id', formB.hasRealId, formB.bridgeCmd);
  chk('全弹层无 <扩展目录> 占位符', formB.hasNoPlaceholder);
  chk(`形态 B 在 480×520 内不溢出 (${JSON.stringify(formB.rect)})`, formB.fitsViewport);

  // 点击复制建桥命令
  await p.click('.update-copy-btn[data-copy="bridge"]');
  await p.waitForTimeout(200);
  const copyInfo = await p.evaluate((extId) => ({
    copied: window.__copiedText || '',
    hasToast: [...document.querySelectorAll('.push-msg')].some((el) => el.textContent.includes('已复制更新命令')),
    matches: (window.__copiedText || '').includes(`--install-bridge --id ${extId}`),
  }), id);
  chk('复制建桥命令写入剪贴板并含 --install-bridge --id', copyInfo.matches, copyInfo.copied);
  chk('复制后弹出 toast', copyInfo.hasToast);

  // 切到 Windows 校验 PowerShell 命令
  await p.click('.update-os-tab[data-os="win"]');
  await p.waitForTimeout(120);
  const winCmds = await p.evaluate((extId) => ({
    bridge: document.querySelector('[data-cmd="bridge"]')?.textContent || '',
    remote: document.querySelector('[data-cmd="remote"]')?.textContent || '',
  }), id);
  chk('Windows 建桥命令含 -InstallBridge -Id', winCmds.bridge.includes(`-InstallBridge -Id ${id}`), winCmds.bridge);
  chk('Windows 单次更新命令含 -Id', winCmds.remote.includes(`-Id ${id}`), winCmds.remote);
  await p.click('.update-os-tab[data-os="unix"]');

  // 场景 5a：点击「检测并连接」但用户拒绝 nativeMessaging 权限
  await p.click('.update-connect-btn');
  await p.waitForTimeout(200);
  const deniedMsg = await p.evaluate(() => document.querySelector('.update-bridge-msg')?.textContent || '');
  chk('权限被拒时显示清晰提示', deniedMsg.includes('未授予本机通信权限'), deniedMsg);

  // 场景 5b：授权通过但本地桥尚未安装
  await p.evaluate(() => { window.__nativeMock.grantNext = true; });
  await p.click('.update-connect-btn');
  await p.waitForTimeout(200);
  const notFoundMsg = await p.evaluate(() => document.querySelector('.update-bridge-msg')?.textContent || '');
  chk('本地桥未安装时提示先运行上方命令', notFoundMsg.includes('未检测到本地桥'), notFoundMsg);

  // 场景 5c：本地桥就绪 -> 点击「检测并连接」无缝切到形态 A
  await p.evaluate(() => { window.__nativeMock.bridgeReady = true; });
  await p.click('.update-connect-btn');
  await p.waitForTimeout(250);
  const formA = await p.evaluate(() => {
    const card = document.querySelector('.update-modal-card');
    const rect = card?.getBoundingClientRect();
    const oneClick = card?.querySelector('.update-oneclick-btn');
    const reloadBtn = card?.querySelector('.update-reload-btn');
    const pathText = card?.querySelector('.update-bridge-path')?.textContent || '';
    return {
      hasOneClick: !!oneClick,
      oneClickText: oneClick?.textContent?.trim() || '',
      pathText,
      reloadDemoted: reloadBtn?.classList.contains('update-btn-ghost') && !reloadBtn?.classList.contains('update-btn-primary'),
      fitsViewport: !!rect && rect.left >= 0 && rect.top >= 0 && rect.right <= 480 && rect.bottom <= 520,
      rect: rect ? { w: Math.round(rect.width), h: Math.round(rect.height) } : null,
    };
  });
  chk('连接成功后切换至形态 A，展示「一键更新到 v1.9.0」', formA.hasOneClick && formA.oneClickText === '一键更新到 v1.9.0', formA.oneClickText);
  chk('目录路径自动缩写为 ~/...', formA.pathText === '~/extensions/tab-group-search', formA.pathText);
  chk('形态 A 下底部「重载扩展」降级为次级按钮（单主 CTA）', formA.reloadDemoted);
  chk(`形态 A 在 480×520 内不溢出 (${JSON.stringify(formA.rect)})`, formA.fitsViewport);
}

// ── 6. 形态 A 交互（自动更新开关 + 一键更新三态 + 三主题 + Esc） ──
console.log('\n[6] 形态 A 交互（自动更新开关 / 一键更新 / 三套主题 / Esc）');
{
  // 自动更新开关：成功开启 -> 失败回滚
  await p.click('.update-auto-chk');
  await p.waitForTimeout(200);
  const autoOn = await p.evaluate(() => ({
    checked: document.querySelector('.update-auto-chk')?.checked,
    mockVal: window.__nativeMock.autoEnabled,
  }));
  chk('形态 A 后台自动更新开关成功开启', autoOn.checked === true && autoOn.mockVal === true);

  await p.evaluate(() => { window.__nativeMock.autoFail = true; });
  await p.click('.update-auto-chk');
  await p.waitForTimeout(200);
  const autoRollback = await p.evaluate(() => document.querySelector('.update-auto-chk')?.checked);
  chk('后台自动更新设置失败时自动回滚 checkbox', autoRollback === true);

  // 一键更新：失败错误提示
  await p.evaluate(() => { window.__nativeMock.updateMode = 'error'; });
  await p.click('.update-oneclick-btn');
  await p.waitForTimeout(200);
  const errState = await p.evaluate(() => ({
    msg: document.querySelector('.update-bridge-msg')?.textContent || '',
    isErr: document.querySelector('.update-bridge-msg')?.classList.contains('is-error'),
    enabled: !document.querySelector('.update-oneclick-btn')?.disabled,
  }));
  chk('一键更新失败时内联展示错误原因并恢复按钮', errState.isErr && errState.msg.includes('未提交改动') && errState.enabled, errState.msg);

  // 一键更新：已是最新
  await p.evaluate(() => { window.__nativeMock.updateMode = 'up-to-date'; });
  await p.click('.update-oneclick-btn');
  await p.waitForTimeout(200);
  const utdMsg = await p.evaluate(() => document.querySelector('.update-bridge-msg')?.textContent || '');
  chk('一键更新返回 updated:false 提示已是最新', utdMsg.includes('当前已是最新版本'), utdMsg);

  // 一键更新：更新成功并自动触发 chrome.runtime.reload()
  await p.evaluate(() => { window.__nativeMock.updateMode = 'updated'; });
  await p.click('.update-oneclick-btn');
  await p.waitForTimeout(950);
  const updOk = await p.evaluate(() => ({
    msg: document.querySelector('.update-bridge-msg')?.textContent || '',
    reloads: window.__nativeMock.reloadCount,
  }));
  chk('一键更新成功展示提示并自动触发 chrome.runtime.reload()', updOk.msg.includes('已更新至 v1.9.0') && updOk.reloads === 1, JSON.stringify(updOk));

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

  // Esc 只关闭弹层，设置面板保持打开
  await p.keyboard.press('Escape');
  await p.waitForTimeout(200);
  const afterEsc = await p.evaluate(() => ({
    modalOpen: !!document.querySelector('.update-modal-layer'),
    settingsOpen: document.getElementById('settingsPanel')?.classList.contains('open'),
  }));
  chk('Esc 关闭更新弹层且设置面板保持打开', !afterEsc.modalOpen && afterEsc.settingsOpen);
}

// ── 7. 磁盘 manifest.json 就绪自动检测 + 预探测零闪烁直出形态 A ──
console.log('\n[7] 磁盘版本已更新自动检测 + 已建桥零闪烁直出');
{
  await p.evaluate(() => {
    window.__nativeMock.diskManifestVer = '1.9.5';
    return chrome.storage.local.set({
      updateState: { checkedAt: Date.now(), latestVersion: chrome.runtime.getManifest().version, hasUpdate: false },
    });
  });
  await p.waitForTimeout(300);
  const diskUi = await p.evaluate(() => ({
    openBtnText: document.getElementById('openUpdateBtn')?.textContent?.trim() || '',
    label: document.getElementById('updateStateLabel')?.textContent || '',
    dot: document.getElementById('updateDot')?.classList.contains('show'),
  }));
  chk('磁盘有新版时按钮变为「重载到 v1.9.5」并亮圆点', diskUi.openBtnText === '重载到 v1.9.5' && diskUi.dot, JSON.stringify(diskUi));
  chk('状态行显示「磁盘已就绪 v1.9.5」', diskUi.label.includes('磁盘已就绪 v1.9.5'), diskUi.label);

  // 打开弹层：应首帧直出形态 A + 展示磁盘就绪横幅
  await p.click('#openUpdateBtn');
  await p.waitForTimeout(120);
  const diskModal = await p.evaluate(() => ({
    bannerVisible: document.querySelector('.update-disk-banner')?.hidden === false,
    bannerText: document.querySelector('.update-disk-text')?.textContent || '',
    hasOneClick: !!document.querySelector('.update-oneclick-btn'),
  }));
  chk('已建桥用户打开弹层直接呈现形态 A 且显示磁盘就绪横幅', diskModal.hasOneClick && diskModal.bannerVisible && diskModal.bannerText.includes('v1.9.5'), JSON.stringify(diskModal));
  await p.keyboard.press('Escape');
  await p.waitForTimeout(150);
}

// ── 8. 恢复为已是最新 ──
console.log('\n[8] 模拟恢复为已是最新');
{
  await p.evaluate(() => {
    window.__nativeMock.diskManifestVer = null;
    return chrome.storage.local.set({
      updateState: { checkedAt: Date.now(), latestVersion: chrome.runtime.getManifest().version, hasUpdate: false },
    });
  });
  await p.waitForTimeout(300);
  const ui = await p.evaluate(() => ({
    updateDot: document.getElementById('updateDot')?.classList.contains('show'),
    funcUpdateDot: document.getElementById('funcUpdateDot')?.classList.contains('show'),
    gearHasUpdate: document.getElementById('settingsBtn')?.classList.contains('has-update'),
    openBtnText: document.getElementById('openUpdateBtn')?.textContent?.trim() || '',
    label: document.getElementById('updateStateLabel')?.textContent || '',
  }));
  chk('#updateDot / #funcUpdateDot / 右上角设置齿轮全部熄灭', ui.updateDot === false && ui.funcUpdateDot === false && ui.gearHasUpdate === false);
  chk('#openUpdateBtn 恢复「一键更新…」', ui.openBtnText === '一键更新…', ui.openBtnText);
  chk('状态行显示「已是最新」', ui.label.includes('已是最新'), ui.label);
}

// ── 9. 零 console error / uncaught exception ──
console.log('\n[9] 异常统计');
chk('零 pageerror', pageErrors.length === 0, pageErrors.join(' | '));
chk('零 console.error', consoleErrors.length === 0, consoleErrors.join(' | '));

console.log(`\n  ${pass} passed, ${fail} failed`);
await ctx.close();
process.exit(fail ? 1 : 0);
