// tgs-p0-regression.mjs — 核心单元测试 + 真实扩展 Popup/SW P0 回归探针
import path from 'node:path';
import { REPO, launchExtension, createChecker } from './_lib/harness.mjs';

const { chk, getPass, getFail } = createChecker();

// 1. Unit checks: rules-match.js, format.js, group-order.js
console.log('\n[1] Core unit fixes (rules-match / format / group-order)');
const rm = await import(path.join(REPO, 'rules-match.js'));
chk('36kr.com passes looksLikeHost', rm.looksLikeHost('36kr.com') === true);
chk('1password.com passes parseRuleEntry', rm.parseRuleEntry('1password.com')?.host === '1password.com');
chk('9to5mac.com/guides keeps path', rm.parseRuleEntry('9to5mac.com/guides')?.path === '/guides');
chk('1234 rejected by looksLikeHost', rm.looksLikeHost('1234') === false);
chk('123.456 rejected by looksLikeHost', rm.looksLikeHost('123.456') === false);
chk('127.0.0.1 accepted by looksLikeHost', rm.looksLikeHost('127.0.0.1') === true);
chk('siteGroupInfoOfUrl(https://36kr.com/p/1) works', rm.siteGroupInfoOfUrl('https://36kr.com/p/1', [])?.name === '36kr');

const fmt = await import(path.join(REPO, 'src/core/format.js'));
chk('cleanTitle preserves Zebra', fmt.cleanTitle('Zebra') === 'zebra', fmt.cleanTitle('Zebra'));
chk('cleanTitle preserves Jazz', fmt.cleanTitle('Jazz') === 'jazz', fmt.cleanTitle('Jazz'));
chk('cleanTitle preserves A-Z', fmt.cleanTitle('A-Z') === 'a-z', fmt.cleanTitle('A-Z'));
chk('cleanTitle strips 💤 [zZz] prefix', fmt.cleanTitle('💤 [zZz] Zebra') === 'zebra', fmt.cleanTitle('💤 [zZz] Zebra'));
chk('cleanTitle strips zzz - prefix', fmt.cleanTitle('zzz - Docs') === 'docs', fmt.cleanTitle('zzz - Docs'));

const go = await import(path.join(REPO, 'src/core/group-order.js'));
go.noteGroupOrder(['1|C#|blue', '1|Issue #123|red#2', '1|Dev|green']);
go.remapGroupOrder('C#|blue', 'DotNet|cyan');
go.remapGroupOrder('Issue #123|red', 'Ticket #456|orange');
const ordered = go.arrangeGroupKeys(['1|Dev|green', '1|Ticket #456|orange#2', '1|DotNet|cyan']);
chk(
  'remapGroupOrder preserves order for # titles',
  ordered[0] === '1|DotNet|cyan' && ordered[1] === '1|Ticket #456|orange#2' && ordered[2] === '1|Dev|green',
  JSON.stringify(ordered)
);

// 2. Real Chrome Extension P0 E2E Checks
console.log('\n[2] Real Chrome Extension Popup + SW P0 fixes');
const { ctx, sw, id, cleanup } = await launchExtension({
  prefix: 'tgs-p0',
  headless: true,
  viewport: { width: 480, height: 640 },
});

