// 共享探针底座: 动态解析仓库根、Playwright、Chromium 可执行文件与临时 Profile 清理
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

Object.defineProperty(process.versions, 'node', { value: '20.0.0', configurable: true });

export const REPO = process.env.TGS_REPO
  ? path.resolve(process.env.TGS_REPO)
  : path.resolve(import.meta.dirname, '../..');

function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function sortByRevDesc(names) {
  return [...names].sort((a, b) => {
    const na = Number((a.match(/(\d+)/) || [])[1] || 0);
    const nb = Number((b.match(/(\d+)/) || [])[1] || 0);
    return nb - na || b.localeCompare(a);
  });
}

export function resolveChromeExe() {
  if (process.env.TGS_CHROME_EXE) {
    return process.env.TGS_CHROME_EXE;
  }
  const home = os.homedir();
  const candidates = [];

  // macOS: ~/Library/Caches/ms-playwright/chromium-*/chrome-mac-*/Google Chrome for Testing.app/...
  const macCache = path.join(home, 'Library/Caches/ms-playwright');
  const revDirsMac = sortByRevDesc(
    safeReaddir(macCache)
      .filter((d) => d.isDirectory() && d.name.startsWith('chromium-'))
      .map((d) => d.name)
  );
  for (const rev of revDirsMac) {
    const revPath = path.join(macCache, rev);
    for (const sub of safeReaddir(revPath)) {
      if (!sub.isDirectory() || !sub.name.startsWith('chrome-mac')) continue;
      const bin = path.join(
        revPath,
        sub.name,
        'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
      );
      if (fs.existsSync(bin)) candidates.push(bin);
    }
  }

  // Linux: ~/.cache/ms-playwright/chromium-*/chrome-linux/chrome
  const linuxCache = path.join(home, '.cache/ms-playwright');
  const revDirsLinux = sortByRevDesc(
    safeReaddir(linuxCache)
      .filter((d) => d.isDirectory() && d.name.startsWith('chromium-'))
      .map((d) => d.name)
  );
  for (const rev of revDirsLinux) {
    const bin = path.join(linuxCache, rev, 'chrome-linux/chrome');
    if (fs.existsSync(bin)) candidates.push(bin);
  }

  if (candidates.length > 0) {
    return candidates[0];
  }
  throw new Error(
    `Unable to locate Chromium binary. Set TGS_CHROME_EXE or install Playwright Chromium in ${macCache} / ${linuxCache}.`
  );
}

export const EXE = resolveChromeExe();

function parseSemver(v = '') {
  const m = String(v).match(/^(\d+)\.(\d+)\.(\d+)(?:-(.+))?/);
  if (!m) return [0, 0, 0, ''];
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] || ''];
}

function compareSemverDesc(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pb[i] !== pa[i]) return pb[i] - pa[i];
  }
  // Stable release (empty prerelease) ranks above prerelease of same M.m.p
  if (pa[3] === '' && pb[3] !== '') return -1;
  if (pb[3] === '' && pa[3] !== '') return 1;
  return pb[3].localeCompare(pa[3]);
}

function listNpxDirsNewestFirst() {
  const npxRoot = path.join(os.homedir(), '.npm/_npx');
  return safeReaddir(npxRoot)
    .filter((d) => d.isDirectory())
    .map((d) => {
      const full = path.join(npxRoot, d.name);
      let version = '';
      let mtimeMs = 0;
      for (const pkgRel of ['node_modules/playwright/package.json', 'node_modules/playwright-core/package.json']) {
        const pkgPath = path.join(full, pkgRel);
        if (fs.existsSync(pkgPath)) {
          try {
            version = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || '';
            mtimeMs = fs.statSync(pkgPath).mtimeMs;
            break;
          } catch {
            // ignore
          }
        }
      }
      return { full, version, mtimeMs };
    })
    .filter((x) => x.version || fs.existsSync(path.join(x.full, 'node_modules/playwright-core/lib/utilsBundle.js')))
    .sort((a, b) => compareSemverDesc(a.version, b.version) || b.mtimeMs - a.mtimeMs)
    .map((x) => x.full);
}

