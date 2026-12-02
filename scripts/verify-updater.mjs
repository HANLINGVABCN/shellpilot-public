// End-to-end verification of the ShellPilot updater engine:
// 1. /api/update/status & /api/update/check against local mock GitHub Releases API
// 2. Rejects tampered binary when SHA256SUMS.txt does not match (original binary untouched)
// 3. Valid SHA256 + ELF self-replace succeeds via /api/update/apply on a disposable binary copy
// 4. CLI `update --check` & TUI `[9] -> [1]` check flow
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIG_BIN = process.env.SHELLPILOT_BIN || path.join(ROOT, 'server-rs', 'target', 'debug', 'shellpilot-server');

function runAsync(bin, args, { input = '', env = process.env, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      reject(new Error(`Process timed out after ${timeoutMs}ms: ${args.join(' ')}`));
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ status: code, stdout, stderr }); });
    if (input) child.stdin.write(input);
    child.stdin.end();
  });
}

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

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function waitHealth(port, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.ok) return await r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Health check timed out on port ${port}`);
}

async function main() {
  assert.ok(fs.existsSync(ORIG_BIN), `Binary not found: ${ORIG_BIN}`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-updater-e2e-'));
  const binCopy = path.join(work, 'shellpilot-copy');
  const dataDir = path.join(work, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(ORIG_BIN, binCopy);
  fs.chmodSync(binCopy, 0o755);

  const assetName = process.arch === 'arm64' ? 'shellpilot-linux-arm64' : 'shellpilot-linux-x86_64';
  const fakeNewElf = Buffer.concat([Buffer.from('\x7fELF'), Buffer.from('SHELLPILOT_MOCK_NEW_BINARY_9_9_9')]);
  const validHash = sha256(fakeNewElf);
  let serveBadHash = true;
  let mockTag = 'build-20261203-v9.9.9';

  const mockPort = await freePort();
  const mockServer = http.createServer((req, res) => {
    if (req.url === '/releases/latest') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        tag_name: mockTag,
        name: `ShellPilot ${mockTag}`,
        published_at: '2026-12-03T00:00:00Z',
        html_url: `http://127.0.0.1:${mockPort}/release-page`,
        body: '### 测试更新说明\n- 新增一键更新校验测试',
        assets: [
          {
            name: assetName,
            size: fakeNewElf.length,
            browser_download_url: `http://127.0.0.1:${mockPort}/download/${assetName}`,
          },
          {
            name: 'SHA256SUMS.txt',
            size: 120,
            browser_download_url: `http://127.0.0.1:${mockPort}/download/SHA256SUMS.txt`,
          },
        ],
      }));
      return;
    }
    if (req.url === '/download/SHA256SUMS.txt') {
      const h = serveBadHash ? '0'.repeat(64) : validHash;
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`${h}  ${assetName}\n`);
      return;
    }
    if (req.url === `/download/${assetName}`) {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(fakeNewElf.length) });
      res.end(fakeNewElf);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolve) => mockServer.listen(mockPort, '127.0.0.1', resolve));
  const envWithMock = {
    ...process.env,
    NO_COLOR: '1',
    SHELLPILOT_UPDATE_API_URL: `http://127.0.0.1:${mockPort}/releases/latest`,
  };

  let proc = null;
  try {
    // 1. CLI `update --check` & TUI `[9] -> [1]`
    const cliCheck = await runAsync(binCopy, ['--data', dataDir, 'update', '--check'], {
      env: envWithMock,
    });
    assert.equal(cliCheck.status, 0, `cli update --check failed: ${cliCheck.stderr}`);
    assert.ok(cliCheck.stdout.includes('9.9.9'), 'CLI should report mock 9.9.9 version');

    const tuiCheck = await runAsync(binCopy, ['--data', dataDir, 'menu'], {
      input: '9\n1\nn\n0\n',
      env: envWithMock,
    });
    assert.equal(tuiCheck.status, 0, `TUI update check failed: ${tuiCheck.stderr}`);
    assert.ok(tuiCheck.stdout.includes('v9.9.9'), 'TUI should display newer v9.9.9');
    assert.ok(tuiCheck.stdout.includes('新增一键更新校验测试'), 'TUI should display release notes');
    console.log('✓ [1/4] CLI `update --check` and TUI `[9]` version/notes check passed');

    // 2. Start disposable server copy and test HTTP /api/update/* endpoints
    const srvPort = await freePort();
    proc = spawn(binCopy, ['--data', dataDir, 'serve', '--bind', '127.0.0.1', '--port', String(srvPort)], {
      env: envWithMock,
      stdio: 'ignore',
    });
    const health = await waitHealth(srvPort);
    assert.equal(health.ok, true);
    assert.ok(typeof health.version === 'string' && health.version.length >= 5, 'health should include version');

    const st0 = await fetch(`http://127.0.0.1:${srvPort}/api/update/status`).then((r) => r.json());
    assert.equal(st0.strategy, 'self_replace');
    assert.equal(st0.assetName, assetName);

    // 3. Test SHA256 mismatch MUST abort and keep binCopy untouched
    const chkBad = await fetch(`http://127.0.0.1:${srvPort}/api/update/check`, { method: 'POST' }).then((r) => r.json());
    assert.equal(chkBad.ok, true);
    assert.equal(chkBad.result.hasUpdate, true);
    assert.equal(chkBad.result.latestVersion, '9.9.9');

    const origHash = sha256(fs.readFileSync(binCopy));
    const applyBad = await fetch(`http://127.0.0.1:${srvPort}/api/update/apply`, { method: 'POST' }).then((r) => r.json());
    assert.equal(applyBad.ok, true);

    let badFinal = null;
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 150));
      badFinal = await fetch(`http://127.0.0.1:${srvPort}/api/update/status`).then((r) => r.json());
      if (badFinal.state === 'error') break;
    }
    assert.equal(badFinal.state, 'error', 'tampered SHA256 must fail into error state');
    assert.ok(badFinal.error.includes('SHA256'), `expected SHA256 error, got ${badFinal.error}`);
    assert.equal(sha256(fs.readFileSync(binCopy)), origHash, 'binary must remain untouched after SHA256 mismatch');
    console.log('✓ [2/4] HTTP /api/update/check & mandatory SHA256 tamper rejection passed');

    // 4. Test valid SHA256 self-replace atomically swaps binCopy
    serveBadHash = false;
    const chkGood = await fetch(`http://127.0.0.1:${srvPort}/api/update/check`, { method: 'POST' }).then((r) => r.json());
    assert.equal(chkGood.result.sha256, validHash);

    const applyGood = await fetch(`http://127.0.0.1:${srvPort}/api/update/apply`, { method: 'POST' }).then((r) => r.json());
    assert.equal(applyGood.ok, true);

    let replaced = false;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 150));
      if (sha256(fs.readFileSync(binCopy)) === validHash) {
        replaced = true;
        break;
      }
    }
    assert.equal(replaced, true, 'binCopy should be atomically replaced with verified ELF binary');
    console.log('✓ [3/4] Verified SHA256 atomic self-replacement passed');

    // 5. Verify already-latest check does not report update
    mockTag = `build-20261203-v${health.version}`;
    const cliSame = await runAsync(ORIG_BIN, ['--data', dataDir, 'update', '--check'], {
      env: envWithMock,
    });
    assert.equal(cliSame.status, 0);
    assert.ok(cliSame.stdout.includes('已是最新版本'), 'equal version should report already up to date');
    console.log('✓ [4/4] Already-latest version detection passed');
  } finally {
    if (proc && !proc.killed) {
      try { proc.kill('SIGKILL'); } catch {}
    }
    mockServer.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
