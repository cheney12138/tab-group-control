// tgs-native-scripts.mjs — 本地脚本 (update.sh / native-host.sh) 离线三运行时集成测试
// 验证:
//   1. update.sh --status --json 在合法仓库、缺失目录及 TGS_NATIVE_HOST_DIRS 隔离桥检测下的 CLI 与 JSON 契约
//   2. update.sh --status --json 在 TGS_RUNTIME=python3|node|perl 下输出一致性
//   3. native-host.sh 真实 4 字节 little-endian Chrome Native Messaging 帧编解码（覆盖 python3 / node / perl）
//   4. 中文 UTF-8 TGS_BACKUP_DIR 下 backup-append / backup-read / rules-append 行为及跨运行时键序一致性
//   5. backup-read 支持 >450000 且 <850000 字节的备份文件（验证 MAX_BACKUP_READ_BYTES=850000 提升生效）
//   6. .tgs-updater-env 代理白名单加载及环境变量优先规则（已设 HTTPS_PROXY 不被覆盖，未设 HTTP_PROXY 正常注入）

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '..');
const UPDATE_SH = path.join(REPO, 'update.sh');
const NATIVE_HOST_SH = path.join(REPO, 'native-host.sh');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(REPO, 'manifest.json'), 'utf8'));
const HOST_MANIFEST_FILE = 'com.cheney12138.tab_group_search.updater.json';
const BACKUP_KEY_ORDER = ['format', 'version', 'app', 'exportedAt', 'counts', 'data', 'history'];

let pass = 0;
let fail = 0;

