import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { isAndroidDevice } from '../android.js';

export default function WebServiceSettings() {
  const android = isAndroidDevice();
  const [cfg, setCfg] = useState(null);
  const [bind, setBind] = useState('127.0.0.1');
  const [port, setPort] = useState('3737');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Credentials editor
  const [editingAuth, setEditingAuth] = useState(false);
  const [username, setUsername] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const userInputRef = useRef(null);

  // 2FA setup & disable
  const [totpSetup, setTotpSetup] = useState(null);
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState(null);
  const [confirmAction, setConfirmAction] = useState(null); // 'disable-2fa' | 'regen-recovery' | 'revoke-sessions'
  const [verifySecret, setVerifySecret] = useState('');
  const [copied, setCopied] = useState('');

  const load = async () => {
    try {
      const data = await api('/web-service/config', 'GET', undefined, { timeoutMs: 10000 });
      setCfg(data);
      setBind(data.bind || '127.0.0.1');
      setPort(String(data.port || 3737));
      if (data.username) setUsername(data.username);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const flashNotice = (msg) => {
    setNotice(msg);
    setTimeout(() => setNotice((cur) => (cur === msg ? '' : cur)), 4000);
  };

  const copyText = async (text, key) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((cur) => (cur === key ? '' : cur)), 2000);
    } catch {
      setError('复制失败，请手动选中复制');
    }
  };

  const toggleEnabled = async () => {
    if (!cfg || busy) return;
    if (!cfg.enabled && !cfg.hasCredentials) {
      setEditingAuth(true);
      setError('开启远程 Web 服务前，请先设置管理员账号和密码');
      setTimeout(() => userInputRef.current?.focus(), 60);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const nextEnabled = !cfg.enabled;
      const res = await api('/web-service/config', 'PUT', {
        enabled: nextEnabled,
        bind,
        port: Number(port) || 3737
      });
      await load();
      flashNotice(
        nextEnabled
          ? `远程 Web 服务已开启（监听 ${res.targetBind}:${res.targetPort}）`
          : '远程 Web 服务已关闭，外部远程会话已全部失效'
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const listenDirty =
    cfg && (bind !== (cfg.bind || '127.0.0.1') || String(port).trim() !== String(cfg.port || 3737));

  const applyListen = async () => {
    if (!cfg || busy) return;
    const portNum = Number(port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      setError('端口号必须是 1～65535 之间的整数');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await api('/web-service/config', 'PUT', {
        enabled: cfg.enabled,
        bind,
        port: portNum
      });
      if (res.rebindScheduled && res.targetPort !== cfg.actualPort) {
        flashNotice(`监听端口将切换至 ${res.targetBind}:${res.targetPort}，请使用新端口访问`);
      } else {
        flashNotice(`已应用监听设置（${res.targetBind}:${res.targetPort}）`);
      }
      setTimeout(load, 450);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const saveCredentials = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (username.trim().length < 2) {
      setError('管理员账号至少需要 2 个字符');
      return;
    }
    if (password.length < 8) {
      setError('登录密码至少需要 8 位');
      return;
    }
    if (password !== confirmPassword) {
      setError('两次输入的密码不一致');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api('/web-service/credentials', 'POST', {
        username: username.trim(),
        password,
        currentPassword: currentPassword || undefined
      });
      setPassword('');
      setConfirmPassword('');
      setCurrentPassword('');
      setEditingAuth(false);
      await load();
      flashNotice('管理员账号密码已保存');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const startTotpSetup = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    setRecoveryCodes(null);
    setConfirmAction(null);
    try {
      const data = await api('/web-service/2fa/setup', 'POST', {});
      setTotpSetup(data);
      setTotpCode('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const confirmTotpSetup = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (totpCode.replace(/\D/g, '').length !== 6) {
      setError('请输入验证器上的 6 位动态验证码');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await api('/web-service/2fa/confirm', 'POST', { code: totpCode.trim() });
      setTotpSetup(null);
      setTotpCode('');
      setRecoveryCodes(res.recoveryCodes || []);
      await load();
      flashNotice('两步验证（2FA）已开启，请立即妥善保存下方恢复码');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const runConfirmedAction = async () => {
    if (!confirmAction || busy) return;
    setBusy(true);
    setError('');
    try {
      if (confirmAction === 'disable-2fa') {
        await api('/web-service/2fa/disable', 'POST', {
          currentPassword: verifySecret,
          code: verifySecret
        });
        setRecoveryCodes(null);
        flashNotice('两步验证（2FA）已关闭');
      } else if (confirmAction === 'regen-recovery') {
        const res = await api('/web-service/2fa/recovery-regenerate', 'POST', {});
        setRecoveryCodes(res.recoveryCodes || []);
        flashNotice('已生成新的 8 个一次性恢复码，旧恢复码已失效');
      } else if (confirmAction === 'revoke-sessions') {
        await api('/web-service/sessions/revoke', 'POST', {});
        flashNotice('已强制退出全部远程 Web 登录会话');
      }
      setConfirmAction(null);
      setVerifySecret('');
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const formatSecret = (secret) => (secret || '').replace(/(.{4})/g, '$1 ').trim();

  const statusText = !cfg
    ? '读取中…'
    : cfg.enabled
      ? cfg.bind === '0.0.0.0'
        ? `● 已开启 · 0.0.0.0:${cfg.actualPort || cfg.port}`
        : `● 已开启 · 仅本机反代 :${cfg.actualPort || cfg.port}`
      : '○ 未开启';

  const statusClass = !cfg || !cfg.enabled ? ' off' : cfg.bind === '0.0.0.0' ? '' : ' warn';

  return (
    <section id="sec-web-service" className="sp-sec-anchor">
      <div className="sec-title">远程 Web 服务</div>
      <div className="tip-line">
        单端口统一提供远程网页控制台与 MCP 接口。开启后，除本机桌面/手机应用免密直连外，所有浏览器与域名反代访问均强制验证管理员账号密码（可选开启 2FA）。
      </div>

      <div className="sp-panel-card web-service-card">
        {/* 卡片头：状态 + 主开关 */}
        <div className="sp-panel-head">
          <div className="sp-panel-title-wrap">
            <span className="sp-panel-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M3 12h18M12 3a13 13 0 0 1 0 18M12 3a13 13 0 0 0 0 18" />
              </svg>
            </span>
            <div className="sp-panel-title-col">
              <div className="mcp-title">
                <span>Web 控制台远程访问</span>
                <span className={'mcp-badge' + statusClass}>{statusText}</span>
              </div>
              <div className="sp-panel-sub">
                {cfg?.enabled
                  ? `当前活跃远程会话：${cfg.activeSessions || 0} 个 · ${cfg.totpEnabled ? '账密 + 2FA 保护' : '仅账密保护'}`
                  : '关闭状态下拒绝一切外部浏览器与反代请求，仅本机应用可用'}
              </div>
            </div>
          </div>
          <button
            type="button"
            className={'mcp-toggle' + (cfg?.enabled ? ' on' : '')}
            aria-label="开启远程 Web 服务"
            aria-pressed={!!cfg?.enabled}
            disabled={!cfg || busy}
            onClick={toggleEnabled}
          >
            <div className="mcp-toggle-knob" />
          </button>
        </div>

        {error && (
          <div className="form-err" role="alert">
            {error}
          </div>
        )}
        {notice && (
          <div className="sp-inline-notice" role="status">
            ✓ {notice}
          </div>
        )}
        {cfg?.rebindError && (
          <div className="form-err" role="alert">
            {cfg.rebindError}
          </div>
        )}

        {android && (
          <div className="sp-info-strip">
            安卓开启远程 Web 后会自动挂起通知栏前台服务以维持后台在线；在 Wi-Fi 局域网、Tailscale 或穿透环境下可从其他设备访问。
          </div>
        )}

        {/* 区块 1：监听网卡与单端口 */}
        <div className="sp-subblock">
          <div className="sp-subblock-head">
            <span className="sp-subblock-title">网络监听（单端口复用）</span>
            {cfg && (
              <span className="sp-mono-chip">
                当前运行 {cfg.actualBind}:{cfg.actualPort}
              </span>
            )}
          </div>
          <div className="sp-listen-grid">
            <div className="sp-bind-group" role="radiogroup" aria-label="监听地址">
              <button
                type="button"
                role="radio"
                aria-checked={bind === '127.0.0.1'}
                className={'sp-bind-option' + (bind === '127.0.0.1' ? ' active' : '')}
                onClick={() => setBind('127.0.0.1')}
              >
                <span className="sp-bind-name">仅本机 · 127.0.0.1</span>
                <span className="sp-bind-desc">推荐配合 Nginx / Caddy 域名反代</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={bind === '0.0.0.0'}
                className={'sp-bind-option' + (bind === '0.0.0.0' ? ' active' : '')}
                onClick={() => setBind('0.0.0.0')}
              >
                <span className="sp-bind-name">全网卡 · 0.0.0.0</span>
                <span className="sp-bind-desc">允许局域网或服务器 IP 直接访问</span>
              </button>
            </div>
            <div className="sp-port-box">
              <label htmlFor="sp-web-port">服务端口</label>
              <input
                id="sp-web-port"
                type="number"
                min="1"
                max="65535"
                className="sp-mono-input"
                value={port}
                disabled={busy}
                onChange={(e) => setPort(e.target.value)}
              />
            </div>
          </div>
          {listenDirty && (
            <div className="sp-action-bar">
              <button type="button" className="btn btn-sm primary" disabled={busy} onClick={applyListen}>
                应用监听变更
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => {
                  setBind(cfg.bind || '127.0.0.1');
                  setPort(String(cfg.port || 3737));
                }}
              >
                还原
              </button>
              <span className="hint">Web 控制台与远程 MCP 共享此端口；修改后自动平滑重绑</span>
            </div>
          )}
        </div>

        {/* 区块 2：管理员账号密码 */}
        <div className="sp-subblock">
          <div className="sp-subblock-head">
            <span className="sp-subblock-title">管理员账号与密码</span>
            <span className={'sp-pill ' + (cfg?.hasCredentials ? 'ok' : 'accent')}>
              {cfg?.hasCredentials ? '已配置' : '开启前必填'}
            </span>
          </div>

          {cfg?.hasCredentials && !editingAuth ? (
            <div className="sp-summary-row">
              <div className="sp-summary-main">
                <div className="sp-summary-kv">
                  <span className="sp-kv-k">管理员账号</span>
                  <code className="sp-kv-v">{cfg.username}</code>
                </div>
                <div className="sp-summary-kv">
                  <span className="sp-kv-k">登录密码</span>
                  <span className="sp-kv-v muted">PBKDF2-SHA256 加密保存</span>
                </div>
              </div>
              <div className="sp-summary-ops">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => {
                    setEditingAuth(true);
                    setError('');
                  }}
                >
                  修改账密
                </button>
                {cfg.enabled && (
                  <button
                    type="button"
                    className="btn btn-sm danger"
                    disabled={busy}
                    onClick={() => {
                      setConfirmAction('revoke-sessions');
                      setVerifySecret('');
                    }}
                  >
                    注销全部远程会话
                  </button>
                )}
              </div>
            </div>
          ) : (
            <form className="sp-cred-form" onSubmit={saveCredentials}>
              {!cfg?.hasCredentials && (
                <div className="sp-callout-warn">
                  为保障服务器安全，必须先设置管理员账号与至少 8 位密码，才能开启远程 Web 服务。
                </div>
              )}
              <div className="sp-cred-grid">
                <div className="sp-field">
                  <label htmlFor="sp-cred-user">管理员账号</label>
                  <input
                    id="sp-cred-user"
                    ref={userInputRef}
                    type="text"
                    value={username}
                    disabled={busy}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="例如 admin"
                  />
                </div>
                {cfg?.hasCredentials && cfg?.isRemoteSession && (
                  <div className="sp-field">
                    <label htmlFor="sp-cred-cur">当前密码</label>
                    <input
                      id="sp-cred-cur"
                      type={showPwd ? 'text' : 'password'}
                      value={currentPassword}
                      disabled={busy}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder="验证当前密码"
                    />
                  </div>
                )}
                <div className="sp-field">
                  <label htmlFor="sp-cred-pass">新密码（至少 8 位）</label>
                  <input
                    id="sp-cred-pass"
                    type={showPwd ? 'text' : 'password'}
                    value={password}
                    disabled={busy}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="输入高强度密码"
                  />
                </div>
                <div className="sp-field">
                  <label htmlFor="sp-cred-confirm">确认新密码</label>
                  <input
                    id="sp-cred-confirm"
                    type={showPwd ? 'text' : 'password'}
                    value={confirmPassword}
                    disabled={busy}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="再次输入密码"
                  />
                </div>
              </div>
              <div className="sp-action-bar">
                <button type="submit" className="btn btn-sm primary" disabled={busy}>
                  保存账号密码
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setShowPwd((v) => !v)}
                >
                  {showPwd ? '隐藏明文' : '显示明文'}
                </button>
                {cfg?.hasCredentials && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => {
                      setEditingAuth(false);
                      setPassword('');
                      setConfirmPassword('');
                      setCurrentPassword('');
                    }}
                  >
                    取消
                  </button>
                )}
              </div>
            </form>
          )}
        </div>

        {/* 区块 3：两步验证 2FA (TOTP) */}
        <div className="sp-subblock">
          <div className="sp-subblock-head">
            <span className="sp-subblock-title">两步验证（2FA / TOTP）</span>
            <span className={'sp-pill ' + (cfg?.totpEnabled ? 'ok' : 'muted')}>
              {cfg?.totpEnabled ? '已启用' : '可选开启'}
            </span>
          </div>

          <div className="sp-summary-row">
            <div className="sp-summary-main">
              <div className="sp-summary-text">
                {cfg?.totpEnabled
                  ? `登录时需通过验证器 App 输入 6 位动态码（剩余 ${cfg.recoveryCodesRemaining || 0} 个一次性恢复码）`
                  : '推荐开启：绑定 Google Authenticator / 1Password / Bitwarden 后，即使密码泄露也无法登录。'}
              </div>
            </div>
            <div className="sp-summary-ops">
              {!cfg?.totpEnabled ? (
                <button
                  type="button"
                  className="btn btn-sm primary"
                  disabled={busy || !cfg?.hasCredentials || !!totpSetup}
                  onClick={startTotpSetup}
                >
                  开启 2FA
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => {
                      setConfirmAction('regen-recovery');
                      setVerifySecret('');
                    }}
                  >
                    重置恢复码
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm danger"
                    disabled={busy}
                    onClick={() => {
                      setConfirmAction('disable-2fa');
                      setVerifySecret('');
                    }}
                  >
                    关闭 2FA
                  </button>
                </>
              )}
            </div>
          </div>

          {/* 开启 2FA 引导面板（二维码 + 密钥 + 6位验证码） */}
          {totpSetup && (
            <div className="sp-2fa-setup">
              <div className="sp-2fa-qr-wrap">
                <img
                  className="sp-2fa-qr"
                  src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(totpSetup.qrSvg)}
                  alt="2FA 绑定二维码"
                />
              </div>
              <form className="sp-2fa-steps" onSubmit={confirmTotpSetup}>
                <div className="sp-2fa-step-title">1. 使用验证器扫描左侧二维码或手动输入密钥</div>
                <div className="sp-secret-box">
                  <code>{formatSecret(totpSetup.secret)}</code>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => copyText(totpSetup.secret, '2fa-secret')}
                  >
                    {copied === '2fa-secret' ? '✓ 已复制' : '复制密钥'}
                  </button>
                </div>
                <div className="sp-2fa-step-title">2. 输入验证器显示的 6 位动态验证码</div>
                <div className="sp-2fa-confirm-row">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={8}
                    className="sp-otp-input compact"
                    aria-label="6 位动态验证码"
                    value={totpCode}
                    disabled={busy}
                    onChange={(e) => setTotpCode(e.target.value.replace(/[^\d\s-]/g, '').slice(0, 8))}
                    placeholder="000 000"
                  />
                  <button type="submit" className="btn btn-sm primary" disabled={busy}>
                    验证并启用
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => {
                      setTotpSetup(null);
                      setTotpCode('');
                    }}
                  >
                    取消
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* 内联确认条（替代 window.confirm） */}
          {confirmAction && (
            <div className="sp-confirm-bar">
              <div className="sp-confirm-text">
                {confirmAction === 'disable-2fa' && '确认关闭两步验证？关闭后登录仅校验账号密码，其余远程会话将退出。'}
                {confirmAction === 'regen-recovery' && '重新生成 8 个一次性恢复码？原有的恢复码将立即作废。'}
                {confirmAction === 'revoke-sessions' && '确认注销所有已登录的远程 Web 会话？远端浏览器需重新输入账密登录。'}
              </div>
              {confirmAction === 'disable-2fa' && cfg?.isRemoteSession && (
                <input
                  type="password"
                  className="sp-confirm-input"
                  value={verifySecret}
                  onChange={(e) => setVerifySecret(e.target.value)}
                  placeholder="请输入当前密码或 6 位动态码确认"
                />
              )}
              <div className="sp-action-bar">
                <button
                  type="button"
                  className={'btn btn-sm ' + (confirmAction === 'regen-recovery' ? 'primary' : 'danger')}
                  disabled={busy}
                  onClick={runConfirmedAction}
                >
                  确认执行
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => {
                    setConfirmAction(null);
                    setVerifySecret('');
                  }}
                >
                  取消
                </button>
              </div>
            </div>
          )}

          {/* 一次性恢复码展示 */}
          {recoveryCodes && recoveryCodes.length > 0 && (
            <div className="sp-recovery-box">
              <div className="sp-recovery-head">
                <strong>请妥善保存以下一次性恢复码（仅显示这一次）</strong>
                <div className="sp-recovery-ops">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => copyText(recoveryCodes.join('\n'), 'recovery')}
                  >
                    {copied === 'recovery' ? '✓ 已复制全部' : '复制全部'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm primary"
                    onClick={() => setRecoveryCodes(null)}
                  >
                    我已保存
                  </button>
                </div>
              </div>
              <div className="sp-recovery-grid">
                {recoveryCodes.map((code) => (
                  <code key={code} className="sp-recovery-code">
                    {code}
                  </code>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
