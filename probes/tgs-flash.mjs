// 验证唤起闪现消灭: 开关 ON → 面板不创建(setPopup('')); OFF → 恢复面板
import { launchExtension } from './_lib/harness.mjs';

const { sw, cleanup } = await launchExtension({ prefix: 'tgs-fl', headless: false });
let pass = 0, fail = 0;
const chk = (n, ok) => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${n}`); };
try {
const getPopup = () => sw.evaluate(async () => (await chrome.action.getPopup({})).split('/').pop() || '(空)');
chk(`默认恢复面板(${await getPopup()})`, (await getPopup()) === 'popup.html');
await sw.evaluate(() => chrome.storage.local.set({ openAsWindowEnabled: true }));
await new Promise(r => setTimeout(r, 500));
chk(`开 → 面板不创建(${await getPopup()})`, (await getPopup()) === '(空)');
await sw.evaluate(() => chrome.storage.local.set({ openAsWindowEnabled: false }));
await new Promise(r => setTimeout(r, 500));
chk(`关 → 恢复面板(${await getPopup()})`, (await getPopup()) === 'popup.html');
  console.log(`\n  ${pass} passed, ${fail} failed`);
} finally {
  await cleanup();
}
process.exit(fail ? 1 : 0);
