// End-to-end verification for ShellPilot interactive TUI console, background daemon lifecycle,
// MCP hot-reload without restarting daemon, reverse proxy template generation, and install.sh.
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
  const res = spawnSync(BIN, args, {
    input,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    timeout: 30000,
  });
  return res;
}

async function main() {
  assert.ok(fs.existsSync(BIN), `Binary not found: ${BIN}`);

  // 0. Syntax & offline check of install.sh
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
    console.log('✓ [1/5] install.sh syntax & offline install passed');
  } finally {
    fs.rmSync(offlineInstallDir, { recursive: true, force: true });
    fs.rmSync(offlineDataDir, { recursive: true, force: true });
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-tui-e2e-'));
  const port = await freePort();

  try {
    // 1. Run 5-step interactive setup wizard via `setup`
    const wizardInput = [
      'demo_admin',             // username
      'SuperPass#2026',         // password
      'SuperPass#2026',         // confirm password
      '1',                      // 127.0.0.1 reverse proxy mode
      String(port),             // port
      'n',                      // skip 2FA
      'y',                      // enable MCP
      '2',                      // auto mode
      'https://sp.example.invalid', // manual remote domain
      '',                       // end domain input
    ].join('\n') + '\n';

    const wiz = runCli(['--data', dataDir, 'setup'], wizardInput);
    assert.equal(wiz.status, 0, `wizard exited ${wiz.status}:\n${wiz.stdout}\n${wiz.stderr}`);
    assert.ok(wiz.stdout.includes('配置完成'), 'wizard should print completion summary');
    assert.ok(wiz.stdout.includes('https://sp.example.invalid/'), 'wizard should output manual domain MCP config');

    // Verify background daemon started and /api/health responds 200
    const health = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true, 'daemon health check should succeed');
    console.log('✓ [2/5] TUI 5-step quick setup wizard + auto background daemon start passed');

    // 2. Verify interactive menu [6] MCP config output & [7] reverse proxy templates
    const menuViewInput = [
      '6',   // view MCP config
      '1',   // pick first manual domain (https://sp.example.invalid)
      '1',   // Streamable HTTP
      '1',   // JSON
      '7',   // reverse proxy template
      '1',   // Nginx
      '',    // default host from allowlist
      '7',   // reverse proxy template again
      '2',   // Caddy
      '',    // default host
      '0',   // exit
    ].join('\n') + '\n';

    const viewRes = runCli(['--data', dataDir, 'menu'], menuViewInput);
    assert.equal(viewRes.status, 0, `menu view failed:\n${viewRes.stdout}\n${viewRes.stderr}`);
    assert.ok(viewRes.stdout.includes('● 运行中'), 'dashboard should detect running daemon');
    assert.ok(viewRes.stdout.includes('https://sp.example.invalid/'), 'menu [6] should render manual domain URL');
    assert.ok(viewRes.stdout.includes(`proxy_pass http://127.0.0.1:${port};`), 'Nginx template should include port');
    assert.ok(viewRes.stdout.includes('proxy_buffering off;'), 'Nginx template should disable buffering for SSE');
    assert.ok(viewRes.stdout.includes(`reverse_proxy 127.0.0.1:${port}`), 'Caddy template should include port');
    console.log('✓ [3/5] TUI dashboard status + MCP config viewer + Nginx/Caddy templates passed');

    // 3. Test live hot-reload WITHOUT restarting daemon:
    // Read old prefix/token, rotate prefix + add second domain through TUI [5],
    // then immediately hit the live running daemon!
    const beforeAuth = JSON.parse(fs.readFileSync(path.join(dataDir, 'mcp-http-auth.json'), 'utf8'));
    const oldPrefix = beforeAuth.pathPrefix;
    const oldToken = beforeAuth.token;

    // Confirm old prefix works right now
    const initPayload = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    const rOldOk = await fetch(`http://127.0.0.1:${port}/${oldPrefix}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${oldToken}`,
      },
      body: initPayload,
    });
    assert.equal(rOldOk.status, 200, `old prefix should work before rotation, got ${rOldOk.status}`);

    // Use TUI menu [5] to add https://mcp2.example.invalid and rotate prefix [5]
    const hotInput = [
      '5',                          // MCP menu
      '3',                          // add domain
      'https://mcp2.example.invalid',
      '5',                          // rotate prefix only
      'y',                          // confirm rotation
      '0',                          // back to main menu
      '0',                          // exit
    ].join('\n') + '\n';
    const hotRes = runCli(['--data', dataDir, 'menu'], hotInput);
    assert.equal(hotRes.status, 0, `hot rotate failed:\n${hotRes.stdout}\n${hotRes.stderr}`);

    const afterAuth = JSON.parse(fs.readFileSync(path.join(dataDir, 'mcp-http-auth.json'), 'utf8'));
    assert.notEqual(afterAuth.pathPrefix, oldPrefix, 'prefix should have rotated');
    assert.ok(afterAuth.allowedDomains.includes('https://mcp2.example.invalid'), 'second domain should be saved');

    // Without restarting daemon: old prefix MUST immediately 404, new prefix MUST immediately 200!
    const rOldGone = await fetch(`http://127.0.0.1:${port}/${oldPrefix}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${oldToken}`,
      },
      body: initPayload,
    });
    assert.equal(rOldGone.status, 404, `old prefix should immediately 404 after hot-reload, got ${rOldGone.status}`);

    const rNewOk = await fetch(`http://127.0.0.1:${port}/${afterAuth.pathPrefix}/mcp`, {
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
    console.log('✓ [4/5] Live MCP hot-reload (domain add + prefix rotation without restart) passed');

    // 4. Stop background daemon cleanly via TUI [2] -> [2]
    const stopRes = runCli(['--data', dataDir, 'menu'], '2\n4\n2\n0\n0\n');
    assert.equal(stopRes.status, 0, `stop via menu failed:\n${stopRes.stdout}\n${stopRes.stderr}`);
    assert.ok(!fs.existsSync(path.join(dataDir, 'shellpilot.pid')), 'PID file should be cleaned after stop');

    let reachable = true;
    try {
      await fetch(`http://127.0.0.1:${port}/api/health`);
    } catch {
      reachable = false;
    }
    assert.equal(reachable, false, 'stopped daemon should no longer listen');
    console.log('✓ [5/5] TUI log viewer + clean daemon stop passed');
  } finally {
    // Safety cleanup in case anything failed mid-test
    runCli(['--data', dataDir, 'stop']);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
