// End-to-end verification for ShellPilot interactive TUI console:
// - install.sh syntax & offline install
// - 5-step setup wizard + background daemon lifecycle
// - MCP config viewer + Nginx/Caddy reverse proxy templates
// - Live MCP hot-reload without restarting daemon
// - Host management (add password & key hosts, list, MCP scope, delete)
// - Encrypted .spex & plain .json backup export + import
// - Remote Web session export guard (nativeSave=false, /api/export/save 403, /api/export 200)
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = process.env.SHELLPILOT_BIN || path.join(ROOT, 'server-rs', 'target', 'debug', 'shellpilot-server');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

function runCli(args, input = '') {
  return spawnSync(BIN, args, {
    input,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    timeout: 30000,
  });
}

function req(url, opts = {}) {
  return fetch(url, {
    ...opts,
    headers: { connection: 'close', ...(opts.headers || {}) },
  });
}

async function main() {
  assert.ok(fs.existsSync(BIN), `Binary not found: ${BIN}`);

  // 1. Syntax & offline check of install.sh
  execFileSync('bash', ['-n', path.join(ROOT, 'install.sh')]);
  const offlineInstallDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-install-bin-'));
  const offlineDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-install-data-'));
  try {
    const inst = spawnSync('bash', [path.join(ROOT, 'install.sh')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        SHELLPILOT_BIN_FILE: BIN,
        SHELLPILOT_INSTALL_DIR: offlineInstallDir,
        SHELLPILOT_DATA_DIR: offlineDataDir,
        SHELLPILOT_NO_MENU: '1',
      },
      timeout: 15000,
    });
    assert.equal(inst.status, 0, `install.sh failed:\n${inst.stdout}\n${inst.stderr}`);
    assert.ok(fs.existsSync(path.join(offlineInstallDir, 'shellpilot')), 'installed binary missing');
    console.log('✓ [1/7] install.sh syntax & offline install passed');
  } finally {
    fs.rmSync(offlineInstallDir, { recursive: true, force: true });
    fs.rmSync(offlineDataDir, { recursive: true, force: true });
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-tui-e2e-'));
  const dataDirImport = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-tui-import-'));
  const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-tui-fix-'));
  const port = await freePort();

  try {
    // 2. Run 5-step interactive setup wizard via `setup`
    const wizardInput = [
      'demo_admin',
      'SuperPass#2026',
      'SuperPass#2026',
      '1',
      String(port),
      'n',
      'y',
      '2',
      'https://sp.example.invalid',
      '',
    ].join('\n') + '\n';

    const wiz = runCli(['--data', dataDir, 'setup'], wizardInput);
    assert.equal(wiz.status, 0, `wizard exited ${wiz.status}:\n${wiz.stdout}\n${wiz.stderr}`);
    assert.ok(wiz.stdout.includes('配置完成'), 'wizard should print completion summary');
    assert.ok(wiz.stdout.includes('https://sp.example.invalid/'), 'wizard should output manual domain MCP config');

    const health = await req(`http://127.0.0.1:${port}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true, 'daemon health check should succeed');
    console.log('✓ [2/7] TUI 5-step quick setup wizard + auto background daemon start passed');

    // 3. Verify interactive menu [6] MCP config output & [8] reverse proxy templates
    const menuViewInput = [
      '6', '1', '1', '1',
      '8', '1', '',
      '8', '2', '',
      '0',
    ].join('\n') + '\n';

    const viewRes = runCli(['--data', dataDir, 'menu'], menuViewInput);
    assert.equal(viewRes.status, 0, `menu view failed:\n${viewRes.stdout}\n${viewRes.stderr}`);
    assert.ok(viewRes.stdout.includes('● 运行中'), 'dashboard should detect running daemon');
    assert.ok(viewRes.stdout.includes('https://sp.example.invalid/'), 'menu [6] should render manual domain URL');
    assert.ok(viewRes.stdout.includes(`proxy_pass http://127.0.0.1:${port};`), 'Nginx template should include port');
    assert.ok(viewRes.stdout.includes('proxy_buffering off;'), 'Nginx template should disable buffering for SSE');
    assert.ok(viewRes.stdout.includes(`reverse_proxy 127.0.0.1:${port}`), 'Caddy template should include port');
    console.log('✓ [3/7] TUI dashboard status + MCP config viewer + Nginx/Caddy templates passed');

    // 4. Test live hot-reload WITHOUT restarting daemon
    const beforeAuth = JSON.parse(fs.readFileSync(path.join(dataDir, 'mcp-http-auth.json'), 'utf8'));
    const oldPrefix = beforeAuth.pathPrefix;
    const oldToken = beforeAuth.token;

    const initPayload = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    const rOldOk = await req(`http://127.0.0.1:${port}/${oldPrefix}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${oldToken}`,
      },
      body: initPayload,
    });
    assert.equal(rOldOk.status, 200, `old prefix should work before rotation, got ${rOldOk.status}`);

    const hotInput = [
      '5', '3', 'https://mcp2.example.invalid',
      '5', 'y',
      '0', '0',
    ].join('\n') + '\n';
    const hotRes = runCli(['--data', dataDir, 'menu'], hotInput);
    assert.equal(hotRes.status, 0, `hot rotate failed:\n${hotRes.stdout}\n${hotRes.stderr}`);

    const afterAuth = JSON.parse(fs.readFileSync(path.join(dataDir, 'mcp-http-auth.json'), 'utf8'));
    assert.notEqual(afterAuth.pathPrefix, oldPrefix, 'prefix should have rotated');
    assert.ok(afterAuth.allowedDomains.includes('https://mcp2.example.invalid'), 'second domain should be saved');

    const rOldGone = await req(`http://127.0.0.1:${port}/${oldPrefix}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${oldToken}`,
      },
      body: initPayload,
    });
    assert.equal(rOldGone.status, 404, `old prefix should immediately 404 after hot-reload, got ${rOldGone.status}`);

    const rNewOk = await req(`http://127.0.0.1:${port}/${afterAuth.pathPrefix}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${afterAuth.token}`,
        host: 'mcp2.example.invalid',
        'x-forwarded-proto': 'https',
      },
      body: initPayload,
    });
    assert.equal(rNewOk.status, 200, `new prefix + new domain should immediately 200 via hot-reload, got ${rNewOk.status}`);
    console.log('✓ [4/7] Live MCP hot-reload (domain add + prefix rotation without restart) passed');

    // 5. Test TUI [7] Host management (add password host + add key host + list + MCP scope)
    const dummyKeyPath = path.join(fixtureDir, 'demo_id_ed25519');
    fs.writeFileSync(dummyKeyPath, '-----BEGIN OPENSSH PRIVATE KEY-----\nDEMO_FIXTURE_KEY\n-----END OPENSSH PRIVATE KEY-----\n');

    const hostAddInput = [
      '7',
      // Add host 1 (password)
      '2', 'tokyo-demo', '192.0.2.10', '2222', 'ops', '1', 'SshDemoPass!', 'prod',
      // Add host 2 (key content embedded)
      '2', 'osaka-key', '192.0.2.20', '22', 'root', '2', dummyKeyPath, '1', '', 'backup',
      // List hosts
      '1',
      // Scope MCP to host 1 only, then back to all
      '4', '2', '1',
      '4', '1',
      '0', '0',
    ].join('\n') + '\n';

    const hostRes = runCli(['--data', dataDir, 'menu'], hostAddInput);
    assert.equal(hostRes.status, 0, `host management failed:\n${hostRes.stdout}\n${hostRes.stderr}`);
    assert.ok(hostRes.stdout.includes('tokyo-demo'), 'list should show tokyo-demo');
    assert.ok(hostRes.stdout.includes('osaka-key'), 'list should show osaka-key');

    // Login as remote Web session to verify daemon refreshed st.hosts AND remote export guard works
    const loginRes = await req(`http://127.0.0.1:${port}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'demo_admin', password: 'SuperPass#2026' }),
    });
    assert.equal(loginRes.status, 200, 'remote login should succeed');
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie.startsWith('sp_session='), 'should receive sp_session cookie');

    const liveHosts = await req(`http://127.0.0.1:${port}/api/hosts`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(liveHosts.length, 2, 'live running daemon should immediately serve 2 newly added hosts');

    const preview = await req(`http://127.0.0.1:${port}/api/export/preview`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(preview.nativeSave, false, 'remote browser session must NEVER trigger host nativeSave dialog');
    assert.equal(preview.counts.hosts, 2, 'export preview should see 2 hosts');

    const saveForbidden = await req(`http://127.0.0.1:${port}/api/export/save`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ password: '', sections: { hosts: true } }),
    });
    assert.equal(saveForbidden.status, 403, 'remote browser session calling /api/export/save must be rejected 403');

    const webDownload = await req(`http://127.0.0.1:${port}/api/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ password: '', sections: { hosts: true } }),
    });
    assert.equal(webDownload.status, 200, 'remote browser session downloading via /api/export must succeed');
    console.log('✓ [5/7] TUI host management (password/key/MCP scope) + remote Web export guard passed');

    // 6. Test TUI [7] encrypted .spex & plain .json export, host delete, and .spex import into fresh dir
    const spexPath = path.join(fixtureDir, 'backup.spex');
    const jsonPath = path.join(fixtureDir, 'backup.json');
    const exportDelInput = [
      '7',
      // Export encrypted .spex
      '6', '1', 'Backup#Pass99', 'Backup#Pass99', spexPath,
      // Export plain .json
      '6', '1', '', jsonPath,
      // Delete host #1 (tokyo-demo)
      '3', '1', 'y',
      '0', '0',
    ].join('\n') + '\n';
    const expRes = runCli(['--data', dataDir, 'menu'], exportDelInput);
    assert.equal(expRes.status, 0, `export/delete failed:\n${expRes.stdout}\n${expRes.stderr}`);
    assert.ok(fs.existsSync(spexPath), '.spex backup file should exist');
    assert.ok(fs.readFileSync(spexPath).subarray(0, 8).toString('ascii') === 'SPEXPT01', '.spex magic header');
    assert.ok(fs.existsSync(jsonPath), '.json backup file should exist');
    const plainParsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    assert.equal(plainParsed.hosts.length, 2, 'exported json should contain 2 hosts');

    const remainingHosts = JSON.parse(fs.readFileSync(path.join(dataDir, 'hosts.json'), 'utf8'));
    assert.equal(remainingHosts.length, 1, 'deleting host 1 should leave 1 host');

    // Import encrypted .spex into fresh dataDirImport (test wrong password retry then right password)
    const importInput = [
      '7',
      '5',
      spexPath,
      'WrongPass',
      'Backup#Pass99',
      '1',   // all sections
      '1',   // merge mode
      '0', '0',
    ].join('\n') + '\n';
    const impRes = runCli(['--data', dataDirImport, 'menu'], importInput);
    assert.equal(impRes.status, 0, `import failed:\n${impRes.stdout}\n${impRes.stderr}`);
    const importedHosts = JSON.parse(fs.readFileSync(path.join(dataDirImport, 'hosts.json'), 'utf8'));
    assert.equal(importedHosts.length, 2, 'imported dataDir should contain both hosts');
    assert.ok(importedHosts.some((h) => h.name === 'tokyo-demo' && h.port === 2222));
    assert.ok(importedHosts.some((h) => h.name === 'osaka-key' && h.keyContent?.includes('DEMO_FIXTURE_KEY')));
    console.log('✓ [6/7] TUI encrypted .spex & plain .json export, host delete, and .spex import passed');

    // 7. Stop background daemon cleanly via TUI [2] -> [2]
    const stopRes = runCli(['--data', dataDir, 'menu'], '2\n4\n2\n0\n0\n');
    assert.equal(stopRes.status, 0, `stop via menu failed:\n${stopRes.stdout}\n${stopRes.stderr}`);
    assert.ok(!fs.existsSync(path.join(dataDir, 'shellpilot.pid')), 'PID file should be cleaned after stop');

    let reachable = true;
    try {
      await req(`http://127.0.0.1:${port}/api/health`);
    } catch {
      reachable = false;
    }
    assert.equal(reachable, false, 'stopped daemon should no longer listen');
    console.log('✓ [7/7] TUI log viewer + clean daemon stop passed');
  } finally {
    runCli(['--data', dataDir, 'stop']);
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(dataDirImport, { recursive: true, force: true });
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
