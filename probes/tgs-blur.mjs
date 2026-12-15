// 验证独立窗口失焦自关: hasFocus 恒真时守卫不误关(CDP 无法模拟真失焦, 真机验证)
import { launchExtension } from './_lib/harness.mjs';

const { ctx, sw, id, cleanup } = await launchExtension({ prefix: 'tgs-blur', headless: false });
let pass = 0, fail = 0;
const chk = (n, ok) => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${n}`); };
try {
const helper = await ctx.newPage();
await helper.goto(`chrome-extension://${id}/popup.html?win=1`);
await helper.evaluate(() => new Promise(res => chrome.runtime.sendMessage({ type: 'open-standalone' }, () => res())));
let panel = null;
for (let i = 0; i < 40 && !panel; i++) {
  await new Promise(r => setTimeout(r, 250));
  panel = ctx.pages().find(pg => (pg.url() || '').includes('popup.html?win=1') && pg !== helper) || null;
}
chk('面板已开', !!panel);
await panel.evaluate(() => window.dispatchEvent(new Event('blur')));
await helper.waitForTimeout(600);
const hasPanel = await sw.evaluate(async () =>
  !!(await chrome.runtime.getContexts({ contextTypes: ['TAB'] })).find(c => (c.documentUrl || '').includes('win=1')));
chk('守卫: hasFocus=true 时 blur 不误关', hasPanel);
  console.log(`\n  ${pass} passed, ${fail} failed`);
} finally {
  await cleanup();
}
process.exit(fail ? 1 : 0);
