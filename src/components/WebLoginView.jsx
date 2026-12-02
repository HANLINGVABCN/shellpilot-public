import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

export default function WebLoginView({ auth, onSuccess, onRetry }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [needTotp, setNeedTotp] = useState(!!auth?.totpEnabled);
  const [useRecovery, setUseRecovery] = useState(false);
  const [totp, setTotp] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const totpInputRef = useRef(null);

  useEffect(() => {
    setNeedTotp(!!auth?.totpEnabled);
  }, [auth?.totpEnabled]);

  useEffect(() => {
    if (needTotp && totpInputRef.current) {
      totpInputRef.current.focus();
    }
  }, [needTotp, useRecovery]);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!username.trim() || !password) {
      setError('请输入管理员账号和密码');
      return;
    }
    if (needTotp) {
      if (!useRecovery && totp.replace(/\D/g, '').length !== 6) {
        setError('请输入 6 位动态验证码');
        return;
      }
      if (useRecovery && !recoveryCode.trim()) {
        setError('请输入一次性恢复码');
        return;
      }
    }
    setBusy(true);
    setError('');
    try {
      const payload = { username: username.trim(), password };
      if (needTotp) {
        if (useRecovery) payload.recoveryCode = recoveryCode.trim();
        else payload.totp = totp.replace(/\D/g, '');
      }
      await api('/auth/login', 'POST', payload, { skipAuthEvent: true, timeoutMs: 12000 });
      await onSuccess();
    } catch (err) {
      if (err?.data?.needTotp) {
        setNeedTotp(true);
      }
      setError(err.message || '登录失败，请检查账号和密码');
    } finally {
      setBusy(false);
    }
  };

  if (auth?.remoteDisabled) {
    return (
      <div className="sp-auth-screen">
        <div className="sp-auth-card">
          <div className="sp-auth-brand">
            <img className="sp-auth-logo" src="/shellpilot.svg" alt="ShellPilot" />
            <div className="sp-auth-brand-text">
              <div className="sp-auth-name">ShellPilot</div>
              <div className="sp-auth-sub">REMOTE WORKBENCH</div>
            </div>
            <span className="sp-pill muted">已锁定</span>
          </div>

          <div className="sp-auth-locked">
            <div className="sp-auth-locked-icon" aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <rect x="4" y="11" width="16" height="10" rx="2" />
                <path d="M8 11V7a4 4 0 0 1 8 0v4" />
              </svg>
            </div>
            <h1>远程 Web 服务未开启</h1>
            <p>
              当前实例未开放远程网页访问。请先在设备本机软件的「配置 → 远程 Web 服务」中设置管理员账密并打开开关；
              无桌面 Linux 服务器可通过命令行启用：
            </p>
            <div className="sp-auth-cli-hint">
              <code>shellpilot-server web set-auth --username admin</code>
              <code>shellpilot-server web enable --bind 127.0.0.1</code>
            </div>
            <button type="button" className="btn primary sp-auth-submit" onClick={onRetry}>
              重新检测状态
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="sp-auth-screen">
      <div className="sp-auth-card">
        <div className="sp-auth-brand">
          <img className="sp-auth-logo" src="/shellpilot.svg" alt="ShellPilot" />
          <div className="sp-auth-brand-text">
            <div className="sp-auth-name">ShellPilot</div>
            <div className="sp-auth-sub">REMOTE WORKBENCH</div>
          </div>
          <span className={'sp-pill ' + (auth?.totpEnabled ? 'ok' : 'accent')}>
            {auth?.totpEnabled ? '账密 + 2FA' : '账密验证'}
          </span>
        </div>

        <form className="sp-auth-form" onSubmit={submit} noValidate>
          <div className="sp-field">
            <label htmlFor="sp-login-user">管理员账号</label>
            <input
              id="sp-login-user"
              type="text"
              autoComplete="username"
              autoFocus
              disabled={busy}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="输入管理员用户名"
            />
          </div>

          <div className="sp-field">
            <label htmlFor="sp-login-pass">登录密码</label>
            <div className="sp-input-with-btn">
              <input
                id="sp-login-pass"
                type={showPwd ? 'text' : 'password'}
                autoComplete="current-password"
                disabled={busy}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入登录密码"
              />
              <button
                type="button"
                className="sp-input-eye"
                aria-label={showPwd ? '隐藏密码' : '显示密码'}
                onClick={() => setShowPwd((v) => !v)}
              >
                {showPwd ? '隐藏' : '显示'}
              </button>
            </div>
          </div>

          {needTotp && (
            <div className="sp-auth-2fa-box">
              <div className="sp-auth-2fa-head">
                <label htmlFor="sp-login-2fa">
                  {useRecovery ? '一次性恢复码' : '两步验证码 (TOTP)'}
                </label>
                <button
                  type="button"
                  className="sp-link-btn"
                  disabled={busy}
                  onClick={() => {
                    setUseRecovery((v) => !v);
                    setError('');
                  }}
                >
                  {useRecovery ? '改用 6 位验证码' : '改用恢复码'}
                </button>
              </div>
              {useRecovery ? (
                <input
                  id="sp-login-2fa"
                  ref={totpInputRef}
                  type="text"
                  className="sp-mono-input"
                  autoComplete="off"
                  disabled={busy}
                  value={recoveryCode}
                  onChange={(e) => setRecoveryCode(e.target.value.toUpperCase())}
                  placeholder="XXXXX-XXXXX"
                />
              ) : (
                <input
                  id="sp-login-2fa"
                  ref={totpInputRef}
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={8}
                  className="sp-otp-input"
                  disabled={busy}
                  value={totp}
                  onChange={(e) => setTotp(e.target.value.replace(/[^\d\s-]/g, '').slice(0, 8))}
                  placeholder="000 000"
                />
              )}
              <div className="sp-field-hint">
                {useRecovery
                  ? '每个恢复码仅可使用一次，验证通过后将立即失效。'
                  : '打开验证器 App（Google Authenticator / 1Password / Bitwarden）输入 6 位动态码。'}
              </div>
            </div>
          )}

          {error && (
            <div className="form-err sp-auth-err" role="alert">
              {error}
            </div>
          )}

          <button type="submit" className="btn primary sp-auth-submit" disabled={busy}>
            {busy ? '正在验证身份…' : '登录工作台'}
          </button>
        </form>

        <div className="sp-auth-foot">
          <span>单端口独立会话认证</span>
          <span>·</span>
          <span>{auth?.totpEnabled ? '已启用防爆破与 2FA' : '已启用防爆破保护'}</span>
        </div>
      </div>
    </div>
  );
}