function chk(name, ok, extra = '') {
  if (ok) pass++;
  else fail++;
  console.log(`  ${ok ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function detectAvailableRuntimes() {
  const available = [];
  const candidates = {
    python3: ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', 'python3'],
    node: ['/opt/homebrew/bin/node', '/usr/local/bin/node', 'node'],
    perl: ['/usr/bin/perl', 'perl'],
  };

  for (const bin of candidates.python3) {
    if (bin === '/usr/bin/python3' && process.platform === 'darwin') {
      const xc = spawnSync('xcode-select', ['-p'], { stdio: 'ignore' });
      if (xc.status !== 0) continue;
    }
    const r = spawnSync(bin, ['-c', 'import json'], { stdio: 'ignore' });
    if (r.status === 0) {
      available.push('python3');
      break;
    }
  }

  for (const bin of candidates.node) {
    const r = spawnSync(bin, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
    if (r.status === 0) {
      available.push('node');
      break;
    }
  }

  for (const bin of candidates.perl) {
    const r = spawnSync(bin, ['-MJSON::PP', '-e', '1'], { stdio: 'ignore' });
    if (r.status === 0) {
      available.push('perl');
      break;
    }
  }

  return available;
}

function runUpdateSh(args, extraEnv = {}) {
  return spawnSync('bash', [UPDATE_SH, ...args], {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
  });
}

function callNativeHost(payload, extraEnv = {}, scriptPath = NATIVE_HOST_SH) {
  const jsonBytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(jsonBytes.length, 0);
  const input = Buffer.concat([header, jsonBytes]);

  const res = spawnSync('bash', [scriptPath], {
    cwd: path.dirname(scriptPath),
    input,
    encoding: null,
    env: { ...process.env, ...extraEnv },
    maxBuffer: 4 * 1024 * 1024,
  });

  if (res.error) {
    throw res.error;
  }
  const stdout = res.stdout || Buffer.alloc(0);
  const stderr = (res.stderr || Buffer.alloc(0)).toString('utf8');
  if (stdout.length < 4) {
    throw new Error(`native-host stdout too short (${stdout.length}B), exit=${res.status}, stderr=${stderr}`);
  }
  const msgLen = stdout.readUInt32LE(0);
  if (msgLen === 0 || stdout.length < 4 + msgLen) {
    throw new Error(`invalid native-host frame: header=${msgLen}, actual=${stdout.length - 4}, stderr=${stderr}`);
  }
  const body = stdout.subarray(4, 4 + msgLen).toString('utf8');
  return {
    status: res.status,
    stderr,
    frameLength: msgLen,
    totalStdoutBytes: stdout.length,
    response: JSON.parse(body),
  };
}

function parseJsonSafe(raw) {
  try {
    return JSON.parse((raw || '').trim());
  } catch {
    return null;
  }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `tgs-native-test-${Date.now()}-`));

try {
  const runtimes = detectAvailableRuntimes();
  console.log(`检测到可用运行时: ${runtimes.join(', ') || '(无)'}`);
  chk('至少存在一个可用运行时 (python3/node/perl)', runtimes.length >= 1, runtimes.join(', '));

  // 1. update.sh CLI 与 JSON 错误契约
  console.log('\n[1] update.sh CLI 与 JSON 契约');
  const isolatedHostDir = path.join(tmpRoot, 'native-hosts-empty');
  fs.mkdirSync(isolatedHostDir, { recursive: true });

  const statusRes = runUpdateSh(['--status', '--json', REPO], {
    TGS_NATIVE_HOST_DIRS: isolatedHostDir,
  });
  const statusJson = parseJsonSafe(statusRes.stdout);
  chk('update.sh --status --json <repo> 退出码为 0', statusRes.status === 0, `exit=${statusRes.status}`);
  chk(
    'update.sh --status --json <repo> 返回有效状态 JSON',
    Boolean(
      statusJson &&
        statusJson.ok === true &&
        statusJson.version === MANIFEST.version &&
        statusJson.isGit === true &&
        statusJson.bridgeInstalled === false
    ),
    JSON.stringify(statusJson)
  );

  const missingDir = path.join(tmpRoot, 'nonexistent-dir');
  const errRes = runUpdateSh(['--status', '--json', missingDir]);
  const errJson = parseJsonSafe(errRes.stdout);
  chk('update.sh --status --json <nonexistent> 非零退出', errRes.status !== 0, `exit=${errRes.status}`);
  chk(
    'update.sh --status --json <nonexistent> 在 stdout 输出 {"ok":false,"error":...}',
    Boolean(errJson && errJson.ok === false && typeof errJson.error === 'string' && errJson.error.length > 0),
    errRes.stdout.trim()
  );

  // bridgeInstalled 检测（指向其他路径 -> false；指向真实 native-host.sh -> true）
  const hostProbeDir = path.join(tmpRoot, 'native-hosts-probe');
  fs.mkdirSync(hostProbeDir, { recursive: true });
  const hostManifestPath = path.join(hostProbeDir, HOST_MANIFEST_FILE);

  fs.writeFileSync(
    hostManifestPath,
    JSON.stringify({
      name: 'com.cheney12138.tab_group_search.updater',
      description: 'test',
      path: path.join(tmpRoot, 'other-dir', 'native-host.sh'),
      type: 'stdio',
      allowed_origins: ['chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/'],
    })
  );
  const wrongBridgeRes = runUpdateSh(['--status', '--json', REPO], {
    TGS_NATIVE_HOST_DIRS: hostProbeDir,
  });
  const wrongBridgeJson = parseJsonSafe(wrongBridgeRes.stdout);
  chk(
    'TGS_NATIVE_HOST_DIRS 指向其他路径时 bridgeInstalled === false',
    wrongBridgeJson?.ok === true && wrongBridgeJson?.bridgeInstalled === false,
    JSON.stringify(wrongBridgeJson)
  );

  fs.writeFileSync(
    hostManifestPath,
    JSON.stringify({
      name: 'com.cheney12138.tab_group_search.updater',
      description: 'test',
      path: NATIVE_HOST_SH,
      type: 'stdio',
      allowed_origins: ['chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/'],
    })
  );
  const rightBridgeRes = runUpdateSh(['--status', '--json', REPO], {
    TGS_NATIVE_HOST_DIRS: hostProbeDir,
  });
  const rightBridgeJson = parseJsonSafe(rightBridgeRes.stdout);
  chk(
    'TGS_NATIVE_HOST_DIRS 指向 <repo>/native-host.sh 时 bridgeInstalled === true',
    rightBridgeJson?.ok === true && rightBridgeJson?.bridgeInstalled === true,
    JSON.stringify(rightBridgeJson)
  );

  // 各运行时下 update.sh --status --json 一致性
  const statusByRuntime = {};
  for (const rt of runtimes) {
    const r = runUpdateSh(['--status', '--json', REPO], {
      TGS_RUNTIME: rt,
      TGS_NATIVE_HOST_DIRS: hostProbeDir,
    });
    const parsed = parseJsonSafe(r.stdout);
    statusByRuntime[rt] = parsed;
    chk(
      `update.sh --status --json (TGS_RUNTIME=${rt}) 成功且版本匹配`,
      r.status === 0 && parsed?.ok === true && parsed?.version === MANIFEST.version && parsed?.bridgeInstalled === true,
      JSON.stringify(parsed)
    );
  }
  if (runtimes.length > 1) {
    const base = statusByRuntime[runtimes[0]];
    const allMatch = runtimes.every((rt) => deepEqual(statusByRuntime[rt], base));
    chk(`update.sh --status --json 在 [${runtimes.join(', ')}] 间输出完全一致`, allMatch);
  }

  // 2. native-host.sh 真实 Native Messaging 协议 + 三运行时回归
  console.log('\n[2] native-host.sh 三运行时 Native Messaging 集成测试');
  const backupKeyOrdersByRt = {};
  const rulesKeyOrdersByRt = {};

  for (const rt of runtimes) {
    const backupDir = path.join(tmpRoot, `备份目录-中文-${rt}`);
    const hostEnv = {
      TGS_RUNTIME: rt,
      TGS_BACKUP_DIR: backupDir,
      TGS_NATIVE_HOST_DIRS: hostProbeDir,
    };

    const ping = callNativeHost({ action: 'ping' }, hostEnv);
    chk(
      `[${rt}] ping 返回 ok:true, bridgeVersion:1, version:${MANIFEST.version}`,
      ping.status === 0 &&
        ping.response?.ok === true &&
        ping.response?.bridgeVersion === 1 &&
        ping.response?.version === MANIFEST.version,
      JSON.stringify(ping.response)
    );

    // backup-append #1 (created)
    const snap1 = {
      format: 'tgs-backup',
      version: 1,
      app: 'tab-group-search',
      exportedAt: '2026-01-01T00:00:00.000Z',
      counts: { groups: 1, rules: 1 },
      data: { groupRules: { dev: ['github.com'] }, note: '中文路径与内容' },
    };
    const app1 = callNativeHost({ action: 'backup-append', snapshot: snap1 }, hostEnv);
    const backupFilePath = path.join(backupDir, 'tab_group_rule_bak.json');
    const backupExists = fs.existsSync(backupFilePath);
    chk(
      `[${rt}] backup-append #1 创建 tab_group_rule_bak.json (totalEntries=1)`,
      app1.response?.ok === true &&
        app1.response?.mode === 'created' &&
        app1.response?.totalEntries === 1 &&
        backupExists,
      JSON.stringify(app1.response)
    );

    const rawBackup1 = fs.readFileSync(backupFilePath, 'utf8');
    const parsedBackup1 = JSON.parse(rawBackup1);
    const topKeys1 = Object.keys(parsedBackup1);
    backupKeyOrdersByRt[rt] = topKeys1;
    chk(
      `[${rt}] backup-append 顶层键序严格为 ${JSON.stringify(BACKUP_KEY_ORDER)}`,
      deepEqual(topKeys1, BACKUP_KEY_ORDER),
      JSON.stringify(topKeys1)
    );

    // backup-append #2 (appended)
    const snap2 = {
      format: 'tgs-backup',
      version: 1,
      app: 'tab-group-search',
      exportedAt: '2026-01-02T00:00:00.000Z',
      counts: { groups: 1, rules: 2 },
      data: { groupRules: { dev: ['github.com', 'npmjs.com'] }, note: '第二次快照' },
    };
    const app2 = callNativeHost({ action: 'backup-append', snapshot: snap2 }, hostEnv);
    chk(
      `[${rt}] backup-append #2 追加成功 (totalEntries=2)`,
      app2.response?.ok === true && app2.response?.mode === 'appended' && app2.response?.totalEntries === 2,
      JSON.stringify(app2.response)
    );

    // backup-read
    const readRes = callNativeHost({ action: 'backup-read' }, hostEnv);
    const readDoc = parseJsonSafe(readRes.response?.content);
    chk(
      `[${rt}] backup-read 返回有效备份且 history.length === 2`,
      readRes.response?.ok === true &&
        !readRes.response?.notFound &&
        readRes.response?.file === 'tab_group_rule_bak.json' &&
        Boolean(readDoc && readDoc.format === 'tgs-backup' && Array.isArray(readDoc.history) && readDoc.history.length === 2),
      readRes.response?.error || `history=${readDoc?.history?.length}`
    );

    // backup-read 大文件容量验证 (> 450000 && <= 850000 字节)
    const padStr = 'x'.repeat(520000);
    const largeDoc = { ...parsedBackup1, data: { ...parsedBackup1.data, pad: padStr } };
    fs.writeFileSync(backupFilePath, JSON.stringify(largeDoc), 'utf8');
    const largeStat = fs.statSync(backupFilePath);
    const largeReadRes = callNativeHost({ action: 'backup-read' }, hostEnv);
    const largeParsed = parseJsonSafe(largeReadRes.response?.content);
    chk(
      `[${rt}] backup-read 支持 ${largeStat.size}B (>450KB 且 <=850KB) 备份文件`,
      largeStat.size > 450000 &&
        largeStat.size <= 850000 &&
        largeReadRes.response?.ok === true &&
        largeParsed?.data?.pad?.length === padStr.length,
      largeReadRes.response?.error || `size=${largeStat.size}`
    );

    // rules-append
    const rulesRes = callNativeHost(
      {
        action: 'rules-append',
        rules: {
          zeta: ['z.example.com'],
          alpha: ['a.example.com'],
        },
      },
      hostEnv
    );
    const rulesFilePath = path.join(backupDir, 'tab-group-rules.json');
    const rulesRaw = fs.existsSync(rulesFilePath) ? fs.readFileSync(rulesFilePath, 'utf8') : '';
    const rulesParsed = parseJsonSafe(rulesRaw);
    const rulesKeys = rulesParsed ? Object.keys(rulesParsed) : [];
    rulesKeyOrdersByRt[rt] = rulesKeys;
    chk(
      `[${rt}] rules-append 写入 tab-group-rules.json 且分组键有序 ["alpha","zeta"]`,
      rulesRes.response?.ok === true &&
        rulesRes.response?.file === 'tab-group-rules.json' &&
        rulesRes.response?.groups === 2 &&
        rulesRes.response?.hosts === 2 &&
        deepEqual(rulesKeys, ['alpha', 'zeta']),
      JSON.stringify({ resp: rulesRes.response, keys: rulesKeys })
    );
  }

  if (runtimes.length > 1) {
    const refBackupKeys = backupKeyOrdersByRt[runtimes[0]];
    const refRulesKeys = rulesKeyOrdersByRt[runtimes[0]];
    chk(
      `跨运行时 (${runtimes.join('/')}) backup-append 顶层键序一致`,
      runtimes.every((rt) => deepEqual(backupKeyOrdersByRt[rt], refBackupKeys))
    );
    chk(
      `跨运行时 (${runtimes.join('/')}) rules-append 排序键一致`,
      runtimes.every((rt) => deepEqual(rulesKeyOrdersByRt[rt], refRulesKeys))
    );
  }

  // 3. .tgs-updater-env 代理优先规则验证
  console.log('\n[3] .tgs-updater-env 代理环境变量优先级');
  const envHostDir = path.join(tmpRoot, 'env-host-test');
  fs.mkdirSync(envHostDir, { recursive: true });
  fs.copyFileSync(NATIVE_HOST_SH, path.join(envHostDir, 'native-host.sh'));
  fs.chmodSync(path.join(envHostDir, 'native-host.sh'), 0o755);
  fs.writeFileSync(path.join(envHostDir, 'manifest.json'), JSON.stringify({ version: '1.0.0' }));
  fs.writeFileSync(
    path.join(envHostDir, '.tgs-updater-env'),
    [
      '# comment line',
      'HTTPS_PROXY="http://from-file-https:9999"',
      "HTTP_PROXY='http://from-file-http:8888'",
      'NON_WHITELIST_SECRET=should_not_export',
      '',
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(envHostDir, 'update.sh'),
    `#!/usr/bin/env bash
printf '{"ok":true,"updated":false,"prevVersion":"1.0.0","newVersion":"1.0.0","sha":"","message":"HTTPS=%s|HTTP=%s|BAD=%s|FROM_FILE=%s"}\\n' \\
  "\${HTTPS_PROXY:-}" "\${HTTP_PROXY:-}" "\${NON_WHITELIST_SECRET:-}" "\${TGS_PROXY_FROM_ENV_FILE:-}"
`
  );
  fs.chmodSync(path.join(envHostDir, 'update.sh'), 0o755);

  const envRes = callNativeHost(
    { action: 'update' },
    {
      HTTPS_PROXY: 'http://already-set:1234',
      HTTP_PROXY: '',
      NON_WHITELIST_SECRET: '',
      TGS_PROXY_FROM_ENV_FILE: '',
    },
    path.join(envHostDir, 'native-host.sh')
  );
  chk(
    'native-host.sh load_updater_env 保留已设置的 HTTPS_PROXY 且不标记 TGS_PROXY_FROM_ENV_FILE（忽略非白名单键）',
    envRes.response?.ok === true &&
      envRes.response?.message === 'HTTPS=http://already-set:1234|HTTP=http://from-file-http:8888|BAD=|FROM_FILE=',
    envRes.response?.message || JSON.stringify(envRes.response)
  );

  // 进程环境无代理时，native-host.sh load_updater_env 注入代理并设置 TGS_PROXY_FROM_ENV_FILE=1
  const envFromFileRes = callNativeHost(
    { action: 'update' },
    {
      HTTPS_PROXY: '',
      HTTP_PROXY: '',
      ALL_PROXY: '',
      https_proxy: '',
      http_proxy: '',
      all_proxy: '',
      TGS_PROXY_FROM_ENV_FILE: '',
    },
    path.join(envHostDir, 'native-host.sh')
  );
  chk(
    'native-host.sh load_updater_env 从 .tgs-updater-env 注入代理时设置 TGS_PROXY_FROM_ENV_FILE=1',
    envFromFileRes.response?.ok === true &&
      envFromFileRes.response?.message === 'HTTPS=http://from-file-https:9999|HTTP=http://from-file-http:8888|BAD=|FROM_FILE=1',
    envFromFileRes.response?.message || JSON.stringify(envFromFileRes.response)
  );

  // 验证 update.sh 自身的 load_updater_env_if_needed
  const envUpdDir = path.join(tmpRoot, 'env-update-test');
  const fakeBinDir = path.join(tmpRoot, 'fake-bin');
  const capturedEnvFile = path.join(tmpRoot, 'captured-curl-env.txt');
  fs.mkdirSync(envUpdDir, { recursive: true });
  fs.mkdirSync(fakeBinDir, { recursive: true });
  fs.copyFileSync(UPDATE_SH, path.join(envUpdDir, 'update.sh'));
  fs.chmodSync(path.join(envUpdDir, 'update.sh'), 0o755);
  fs.writeFileSync(path.join(envUpdDir, 'manifest.json'), JSON.stringify({ version: '1.0.0' }));
  fs.writeFileSync(
    path.join(envUpdDir, '.tgs-updater-env'),
    'HTTPS_PROXY="http://from-file-https:9999"\nHTTP_PROXY=\'http://from-file-http:8888\'\nNON_WHITELIST_SECRET=nope\n'
  );
  fs.writeFileSync(
    path.join(fakeBinDir, 'curl'),
    `#!/usr/bin/env bash
printf 'HTTPS=%s|HTTP=%s|BAD=%s' "\${HTTPS_PROXY:-}" "\${HTTP_PROXY:-}" "\${NON_WHITELIST_SECRET:-}" > "${capturedEnvFile}"
printf '{"version":"1.0.0"}\\n'
`
  );
  fs.chmodSync(path.join(fakeBinDir, 'curl'), 0o755);

  spawnSync('bash', [path.join(envUpdDir, 'update.sh'), '--check', '--json', envUpdDir], {
    cwd: envUpdDir,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${fakeBinDir}:${process.env.PATH || ''}`,
      HTTPS_PROXY: 'http://already-set:4321',
      HTTP_PROXY: '',
      NON_WHITELIST_SECRET: '',
      TGS_PROXY_FROM_ENV_FILE: '',
    },
  });
  const capturedEnv = fs.existsSync(capturedEnvFile) ? fs.readFileSync(capturedEnvFile, 'utf8') : '';
  chk(
    'update.sh load_updater_env_if_needed 保留已设置的 HTTPS_PROXY 并加载未设置的 HTTP_PROXY',
    capturedEnv === 'HTTPS=http://already-set:4321|HTTP=http://from-file-http:8888|BAD=',
    capturedEnv || '(未捕获到 curl 调用)'
  );

  // 4. 失效 .tgs-updater-env 代理级联回退回归验证（实时系统代理优先 + 直连兜底 + 显式终端代理优先）
  console.log('\n[4] 失效 .tgs-updater-env 代理级联与实时系统代理回归');
  const cascadeDir = path.join(tmpRoot, 'cascade-test');
  const cascadeBin = path.join(tmpRoot, 'cascade-bin');
  const curlCallsLog = path.join(tmpRoot, 'cascade-curl.log');
  fs.mkdirSync(cascadeDir, { recursive: true });
  fs.mkdirSync(cascadeBin, { recursive: true });
  fs.copyFileSync(UPDATE_SH, path.join(cascadeDir, 'update.sh'));
  fs.chmodSync(path.join(cascadeDir, 'update.sh'), 0o755);
  fs.writeFileSync(path.join(cascadeDir, 'manifest.json'), JSON.stringify({ version: '1.0.0' }));
  fs.writeFileSync(path.join(cascadeDir, '.tgs-updater-env'), 'HTTPS_PROXY=http://127.0.0.1:1\n');

  fs.writeFileSync(
    path.join(cascadeBin, 'scutil'),
    `#!/usr/bin/env bash
if [[ "\${FAKE_SCUTIL_MODE:-on}" == "on" ]]; then
  cat <<'EOF'
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7892
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7892
  HTTPSProxy : 127.0.0.1
}
EOF
else
  cat <<'EOF'
<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
}
EOF
fi
`
  );
  fs.chmodSync(path.join(cascadeBin, 'scutil'), 0o755);

  fs.writeFileSync(
    path.join(cascadeBin, 'curl'),
    `#!/usr/bin/env bash
has_noproxy=0
url=""
for arg in "$@"; do
  [[ "$arg" == "--noproxy" ]] && has_noproxy=1
  [[ "$arg" == http* ]] && url="$arg"
done
printf '%s|HTTPS=%s|ALL=%s|NOPROXY=%s\\n' "$url" "\${HTTPS_PROXY:-}" "\${ALL_PROXY:-}" "$has_noproxy" >> "${curlCallsLog}"
if [[ "\${HTTPS_PROXY:-}" == "http://127.0.0.1:1" || "\${HTTPS_PROXY:-}" == "http://explicit-dead:2" ]]; then
  exit 7
fi
if [[ "\${FAKE_CURL_REQUIRE_DIRECT:-0}" == "1" && ( -n "\${HTTPS_PROXY:-}" || "$has_noproxy" != "1" ) ]]; then
  exit 7
fi
if [[ "$url" == *"manifest.json" ]]; then
  printf '{"version":"2.0.0"}\\n'
else
  printf '{"sha":"abcdef1234567"}\\n'
fi
`
  );
  fs.chmodSync(path.join(cascadeBin, 'curl'), 0o755);

  // 4a. TGS_PROXY_FROM_ENV_FILE=1 + 死代理 127.0.0.1:1 -> 优先命中实时 scutil (7892)，零阻塞
  if (process.platform === 'darwin') {
    fs.writeFileSync(curlCallsLog, '');
    const scutilFirstRes = spawnSync('bash', [path.join(cascadeDir, 'update.sh'), '--check', '--json', cascadeDir], {
      cwd: cascadeDir,
      encoding: 'utf8',
      env: {
        HOME: tmpRoot,
        USER: process.env.USER || 'test',
        PATH: `${cascadeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        HTTPS_PROXY: 'http://127.0.0.1:1',
        TGS_PROXY_FROM_ENV_FILE: '1',
        FAKE_SCUTIL_MODE: 'on',
      },
    });
    const scutilFirstJson = parseJsonSafe(scutilFirstRes.stdout);
    const scutilFirstCalls = fs.readFileSync(curlCallsLog, 'utf8').trim().split('\n').filter(Boolean);
    chk(
      'TGS_PROXY_FROM_ENV_FILE=1 且缓存代理失效时优先使用实时 scutil 代理 (7892) 并锁定后续请求',
      scutilFirstRes.status === 0 &&
        scutilFirstJson?.ok === true &&
        scutilFirstJson?.remoteVersion === '2.0.0' &&
        scutilFirstCalls.length === 2 &&
        scutilFirstCalls[0].includes('HTTPS=http://127.0.0.1:7892|') &&
        scutilFirstCalls[1].includes('HTTPS=http://127.0.0.1:7892|'),
      JSON.stringify({ json: scutilFirstJson, calls: scutilFirstCalls })
    );
  }

  // 4b. 系统代理关闭 + 缓存死代理 -> 自动回退 direct (--noproxy *) 并成功
  fs.writeFileSync(curlCallsLog, '');
  const directFallbackRes = spawnSync('bash', [path.join(cascadeDir, 'update.sh'), '--check', '--json', cascadeDir], {
    cwd: cascadeDir,
    encoding: 'utf8',
    env: {
      HOME: tmpRoot,
      USER: process.env.USER || 'test',
      PATH: `${cascadeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HTTPS_PROXY: 'http://127.0.0.1:1',
      TGS_PROXY_FROM_ENV_FILE: '1',
      FAKE_SCUTIL_MODE: 'off',
      FAKE_CURL_REQUIRE_DIRECT: '1',
    },
  });
  const directFallbackJson = parseJsonSafe(directFallbackRes.stdout);
  const directCalls = fs.readFileSync(curlCallsLog, 'utf8').trim().split('\n').filter(Boolean);
  chk(
    '缓存代理失效且无系统代理时自动回退 direct (--noproxy *) 并保持直连用于后续 API 请求',
    directFallbackRes.status === 0 &&
      directFallbackJson?.ok === true &&
      directFallbackJson?.remoteVersion === '2.0.0' &&
      directCalls.length === 3 &&
      directCalls[0].includes('HTTPS=http://127.0.0.1:1|') &&
      directCalls[1].includes('HTTPS=|ALL=|NOPROXY=1') &&
      directCalls[2].includes('HTTPS=|ALL=|NOPROXY=1'),
    JSON.stringify({ json: directFallbackJson, calls: directCalls })
  );

  // 4c. 显式终端代理优先于 scutil 与 .tgs-updater-env，并在失效时再回退到可用路由
  fs.writeFileSync(curlCallsLog, '');
  const explicitRes = spawnSync('bash', [path.join(cascadeDir, 'update.sh'), '--check', '--json', cascadeDir], {
    cwd: cascadeDir,
    encoding: 'utf8',
    env: {
      HOME: tmpRoot,
      USER: process.env.USER || 'test',
      PATH: `${cascadeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HTTPS_PROXY: 'http://explicit-dead:2',
      FAKE_SCUTIL_MODE: 'off',
      FAKE_CURL_REQUIRE_DIRECT: '1',
    },
  });
  const explicitJson = parseJsonSafe(explicitRes.stdout);
  const explicitCalls = fs.readFileSync(curlCallsLog, 'utf8').trim().split('\n').filter(Boolean);
  chk(
    '显式终端代理（无 TGS_PROXY_FROM_ENV_FILE）最先尝试并在失败后依次回退至可用路由',
    explicitRes.status === 0 &&
      explicitJson?.ok === true &&
      explicitCalls.length >= 3 &&
      explicitCalls[0].includes('HTTPS=http://explicit-dead:2|') &&
      explicitCalls[explicitCalls.length - 1].includes('HTTPS=|ALL=|NOPROXY=1'),
    JSON.stringify({ json: explicitJson, calls: explicitCalls })
  );

  // 4d. Darwin do_auto 在 plist 中写入 TGS_PROXY_FROM_ENV_FILE=1
  if (process.platform === 'darwin') {
    const autoHome = path.join(tmpRoot, 'auto-home');
    fs.mkdirSync(autoHome, { recursive: true });
    fs.writeFileSync(path.join(cascadeBin, 'launchctl'), '#!/usr/bin/env bash\nexit 0\n');
    fs.chmodSync(path.join(cascadeBin, 'launchctl'), 0o755);
    const autoRes = spawnSync('bash', [path.join(cascadeDir, 'update.sh'), '--auto', '--json', cascadeDir], {
      cwd: cascadeDir,
      encoding: 'utf8',
      env: {
        HOME: autoHome,
        USER: process.env.USER || 'test',
        PATH: `${cascadeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        HTTPS_PROXY: 'http://127.0.0.1:7890',
      },
    });
    const plistPath = path.join(autoHome, 'Library', 'LaunchAgents', 'com.cheney12138.tab-group-search.updater.plist');
    const plistContent = fs.existsSync(plistPath) ? fs.readFileSync(plistPath, 'utf8') : '';
    chk(
      'update.sh --auto 生成的 launchd plist 包含 TGS_PROXY_FROM_ENV_FILE=1',
      autoRes.status === 0 &&
        plistContent.includes('<key>HTTPS_PROXY</key><string>http://127.0.0.1:7890</string>') &&
        plistContent.includes('<key>TGS_PROXY_FROM_ENV_FILE</key><string>1</string>'),
      autoRes.stdout.trim()
    );
  }
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log(`\n结果: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
