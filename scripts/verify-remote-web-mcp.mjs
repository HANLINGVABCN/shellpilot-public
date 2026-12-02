import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';

function base32Decode(str) {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of str.toUpperCase()) {
    const idx = alpha.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

function totpNow(secretB32, offsetSteps = 0) {
  const step = Math.floor(Date.now() / 1000 / 30) + offsetSteps;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(step));
  const hmac = crypto.createHmac('sha1', base32Decode(secretB32)).update(buf).digest();
  const offset = hmac[19] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    1000000;
  return String(code).padStart(6, '0');
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shellpilot-remote-web-'));
const exe = path.resolve(
  process.env.SHELLPILOT_BIN ||
    'server-rs/target/release/shellpilot-server' + (process.platform === 'win32' ? '.exe' : '')
);

let server = null;
const env = { ...process.env, SHELLPILOT_DATA: dir, SHELLPILOT_PORT: '0', SHELLPILOT_OPEN: '0' };
const runCli = (args) => execFileSync(exe, ['--data', dir, ...args], { env, encoding: 'utf8' });
const stop = async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    const done = once(server, 'exit');
    server.kill();
    await done;
  }
  server = null;
};
const start = async () => {
  server = spawn(exe, ['--data', dir, 'serve', '--port', '0'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server start timeout')), 15000);
    server.stdout.on('data', (chunk) => {
      const m = chunk.toString().match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[0]);
      }
    });
  });
};

const rawHttp = (url, method, headers = {}, body = null) =>
  new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });

