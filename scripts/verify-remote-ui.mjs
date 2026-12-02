import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';

const browser = await chromium.launch({ executablePath: process.env.SHELLPILOT_CHROMIUM });
const base = process.env.SHELLPILOT_PREVIEW_URL || 'http://127.0.0.1:4173';
const outDir = 'layout-screenshots';
fs.mkdirSync(outDir, { recursive: true });

const SAMPLE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29" shape-rendering="crispEdges"><rect width="29" height="29" fill="#ffffff"/><path d="M4,4h7v7h-7zM5,5h5v5h-5zM6,6h3v3h-3zM18,4h7v7h-7zM19,5h5v5h-5zM20,6h3v3h-3zM4,18h7v7h-7zM5,19h5v5h-5zM6,20h3v3h-3zM13,13h3v3h-3zM18,18h3v3h-3zM22,22h3v3h-3z" fill="#0a0b0d"/></svg>';
const PREFIX = 'k9Xm2pQw7Lr4Vn8Tz1Bc6Df3Gh5Jk0Mn2PqR';

async function checkNoHorizontalOverflow(page, selector, label) {
  const ok = await page.locator(selector).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.x >= -1 && r.right <= window.innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
  });
  assert(ok, `${label} overflowed viewport`);
}

try {
  // 1. Login page (desktop 1280px & mobile 393px)
  for (const [mobile, width] of [
    [false, 1280],
    [true, 393]
  ]) {
    const page = await browser.newPage({
      viewport: { width, height: 820 },
      hasTouch: mobile,
      userAgent: mobile
        ? 'Mozilla/5.0 (Linux; Android 14) Chrome/141 Mobile'
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141'
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.routeWebSocket('**/ws', () => {});
    await page.route('**/api/**', async (route) => {
      const p = new URL(route.request().url()).pathname;
      if (p === '/api/auth/status') {
        return route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            authenticated: false,
            authRequired: true,
            remoteDisabled: false,
            remoteEnabled: true,
            totpEnabled: true,
            hasCredentials: true
          })
        });
      }
      return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: '请先登录', authRequired: true }) });
    });
    await page.goto(base);
    await page.locator('.sp-auth-card').waitFor();
    await checkNoHorizontalOverflow(page, '.sp-auth-card', `login-${width}`);
    await page.screenshot({ path: `${outDir}/remote-login-${mobile ? 'mobile' : 'desktop'}-${width}.png` });
    assert.deepEqual(errors, []);
    await page.close();
  }

  // 2. Settings view: Web Service (with 2FA QR expanded) + MCP card (with manual domain added)
  for (const [mobile, width] of [
    [false, 1280],
    [true, 393],
    [true, 320]
  ]) {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      hasTouch: mobile,
      userAgent: mobile
        ? 'Mozilla/5.0 (Linux; Android 14) Chrome/141 Mobile'
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/141'
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      localStorage.setItem('shellpilot-last-view', 'settings');
      localStorage.setItem('shellpilot-chat-open', 'hidden');
    });
    await page.routeWebSocket('**/ws', () => {});
    let webCfg = {
      enabled: true,
      bind: '127.0.0.1',
      port: 3737,
      actualBind: '127.0.0.1',
      actualPort: 3737,
      username: 'admin',
      hasCredentials: true,
      totpEnabled: false,
      recoveryCodesRemaining: 0,
      activeSessions: 2,
      isLocalApp: false,
      isRemoteSession: true
    };
    const allowedDomains = ['https://sp.example.invalid', 'https://vps-mcp.example.invalid:8443'];
    await page.route('**/api/**', async (route) => {
      const p = new URL(route.request().url()).pathname;
      let data = [];
      if (p === '/api/auth/status')
        data = { authenticated: true, isLocalApp: false, isRemoteSession: true, remoteDisabled: false, remoteEnabled: true, totpEnabled: false, hasCredentials: true, username: 'admin' };
      else if (p === '/api/web-service/config') data = webCfg;
      else if (p === '/api/web-service/2fa/setup')
        data = {
          secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
          otpauthUri: 'otpauth://totp/ShellPilot:admin?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=ShellPilot',
          qrSvg: SAMPLE_SVG,
          account: 'admin',
          issuer: 'ShellPilot'
        };
      else if (p === '/api/settings')
        data = { providers: [], models: [], params: { temperature: 0.3, maxTokens: 0, historyLimit: 0, maxSteps: 0, contextChars: 0 }, systemPrompt: '', mcpEnabled: true, mcpReadOnly: false, mcpApprovalMode: 'auto', mcpHostIds: ['a', 'b'] };
      else if (p === '/api/hosts')
        data = [
          { id: 'a', name: '演示节点 A', host: '192.0.2.10', username: 'root' },
          { id: 'b', name: '演示节点 B', host: '198.51.100.20', username: 'root' }
        ];
      else if (p === '/api/mcp/config')
        data = {
          enabled: true,
          supported: mobile ? ['http', 'sse'] : ['stdio', 'http', 'sse'],
          pathPrefix: PREFIX,
          localBaseUrl: 'http://127.0.0.1:3737',
          allowedDomains,
          http: { type: 'http', url: `http://127.0.0.1:3737/${PREFIX}/mcp`, headers: { Authorization: 'Bearer 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' } },
          sse: { type: 'sse', url: `http://127.0.0.1:3737/${PREFIX}/mcp/sse`, headers: { Authorization: 'Bearer 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' } },
          remoteEndpoints: allowedDomains.map((origin) => ({
            origin,
            http: { type: 'http', url: `${origin}/${PREFIX}/mcp`, headers: { Authorization: 'Bearer 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' } },
            sse: { type: 'sse', url: `${origin}/${PREFIX}/mcp/sse`, headers: { Authorization: 'Bearer 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' } }
          })),
          stdio: { command: '/usr/local/bin/shellpilot-server', args: ['--mcp'], env: { SHELLPILOT_DATA: '/root/.local/share/ShellPilot' } }
        };
      else if (p === '/api/agent/status') data = { busy: false, messages: [], approvals: [] };
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
    });

    await page.goto(base);
    const webCard = page.locator('.web-service-card');
    await webCard.scrollIntoViewIfNeeded();
    await webCard.getByRole('button', { name: '开启 2FA' }).click();
    await webCard.locator('.sp-2fa-setup').waitFor();
    await checkNoHorizontalOverflow(page, '.web-service-card', `web-card-${width}`);
    await webCard.screenshot({ path: `${outDir}/remote-web-card-${mobile ? 'mobile' : 'desktop'}-${width}.png` });

    const mcpCard = page.locator('.mcp-card');
    await mcpCard.scrollIntoViewIfNeeded();
    await mcpCard.getByRole('tab', { name: 'HTTP', exact: true }).click();
    await mcpCard.getByRole('radio', { name: 'sp.example.invalid' }).click();
    await mcpCard.getByText(`https://sp.example.invalid/${PREFIX}/mcp`, { exact: true }).waitFor();
    await checkNoHorizontalOverflow(page, '.mcp-card', `mcp-card-${width}`);
    await mcpCard.screenshot({ path: `${outDir}/remote-mcp-card-${mobile ? 'mobile' : 'desktop'}-${width}.png` });

    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('PASS: All desktop & mobile visual layout + overflow checks passed');
} finally {
  await browser.close();
}