try {
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.addInitScript(() => {
    localStorage.setItem('tgs-theme', 'sky');
    window.__switched = 0;
    window.__closedTabs = [];
    window.__createdTabs = [];
    const origUpdate = chrome.tabs.update.bind(chrome.tabs);
    chrome.tabs.update = async (tid, props) => {
      if (props?.active) window.__switched++;
      return origUpdate(tid, props);
    };
    const origRemove = chrome.tabs.remove.bind(chrome.tabs);
    chrome.tabs.remove = async (tids) => {
      window.__closedTabs.push(tids);
      return origRemove(tids);
    };
  });

  // Seed real tabs so popup has real rows & groups
  await sw.evaluate(async () => {
    const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
    const winId = wins[0].id;
    const t1 = await chrome.tabs.create({ url: 'https://36kr.com/news', windowId: winId, active: false });
    const t2 = await chrome.tabs.create({ url: 'https://1password.com/app', windowId: winId, active: false });
    const g1 = await chrome.tabs.group({ tabIds: [t1.id], createProperties: { windowId: winId } });
    await chrome.tabGroups.update(g1, { title: 'Tech', color: 'blue' });
    const g2 = await chrome.tabs.group({ tabIds: [t2.id], createProperties: { windowId: winId } });
    await chrome.tabGroups.update(g2, { title: 'Tools', color: 'green' });
    // Poison updateState with malicious version string to test XSS neutralization
    await chrome.storage.local.set({
      updateState: {
        hasUpdate: true,
        latestVersion: '999.0.<img src=x onerror="window.__xss=1">',
        checkedAt: Date.now(),
      },
    });
  });

  await page.goto(`chrome-extension://${id}/popup.html`);
  await page.waitForSelector('.tab-item', { timeout: 10000 });
  await page.waitForTimeout(300);

  // 2a. tidy-groups & get-snapshot from popup
  const swChecks = await page.evaluate(async () => {
    const tidyResp = await chrome.runtime.sendMessage({ type: 'tidy-groups' });
    const snapResp = await chrome.runtime.sendMessage({ type: 'get-snapshot' });
    return { tidyResp, snapHasGroups: snapResp?.snapshot ? Array.isArray(snapResp.snapshot.groups) : true };
  });
  chk('tidy-groups returns { ok: true } asynchronously', swChecks.tidyResp?.ok === true, JSON.stringify(swChecks.tidyResp));
  chk('get-snapshot never has undefined groups', swChecks.snapHasGroups === true);

  // 2b. Settings open -> Enter / ArrowDown / Meta+Backspace MUST NOT hit background tab list
  await page.click('#settingsBtn');
  await page.waitForTimeout(150);
  const beforeSw = await page.evaluate(() => ({ sw: window.__switched, cl: window.__closedTabs.length }));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Meta+Backspace');
  await page.waitForTimeout(150);
  const afterSw = await page.evaluate(() => ({
    sw: window.__switched,
    cl: window.__closedTabs.length,
    settingsOpen: document.getElementById('settingsPanel').classList.contains('open'),
  }));
  chk(
    'Settings open blocks ArrowDown/Enter/⌘⌫ from hitting background list',
    afterSw.sw === beforeSw.sw && afterSw.cl === beforeSw.cl && afterSw.settingsOpen === true,
    JSON.stringify({ beforeSw, afterSw })
  );

  // 2c. Rules import modal Escape closes ONLY import modal, NOT Settings panel, AND preserves path rules
  await page.click('#importRulesBtn');
  await page.waitForSelector('.rules-import-layer', { timeout: 3000 });
  await page.click('.rules-import-layer .tgs-modal-title');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  const afterImpEsc = await page.evaluate(() => ({
    importOpen: !!document.querySelector('.rules-import-layer'),
    settingsOpen: document.getElementById('settingsPanel').classList.contains('open'),
  }));
  chk(
    'Escape on .rules-import-layer closes import modal ONLY, keeps Settings open',
    afterImpEsc.importOpen === false && afterImpEsc.settingsOpen === true,
    JSON.stringify(afterImpEsc)
  );

  // Verify path rule preservation on JSON import
  await page.click('#importRulesBtn');
  await page.waitForSelector('.rules-import-layer .import-json-area', { timeout: 3000 });
  await page.fill('.rules-import-layer .import-json-area', JSON.stringify({
    PathGroup: ['github.com/cheney12138', '36kr.com'],
  }));
  await page.click('.rules-import-layer .io-confirm');
  await page.waitForTimeout(200);
  const importedChips = await page.evaluate(() =>
    [...document.querySelectorAll('.host-chip')].map((c) => (c.dataset.host || '') + (c.dataset.path || ''))
  );
  chk(
    'Rules JSON import preserves path rule & digit-led domain',
    importedChips.some((c) => c.includes('github.com/cheney12138')) && importedChips.some((c) => c.includes('36kr.com')),
    JSON.stringify(importedChips)
  );

  // 2d. Update modal: mounted on document.body (z-index 900 > pushStack 40), double-click safe, XSS neutralized
  await page.click('.settings-tab[data-pane="func"]');
  await page.waitForTimeout(120);
  await page.evaluate(() => {
    const btn = document.getElementById('openUpdateBtn');
    btn.click();
    btn.click();
  });
  await page.waitForSelector('.update-modal-layer', { timeout: 3000 });
  await page.waitForTimeout(300);
  const updInfo = await page.evaluate(() => {
    const layers = document.querySelectorAll('.update-modal-layer');
    const layer = layers[0];
    const cs = layer ? getComputedStyle(layer) : null;
    const stackCs = getComputedStyle(document.getElementById('pushStack'));
    return {
      count: layers.length,
      parentTag: layer?.parentElement?.tagName,
      position: cs?.position,
      zIndex: Number(cs?.zIndex),
      pushStackZ: Number(stackCs?.zIndex),
      hasImgInPill: !!layer?.querySelector('.update-ver-pill img'),
      pillText: layer?.querySelector('.update-ver-pill')?.textContent?.trim(),
      xssTriggered: !!window.__xss,
    };
  });
  chk('Update modal double-click opens exactly 1 modal', updInfo.count === 1, JSON.stringify(updInfo));
  chk(
    'Update modal mounted on BODY with z-index > #pushStack',
    updInfo.parentTag === 'BODY' && updInfo.position === 'fixed' && updInfo.zIndex > updInfo.pushStackZ,
    JSON.stringify(updInfo)
  );
  chk(
    'Malicious remote version XSS neutralized',
    !updInfo.hasImgInPill && !updInfo.xssTriggered && !updInfo.pillText.includes('<img'),
    JSON.stringify(updInfo)
  );

  // Close update modal & settings
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);

  // 2e. Group jump open -> Enter/ArrowDown blocked; sky theme .gj-tile has NO pure white rgb(255, 255, 255)
  await page.click('#groupJumpBtn');
  await page.waitForSelector('#groupJumpPop:not([hidden])', { timeout: 3000 });
  const beforeGj = await page.evaluate(() => ({ sw: window.__switched, cl: window.__closedTabs.length }));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(120);
  const afterGj = await page.evaluate(() => {
    const tiles = [...document.querySelectorAll('.gj-tile')];
    const bgs = tiles.map((t) => getComputedStyle(t).backgroundColor);
    return {
      sw: window.__switched,
      cl: window.__closedTabs.length,
      popOpen: !document.getElementById('groupJumpPop').hidden,
      hasPureWhite: bgs.some((b) => b === 'rgb(255, 255, 255)'),
      bgs: [...new Set(bgs)],
    };
  });
  chk(
    'GroupJump open blocks ArrowDown/Enter from background list',
    afterGj.sw === beforeGj.sw && afterGj.popOpen === true,
    JSON.stringify(afterGj)
  );
  chk('Sky theme .gj-tile obeys pure-white ban', afterGj.hasPureWhite === false, JSON.stringify(afterGj.bgs));

  // 2f. Focus-visible CSS rule no longer killed by outline: none
  const fvOk = await page.evaluate(() => {
    const sheets = [...document.styleSheets];
    let killed = false;
    for (const s of sheets) {
      for (const r of s.cssRules || []) {
        if (r.selectorText && r.selectorText.includes('.rules-io-link:focus-visible') && r.style?.outline === 'none') {
          killed = true;
        }
      }
    }
    return !killed;
  });
  chk('.rules-io-link:focus-visible not killed by outline: none reset', fvOk === true);

  chk('Zero uncaught pageerrors', pageErrors.length === 0, JSON.stringify(pageErrors));
} finally {
  await cleanup();
}

console.log(`\nP0 专项验证结果: ${getPass()} passed, ${getFail()} failed`);
process.exit(getFail() ? 1 : 0);