try {
  // 1. CLI enforcement: cannot enable remote web before setting credentials
  assert.throws(() => runCli(['web', 'enable']), /请先设置管理员账号和密码/);
  runCli(['web', 'set-auth', '--username', 'demo_admin', '--password', 'StrongPass#2026']);
  runCli(['web', 'enable', '--bind', '127.0.0.1']);
  runCli(['mcp', 'enable', '--mode', 'readonly']);
  runCli(['mcp', 'domain', 'add', 'https://sp.example.invalid']);
  assert.throws(() => runCli(['mcp', 'domain', 'add', 'http://127.0.0.1:3737']), /本机地址/);
  assert.throws(() => runCli(['mcp', 'config', '--transport', 'http', '--domain', 'https://unlisted.example.invalid']), /不在手动白名单中/);
  const cliConfig = JSON.parse(runCli(['mcp', 'config', '--transport', 'http', '--domain', 'https://sp.example.invalid']));
  assert(cliConfig.mcpServers.shellpilot.url.startsWith('https://sp.example.invalid/'));
  assert(cliConfig.mcpServers.shellpilot.url.endsWith('/mcp'));
  console.log('PASS: CLI web auth, remote web guard, strict manual MCP domain allowlist & config output');

  // 2. Start server and verify 127.0.0.1 NEVER bypasses remote Web login!
  const base = await start();
  const status0 = await (await fetch(base + '/api/auth/status')).json();
  assert.equal(status0.authenticated, false);
  assert.equal(status0.authRequired, true);
  assert.equal(status0.remoteEnabled, true);
  assert.equal((await fetch(base + '/api/hosts')).status, 401);
  assert.equal((await fetch(base + '/api/settings')).status, 401);
  assert.equal((await fetch(base + '/api/mcp/config?transport=all')).status, 401);

  // Wrong password rejected
  const badLogin = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'demo_admin', password: 'wrong-password' })
  });
  assert.equal(badLogin.status, 401);

  // Correct login gets HttpOnly session cookie
  const goodLogin = await rawHttp(
    base + '/api/auth/login',
    'POST',
    { 'Content-Type': 'application/json' },
    JSON.stringify({ username: 'demo_admin', password: 'StrongPass#2026' })
  );
  assert.equal(goodLogin.status, 200);
  const setCookie = (goodLogin.headers['set-cookie'] || []).find((c) => c.startsWith('sp_session='));
  assert(setCookie && setCookie.includes('HttpOnly'));
  const cookieHeader = setCookie.split(';')[0];

  // Authenticated API works & MCP config never scans reverse-proxy Host header
  const mcpCfgRes = await rawHttp(base + '/api/mcp/config?transport=all', 'GET', {
    Cookie: cookieHeader,
    Host: 'evil-auto-scan.example.invalid',
    'X-Forwarded-Host': 'evil-forwarded.example.invalid'
  });
  assert.equal(mcpCfgRes.status, 200);
  const mcpCfg = JSON.parse(mcpCfgRes.body);
  assert.deepEqual(mcpCfg.allowedDomains, ['https://sp.example.invalid']);
  assert(!mcpCfgRes.body.includes('evil-auto-scan'));
  assert(!mcpCfgRes.body.includes('evil-forwarded'));
  assert.equal(mcpCfg.remoteEndpoints.length, 1);
  assert.equal(mcpCfg.remoteEndpoints[0].http.url, `https://sp.example.invalid/${mcpCfg.pathPrefix}/mcp`);
  console.log('PASS: Web session login enforcement (zero 127.0.0.1 bypass) & zero auto-domain scanning');

  // 3. Verify 3-layer MCP access (prefix + domain allowlist + Bearer token)
  const prefix = mcpCfg.pathPrefix;
  const authHeader = mcpCfg.http.headers.Authorization;
  const mcpHeaders = {
    Authorization: authHeader,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream'
  };
  const initBody = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }
  });
  assert.equal((await rawHttp(`${base}/mcp`, 'POST', mcpHeaders, initBody)).status, 404);
  assert.equal((await rawHttp(`${base}/badprefix00000000000000000000000000/mcp`, 'POST', mcpHeaders, initBody)).status, 404);
  assert.equal((await rawHttp(`${base}/${prefix}/mcp`, 'POST', { ...mcpHeaders, Host: 'unlisted.example.invalid' }, initBody)).status, 403);
  assert.equal((await rawHttp(`${base}/${prefix}/mcp`, 'POST', { ...mcpHeaders, Host: 'sp.example.invalid', Authorization: 'Bearer invalid' }, initBody)).status, 401);
  assert.equal((await rawHttp(`${base}/${prefix}/mcp`, 'POST', { ...mcpHeaders, Host: 'sp.example.invalid' }, initBody)).status, 200);
  console.log('PASS: 3-layer MCP enforcement (random prefix + manual domain allowlist + Bearer token)');

  // 4. Enable 2FA via API, verify QR SVG, verify TOTP login + replay rejection + recovery code one-time use
  const setupRes = await rawHttp(base + '/api/web-service/2fa/setup', 'POST', { Cookie: cookieHeader, 'Content-Type': 'application/json' }, '{}');
  assert.equal(setupRes.status, 200);
  const setupData = JSON.parse(setupRes.body);
  assert(setupData.qrSvg.startsWith('<svg '));
  assert(setupData.otpauthUri.startsWith('otpauth://totp/'));

  const codePrev = totpNow(setupData.secret, -1);
  const confirmRes = await rawHttp(
    base + '/api/web-service/2fa/confirm',
    'POST',
    { Cookie: cookieHeader, 'Content-Type': 'application/json' },
    JSON.stringify({ code: codePrev })
  );
  assert.equal(confirmRes.status, 200);
  const confirmData = JSON.parse(confirmRes.body);
  assert.equal(confirmData.recoveryCodes.length, 8);

  // Login without TOTP -> 401 needTotp
  const noTotp = await rawHttp(
    base + '/api/auth/login',
    'POST',
    { 'Content-Type': 'application/json' },
    JSON.stringify({ username: 'demo_admin', password: 'StrongPass#2026' })
  );
  assert.equal(noTotp.status, 401);
  assert.equal(JSON.parse(noTotp.body).needTotp, true);

  // Replay of already-used step -> rejected
  const replay = await rawHttp(
    base + '/api/auth/login',
    'POST',
    { 'Content-Type': 'application/json' },
    JSON.stringify({ username: 'demo_admin', password: 'StrongPass#2026', totp: codePrev })
  );
  assert.equal(replay.status, 401);

  // Current TOTP step -> succeeds
  const codeCur = totpNow(setupData.secret, 0);
  const totpLogin = await rawHttp(
    base + '/api/auth/login',
    'POST',
    { 'Content-Type': 'application/json' },
    JSON.stringify({ username: 'demo_admin', password: 'StrongPass#2026', totp: codeCur })
  );
  assert.equal(totpLogin.status, 200);

  // Recovery code works once, rejected on second use
  const recCode = confirmData.recoveryCodes[0];
  const rec1 = await rawHttp(
    base + '/api/auth/login',
    'POST',
    { 'Content-Type': 'application/json' },
    JSON.stringify({ username: 'demo_admin', password: 'StrongPass#2026', recoveryCode: recCode })
  );
  assert.equal(rec1.status, 200);
  const rec2 = await rawHttp(
    base + '/api/auth/login',
    'POST',
    { 'Content-Type': 'application/json' },
    JSON.stringify({ username: 'demo_admin', password: 'StrongPass#2026', recoveryCode: recCode })
  );
  assert.equal(rec2.status, 401);
  console.log('PASS: 2FA setup QR SVG, TOTP login, replay protection, and single-use recovery code');

  // 5. Disabling remote Web revokes all remote sessions immediately
  const disableRes = await rawHttp(
    base + '/api/web-service/config',
    'PUT',
    { Cookie: cookieHeader, 'Content-Type': 'application/json' },
    JSON.stringify({ enabled: false, bind: '127.0.0.1' })
  );
  assert.equal(disableRes.status, 200);
  const afterDisable = await rawHttp(base + '/api/hosts', 'GET', { Cookie: cookieHeader });
  assert.equal(afterDisable.status, 403);
  console.log('PASS: Disabling remote Web revokes all sessions immediately');
} finally {
  await stop();
  fs.rmSync(dir, { recursive: true, force: true });
}
