// src/bg/updater.js — 静默版本检查(无 src/bg/ 内部依赖)

const UPDATE_MANIFEST_URL = 'https://raw.githubusercontent.com/cheney12138/tab-group-control/main/manifest.json';
const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const UPDATE_FETCH_TIMEOUT_MS = 5000;

export function compareVersions(a, b) {
  const segs = (v) => String(v ?? '')
    .trim()
    .replace(/^v/i, '')
    .split('.')
    .map((p) => (/^\d+$/.test(p.trim()) ? Number(p.trim()) : 0));
  const pa = segs(a);
  const pb = segs(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

export async function checkForUpdates({ force = false } = {}) {
  let prevState = null;
  try {
    const stored = await chrome.storage.local.get(['autoCheckUpdateEnabled', 'updateState']);
    prevState = stored?.updateState || null;
    if (!force) {
      if (stored?.autoCheckUpdateEnabled === false) {
        return { ok: true, skipped: true, state: prevState };
      }
      if (prevState?.checkedAt && (Date.now() - prevState.checkedAt < UPDATE_CHECK_INTERVAL_MS)) {
        return { ok: true, cached: true, state: prevState };
      }
    }
  } catch (e) {
    if (!force) return null;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPDATE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(UPDATE_MANIFEST_URL, { cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const remote = await res.json();
    const latestVersion = typeof remote?.version === 'string' ? remote.version.trim() : '';
    if (!latestVersion) throw new Error('无效版本号');
    const curVersion = chrome.runtime.getManifest().version;
    const state = {
      checkedAt: Date.now(),
      latestVersion,
      hasUpdate: compareVersions(latestVersion, curVersion) > 0,
    };
    await chrome.storage.local.set({ updateState: state });
    return { ok: true, state };
  } catch (e) {
    const error = e?.name === 'AbortError' ? '请求超时' : String(e?.message || e);
    if (force) return { ok: false, error };
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function scheduleBootUpdateCheck(delayMs = 4000) {
  setTimeout(() => {
    checkForUpdates({ force: false }).catch(() => {});
  }, delayMs);
}