let cachedPlaywright = null;

export async function loadPlaywright() {
  if (cachedPlaywright) return cachedPlaywright;

  if (process.env.TGS_PLAYWRIGHT_PATH) {
    const p = path.resolve(process.env.TGS_PLAYWRIGHT_PATH);
    cachedPlaywright = await import(pathToFileURL(p).href);
    return cachedPlaywright;
  }

  for (const pkg of ['playwright', 'playwright-core']) {
    try {
      cachedPlaywright = await import(pkg);
      return cachedPlaywright;
    } catch {
      // try next
    }
  }

  for (const dir of listNpxDirsNewestFirst()) {
    for (const rel of ['node_modules/playwright/index.mjs', 'node_modules/playwright-core/index.mjs']) {
      const candidate = path.join(dir, rel);
      if (fs.existsSync(candidate)) {
        cachedPlaywright = await import(pathToFileURL(candidate).href);
        return cachedPlaywright;
      }
    }
  }

  throw new Error('Unable to load playwright or playwright-core. Set TGS_PLAYWRIGHT_PATH or install playwright.');
}

export function loadPlaywrightWs() {
  const req = createRequire(import.meta.url);

  if (process.env.TGS_PLAYWRIGHT_PATH) {
    const base = path.dirname(path.resolve(process.env.TGS_PLAYWRIGHT_PATH));
    const candidates = [
      path.resolve(base, '../playwright-core/lib/utilsBundle.js'),
      path.resolve(base, 'lib/utilsBundle.js'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        const mod = req(c);
        if (mod?.ws) return mod.ws;
      }
    }
  }

  try {
    const mod = req('playwright-core/lib/utilsBundle.js');
    if (mod?.ws) return mod.ws;
  } catch {
    // fallback to npx cache
  }

  for (const dir of listNpxDirsNewestFirst()) {
    const candidate = path.join(dir, 'node_modules/playwright-core/lib/utilsBundle.js');
    if (fs.existsSync(candidate)) {
      const mod = req(candidate);
      if (mod?.ws) return mod.ws;
    }
  }

  throw new Error('Unable to locate playwright-core/lib/utilsBundle.js ws export.');
}

export function makeProfileDir(prefix = 'tgs-probe') {
  return `/tmp/${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

export function cleanupProfileDir(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
}

export async function launchExtension({
  prefix = 'tgs-probe',
  headless = false,
  viewport = null,
  extraArgs = [],
  timeout = 20000,
} = {}) {
  const { chromium } = await loadPlaywright();
  const profileDir = makeProfileDir(prefix);
  const onExit = () => cleanupProfileDir(profileDir);
  process.on('exit', onExit);

  const args = [
    `--disable-extensions-except=${REPO}`,
    `--load-extension=${REPO}`,
    '--no-first-run',
    ...(headless ? ['--headless=new'] : []),
    ...extraArgs,
  ];

  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(profileDir, {
      executablePath: EXE,
      viewport,
      headless: Boolean(headless),
      args,
    });
  } catch (err) {
    cleanupProfileDir(profileDir);
    process.off('exit', onExit);
    throw err;
  }

  let closed = false;
  const origClose = ctx.close.bind(ctx);
  const cleanup = async () => {
    if (!closed) {
      closed = true;
      await origClose().catch(() => {});
    }
    cleanupProfileDir(profileDir);
    process.off('exit', onExit);
  };
  ctx.close = cleanup;

  try {
    const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout }));
    const id = new URL(sw.url()).host;
    return { ctx, sw, id, profileDir, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

export function createChecker() {
  let pass = 0;
  let fail = 0;
  const chk = (name, ok, extra = '') => {
    ok ? pass++ : fail++;
    console.log(`  ${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`);
    return Boolean(ok);
  };
  const getPass = () => pass;
  const getFail = () => fail;
  const report = (label = '结果') => {
    console.log(`\n${label}: ${pass} passed, ${fail} failed`);
    return fail === 0;
  };
  return { chk, getPass, getFail, report };
}
